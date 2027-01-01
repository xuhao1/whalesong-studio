// SPDX-License-Identifier: LGPL-3.0-or-later
import { randomUUID, createHash } from 'node:crypto';
import { open, mkdir, realpath, lstat, link, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { recipeIdentity, canonical } from './recipe.mjs';
import { lookupLegacy } from './migration.mjs';
import { resolve, join, dirname } from 'node:path';
import { validateWav } from './cloud.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const terminal = new Set(['completed', 'failed_before_send', 'cancelled_before_send', 'outcome_uncertain']);

/** One explicit owner intent. All providers, auditions and jobs share the same journal. */
export class SpeechOperations {
  constructor({ journal, transport, artifactDirectory, sleep = ms => new Promise(r => setTimeout(r, ms)), revalidate = async () => true }) {
    this.journal = journal; this.transport = transport; this.directory = resolve(artifactDirectory);
    this.sleep = sleep; this.revalidate = revalidate;
  }
  preview(recipe) {
    const reusable = this.journal.reusable(recipe.recipeKey);
    const legacy = lookupLegacy(this.journal, {text:recipe.synthesisText,direction:recipe.effectiveStyle,voice:recipe.voice,model:recipe.model});
    return { recipe, reusable: reusable.length > 0 || legacy?.status === 'done', providerCalls: 0 };
  }
  async artifactPath(operationId) {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(operationId)) throw new Error('speech: invalid operation ID');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(this.directory) !== this.directory || process.platform !== 'win32' && (info.mode & 0o077) !== 0 || typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new Error('speech: artifact directory must be private and not traverse symlinks');
    return join(this.directory, `${operationId}.wav`);
  }
  async verify(operation) {
    const artifact = operation.artifact;
    if (!artifact || artifact.rawAsset !== await this.artifactPath(operation.sourceOperationId ?? operation.operationId)) throw new Error('speech: invalid immutable artifact');
    const file = await open(artifact.rawAsset, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes;
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 32000000) throw new Error('speech: invalid immutable artifact');
      bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) { const result = await file.read(bytes, offset, bytes.length - offset, offset); if (!result.bytesRead) throw new Error('speech: incomplete artifact'); offset += result.bytesRead; }
      const after = await file.stat();
      if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('speech: artifact changed during read');
    } finally { await file.close(); }
    validateWav(bytes);
    if (hash(bytes) !== artifact.rawSha256) throw new Error('speech: immutable artifact hash mismatch');
    return bytes;
  }
  async publish(operation, result, { allowExisting = false } = {}) {
    validateWav(result.audio);
    const audio = Buffer.from(result.audio);
    validateWav(audio);
    const rawSha256 = hash(audio);
    if (result.rawSha256 !== rawSha256) throw new Error('speech: response hash mismatch');
    const rawAsset = await this.artifactPath(operation.operationId);
    const artifact = { rawAsset, rawSha256, durationSeconds: result.durationSeconds };
    const temporary = join(this.directory, `${operation.operationId}.${randomUUID()}.pending`);
    let created;
    let published = false;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { created = await file.stat(); await file.writeFile(audio); await file.sync(); } finally { await file.close(); }
      // Publish only a COMPLETE fsynced file. A concurrent reuse must never see
      // the empty/partial final WAV that exclusive-create-then-write exposes.
      await this.artifactPath(operation.operationId);
      try { await link(temporary, rawAsset); }
      catch (error) {
        if (!allowExisting || error.code !== 'EEXIST') throw error;
        await this.verify({ ...operation, artifact });
      }
      if (process.platform !== 'win32') {
        const dir = await open(this.directory, 'r');
        try { await dir.sync(); } finally { await dir.close(); }
      }
      published = true;
      return artifact;
    } finally {
      // On publication failure retain the response bytes for operator audit;
      // an orphan is never automatically replayed or treated as completed.
      if (created && published) {
        if (resolve(temporary) !== temporary || dirname(temporary) !== this.directory || await realpath(this.directory) !== this.directory) throw new Error('speech: unsafe scratch cleanup');
        let current;
        try { current = await lstat(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (current) {
          if (!current.isFile() || current.ino !== created.ino || current.dev !== created.dev) throw new Error('speech: scratch identity changed');
          await unlink(temporary);
        }
      }
    }
  }
  async generate(intent, recipe, { signal, revalidate = this.revalidate } = {}) {
    if (!['reuse-or-generate', 'new-take'].includes(intent.mode) || intent.expectedRecipeKey !== recipe.recipeKey || recipeIdentity(recipe) !== recipe.recipeKey) throw new Error('speech: invalid or stale generation intent');
    // Intent retries keep their original immutable audit snapshot when emitted semantics agree.
    const previous = this.journal.getByIntent?.(intent.intentId);
    if (previous && previous.recipeKey === recipe.recipeKey && canonical(previous.intent) === canonical(intent)) recipe = previous.recipe;
    let operation = this.journal.prepare(intent, recipe);
    if (operation.state === 'response_validated') {
      await this.verify(operation);
      return { operation: this.journal.complete(operation.operationId), reused: true };
    }
    if (terminal.has(operation.state)) {
      if (operation.state === 'completed') await this.verify(operation);
      return { operation, reused: operation.state === 'completed' };
    }
    // Reuse does not acquire credentials or reserve admission. This intent is still
    // durably mapped; its completion is linked to the original immutable take.
    if (intent.mode === 'reuse-or-generate') {
      const legacy = lookupLegacy(this.journal, { text: recipe.synthesisText, direction: recipe.effectiveStyle, voice: recipe.voice, model: recipe.model });
      if (legacy?.status === 'done') {
        const artifact = await this.publish(operation, { audio: legacy.audio, rawSha256: legacy.rawSha256, durationSeconds: legacy.durationSeconds }, { allowExisting: true });
        return { operation: this.journal.completeLegacyReuse(operation.operationId, { ...artifact, legacyFingerprint: legacy.fingerprint }), reused: true };
      }
      const existing = this.journal.reusable(recipe.recipeKey).find(row => row.operationId !== operation.operationId);
      if (existing) {
        await this.verify(existing);
        if (typeof this.journal.reuse !== 'function') throw new Error('speech: journal reuse linkage unavailable');
        return { operation: this.journal.reuse(operation.operationId, existing.operationId), reused: true };
      }
    }
    const owner = randomUUID();
    let prepared;
    try {
      if (signal?.aborted) return { operation: this.journal.cancel(operation.operationId), reused: false };
      prepared = await this.transport.preflight(recipe, { operationId: operation.operationId, signal });
    } catch {
      operation = this.journal.getOperation(operation.operationId);
      if (operation.state === 'prepared') operation = this.journal.failBeforeSend(operation.operationId, 'credential_preflight_failed');
      return { operation, reused: false };
    }
    for (;;) {
      operation = this.journal.getOperation(operation.operationId);
      if (terminal.has(operation.state) || operation.state === 'response_validated') return { operation, reused: false };
      if (signal?.aborted) {
        // A second caller must not cancel a request another worker already sent.
        if (operation.state === 'prepared') operation = this.journal.cancel(operation.operationId);
        return { operation, reused: false };
      }
      const admission = this.journal.admit(operation.operationId, owner);
      if (admission.admitted) break;
      if (admission.reason === 'OUTCOME_UNCERTAIN') return { operation, reused: false, blocked: 'outcome_uncertain' };
      if (operation.state === 'send_started') return { operation, reused: false };
      await this.sleep(Math.max(1, Math.min(admission.waitMs || 1000, 1000)), signal);
    }
    try {
      if (signal?.aborted || !await revalidate(intent, recipe)) return { operation: this.journal.cancel(operation.operationId), reused: false };
      this.journal.startSend(operation.operationId, owner);
      const result = await this.transport.send(prepared, { signal });
      const artifact = await this.publish(operation, result);
      this.journal.validated(operation.operationId, artifact);
      return { operation: this.journal.complete(operation.operationId), reused: false };
    } catch {
      operation = this.journal.getOperation(operation.operationId);
      if (operation.state === 'send_started') operation = this.journal.uncertain(operation.operationId, 'transmission_or_validation_uncertain');
      else if (operation.state === 'admitted' || operation.state === 'prepared') operation = this.journal.failBeforeSend(operation.operationId, 'local_pre_send_failure');
      // A validated artifact survives a link/commit failure for zero-call recovery.
      return { operation, reused: false };
    }
  }
}
