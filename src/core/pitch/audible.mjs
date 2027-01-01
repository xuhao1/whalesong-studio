// SPDX-License-Identifier: LGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { normalizePitch, readWavInfo, renderPitchWav, RENDERER_VERSION } from './renderer.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, sorted(value[k])]));
  return value;
}
export const identityHash = value => sha256(JSON.stringify(sorted(value)));
const flights = new WeakMap();
const verified = new WeakMap();
const fail = message => { throw new Error(`pitch: ${message}`); };
const abort = signal => { if (signal?.aborted) throw signal.reason ?? new Error('pitch: aborted'); };

const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
function guardAsset(asset, baseline) {
  if (typeof asset !== 'string' || !asset.startsWith('assets/') || /[\\\\\0:]/.test(asset) || asset.split('/').some(part => !part || part === '.' || part === '..') || baseline && asset.startsWith('assets/audio/pitch/')) fail('not an eligible baseline asset path');
}
const contained = (root, path) => { const rel = relative(root, path); return rel === '' || !isAbsolute(rel) && rel !== '..' && !/^\.\.[\\/]/.test(rel); };
async function authorizedLocation(project, asset, allowMissing = false) {
  // Native Projects expose physical() for plain and sealed storage. Synthetic
  // in-memory Projects intentionally have no physical filesystem capability.
  if (typeof project.path !== 'function' || typeof project.files?.physical !== 'function') return;
  const root = await realpath(project.root);
  const logical = resolve(project.path(asset));
  if (!contained(resolve(project.root), logical)) fail('audio path escapes project');
  let physical = resolve(project.files.physical(logical));
  if (!contained(resolve(project.root), physical)) fail('physical audio path escapes project');
  for (;;) {
    try { const actual = await realpath(physical); if (!contained(root, actual)) fail('audio symlink escapes project'); return actual; }
    catch (error) {
      if (!allowMissing || error.code !== 'ENOENT') throw error;
      const parent = dirname(physical);
      if (parent === physical) throw error;
      physical = parent;
    }
  }
}
export async function readAuthorizedAudio(project, asset, { baseline = false, maxBytes = MAX_AUDIO_BYTES } = {}) {
  guardAsset(asset, baseline);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) fail('invalid authorized audio size bound');
  if (baseline) maxBytes = Math.min(maxBytes, MAX_AUDIO_BYTES);
  const beforePath = await authorizedLocation(project, asset);
  const before = typeof project.fileInfo === 'function' ? await project.fileInfo(asset) : undefined;
  if (typeof project.fileInfo === 'function' && (!before || !Number.isSafeInteger(before.size) || before.size < 0)) fail('audio asset is unavailable');
  if (before?.size > maxBytes) fail(maxBytes === MAX_AUDIO_BYTES ? 'audio asset exceeds 64 MiB' : 'audio asset exceeds expected payload bound');
  const bytes = Buffer.from(await project.readFile(asset));
  if (bytes.length > maxBytes) fail(maxBytes === MAX_AUDIO_BYTES ? 'audio asset exceeds 64 MiB' : 'audio asset exceeds expected payload bound');
  const afterPath = await authorizedLocation(project, asset);
  const after = typeof project.fileInfo === 'function' ? await project.fileInfo(asset) : undefined;
  if (beforePath !== afterPath || before && (!after || before.size !== after.size || before.mtime !== after.mtime)) fail('audio source identity changed during read');
  return bytes;
}

export async function writeAuthorizedAudio(project, asset, bytes) {
  guardAsset(asset, false);
  await authorizedLocation(project, asset, true);
  const published = await project.writeAsset(asset.slice('assets/'.length), bytes);
  if (sha256(await readAuthorizedAudio(project, published, { maxBytes: Math.max(MAX_AUDIO_BYTES, bytes.length + 1024) })) !== sha256(bytes)) fail('published audio content changed');
  return published;
}

// All bytes are copied before validation/hash/render. recheck validates authoritative
// selected-line and profile identity as well as bytes, including on cache hits.
export async function resolvePitchAsset(project, request, signal) {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => { const error = new Error('pitch: end-to-end resolution deadline exceeded'); controller.abort(error); reject(error); }, 180000); });
  let onAbort;
  const cancelled = new Promise((_, reject) => { onAbort = () => reject(combined.reason ?? new Error('pitch: aborted')); combined.addEventListener('abort', onAbort, { once: true }); if (combined.aborted) onAbort(); });
  try { return await Promise.race([resolveWithinDeadline(project, request, combined), deadline, cancelled]); }
  finally { clearTimeout(timer); combined.removeEventListener('abort', onAbort); }
}
async function resolveWithinDeadline(project, { asset, semitones, identity, recheck }, signal) {
  const pitch = normalizePitch(semitones);
  abort(signal);
  if (pitch === 0) return { asset, semitones: 0 };
  const bytes = await readAuthorizedAudio(project, asset, { baseline: true });
  const info = readWavInfo(bytes);
  if (info.sampleRate !== 24000 || info.channels !== 1 || info.pcmBits !== 16) fail('nonzero pitch requires mono PCM16 WAV at 24 kHz');
  const baseSha256 = sha256(bytes);
  const recipeKey = identityHash({ version: RENDERER_VERSION, baseSha256, semitones: pitch, frameCount: info.frameCount, sampleRate: info.sampleRate, channels: info.channels, pcmBits: info.pcmBits });
  const target = `audio/pitch/${recipeKey}.wav`;
  const assertCurrent = async () => {
    abort(signal);
    if (!await recheck(identity)) fail('baseline or profile changed; retry with current data');
    if (sha256(await readAuthorizedAudio(project, asset, { baseline: true })) !== baseSha256) fail('baseline bytes changed; retry with current data');
    abort(signal);
  };
  await assertCurrent();
  let running = flights.get(project);
  if (!running) flights.set(project, running = new Map());
  let pending = running.get(recipeKey);
  if (!pending) {
    pending = (async () => {
      let known = verified.get(project);
      if (!known) verified.set(project, known = new Map());
      let output;
      let cacheHit = false;
      const cached = known.get(recipeKey);
      if (cached) {
        try {
          const saved = await readAuthorizedAudio(project, cached.asset);
          if (sha256(saved) === cached.sha256) { output = saved; cacheHit = true; }
        } catch { /* missing cache is rebuilt locally */ }
      }
      if (!output) output = Buffer.from(await renderPitchWav(bytes, pitch, { signal }));
      const rendered = readWavInfo(output);
      if (rendered.sampleRate !== 24000 || rendered.channels !== 1 || rendered.pcmBits !== 16 || rendered.frameCount !== info.frameCount) fail('renderer violated WAV format/frame contract');
      await assertCurrent();
      if (!cacheHit) await authorizedLocation(project, `assets/${target}`, true);
      const resultAsset = cacheHit ? cached.asset : await project.writeAsset(target, output);
      if (sha256(await readAuthorizedAudio(project, resultAsset)) !== sha256(output)) fail('published cache content changed');
      known.set(recipeKey, { asset: resultAsset, sha256: sha256(output) });
      if (known.size > 512) known.delete(known.keys().next().value);
      await assertCurrent();
      return { asset: resultAsset, recipeKey, baseSha256, frameCount: rendered.frameCount, sampleRate: rendered.sampleRate, semitones: pitch };
    })();
    running.set(recipeKey, pending);
    void pending.finally(() => { if (running.get(recipeKey) === pending) running.delete(recipeKey); }).catch(() => {});
  }
  const result = await pending;
  await assertCurrent();
  return result;
}
