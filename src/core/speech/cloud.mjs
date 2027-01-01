// SPDX-License-Identifier: LGPL-3.0-or-later
// Server-only capability: inject credential acquisition here, never in an RPC.
// No synthesis SDK, redirect handler, retry policy, proxy or arbitrary URL option.
import { request as httpsRequest } from 'node:https';
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { MODEL, cloudBody, encodeCloudBody, validateCloudProject } from './recipe.mjs';

export const MAX_WAV_BYTES = 32_000_000;
export const MAX_RESPONSE_BYTES = 44_000_000;
export const DEFAULT_TIMEOUT_MS = 120_000;
const rejectWav = () => { throw new TypeError('Invalid Cloud WAV'); };

/** Validate without normalizing: successful return is the original Buffer. */
export function validateWav(audio) {
  if (!Buffer.isBuffer(audio) || audio.length < 44 || audio.length > MAX_WAV_BYTES
    || audio.toString('latin1', 0, 4) !== 'RIFF' || audio.toString('latin1', 8, 12) !== 'WAVE'
    || audio.readUInt32LE(4) + 8 !== audio.length) rejectWav();
  let offset = 12;
  let format = false;
  let data = false;
  while (offset < audio.length) {
    if (offset + 8 > audio.length) rejectWav();
    const id = audio.toString('latin1', offset, offset + 4);
    const length = audio.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > audio.length || end + (length % 2) > audio.length) rejectWav();
    if (id === 'fmt ') {
      if (format || data || (length !== 16 && length !== 18)) rejectWav();
      if (audio.readUInt16LE(start) !== 1 || audio.readUInt16LE(start + 2) !== 1
        || audio.readUInt32LE(start + 4) !== 24000 || audio.readUInt32LE(start + 8) !== 48000
        || audio.readUInt16LE(start + 12) !== 2 || audio.readUInt16LE(start + 14) !== 16
        || (length === 18 && audio.readUInt16LE(start + 16) !== 0)) rejectWav();
      format = true;
    } else if (id === 'data') {
      if (!format || data || !length || length % 2) rejectWav();
      data = true;
    }
    offset = end + (length % 2);
  }
  if (!format || !data || offset !== audio.length) rejectWav();
  return audio;
}
function duration(audio) {
  for (let offset = 12; offset < audio.length;) {
    const length = audio.readUInt32LE(offset + 4);
    if (audio.toString('latin1', offset, offset + 4) === 'data') return length / 48000;
    offset += 8 + length + (length % 2);
  }
}

const messages = Object.freeze({
  invalid_preflight: 'Cloud speech configuration is invalid; nothing sent',
  authentication_failed: 'Cloud speech authentication failed; nothing sent',
  cancelled_before_send: 'Cloud speech cancelled; nothing sent',
  invalid_prepared: 'Cloud speech preflight is missing or already consumed; nothing sent',
  transport_failed: 'Cloud speech transport failed; billing uncertain; no retry',
  upstream_status: 'Cloud speech returned an unsuccessful status; billing uncertain; no retry',
  invalid_response: 'Cloud speech response is invalid; billing uncertain; no retry',
  response_too_large: 'Cloud speech response exceeded bounds; billing uncertain; no retry',
  timeout: 'Cloud speech timed out; billing uncertain; no retry',
  cancelled_after_send: 'Cloud speech cancelled after dispatch; billing uncertain; no retry',
});
export class CloudSpeechError extends Error {
  constructor(code, { operationId, status } = {}) {
    super(messages[code]);
    this.name = 'CloudSpeechError';
    this.code = code;
    this.uncertain = !['invalid_preflight', 'authentication_failed', 'cancelled_before_send', 'invalid_prepared'].includes(code);
    this.phase = this.uncertain ? 'outcome_uncertain' : 'failed_before_send';
    if (operationId !== undefined) this.operationId = operationId;
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.status = status;
  }
}
function operation(value) {
  if (value !== undefined && (typeof value !== 'string' || /\s/u.test(value) || !/^[a-zA-Z0-9:_-]{1,128}$/.test(value))) throw new Error();
  return value;
}
function authorization(headers) {
  if (!headers || Object.getPrototypeOf(headers) !== Object.prototype) throw new Error();
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (typeof value !== 'string' || value.length > 16384 || /[\r\n\u0000\u2028\u2029]/u.test(value) || Object.hasOwn(result, lower)) throw new Error();
    if (lower === 'authorization') {
      if (!/^Bearer [A-Za-z0-9._~+\/-]+=*$/u.test(value)) throw new Error();
    } else if (lower === 'x-goog-user-project') validateCloudProject(value);
    else throw new Error();
    result[lower] = value;
  }
  if (!result.authorization) throw new Error();
  return result;
}
// JSON.parse alone silently accepts duplicate keys. Scan the already-valid JSON
// to reject ambiguous envelopes, with a small depth bound for hostile metadata.
function assertUnambiguousJson(json) {
  let at = 0;
  const space = () => { while (/[\x20\t\r\n]/u.test(json[at] ?? 'x')) at++; };
  function string(key = false) {
    const start = at++;
    while (at < json.length) {
      if (json[at] === '\\') { at += 2; continue; }
      if (json[at++] === '"') return key ? JSON.parse(json.slice(start, at)) : undefined;
    }
    throw new Error();
  }
  function value(depth) {
    if (depth > 64) throw new Error();
    space();
    if (json[at] === '"') { string(); return; }
    if (json[at] === '{') {
      at++; space();
      const keys = new Set();
      if (json[at] === '}') { at++; return; }
      for (;;) {
        const key = string(true);
        if (keys.has(key)) throw new Error();
        keys.add(key); space(); at++; value(depth + 1); space();
        if (json[at++] === '}') return;
        space();
      }
    }
    if (json[at] === '[') {
      at++; space();
      if (json[at] === ']') { at++; return; }
      for (;;) {
        value(depth + 1); space();
        if (json[at++] === ']') return;
      }
    }
    while (at < json.length && !/[\x20\t\r\n,}\]]/u.test(json[at])) at++;
  }
  value(0);
}
function parseResponse(bytes) {
  const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const result = JSON.parse(json);
  assertUnambiguousJson(json);
  const candidates = result?.candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) throw new Error();
  const candidate = candidates[0];
  if (!candidate || (candidate.finishReason !== undefined && candidate.finishReason !== 'STOP')) throw new Error();
  const content = candidate.content;
  if (!content || (content.role !== undefined && content.role !== 'model')) throw new Error();
  const parts = content.parts;
  if (!Array.isArray(parts) || parts.length !== 1) throw new Error();
  const part = parts[0];
  if (!part || Object.keys(part).length !== 1 || !part.inlineData) throw new Error();
  const inline = part.inlineData;
  if (Object.keys(inline).sort().join(',') !== 'data,mimeType' || inline.mimeType !== 'audio/wav' || typeof inline.data !== 'string') throw new Error();
  const base64 = inline.data;
  if (!base64.length || base64.length > Math.ceil(MAX_WAV_BYTES / 3) * 4
    || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) throw new Error();
  const audio = Buffer.from(base64, 'base64');
  if (audio.toString('base64') !== base64) throw new Error();
  return validateWav(audio);
}

export class CloudTransport {
  #project;
  #url;
  #authorization;
  #request;
  #timeout;
  #prepared = new WeakMap();
  /** request is a trusted server/test injection, never client request options. */
  constructor({ cloudProject, getAuthorizationHeaders, request = httpsRequest, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    try {
      this.#project = validateCloudProject(cloudProject);
      if (typeof getAuthorizationHeaders !== 'function' || typeof request !== 'function'
        || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DEFAULT_TIMEOUT_MS) throw new Error();
      this.#url = new URL(`https://aiplatform.googleapis.com/v1/projects/${this.#project}/locations/global/publishers/google/models/${MODEL}:generateContent`);
      this.#authorization = getAuthorizationHeaders;
      this.#request = request;
      this.#timeout = timeoutMs;
    } catch { throw new CloudSpeechError('invalid_preflight'); }
  }
  /** Non-generating. Call before committing send_started in the journal. */
  async preflight(recipe, { operationId, signal } = {}) {
    let body;
    try {
      operation(operationId);
      if (recipe.cloudProject !== this.#project) throw new Error();
      body = encodeCloudBody(cloudBody(recipe));
    } catch { throw new CloudSpeechError('invalid_preflight'); }
    if (signal?.aborted) throw new CloudSpeechError('cancelled_before_send', { operationId });
    let headers;
    try {
      headers = authorization(await this.#authorization({ url: this.#url.href, method: 'POST' }));
    } catch { throw new CloudSpeechError('authentication_failed', { operationId }); }
    if (signal?.aborted) throw new CloudSpeechError('cancelled_before_send', { operationId });
    // Body and credentials are intentionally inaccessible on the opaque token.
    const token = Object.freeze({ operationId });
    this.#prepared.set(token, { body, headers, operationId, signal });
    return token;
  }
  /** Caller MUST durably record send_started first. Token allows at most one POST. */
  async send(token, { signal } = {}) {
    const prepared = token && this.#prepared.get(token);
    if (!prepared) throw new CloudSpeechError('invalid_prepared');
    this.#prepared.delete(token);
    const { body, headers, operationId } = prepared;
    const signals = [...new Set([prepared.signal, signal].filter(Boolean))];
    if (signals.some(item => item.aborted)) throw new CloudSpeechError('cancelled_before_send', { operationId });
    return new Promise((resolve, reject) => {
      let request;
      let response;
      let settled = false;
      const timer = setTimeout(() => fail('timeout'), this.#timeout);
      const cancel = () => fail('cancelled_after_send');
      const cleanup = () => {
        clearTimeout(timer);
        for (const item of signals) item.removeEventListener('abort', cancel);
      };
      const fail = (code, status) => {
        if (settled) return;
        settled = true;
        cleanup();
        // Destroy without raw error/cause text; error events have safe handlers.
        request?.destroy();
        response?.destroy();
        reject(new CloudSpeechError(code, { operationId, status }));
      };
      for (const item of signals) item.addEventListener('abort', cancel, { once: true });
      try {
        // Native https.request never follows redirects or retries requests.
        // The fixed URL and options are constructed here, not merged with input.
        request = this.#request(new URL(this.#url.href), {
          method: 'POST', agent: false,
          headers: { ...headers, 'content-type': 'application/json', accept: 'application/json', 'content-length': Buffer.byteLength(body) },
        }, incoming => {
          response = incoming;
          response.on('error', () => fail('transport_failed'));
          response.on('aborted', () => fail('transport_failed'));
          if (settled) { response.destroy(); return; }
          if (response.statusCode !== 200) { fail('upstream_status', response.statusCode); return; }
          const mime = response.headers['content-type'];
          const encoding = response.headers['content-encoding'];
          if (typeof mime !== 'string' || /[\r\n\u2028\u2029]/u.test(mime) || !/^application\/json(?:;[ \t]*charset=utf-8)?$/iu.test(mime)
            || (encoding !== undefined && encoding !== 'identity')) { fail('invalid_response'); return; }
          const declared = response.headers['content-length'];
          if (declared !== undefined && (typeof declared !== 'string' || /\s/u.test(declared) || !/^[1-9][0-9]*$/u.test(declared))) { fail('invalid_response'); return; }
          const expected = declared === undefined ? undefined : Number(declared);
          if (expected > MAX_RESPONSE_BYTES) { fail('response_too_large'); return; }
          let size = 0;
          // Aggregate into bounded storage, not an unbounded list of tiny chunks.
          let storage = Buffer.allocUnsafe(expected ?? 65536);
          response.on('data', chunk => {
            if (settled) return;
            if (!Buffer.isBuffer(chunk)) { fail('invalid_response'); return; }
            const nextSize = size + chunk.length;
            if (nextSize > MAX_RESPONSE_BYTES) { fail('response_too_large'); return; }
            if (nextSize > storage.length) {
              const larger = Buffer.allocUnsafe(Math.min(MAX_RESPONSE_BYTES, Math.max(nextSize, storage.length * 2)));
              storage.copy(larger, 0, 0, size);
              storage = larger;
            }
            chunk.copy(storage, size);
            size = nextSize;
          });
          response.on('end', () => {
            if (settled) return;
            if (response.complete === false || (expected !== undefined && size !== expected)) { fail('invalid_response'); return; }
            try {
              const audio = parseResponse(storage.subarray(0, size));
              const result = { audio, rawSha256: createHash('sha256').update(audio).digest('hex'), durationSeconds: duration(audio) };
              settled = true;
              cleanup();
              resolve(result);
            } catch { fail('invalid_response'); }
          });
          response.on('close', () => { if (!response.complete && !settled) fail('transport_failed'); });
        });
        request.on('error', () => fail('transport_failed'));
        request.on('close', () => { if (!response && !settled) fail('transport_failed'); });
        if (settled) { request.destroy(); return; }
        request.end(body);
      } catch { fail('transport_failed'); }
    });
  }
}
