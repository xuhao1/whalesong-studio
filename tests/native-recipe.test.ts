// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import {
  resolveSpeechRecipe, compileDelivery, canonical, cloudBody, encodeCloudBody, recipeIdentity,
  legacyBridgeFingerprint, validateDeliverySpec, validateLineDelivery,
  validateCloudProject, STOCK_VOICES, MODEL, MAX_BODY_BYTES,
} from '../src/core/speech/recipe.mjs';

const base = { projectId: 'synthetic-book', cloudProject: 'synthetic-cloud-project', voice: 'Kore', sourceText: '  Café — “hello” 🐋\nDo not rewrite.\t' };
const recipe = changes => resolveSpeechRecipe({ ...base, ...changes });

test('old profile instructions preserve exact legacy direction; transcript is never wrapped', () => {
  const instructions = ' Quiet; precise.\n  No shouting. ';
  const result = recipe({ profile: { instructions, biography: 'Unrelated' } });
  assert.equal(result.effectiveStyle, instructions);
  assert.equal(result.sourceText, base.sourceText);
  assert.equal(result.synthesisText, base.sourceText);
  assert.deepEqual(cloudBody(result), {
    contents: [{ role: 'user', parts: [{ text: base.sourceText, speechMetadata: { style: instructions } }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'Kore' } } },
  });
  assert.equal(result.provenance[0].source, 'character');
});
test('style-only compiler accepts optional omitted defaults without requiring speech text or voice', () => {
  assert.deepEqual(compileDelivery(), { effectiveStyle: '', provenance: [], warnings: [] });
  assert.equal(compileDelivery({ projectDefaults: { instructions: undefined, delivery: undefined }, narrator: { instructions: 'Exact narrator.' }, lineDelivery: undefined }).effectiveStyle, 'Exact narrator.');
  assert.equal(compileDelivery({ profile: { instructions: '' } }).effectiveStyle, '');
  assert.throws(() => compileDelivery({ profile: { instructions: null } }));
});
test('narrator fallback uses the same resolver; an effective character profile does not merge narrator', () => {
  assert.equal(recipe({ narrator: { instructions: 'Narrator voice.' } }).effectiveStyle, 'Narrator voice.');
  assert.equal(recipe({ profile: {}, narrator: { instructions: 'Not character direction.' } }).effectiveStyle, '');
});
test('typed helpers resolve project then character then line without contradictory phrases', () => {
  const result = recipe({
    projectDefaults: { instructions: 'Exact project prose.', delivery: { pace: 'natural', emotion: 'calm', intensity: 'moderate', accent: 'Northern' } },
    profile: { instructions: 'Exact character prose.', delivery: { pace: 'slower', emotion: 'sad', pronunciation: 'Name rhymes with day.' } },
    lineDelivery: { mode: 'append', value: { pace: 'faster', text: 'Exact line prose.', intensity: 'restrained' } },
  });
  assert.match(result.effectiveStyle, /Project: Exact project prose\./u);
  assert.match(result.effectiveStyle, /Character: Exact character prose\./u);
  assert.match(result.effectiveStyle, /Line: Exact line prose\./u);
  assert.match(result.effectiveStyle, /Slightly faster delivery\./u);
  assert.doesNotMatch(result.effectiveStyle, /slower|Natural delivery|moderate|calm/u);
  assert.match(result.effectiveStyle, /Emotional tone: sad\./u);
  assert.deepEqual(result.provenance.find(item => item.field === 'pace'), { field: 'pace', source: 'line', value: 'faster' });
});
test('inherit, append, replace and intentionally empty replace are distinct', () => {
  const profile = { instructions: 'Inherited text.', delivery: { pace: 'slower', accent: 'Old accent' } };
  assert.equal(recipe({ profile }).effectiveStyle, recipe({ profile, lineDelivery: { mode: 'inherit' } }).effectiveStyle);
  assert.match(recipe({ profile, lineDelivery: { mode: 'append', value: { text: 'Addition.' } } }).effectiveStyle, /Inherited text/u);
  const replaced = recipe({ profile, lineDelivery: { mode: 'replace', value: { text: 'Only this.' } } });
  assert.equal(replaced.effectiveStyle, 'Only this.');
  assert.equal(replaced.voice, base.voice);
  assert.equal(recipe({ profile, lineDelivery: { mode: 'replace' } }).effectiveStyle, '');
  assert.equal(recipe({ profile, lineDelivery: { mode: 'replace', value: {} } }).effectiveStyle, '');
  assert.doesNotMatch(recipe({ profile, lineDelivery: { mode: 'append', value: { accent: '' } } }).effectiveStyle, /Old accent/u);
});
test('normalized duplicates may be omitted but retained prose is not normalized or trimmed', () => {
  const original = '  Café\n and  clear. ';
  const result = recipe({ projectDefaults: { instructions: original }, profile: { instructions: 'Cafe\u0301 and clear.' } });
  assert.equal(result.effectiveStyle, original);
  assert.equal(result.provenance.length, 1);
});
test('free prose conflicts only warn, with no interpretation or rewriting', () => {
  const result = recipe({ profile: { instructions: 'Speak slow and fast, as authored.' } });
  assert.equal(result.effectiveStyle, 'Speak slow and fast, as authored.');
  assert.deepEqual(result.warnings, ['potential_conflicting_pace_prose']);
});
test('identical emitted requests have stable keys; local/display/take/compiler state is excluded', () => {
  const original = recipe({ profile: { instructions: 'Calm.' } });
  assert.equal(original.recipeKey, recipe({ profile: { instructions: 'Calm.', name: 'Renamed', pitchSemitones: 0, biography: 'New' }, takeId: 'two', pitchSemitones: -2 }).recipeKey);
  assert.equal(original.recipeKey, recipeIdentity({ ...original, compilerVersion: 999, selectedTake: 'other' }));
  for (const delta of [{ synthesisText: 'Different.' }, { effectiveStyle: 'Urgent.' }, { voice: 'Puck' }, { projectId: 'other-book' }, { cloudProject: 'another-cloud-project' }]) {
    assert.notEqual(original.recipeKey, recipeIdentity({ ...original, ...delta }));
  }
  // Golden recipe identity v1, independently defined by the handoff canonical contract.
  assert.equal(recipeIdentity({ projectId: 'synthetic-book', cloudProject: 'synthetic-cloud-project', voice: 'Kore', synthesisText: 'You should not have come here.', effectiveStyle: 'Quiet, restrained warning.' }),
    'b7c6d2313e16d8b39e7ffb7b624e15c5fb939b3f1a25f2998528061a22463fc2');
});
test('canonical encoder is order independent, delimiter safe and rejects lossy values', () => {
  assert.equal(canonical({ b: 2, a: 1 }), '{"a":1,"b":2}');
  assert.notEqual(canonical(['a|b', 'c']), canonical(['a', 'b|c']));
  for (const bad of [undefined, NaN, Infinity, new Date(), { bad: undefined }, Array(1), '\ud800', '\udc00']) assert.throws(() => canonical(bad));
});
test('legacy fingerprints match independent Python golden vectors including controls and Unicode', () => {
  for (const [text, direction, voice, expected] of [
    ['Synthetic plain text.', 'Calm and clear.', 'Kore', 'fc39c057ed7075ad9f3b5f48cca08e9d08e4f97e68bf5a42a5e866f8d2c43224'],
    ['Café — “hello” 🐋\nLine two.', '温和，ゆっくり.', 'Puck', '5552cc32172c86843ea2cbddb1ae1577de65f1279552b57afa7bd03a68407a44'],
    ['Quote: " slash: / backslash: \\ tab:\t end.', 'A|B; \u2028 separator \u2029.', 'Charon', '11de16915972b3ceab92d6b10d1738c1ef3d6b0c150f78913132e9d513d77af4'],
  ]) assert.equal(legacyBridgeFingerprint({ text, direction, voice, model: MODEL }), expected);
  const body = { text: 'Synthetic.', direction: 'Calm.', voice: 'Kore', model: MODEL };
  assert.notEqual(legacyBridgeFingerprint(body), legacyBridgeFingerprint({ ...body, direction: 'Urgent.' }));
  assert.throws(() => legacyBridgeFingerprint({ ...body, take: 1 }));
  assert.throws(() => legacyBridgeFingerprint({ ...body, text: '\ud800' }));
});
test('strict model, location, voice, project, Unicode and source binding validation', () => {
  for (const delta of [
    { model: 'other-model' }, { location: 'us-central1' }, { provider: 'developer-api' },
    { voice: 'kore' }, { voice: 'Kore/../../' }, { cloudProject: 'https://evil.test' }, { cloudProject: 'valid-project\n' }, { cloudProject: 'valid-project\u2028' },
    { projectId: '' }, { projectId: 'book\nsecret' }, { sourceText: ' \n\t' }, { sourceText: '\ud800' },
    { synthesisText: 'Unauthorized annotation.' }, { profile: { instructions: '\udc00' } },
  ]) assert.throws(() => recipe(delta), TypeError);
  for (const voice of STOCK_VOICES) assert.equal(recipe({ voice }).voice, voice);
  assert.equal(validateCloudProject('123456'), '123456');
});
test('delivery validators reject unknown/conflicting types without logging content', () => {
  for (const spec of [{ pace: 'inherit' }, { pace: 1 }, { intensity: 'loud' }, { text: null }, { temperature: 1 }, { emotion: '\ud800' }, []]) assert.throws(() => validateDeliverySpec(spec));
  for (const line of [{}, { mode: 'other' }, { mode: 'inherit', value: { text: 'Discard me' } }, { mode: 'replace', unknown: true }]) assert.throws(() => validateLineDelivery(line));
  assert.deepEqual(validateLineDelivery({ mode: 'append', value: { text: '' } }), { mode: 'append', value: { text: '' } });
});
test('Cloud body limit counts exact UTF-8 encoded body including escaping, without truncation', () => {
  const overhead = Buffer.byteLength(encodeCloudBody(cloudBody(recipe({ sourceText: 'x' }))));
  const text = 'x'.repeat(MAX_BODY_BYTES - overhead + 1);
  const atLimit = recipe({ sourceText: text });
  assert.equal(Buffer.byteLength(encodeCloudBody(cloudBody(atLimit))), MAX_BODY_BYTES);
  assert.equal(atLimit.synthesisText, text);
  assert.throws(() => recipe({ sourceText: text + 'x' }));
  assert.throws(() => recipe({ sourceText: '🐋'.repeat(1900) }));
  assert.throws(() => recipe({ sourceText: '\u0000'.repeat(1500) }));
  assert.throws(() => recipe({ profile: { instructions: 'x'.repeat(7501) } }));
});
