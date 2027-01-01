// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Actual service + durable SQLite journal + actual Cloud transport; only HTTPS/auth fake.
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { importLegacy } from '../src/core/speech/migration.mjs';
import { legacyBridgeFingerprint } from '../src/core/speech/recipe.mjs';
import { SpeechJournal } from '../src/core/speech/journal.mjs';
import { SpeechOperations } from '../src/core/speech/operations.mjs';
import { CloudTransport } from '../src/core/speech/cloud.mjs';
import { resolveSpeechRecipe } from '../src/core/speech/recipe.mjs';

const recipe = resolveSpeechRecipe({ projectId: 'synthetic-book', cloudProject: 'synthetic-cloud-project', sourceText: 'Synthetic exact text 🐋', voice: 'Kore', profile: { instructions: 'Quiet, precise.' } });
const intent = (id, mode = 'reuse-or-generate') => ({ intentId: id, projectId: recipe.projectId, chapterId: 'chapter-1', lineId: 'line-1', expectedRevision: 'revision-1', expectedRecipeKey: recipe.recipeKey, mode });
function audio(sample) {
  const buffer = Buffer.alloc(48);
  buffer.write('RIFF'); buffer.writeUInt32LE(40, 4); buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(24000, 24); buffer.writeUInt32LE(48000, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(4, 40); buffer.writeInt16LE(sample, 44);
  return buffer;
}
async function fixture(t, { status = 200, authFails = false, revalidate } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'whalesong-speech-operations-'));
  let now = 1_000_000;
  let journal = new SpeechJournal({ path: join(directory, 'journal.sqlite'), initialize: true, now: () => now });
  const calls = [];
  let authCalls = 0;
  const request = (url, options, callback) => {
    const call = { url: url.href, options };
    calls.push(call);
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = body => {
      call.body = body;
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = status;
        res.headers = { 'content-type': 'application/json' };
        res.complete = true;
        let destroyed = false;
        res.destroy = () => { destroyed = true; };
        callback(res);
        if (destroyed) return;
        res.emit('data', Buffer.from(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: audio(calls.length).toString('base64') } }] } }] })));
        res.emit('end');
      });
    };
    return req;
  };
  const transport = new CloudTransport({ cloudProject: recipe.cloudProject, request, getAuthorizationHeaders: async () => {
    authCalls++;
    if (authFails) throw new Error('secret injected failure');
    return { authorization: 'Bearer fake-offline-token' };
  } });
  const build = () => new SpeechOperations({ journal, transport, artifactDirectory: join(directory, 'recordings'), sleep: async ms => { now += ms; await new Promise(resolve => setImmediate(resolve)); }, ...(revalidate ? { revalidate } : {}) });
  t.after(async () => {
    journal.close();
    assert.equal(dirname(directory), tmpdir());
    assert.ok(basename(directory).startsWith('whalesong-speech-operations-'));
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, calls, service: build(), transport, get journal() { return journal; }, get authCalls() { return authCalls; }, advance: ms => { now += ms; }, reopen: () => {
    journal.close();
    journal = new SpeechJournal({ path: join(directory, 'journal.sqlite'), now: () => now });
    return build();
  } };
}

test('preview zero sends; repeated intent and exact recipe reuse preserve one immutable take', async t => {
  const f = await fixture(t);
  assert.equal(f.service.preview(recipe).reusable, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.authCalls, 0);
  const first = await f.service.generate(intent('click-1'), recipe);
  assert.equal(first.operation.state, 'completed');
  assert.equal(first.reused, false);
  const original = await readFile(first.operation.artifact.rawAsset);
  const repeated = await f.service.generate(intent('click-1'), recipe);
  const reused = await f.service.generate(intent('click-2'), recipe);
  assert.equal(repeated.operation.takeId, first.operation.takeId);
  assert.equal(reused.operation.takeId, first.operation.takeId);
  assert.equal(reused.reused, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.authCalls, 1);
  assert.equal(f.journal.status().transmissions, 1);
  assert.deepEqual(await readFile(first.operation.artifact.rawAsset), original);
  assert.equal(f.service.preview(recipe).reusable, true);
});
test('two explicit new-take intents produce distinct immutable bytes with identical upstream bodies', async t => {
  const f = await fixture(t);
  const first = await f.service.generate(intent('new-1', 'new-take'), recipe);
  f.advance(7500);
  const second = await f.service.generate(intent('new-2', 'new-take'), recipe);
  assert.equal(first.operation.state, 'completed');
  assert.equal(second.operation.state, 'completed');
  assert.notEqual(first.operation.operationId, second.operation.operationId);
  assert.notEqual(first.operation.takeId, second.operation.takeId);
  assert.notEqual(first.operation.artifact.rawSha256, second.operation.artifact.rawSha256);
  assert.equal(first.operation.recipeKey, second.operation.recipeKey);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].body, f.calls[1].body);
  assert.equal(f.journal.status().transmissions, 2);
});
test('simultaneous duplicate intent reaches the network at most once', async t => {
  const f = await fixture(t);
  await Promise.all([f.service.generate(intent('double-click', 'new-take'), recipe), f.service.generate(intent('double-click', 'new-take'), recipe)]);
  assert.equal(f.calls.length, 1);
  const repeated = await f.service.generate(intent('double-click', 'new-take'), recipe);
  assert.equal(repeated.operation.state, 'completed');
  assert.equal(f.calls.length, 1);
});
test('same intent with changed line, revision or mode conflicts before another POST', async t => {
  const f = await fixture(t);
  await f.service.generate(intent('bound-intent'), recipe);
  for (const change of [{ lineId: 'different' }, { expectedRevision: 'changed' }, { mode: 'new-take' }]) await assert.rejects(f.service.generate({ ...intent('bound-intent'), ...change }, recipe), /conflict/u);
  assert.equal(f.calls.length, 1);
});
test('a mutated body cannot retain a stale recipe key or reuse the wrong recording', async t => {
  const f = await fixture(t);
  const changed = { ...recipe, synthesisText: 'Changed after preview.' };
  await assert.rejects(f.service.generate(intent('forged-recipe'), changed), /stale/u);
  assert.equal(f.authCalls, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.journal.status().transmissions, 0);
});
test('credential, cancellation and revision preflight failures produce zero sends', async t => {
  const failed = await fixture(t, { authFails: true });
  assert.equal((await failed.service.generate(intent('auth-fail'), recipe)).operation.state, 'failed_before_send');
  assert.equal(failed.calls.length, 0);
  const cancelled = await fixture(t);
  const controller = new AbortController(); controller.abort();
  assert.equal((await cancelled.service.generate(intent('cancelled'), recipe, { signal: controller.signal })).operation.state, 'cancelled_before_send');
  assert.equal(cancelled.calls.length, 0);
  const stale = await fixture(t, { revalidate: async () => false });
  assert.equal((await stale.service.generate(intent('stale'), recipe)).operation.state, 'cancelled_before_send');
  assert.equal(stale.calls.length, 0);
});
test('possibly sent failure stays uncertain after restart and fences new uncached work', async t => {
  const f = await fixture(t, { status: 429 });
  const failed = await f.service.generate(intent('uncertain'), recipe);
  assert.equal(failed.operation.state, 'outcome_uncertain');
  assert.equal(f.calls.length, 1);
  const service = f.reopen();
  assert.equal((await service.generate(intent('uncertain'), recipe)).operation.state, 'outcome_uncertain');
  const blocked = await service.generate(intent('new-after-uncertainty', 'new-take'), recipe);
  assert.equal(blocked.blocked, 'outcome_uncertain');
  assert.equal(f.calls.length, 1);
  assert.equal(f.journal.status().transmissions, 1);
});
test('durable validated artifact reconciles completion after restart with zero replay', async t => {
  const f = await fixture(t);
  const complete = f.journal.complete.bind(f.journal);
  f.journal.complete = () => { throw new Error('injected completion crash'); };
  const result = await f.service.generate(intent('publication-crash'), recipe);
  assert.equal(result.operation.state, 'response_validated');
  f.journal.complete = complete;
  const service = f.reopen();
  const recovered = await service.generate(intent('publication-crash'), recipe);
  assert.equal(recovered.operation.state, 'completed');
  assert.equal(f.calls.length, 1);
  assert.equal(f.journal.status().transmissions, 1);
});
test('legacy uncertainty fence preserves exact completed reuse without another auth or POST', async t => {
  const f = await fixture(t);
  const original = await f.service.generate(intent('known-recording'), recipe);
  f.journal.importLegacyFence({ fenceId: 'legacy-pending-1', source: 'synthetic' });
  const reused = await f.service.generate(intent('known-recording-reuse'), recipe);
  assert.equal(reused.operation.takeId, original.operation.takeId);
  assert.equal(reused.reused, true);
  const blocked = await f.service.generate(intent('fresh-behind-fence', 'new-take'), recipe);
  assert.equal(blocked.blocked, 'outcome_uncertain');
  assert.equal(f.calls.length, 1);
});
function installLegacy(f) {
  const bridgePath = join(f.directory, 'bridge.db'), quotaPath = join(f.directory, 'quota.db');
  const bridge = new DatabaseSync(bridgePath), quota = new DatabaseSync(quotaPath);
  bridge.exec('CREATE TABLE requests(fingerprint TEXT PRIMARY KEY,status TEXT NOT NULL,audio BLOB)');
  quota.exec('CREATE TABLE tts_attempts(operation TEXT PRIMARY KEY,model TEXT,day TEXT,created REAL); CREATE TABLE tts_settled(operation TEXT PRIMARY KEY); CREATE TABLE tts_bootstrap(model TEXT PRIMARY KEY,day TEXT,used INTEGER);');
  const fingerprint = legacyBridgeFingerprint({ text: recipe.synthesisText, direction: recipe.effectiveStyle, voice: recipe.voice, model: recipe.model });
  bridge.prepare('INSERT INTO requests VALUES(?,?,?)').run(fingerprint, 'done', audio(77));
  bridge.close(); quota.close();
  importLegacy(f.journal, { bridgePath, quotaPath });
}
test('exact legacy reuse preview, concurrent intent and immutable publication require zero auth or POST', async t => {
  const f = await fixture(t); installLegacy(f);
  assert.equal(f.service.preview(recipe).reusable, true);
  const results = await Promise.all([f.service.generate(intent('legacy-double-click'), recipe), f.service.generate(intent('legacy-double-click'), recipe)]);
  assert.equal(results[0].operation.operationId, results[1].operation.operationId);
  assert.equal(results[0].operation.state, 'completed'); assert.equal(results[1].operation.state, 'completed');
  assert.deepEqual(await f.service.verify(results[0].operation), audio(77));
  assert.equal(f.authCalls, 0); assert.equal(f.calls.length, 0); assert.equal(f.journal.status().transmissions, 0);
});
test('crash after legacy artifact publication reconciles locally after restart without paid send', async t => {
  const f = await fixture(t); installLegacy(f);
  f.journal.completeLegacyReuse = () => { throw new Error('injected legacy completion crash'); };
  await assert.rejects(f.service.generate(intent('legacy-crash'), recipe), /injected legacy completion crash/u);
  assert.equal(f.journal.getByIntent('legacy-crash').state, 'prepared');
  const service = f.reopen();
  const recovered = await service.generate(intent('legacy-crash'), recipe);
  assert.equal(recovered.operation.state, 'completed'); assert.equal(recovered.reused, true);
  assert.deepEqual(await service.verify(recovered.operation), audio(77));
  assert.equal(f.authCalls, 0); assert.equal(f.calls.length, 0); assert.equal(f.journal.status().transmissions, 0);
});
test('changed immutable bytes refuse reuse and recovery, without regeneration', async t => {
  const f = await fixture(t);
  const first = await f.service.generate(intent('immutable'), recipe);
  await writeFile(first.operation.artifact.rawAsset, audio(99));
  await assert.rejects(f.service.generate(intent('immutable'), recipe), /hash mismatch/u);
  await assert.rejects(f.service.generate(intent('reuse-corrupt'), recipe), /hash mismatch/u);
  assert.equal(f.calls.length, 1);
});
