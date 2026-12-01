// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { CloudTransport, CloudSpeechError, validateWav, MAX_RESPONSE_BYTES, MAX_WAV_BYTES } from '../src/core/speech/cloud.mjs';
import { resolveSpeechRecipe, cloudBody, encodeCloudBody } from '../src/core/speech/recipe.mjs';

const recipe = resolveSpeechRecipe({ projectId: 'synthetic-book', cloudProject: 'synthetic-cloud-project', voice: 'Kore', sourceText: 'PRIVATE TRANSCRIPT 🐋', profile: { instructions: 'PRIVATE STYLE' } });
const credentials = 'Bearer PRIVATE_TOKEN';
function wav(frames = 4) {
  const audio = Buffer.alloc(44 + frames * 2);
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(24000, 24); audio.writeUInt32LE(48000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
  audio.write('data', 36); audio.writeUInt32LE(frames * 2, 40);
  return audio;
}
function envelope(audio = wav()) {
  return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } }] } }] };
}
function fakeNetwork(config = {}) {
  const calls = [];
  const request = (url, options, callback) => {
    const call = { url: url.href, options, body: undefined };
    calls.push(call);
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    req.end = body => {
      call.body = body;
      queueMicrotask(() => {
        if (config.socketError) { req.emit('error', new Error('PRIVATE TRANSCRIPT PRIVATE STYLE PRIVATE_TOKEN')); return; }
        if (config.hang) return;
        const res = new EventEmitter();
        res.statusCode = config.status ?? 200;
        res.headers = config.headers ?? { 'content-type': 'application/json' };
        res.complete = false;
        res.destroyed = false;
        res.destroy = () => { res.destroyed = true; };
        call.response = res;
        callback(res);
        if (res.destroyed) return;
        if (config.afterHeaders) { config.afterHeaders(res, req); return; }
        const bytes = config.bytes ?? Buffer.from(JSON.stringify(config.result ?? envelope()));
        for (const chunk of config.chunks ?? [bytes]) {
          if (res.destroyed) return;
          res.emit('data', chunk);
        }
        if (!res.destroyed) { res.complete = true; res.emit('end'); res.emit('close'); }
      });
    };
    return req;
  };
  return { request, calls };
}
function setup(config = {}, auth = async () => ({ Authorization: credentials }), options = {}) {
  const network = fakeNetwork(config);
  return { ...network, transport: new CloudTransport({ cloudProject: recipe.cloudProject, getAuthorizationHeaders: auth, request: network.request, ...options }) };
}
async function failure(config, code = 'invalid_response', options) {
  const { transport, calls } = setup(config, undefined, options);
  const token = await transport.preflight(recipe, { operationId: 'operation-1' });
  await assert.rejects(transport.send(token), error => {
    assert.ok(error instanceof CloudSpeechError);
    assert.equal(error.code, code);
    assert.equal(error.operationId, 'operation-1');
    assert.equal(error.uncertain, true);
    assert.equal(error.phase, 'outcome_uncertain');
    assert.doesNotMatch(JSON.stringify(error) + error.stack, /PRIVATE TRANSCRIPT|PRIVATE STYLE|PRIVATE_TOKEN|raw provider/u);
    return true;
  });
  assert.equal(calls.length, 1);
  await assert.rejects(transport.send(token), { code: 'invalid_prepared', uncertain: false });
  assert.equal(calls.length, 1);
}

test('preflight obtains server auth but never sends; send makes one exact fixed HTTPS POST', async () => {
  let authCalls = 0;
  const { transport, calls } = setup({}, async context => {
    authCalls++;
    assert.equal(context.method, 'POST');
    assert.equal(context.url, 'https://aiplatform.googleapis.com/v1/projects/synthetic-cloud-project/locations/global/publishers/google/models/gemini-3.8-flash-tts:generateContent');
    return { Authorization: credentials };
  });
  const token = await transport.preflight(recipe, { operationId: 'op-1' });
  assert.equal(calls.length, 0);
  assert.equal(authCalls, 1);
  assert.deepEqual(Object.keys(token), ['operationId']);
  assert.doesNotMatch(JSON.stringify(token), /PRIVATE/u);
  // Mutating a recipe after preflight cannot change the frozen wire snapshot.
  const original = recipe.synthesisText;
  recipe.synthesisText = 'mutated draft';
  const result = await transport.send(token);
  recipe.synthesisText = original;
  assert.equal(authCalls, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.agent, false);
  assert.equal(calls[0].options.headers.authorization, credentials);
  assert.equal(calls[0].options.headers['content-length'], Buffer.byteLength(calls[0].body));
  assert.equal(calls[0].body, encodeCloudBody(cloudBody(recipe)));
  assert.deepEqual(result.audio, wav());
  assert.equal(result.rawSha256, createHash('sha256').update(wav()).digest('hex'));
  assert.equal(result.durationSeconds, 4 / 24000);
  await assert.rejects(transport.send(token), { code: 'invalid_prepared' });
  assert.equal(calls.length, 1);
});
test('tokens cannot be forged, reused concurrently, or sent through another instance', async () => {
  const one = setup();
  const two = setup();
  const token = await one.transport.preflight(recipe);
  await assert.rejects(two.transport.send(token), { code: 'invalid_prepared' });
  await assert.rejects(one.transport.send({}), { code: 'invalid_prepared' });
  const results = await Promise.allSettled([one.transport.send(token), one.transport.send(token)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(one.calls.length, 1);
  assert.equal(two.calls.length, 0);
});
test('preflight auth failures are sanitized proven-unsent errors', async () => {
  for (const auth of [
    async () => { throw new Error('PRIVATE_TOKEN PRIVATE TRANSCRIPT PRIVATE STYLE'); },
    async () => ({ Authorization: credentials + '\r\nX-Evil: true' }),
    async () => ({ authorization: credentials, Authorization: credentials }),
    async () => ({ Authorization: credentials, host: 'evil.test' }),
    async () => ({}),
  ]) {
    const { transport, calls } = setup({}, auth);
    await assert.rejects(transport.preflight(recipe, { operationId: 'auth-op' }), error => {
      assert.equal(error.code, 'authentication_failed');
      assert.equal(error.uncertain, false);
      assert.doesNotMatch(error.stack + JSON.stringify(error), /PRIVATE/u);
      return true;
    });
    assert.equal(calls.length, 0);
  }
});
test('preflight validates scope, body and operation ID before auth or POST', async () => {
  let authCalls = 0;
  const { transport, calls } = setup({}, async () => { authCalls++; return { authorization: credentials }; });
  for (const invalid of [{ ...recipe, cloudProject: 'other-project' }, { ...recipe, voice: '../../evil' }, { ...recipe, synthesisText: 'x'.repeat(7501) }]) {
    await assert.rejects(transport.preflight(invalid), { code: 'invalid_preflight', uncertain: false });
  }
  for (const operationId of ['unsafe\nPRIVATE_TOKEN', 'operation\n', 'operation\u2028']) await assert.rejects(transport.preflight(recipe, { operationId }), { code: 'invalid_preflight' });
  assert.equal(authCalls, 0);
  assert.equal(calls.length, 0);
  assert.throws(() => new CloudTransport({ cloudProject: 'https://evil.test', getAuthorizationHeaders() {} }), { code: 'invalid_preflight' });
});
test('abort before preflight, after auth and before send never calls HTTPS', async () => {
  const controller = new AbortController();
  controller.abort();
  const first = setup();
  await assert.rejects(first.transport.preflight(recipe, { signal: controller.signal }), { code: 'cancelled_before_send', uncertain: false });
  const second = setup();
  const token = await second.transport.preflight(recipe);
  await assert.rejects(second.transport.send(token, { signal: controller.signal }), { code: 'cancelled_before_send', uncertain: false });
  const during = new AbortController();
  const third = setup({}, async () => { during.abort(); return { Authorization: credentials }; });
  await assert.rejects(third.transport.preflight(recipe, { signal: during.signal }), { code: 'cancelled_before_send' });
  assert.equal(first.calls.length + second.calls.length + third.calls.length, 0);
});
for (const status of [301, 302, 307, 308, 401, 429, 500, 503]) {
  test(`HTTP ${status} never redirects, refreshes auth or retries`, async () => {
    await failure({ status, headers: { location: 'https://evil.test', 'content-type': 'application/json' }, bytes: Buffer.from('raw provider PRIVATE_TOKEN') }, 'upstream_status');
  });
}
test('socket failure and synchronous request errors remain uncertain without replay', async () => {
  await failure({ socketError: true }, 'transport_failed');
  let calls = 0;
  const transport = new CloudTransport({ cloudProject: recipe.cloudProject, getAuthorizationHeaders: async () => ({ authorization: credentials }), request: () => { calls++; throw new Error('PRIVATE_TOKEN'); } });
  const token = await transport.preflight(recipe);
  await assert.rejects(transport.send(token), { code: 'transport_failed', uncertain: true });
  await assert.rejects(transport.send(token), { code: 'invalid_prepared' });
  assert.equal(calls, 1);
});
test('response abort, error and premature close are not successful recordings', async () => {
  for (const event of ['aborted', 'error', 'close']) await failure({ afterHeaders: res => res.emit(event, new Error('PRIVATE_TOKEN')) }, 'transport_failed');
});
test('total deadline includes a hung response; timeout never retries', async () => {
  await failure({ hang: true }, 'timeout', { timeoutMs: 5 });
});
test('cancellation after dispatch is explicitly uncertain and token is spent', async () => {
  const controller = new AbortController();
  const { transport, calls } = setup({ afterHeaders: () => controller.abort() });
  const token = await transport.preflight(recipe, { signal: controller.signal, operationId: 'cancel-op' });
  await assert.rejects(transport.send(token), { code: 'cancelled_after_send', uncertain: true });
  await assert.rejects(transport.send(token), { code: 'invalid_prepared' });
  assert.equal(calls.length, 1);
});
test('HTTP JSON MIME, encoding and declared response bounds are strict', async () => {
  for (const headers of [
    {}, { 'content-type': 'multipart/mixed' }, { 'content-type': 'audio/wav' },
    { 'content-type': 'application/json\n' }, { 'content-type': 'application/json\u2028' },
    { 'content-type': 'application/json', 'content-length': '1\n' },
    { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    { 'content-type': 'application/json', 'content-length': '1' },
    { 'content-type': 'application/json', 'content-length': '-1' },
    { 'content-type': 'application/json', 'content-length': '0x100' },
  ]) await failure({ headers });
  await failure({ headers: { 'content-type': 'application/json', 'content-length': String(MAX_RESPONSE_BYTES + 1) } }, 'response_too_large');
  await failure({ chunks: [Buffer.alloc(22_000_001), Buffer.alloc(22_000_000)] }, 'response_too_large');
});
test('streamed JSON may split UTF-8 arbitrarily and requires a complete valid document', async () => {
  const result = envelope(); result.modelVersion = '🐋';
  const bytes = Buffer.from(JSON.stringify(result));
  const { transport } = setup({ chunks: [...bytes].map(byte => Buffer.from([byte])), headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': String(bytes.length) } });
  assert.deepEqual((await transport.send(await transport.preflight(recipe))).audio, wav());
  for (const bytes of [Buffer.from('{'), Buffer.from('null'), Buffer.from('[]'), Buffer.from('{}\n{}'), Buffer.from([0xff]), Buffer.from('\ufeff' + JSON.stringify(envelope()))]) await failure({ bytes });
});
test('duplicate JSON keys and excessive nested metadata are rejected', async () => {
  const normal = JSON.stringify(envelope());
  await failure({ bytes: Buffer.from(normal.replace('"candidates":', '"candidates":[],"candidates":')) });
  await failure({ bytes: Buffer.from(normal.replace('"data":', '"data":"bad","da\\u0074a":')) });
  const result = envelope();
  let metadata = {};
  result.metadata = metadata;
  for (let i = 0; i < 70; i++) metadata = metadata.child = {};
  await failure({ result });
});
test('exactly one successful candidate and audio part required, never raw PCM or multipart', async () => {
  for (const mutate of [
    x => { x.candidates = []; }, x => { x.candidates.push(x.candidates[0]); },
    x => { x.candidates[0].finishReason = 'MAX_TOKENS'; },
    x => { x.candidates[0].content.role = 'user'; },
    x => { x.candidates[0].content.parts.push(x.candidates[0].content.parts[0]); },
    x => { x.candidates[0].content.parts = [{ text: 'PRIVATE TRANSCRIPT' }]; },
    x => { x.candidates[0].content.parts[0].text = 'Unexpected text'; },
    x => { x.candidates[0].content.parts[0].inlineData.mimeType = 'audio/L16;rate=24000'; },
    x => { x.candidates[0].content.parts[0].inlineData.extra = true; },
  ]) { const result = envelope(); mutate(result); await failure({ result }); }
});
test('base64 must be canonical, bounded and decode to strict WAV', async () => {
  const valid = wav().toString('base64');
  for (const data of ['', valid + '\n', valid.slice(0, -1), '-' + valid.slice(1), valid + '====', '!!!!', 'AAAA', valid.slice(0, -3) + 'B==']) {
    const result = envelope(); result.candidates[0].content.parts[0].inlineData.data = data;
    await failure({ result });
  }
  // A realistically large valid base64 response must not overflow a regex stack.
  const audio = wav(500_000);
  const { transport } = setup({ result: envelope(audio) });
  assert.deepEqual((await transport.send(await transport.preflight(recipe))).audio, audio);
});
test('WAV validator preserves bytes and rejects format, RIFF/frame and chunk corruption', () => {
  const valid = wav();
  assert.equal(validateWav(valid), valid);
  const atLimit = wav((MAX_WAV_BYTES - 44) / 2);
  assert.equal(validateWav(atLimit), atLimit);
  const highBitRiff = Buffer.from(valid); highBitRiff[0] |= 0x80;
  const highBitWave = Buffer.from(valid); highBitWave[8] |= 0x80;
  const bads = [highBitRiff, highBitWave, Buffer.alloc(0), Buffer.alloc(MAX_WAV_BYTES + 1), wav(0), valid.subarray(0, valid.length - 1), Buffer.concat([valid, Buffer.from([0])])];
  for (const [offset, value, width] of [[4, 1, 4], [16, 15, 4], [20, 3, 2], [22, 2, 2], [24, 48000, 4], [28, 1, 4], [32, 4, 2], [34, 8, 2], [40, 3, 4], [40, 100, 4]]) {
    const bad = Buffer.from(valid); bad[width === 4 ? 'writeUInt32LE' : 'writeUInt16LE'](value, offset); bads.push(bad);
  }
  for (const bad of bads) assert.throws(() => validateWav(bad), /Invalid Cloud WAV/u);
  const duplicate = Buffer.concat([valid, valid.subarray(36)]);
  duplicate.writeUInt32LE(duplicate.length - 8, 4);
  assert.throws(() => validateWav(duplicate));
});
test('malformed WAV returned by Cloud is uncertain, never normalized or retried', async () => {
  const invalid = wav(); invalid.writeUInt32LE(44100, 24);
  await failure({ result: envelope(invalid) });
});
