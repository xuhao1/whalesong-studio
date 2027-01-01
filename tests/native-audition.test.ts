// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { Project } from '../src/core/project';
import { pitchPreview } from '../src/core/pipelines/audio';
import { SpeechJournal } from '../src/core/speech/journal.mjs';
import { SpeechOperations } from '../src/core/speech/operations.mjs';
import { CloudTransport } from '../src/core/speech/cloud.mjs';
import { MODEL } from '../src/core/speech/recipe.mjs';
import { nativeAudition, previewAudition } from '../src/core/speech/audition.mjs';

function wav(sample = 1) {
  const result = Buffer.alloc(48);
  result.write('RIFF'); result.writeUInt32LE(40, 4); result.write('WAVEfmt ', 8); result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20); result.writeUInt16LE(1, 22); result.writeUInt32LE(24000, 24); result.writeUInt32LE(48000, 28);
  result.writeUInt16LE(2, 32); result.writeUInt16LE(16, 34); result.write('data', 36); result.writeUInt32LE(4, 40); result.writeInt16LE(sample, 44);
  return result;
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'whalesong-native-audition-'));
  const book = join(root, 'book'); await mkdir(book);
  await writeFile(join(book, 'novel.json'), JSON.stringify({ schema: 1, id: 'audition-test', title: 'Synthetic', language: 'en', activeStyle: 'default', createdAt: '2026-01-01T00:00:00Z' }));
  await writeFile(join(book, 'outline.json'), JSON.stringify({ schema: 1, volumes: [], threads: [] }));
  const project = new Project(book);
  const sample = await project.writeAsset('reference/original.wav', wav(99));
  const card = await project.saveCharacter({ name: 'Alpha', role: 'supporting', appearance: 'Unchanged', voiceProfile: { provider: 'gemini', voice: 'Kore', instructions: 'Quiet character directions.', sample, pitchSemitones: 0 } });
  const settings = { provider: 'gemini', model: MODEL, narratorVoice: 'Charon', narratorInstructions: 'Measured narrator directions.', narratorPitchSemitones: 0 };
  let now = 1_000_000;
  const journal = new SpeechJournal({ path: join(root, 'journal.sqlite'), initialize: true, now: () => now });
  const calls = [];
  let authHook;
  let responseHook;
  const request = (_url, _options, callback) => {
    const req = new EventEmitter(); req.destroy = () => {};
    req.end = body => {
      calls.push(body);
      queueMicrotask(async () => {
        if (responseHook) await responseHook();
        const res = new EventEmitter(); res.statusCode = 200; res.headers = { 'content-type': 'application/json' }; res.complete = true; res.destroy = () => {};
        callback(res);
        res.emit('data', Buffer.from(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: wav(calls.length).toString('base64') } }] } }] })));
        res.emit('end');
      });
    };
    return req;
  };
  const transport = new CloudTransport({ cloudProject: 'synthetic-cloud-project', request, getAuthorizationHeaders: async () => {
    if (authHook) await authHook();
    return { authorization: 'Bearer offline-only-token' };
  } });
  const operations = new SpeechOperations({ journal, transport, artifactDirectory: join(root, 'recordings'), sleep: async ms => { now += ms; } });
  const core = { nativeSpeech: { journal, operations, cloudProject: 'synthetic-cloud-project', cutoverRequested: true }, settingsOf: async () => ({ tts: settings }) };
  core.ensureNativeSpeech = async () => core.nativeSpeech;
  const runtime = { project };
  const params = (id = 'explicit-click', changes = {}) => ({ intentId: id, character: card.id, text: 'Synthetic audition sample 🐋', ...changes });
  t.after(async () => {
    journal.close(); assert.equal(dirname(root), tmpdir()); assert.ok(basename(root).startsWith('whalesong-native-audition-'));
    await rm(root, { recursive: true, force: true });
  });
  return { core, runtime, project, card, sample, settings, calls, params, journal, setAuthHook: fn => { authHook = fn; }, setResponseHook: fn => { responseHook = fn; }, advance: () => { now += 7500; } };
}

test('character audition previews free, generates one immutable raw asset, preserves sample and reuses freely', async t => {
  const f = await fixture(t);
  const before = await f.project.readFile(f.sample);
  const preview = await previewAudition(f.core, f.runtime, f.params());
  assert.equal(preview.providerCalls, 0); assert.equal(f.calls.length, 0);
  assert.equal(preview.recipe.effectiveStyle, 'Quiet character directions.');
  const first = await nativeAudition(f.core, f.runtime, f.params());
  assert.equal(first.operation.state, 'completed'); assert.equal(first.baselineSaved, true); assert.equal(first.proofEligible, true);
  assert.match(first.path, /^assets\/audio\/auditions\/[a-f0-9]{10}-[a-f0-9-]{36}\.wav$/u);
  assert.deepEqual(await f.project.readFile(first.path), wav(1));
  assert.equal((await f.project.findCharacter(f.card.id)).voiceProfile.sample, f.sample);
  assert.deepEqual(await f.project.readFile(f.sample), before);
  const repeated = await nativeAudition(f.core, f.runtime, f.params());
  const reused = await nativeAudition(f.core, f.runtime, f.params('different-reuse-click'));
  assert.equal(repeated.operation.operationId, first.operation.operationId);
  assert.equal(reused.operation.takeId, first.operation.takeId);
  assert.equal(reused.path, first.path); assert.equal(reused.reused, true); assert.equal(f.calls.length, 1);
  const pitch = await pitchPreview(f.core, f.runtime, { owner: { kind: 'character', characterId: f.card.id }, semitones: 0 });
  assert.equal(pitch.asset, first.path); assert.equal(f.calls.length, 1);
});
test('saved narrator defaults reach Cloud and retain compatible free local pitch proof', async t => {
  const f = await fixture(t);
  const params = f.params('narrator-click', { character: undefined });
  const result = await nativeAudition(f.core, f.runtime, params);
  assert.equal(result.proofEligible, true);
  const sent = JSON.parse(f.calls[0]);
  assert.equal(sent.contents[0].parts[0].speechMetadata.style, 'Measured narrator directions.');
  assert.equal(sent.generationConfig.speechConfig.voiceConfig.voice, 'Charon');
  const pitch = await pitchPreview(f.core, f.runtime, { owner: { kind: 'narrator' }, semitones: 0 });
  assert.equal(pitch.asset, result.path); assert.equal(f.calls.length, 1);
});
test('explicit new audition take makes exactly one additional call with identical Cloud payload', async t => {
  const f = await fixture(t);
  const first = await nativeAudition(f.core, f.runtime, f.params()); f.advance();
  const second = await nativeAudition(f.core, f.runtime, f.params('new-take-click', { mode: 'new-take' }));
  assert.equal(f.calls.length, 2); assert.equal(f.calls[0], f.calls[1]);
  assert.notEqual(first.path, second.path); assert.notEqual(first.operation.artifact.rawSha256, second.operation.artifact.rawSha256);
  assert.deepEqual(await readFile(first.operation.artifact.rawAsset), wav(1));
});
test('audition requires explicit valid intent, bounded Unicode sample, and valid saved revision before send', async t => {
  const f = await fixture(t);
  for (const changes of [{ intentId: undefined }, { intentId: 'id\n' }, { text: 'x'.repeat(301) }, { text: '\ud800' }, { text: '  ' }, { voice: 'Puck' }, { expectedRevision: 'a'.repeat(64) }]) {
    await assert.rejects(nativeAudition(f.core, f.runtime, f.params('invalid', changes)));
  }
  assert.equal(f.calls.length, 0);
  const accepted = await previewAudition(f.core, f.runtime, f.params('unicode-preview', { text: '🐋'.repeat(300) }));
  assert.equal(accepted.recipe.synthesisText, '🐋'.repeat(300));
  assert.equal(f.calls.length, 0);
});
test('profile revision changing in auth preflight cancels before synthesis POST', async t => {
  const f = await fixture(t);
  f.setAuthHook(async () => { await f.project.saveCharacter({ id: f.card.id, voiceProfile: { instructions: 'Changed before send.' } }); });
  const result = await nativeAudition(f.core, f.runtime, f.params());
  assert.equal(result.operation.state, 'cancelled_before_send'); assert.equal(result.baselineSaved, false);
  assert.equal(f.calls.length, 0); assert.equal(f.journal.status().transmissions, 0);
});
test('post-send profile change archives audition but never falsely certifies pitch proof or retries', async t => {
  const f = await fixture(t);
  f.setResponseHook(async () => { await f.project.saveCharacter({ id: f.card.id, voiceProfile: { instructions: 'Changed after send.' } }); });
  const result = await nativeAudition(f.core, f.runtime, f.params());
  assert.equal(result.operation.state, 'completed'); assert.equal(result.baselineSaved, true); assert.equal(result.proofEligible, false);
  assert.equal(f.calls.length, 1);
  const retry = await nativeAudition(f.core, f.runtime, f.params());
  assert.equal(retry.operation.operationId, result.operation.operationId); assert.equal(retry.path, result.path);
  assert.equal(retry.superseded, true); assert.equal(f.calls.length, 1);
});
test('same audition intent changed source or mode conflicts with zero additional calls', async t => {
  const f = await fixture(t);
  await nativeAudition(f.core, f.runtime, f.params());
  for (const delta of [{ text: 'Changed sample.' }, { mode: 'new-take' }, { direction: 'Changed delivery.' }]) await assert.rejects(nativeAudition(f.core, f.runtime, f.params('explicit-click', delta)), /conflict/u);
  assert.equal(f.calls.length, 1);
});
test('structured line delivery is allowed but never falsely mapped to legacy pitch proof', async t => {
  const f = await fixture(t);
  const result = await nativeAudition(f.core, f.runtime, f.params('structured', { delivery: { mode: 'replace', value: { pace: 'faster' } } }));
  assert.equal(result.baselineSaved, true); assert.equal(result.proofEligible, false);
  assert.match(JSON.parse(f.calls[0]).contents[0].parts[0].speechMetadata.style, /faster/u);
});
