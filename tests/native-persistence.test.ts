// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Offline persistence regressions: actual Project writers, no network/credentials.
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import vm from 'node:vm';
import { Project } from '../src/core/project';
import { changeScript, reshapeAudioScript } from '../src/core/pipelines/audio.ts';
import { identityHash } from '../src/core/pitch/audible.mjs';
import { encodeWav } from '../src/core/media/wav';
import { previewLineSpeech, saveLineDelivery, generateLineSpeech } from '../src/core/speech/studio.mjs';
import { MODEL } from '../src/core/speech/recipe.mjs';

const historicalFields = ['audio', 'renderKey', 'duration', 'takes', 'check', 'selectedTakeId', 'speechRecipeKey', 'rawAudio', 'rawRenderKey'];
const selectionFields = [...historicalFields, 'heard', 'error'];
const delivery = { mode: 'replace', value: { text: 'Synthetic quiet direction.', pace: 'slower' } };
const wave = () => encodeWav({ sampleRate: 24000, pcm: Int16Array.from({ length: 240 }, (_, i) => i % 2 ? 100 : -100) });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'whalesong-speech-persistence-'));
  t.after(async () => {
    assert.equal(dirname(root), tmpdir());
    assert.ok(basename(root).startsWith('whalesong-speech-persistence-'));
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'novel.json'), JSON.stringify({ schema: 1, id: 'synthetic-persistence', title: 'Synthetic persistence', language: 'en', activeStyle: 'default', createdAt: '2026-01-01T00:00:00Z' }));
  await writeFile(join(root, 'outline.json'), JSON.stringify({ schema: 1, volumes: [{ id: 'v1', title: 'Synthetic', chapters: [{ id: 'ch001', title: 'Synthetic', status: 'drafted' }] }], threads: [] }));
  const project = new Project(root);
  const character = await project.saveCharacter({ name: 'Alpha', role: 'supporting', voiceProfile: { provider: 'gemini', voice: 'Kore', instructions: 'Synthetic base delivery.' } });
  const bytes = Buffer.from(wave());
  const audio = await project.writeAsset('audio/takes/synthetic-historical.wav', bytes);
  const line = {
    id: 'l1', kind: 'dialogue', speaker: character.id, speakerName: 'Alpha', text: 'Synthetic exact source.',
    audio, rawAudio: audio, rawRenderKey: 'historical-raw-key', renderKey: 'historical-render-key',
    selectedTakeId: 'historical-take', speechRecipeKey: 'historical-recipe', duration: 0.01,
    takes: 1, check: { verdict: 'synthetic-history' },
  };
  const script = { schema: 1, chapterId: 'ch001', textHash: 'synthetic', lines: [line], cues: [] };
  await project.saveAudioScript(script);
  let generates = 0, providers = 0;
  const core = {
    settingsOf: async () => ({ tts: { provider: 'gemini', model: MODEL, narratorVoice: 'Charon' } }),
    nativeSpeech: { cloudProject: 'synthetic-cloud-project', operations: {
      preview: recipe => ({ recipe, reusable: false, providerCalls: 0 }),
      generate: async () => { generates++; throw Error('Persistence must not generate speech'); },
    } },
    ttsProvider: async () => { providers++; throw Error('Persistence must not dispatch a provider'); },
  };
  core.ensureNativeSpeech = async () => core.nativeSpeech;
  const runtime = { project };
  const preview = (extra = {}) => previewLineSpeech(core, runtime, { chapter: 'ch001', line: 'l1', ...extra });
  const save = (expectedRevision, value = delivery) => saveLineDelivery(core, runtime, { chapter: 'ch001', line: 'l1', expectedRevision, delivery: value });
  return { project, core, runtime, character, line, script, bytes, preview, save, counts: () => ({ generates, providers }) };
}

function assertHistory(actual, original) {
  for (const key of historicalFields) assert.deepEqual(actual[key], original[key], `${key} remains historical`);
}

// Execute the exact live reuse block from buildAudioScript, not a copied algorithm
// or a string-only assertion. LLM drafting is deliberately outside this test.
async function actualExactReuse() {
  const source = await readFile(new URL('../src/core/pipelines/audio.ts', import.meta.url), 'utf8');
  const buildStart = source.indexOf('async function buildAudioScript(');
  const start = source.indexOf('    const exactSourceKey =', buildStart);
  const end = source.indexOf('    const made =', start);
  assert.ok(buildStart >= 0 && start > buildStart && end > start, 'locate actual buildAudioScript exact-reuse block');
  return vm.runInNewContext(`(existing, lines) => { ${source.slice(start, end).replace('(line: AudioLine): string', '(line)').replace('new Map<string, AudioLine[]>()', 'new Map()').replace(' as const', '')}; return lines; }`, { identityHash });
}

test('saveLineDelivery persists CAS-bound delivery and retains source and historical selection pointers', async t => {
  const f = await fixture(t);
  const before = await f.preview();
  const saved = await f.save(before.revision);
  assert.notEqual(saved.revision, before.revision);
  assert.equal(saved.historicalAudio, true);
  assert.equal(saved.providerCalls, 0);
  const line = (await f.project.audioScript('ch001')).lines[0];
  assert.deepEqual(line.delivery, delivery);
  assert.equal(line.text, f.line.text); assert.equal(line.speaker, f.line.speaker);
  assertHistory(line, f.line);
  assert.deepEqual(await f.project.readFile(line.audio), f.bytes);
  await f.save(saved.revision, { mode: 'inherit' });
  const reset = (await f.project.audioScript('ch001')).lines[0];
  assert.deepEqual(reset.delivery, { mode: 'inherit' });
  assertHistory(reset, f.line);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});

test('stale delivery save and stale generation preview fail without generation or losing newer state', async t => {
  const f = await fixture(t);
  const stale = await f.preview();
  const fresh = await f.save(stale.revision);
  await assert.rejects(f.save(stale.revision, { mode: 'append', value: { text: 'Stale overwrite.' } }), /delivery save conflict/i);
  await assert.rejects(generateLineSpeech(f.core, f.runtime, {
    chapter: 'ch001', line: 'l1', intentId: 'stale-generation', mode: 'reuse-or-generate',
    expectedRevision: stale.revision, expectedRecipeKey: stale.recipe.recipeKey,
  }), /saved line changed|preview again/i);
  assert.equal((await f.preview()).revision, fresh.revision);
  const current = (await f.project.audioScript('ch001')).lines[0];
  assert.deepEqual(current.delivery, delivery); assertHistory(current, f.line);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});

test('delivery save rechecks revision inside the actual script lock after concurrent source edit', async t => {
  const f = await fixture(t);
  const old = await f.preview();
  let release, held, previewRead;
  const unlocked = new Promise(resolve => { release = resolve; });
  const lockHeld = new Promise(resolve => { held = resolve; });
  const initialRead = new Promise(resolve => { previewRead = resolve; });
  const writer = changeScript(f.project, 'ch001', async current => {
    held(); await unlocked;
    return { ...current, lines: current.lines.map(line => ({ ...line, text: 'Concurrent source edit.' })) };
  });
  await lockHeld;
  const settingsOf = f.core.settingsOf;
  f.core.settingsOf = async (...args) => { previewRead(); return settingsOf(...args); };
  const saving = assert.rejects(f.save(old.revision), /delivery save conflict/i);
  // Initial line snapshot has been read, but the existing writer still owns lock.
  await initialRead;
  release();
  await writer; await saving;
  const current = (await f.project.audioScript('ch001')).lines[0];
  assert.equal(current.text, 'Concurrent source edit.');
  assert.equal(current.delivery, undefined); assertHistory(current, f.line);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});

test('draft preview uses savedRevision for CAS; invalid delivery never modifies canonical state', async t => {
  const f = await fixture(t);
  const saved = await f.preview();
  const draft = await f.preview({ draft: { delivery } });
  assert.equal(draft.savedRevision, saved.revision);
  assert.notEqual(draft.revision, saved.revision);
  await assert.rejects(f.save(draft.revision), /delivery save conflict/i);
  await assert.rejects(f.save(saved.revision, { mode: 'bad' }));
  assert.deepEqual((await f.project.audioScript('ch001')).lines[0], f.line);
  await f.save(draft.savedRevision);
  assert.deepEqual((await f.project.audioScript('ch001')).lines[0].delivery, delivery);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});

test('actual rebuild reuse queue preserves distinct native metadata for duplicate exact lines only once each', async t => {
  const f = await fixture(t);
  const reuse = await actualExactReuse();
  const first = { ...f.line, delivery };
  const second = { ...f.line, id: 'old-second', audio: 'assets/audio/takes/synthetic-second.wav', rawAudio: 'assets/audio/takes/synthetic-second.wav', selectedTakeId: 'second-take', speechRecipeKey: 'second-recipe', delivery: { mode: 'inherit' } };
  const { audio, rawAudio, rawRenderKey, selectedTakeId, speechRecipeKey, duration, renderKey, takes, check, ...source } = f.line;
  await f.project.saveAudioScript({ ...f.script, lines: [first, second] });
  const drafted = [0, 1, 2].map(index => ({ ...source, id: `l${index}` }));
  const result = reuse(await f.project.audioScript('ch001'), drafted);
  await f.project.saveAudioScript({ ...f.script, lines: result });
  const persisted = (await f.project.audioScript('ch001')).lines;
  assertHistory(persisted[0], first); assert.deepEqual(persisted[0].delivery, first.delivery);
  assertHistory(persisted[1], second); assert.deepEqual(persisted[1].delivery, second.delivery);
  for (const key of [...historicalFields, 'delivery']) assert.equal(persisted[2][key], undefined, `${key} must not leak from exhausted reuse queue`);
  assert.deepEqual(await f.project.readFile(first.audio), f.bytes);
});

test('actual rebuild structured identity excludes changed kind, speaker, speakerName, text or direction', async t => {
  const f = await fixture(t);
  const reuse = await actualExactReuse();
  const previous = { ...f.line, direction: 'Exact old direction.', delivery };
  const source = { id: 'new', kind: previous.kind, speaker: previous.speaker, speakerName: previous.speakerName, text: previous.text, direction: previous.direction };
  for (const patch of [{ kind: 'thought' }, { speaker: 'another-speaker' }, { speakerName: 'Another name' }, { text: 'Edited source.' }, { direction: 'New direction.' }]) {
    const [changed] = reuse({ lines: [previous] }, [{ ...source, ...patch }]);
    for (const key of [...historicalFields, 'delivery']) assert.equal(changed[key], undefined, `${Object.keys(patch)[0]} change must not borrow ${key}`);
  }
  const unrecorded = { ...source, id: 'old-unrecorded', delivery };
  const [kept] = reuse({ lines: [unrecorded] }, [{ ...source }]);
  assert.deepEqual(kept.delivery, delivery); assert.equal(kept.audio, undefined);
  // Delimiter-containing values must remain structured, not ambiguous joined keys.
  const a = { ...previous, speakerName: 'Alpha|Beta', text: 'Gamma' };
  const b = { ...source, speakerName: 'Alpha', text: 'Beta|Gamma' };
  assert.equal(reuse({ lines: [a] }, [b])[0].selectedTakeId, undefined);
});

test('actual reshape retains native delivery and selection metadata for unchanged single-source lines', async t => {
  const f = await fixture(t);
  await f.project.saveAudioScript({ ...f.script, lines: [{ ...f.line, delivery }] });
  const result = await reshapeAudioScript(f.runtime, 'ch001');
  assert.equal(result.before, 1); assert.equal(result.after, 1); assert.equal(result.kept, 1);
  const line = (await f.project.audioScript('ch001')).lines[0];
  assert.equal(line.id, f.line.id); assert.equal(line.text, f.line.text);
  assertHistory(line, f.line); assert.deepEqual(line.delivery, delivery);
  assert.deepEqual(await f.project.readFile(line.audio), f.bytes);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});

test('actual reshape merged source clears native/raw selection and keeps authored delivery without buying audio', async t => {
  const f = await fixture(t);
  const first = { ...f.line, id: 'old-a', kind: 'narration', text: 'The synthetic river moved.', delivery, heard: { note: 'historical' }, error: 'old error' };
  const second = { ...f.line, id: 'old-b', kind: 'narration', text: 'The synthetic boat followed.', selectedTakeId: 'other-old-take' };
  await f.project.saveAudioScript({ ...f.script, lines: [first, second], cues: [{ id: 'cue', at: 'old-b', kind: 'bed', ambience: 'none' }] });
  const result = await reshapeAudioScript(f.runtime, 'ch001');
  assert.equal(result.before, 2); assert.equal(result.after, 1); assert.equal(result.kept, 0);
  const saved = await f.project.audioScript('ch001');
  assert.match(saved.lines[0].text, /river moved[\s\S]*boat followed/);
  assert.deepEqual(saved.lines[0].delivery, delivery);
  for (const key of selectionFields) assert.equal(saved.lines[0][key], undefined, `merged source must clear ${key}`);
  assert.equal(saved.cues[0].at, 'l0');
  assert.deepEqual(await f.project.readFile(f.line.audio), f.bytes);
  assert.deepEqual(f.counts(), { generates: 0, providers: 0 });
});
