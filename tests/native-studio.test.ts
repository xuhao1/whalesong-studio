// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Native Project and Studio -> SQLite -> Operations -> actual Cloud class.
// Network and auth are fake; no paid or external requests are possible here.
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { createTestBed } from './support/harness';
import { Project } from '../src/core/project';
import vm from 'node:vm';
import { voiceFor, audibleScript, exportChapterAudio, playable, reshapeAudioScript, buildAudioScript } from '../src/core/pipelines/audio';
import { videoMaterials } from '../src/core/pipelines/video';
import { SpeechJournal } from '../src/core/speech/journal.mjs';
import { SpeechOperations } from '../src/core/speech/operations.mjs';
import { CloudTransport } from '../src/core/speech/cloud.mjs';
import { MODEL } from '../src/core/speech/recipe.mjs';
import { previewLineSpeech, generateLineSpeech, selectLineTake, listLineTakes } from '../src/core/speech/studio.mjs';

function wav(sample = 1) {
  const result = Buffer.alloc(48);
  result.write('RIFF'); result.writeUInt32LE(40, 4); result.write('WAVEfmt ', 8); result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20); result.writeUInt16LE(1, 22); result.writeUInt32LE(24000, 24); result.writeUInt32LE(48000, 28);
  result.writeUInt16LE(2, 32); result.writeUInt16LE(16, 34); result.write('data', 36); result.writeUInt32LE(4, 40); result.writeInt16LE(sample, 44);
  return result;
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'whalesong-studio-native-'));
  const book = join(root, 'book');
  await mkdir(book);
  await writeFile(join(book, 'novel.json'), JSON.stringify({ schema: 1, id: 'native-studio', title: 'Synthetic native test', language: 'en', activeStyle: 'default', createdAt: '2026-01-01T00:00:00Z' }));
  await writeFile(join(book, 'outline.json'), JSON.stringify({ schema: 1, volumes: [{ id: 'v1', title: 'Synthetic', chapters: [{ id: 'ch001', title: 'Synthetic', status: 'drafted' }] }], threads: [] }));
  const project = new Project(book);
  await project.saveChapterText('ch001', 'Synthetic native line.');
  const character = await project.saveCharacter({ name: 'Alpha', role: 'supporting', aliases: ['Al'], voiceProfile: { provider: 'gemini', voice: 'Kore', instructions: 'Quiet character direction.' } });
  await project.saveAudioScript({ schema: 1, chapterId: 'ch001', textHash: 'synthetic', lines: [{ id: 'l1', kind: 'dialogue', speaker: character.id, speakerName: 'Alpha', text: 'Synthetic native line.' }], cues: [] });
  let now = 1_000_000;
  const journal = new SpeechJournal({ path: join(root, 'journal.sqlite'), initialize: true, now: () => now });
  const calls = [];
  const request = (_url, _options, callback) => {
    const req = new EventEmitter(); req.destroy = () => {};
    req.end = body => {
      calls.push(body);
      queueMicrotask(() => {
        const res = new EventEmitter(); res.statusCode = 200; res.headers = { 'content-type': 'application/json' }; res.complete = true; res.destroy = () => {};
        callback(res);
        res.emit('data', Buffer.from(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: wav(calls.length).toString('base64') } }] } }] })));
        res.emit('end');
      });
    };
    return req;
  };
  const transport = new CloudTransport({ cloudProject: 'synthetic-cloud-project', getAuthorizationHeaders: async () => ({ authorization: 'Bearer offline-test' }), request });
  const operations = new SpeechOperations({ journal, transport, artifactDirectory: join(root, 'recordings'), sleep: async ms => { now += ms; } });
  const settings = { provider: 'gemini', model: MODEL, narratorVoice: 'Charon', narratorPitchSemitones: 0 };
  const core = { nativeSpeech: { cloudProject: 'synthetic-cloud-project', journal, operations, transport }, settingsOf: async () => ({ tts: settings }) };
  core.ensureNativeSpeech = async () => core.nativeSpeech;
  const runtime = { project };
  const preview = () => previewLineSpeech(core, runtime, { chapter: 'ch001', line: 'l1' });
  const params = (result, id, mode = 'reuse-or-generate') => ({ chapter: 'ch001', line: 'l1', intentId: id, mode, expectedRevision: result.revision, expectedRecipeKey: result.recipe.recipeKey });
  t.after(async () => {
    journal.close();
    assert.equal(dirname(root), tmpdir()); assert.ok(basename(root).startsWith('whalesong-studio-native-'));
    await rm(root, { recursive: true, force: true });
  });
  return { core, runtime, project, character, calls, journal, settings, preview, params, advance: () => { now += 7500; } };
}

test('narration merge retains unchanged native dialogue scope for strict projection and export', async t => {
  const f = await fixture(t);
  f.core.nativeSpeech.cutoverRequested = true;
  const original = await f.project.audioScript('ch001');
  await f.project.saveAudioScript({ ...original, lines: [
    { id: 'l0', kind: 'narration', text: 'The synthetic river moved.' },
    { id: 'l1', kind: 'narration', text: 'The synthetic boat followed.' },
    { ...original.lines[0], id: 'l2' },
  ], cues: [{ id: 'cue', at: 'l2', kind: 'bed', ambience: 'none' }] });
  const preview = await previewLineSpeech(f.core, f.runtime, { chapter: 'ch001', line: 'l2' });
  const result = await generateLineSpeech(f.core, f.runtime, { ...f.params(preview, 'merge-baseline'), line: 'l2' });
  const operationBefore = f.journal.getOperation(result.operation.operationId);
  const merged = await reshapeAudioScript(f.runtime, 'ch001');
  assert.equal(merged.script.lines[1].id, 'l2');
  assert.equal(merged.script.cues[0].at, 'l2');
  assert.equal(new Set(merged.script.lines.map(line => line.id)).size, merged.script.lines.length);
  // Unrecorded narration is deliberately silent; the selected dialogue is the export.
  merged.script.lines[0].voiced = false;
  await f.project.saveAudioScript(merged.script);
  const view = await audibleScript(f.core, f.runtime, merged.script, undefined, { viewOnly: false });
  assert.equal(view.lines[1].audio, merged.script.lines[1].audio);
  assert.equal((await exportChapterAudio(f.runtime, 'ch001', f.settings, f.core)).missing, 0);
  assert.deepEqual(f.journal.getOperation(result.operation.operationId), operationBefore);
  assert.equal(f.calls.length, 1);
});

test('rebuild insertion and reorder retain selected native IDs and allocate unique fresh IDs with correctly placed cues', async t => {
  const f = await fixture(t);
  f.core.nativeSpeech.cutoverRequested = true;
  const bed = await createTestBed({ language: 'en' });
  t.after(() => bed.cleanup());
  const generated = await generateLineSpeech(f.core, f.runtime, f.params(await f.preview(), 'rebuild-baseline'));
  const selected = (await f.project.audioScript('ch001')).lines[0];
  const other = { id: 'l0', kind: 'dialogue', speaker: f.character.id, speakerName: 'Alpha', text: 'Another synthetic line.' };
  await f.project.saveAudioScript({ ...(await f.project.audioScript('ch001')), lines: [other, selected] });
  const operationBefore = f.journal.getOperation(generated.operation.operationId);
  for (const draft of [
    [{ kind: 'narration', text: 'A new synthetic introduction.' }, other, selected],
    [selected, other, { kind: 'narration', text: 'A new synthetic ending.' }],
  ]) {
    await f.project.saveChapterText('ch001', draft.map(line => line.text).join(' '));
    bed.llm.responder = () => JSON.stringify({ lines: draft.map(line => ({ kind: line.kind, text: line.text, ...(line.speakerName ? { speaker: line.speakerName } : {}) })), cues: [{ at: draft.indexOf(selected), kind: 'bed', ambience: 'none' }] });
    const rebuilt = await buildAudioScript(bed.core, { ...bed.runtime, project: f.project }, { chapter: 'ch001', force: true }, { origin: 'user' });
    assert.equal(rebuilt.degraded, undefined);
    const kept = rebuilt.lines.find(line => line.text === selected.text);
    assert.equal(kept.id, selected.id);
    assert.equal(new Set(rebuilt.lines.map(line => line.id)).size, rebuilt.lines.length);
    assert.equal(rebuilt.lines.find(line => line.text === other.text).id, other.id);
    assert.equal(rebuilt.cues.find(cue => cue.at === kept.id)?.ambience, 'none');
    for (const line of rebuilt.lines) if (line.id !== kept.id) line.voiced = false;
    await f.project.saveAudioScript(rebuilt);
    const view = await audibleScript(f.core, f.runtime, rebuilt, undefined, { viewOnly: false });
    assert.equal(view.lines.find(line => line.id === kept.id).audio, selected.audio);
    assert.equal((await exportChapterAudio(f.runtime, 'ch001', f.settings, f.core)).missing, 0);
  }
  assert.deepEqual(f.journal.getOperation(generated.operation.operationId), operationBefore);
  assert.equal(f.calls.length, 1);
});

test('real Project first generation publishes raw take, auto-selects once, and fresh take preserves selection', async t => {
  const f = await fixture(t);
  const preview = await f.preview();
  assert.equal(f.calls.length, 0);
  const first = await generateLineSpeech(f.core, f.runtime, f.params(preview, 'first-click'));
  assert.equal(first.operation.state, 'completed');
  assert.equal(first.selected, true);
  const selected = (await f.project.audioScript('ch001')).lines[0];
  assert.equal(selected.selectedTakeId, first.operation.takeId);
  assert.deepEqual(await f.project.readFile(selected.audio), wav(1));
  const originalRaw = await readFile(first.operation.artifact.rawAsset);
  f.advance();
  const nextPreview = await f.preview();
  const second = await generateLineSpeech(f.core, f.runtime, f.params(nextPreview, 'new-take-click', 'new-take'));
  assert.equal(second.operation.state, 'completed'); assert.equal(second.selected, false);
  assert.equal((await f.project.audioScript('ch001')).lines[0].selectedTakeId, first.operation.takeId);
  assert.deepEqual(await readFile(first.operation.artifact.rawAsset), originalRaw);
  assert.equal(f.calls.length, 2); assert.equal(f.calls[0], f.calls[1]);
  const takes = await listLineTakes(f.core, f.runtime, { chapter: 'ch001', line: 'l1' });
  assert.equal(takes.takes.length, 2);
  const selectionPreview = await f.preview();
  await selectLineTake(f.core, f.runtime, { chapter: 'ch001', line: 'l1', takeId: second.operation.takeId, expectedRevision: selectionPreview.revision });
  assert.equal((await f.project.audioScript('ch001')).lines[0].selectedTakeId, second.operation.takeId);
  assert.equal(f.calls.length, 2);
});
test('same original generation intent remains idempotent after automatic selection changes revision', async t => {
  const f = await fixture(t);
  const params = f.params(await f.preview(), 'retry-original-click');
  const first = await generateLineSpeech(f.core, f.runtime, params);
  const repeated = await generateLineSpeech(f.core, f.runtime, params);
  assert.equal(repeated.operation.operationId, first.operation.operationId);
  assert.equal(f.calls.length, 1);
});
test('Studio and voiceFor resolve identical default delivery for case/parenthetical speaker aliases', async t => {
  const f = await fixture(t);
  const script = await f.project.audioScript('ch001');
  const characters = await f.project.characters();
  for (const speakerName of ['alpha', 'Unknown (Alpha)', 'al']) {
    await f.project.saveAudioScript({ ...script, lines: [{ ...script.lines[0], speaker: undefined, speakerName }] });
    const line = (await f.project.audioScript('ch001')).lines[0];
    const choice = voiceFor(line, characters, { ...f.settings, nativeSpeechDelivery: true }, new Map(), new Map());
    const preview = await f.preview();
    assert.equal(preview.recipe.voice, choice.voice);
    assert.equal(preview.recipe.effectiveStyle, choice.direction, speakerName);
  }
  assert.equal(f.calls.length, 0);
});

test('native zero-pitch stale or unverified selections block export, strict reader publication and video without regeneration', async t => {
  const f = await fixture(t);
  f.core.nativeSpeech.cutoverRequested = true;
  await generateLineSpeech(f.core, f.runtime, f.params(await f.preview(), 'publication-baseline'));
  const current = await f.project.audioScript('ch001');
  const view = await audibleScript(f.core, f.runtime, current, undefined, { viewOnly: true });
  assert.equal(view.lines[0].audio, current.lines[0].audio);
  assert.equal((await exportChapterAudio(f.runtime, 'ch001', f.settings, f.core)).missing, 0);
  await f.project.saveCharacter({ id: f.character.id, voiceProfile: { instructions: 'Changed saved delivery.' } });
  for (const strictConsumer of [
    () => exportChapterAudio(f.runtime, 'ch001', f.settings, f.core),
    () => videoMaterials(f.core, f.runtime, 'ch001'),
  ]) await assert.rejects(strictConsumer(), /historical or changed selected recordings/u);
  const unverified = { ...current, lines: [{ ...current.lines[0], speechRecipeKey: undefined }] };
  await f.project.saveAudioScript(unverified);
  await assert.rejects(exportChapterAudio(f.runtime, 'ch001', f.settings, f.core), /historical or changed selected recordings/u);
  assert.equal(f.calls.length, 1);
});
