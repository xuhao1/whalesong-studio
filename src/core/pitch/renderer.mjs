// SPDX-License-Identifier: LGPL-3.0-or-later
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RENDERER_VERSION = 'numpy-wsola-pcm24-v1';
const MAX_FRAMES = 24000 * 600;
const MAX_BYTES = MAX_FRAMES * 2 + 1048576;
const DEADLINE_MS = 180000;
const MAX_WAITERS = 16;
const now = () => performance.now();
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const pythonRoot = [resolve(moduleDirectory, '../../python'), resolve(moduleDirectory, '../../../python')].find(root => existsSync(join(root, 'pitch.py'))) ?? resolve(moduleDirectory, '../../python');
export function runtimePrograms(config = {}) {
  return { python: config.python ?? process.env.WHALESONG_PITCH_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'), ffmpeg: config.ffmpeg ?? process.env.WHALESONG_FFMPEG ?? 'ffmpeg' };
}
let active = 0;
const waiters = [];

export function normalizePitch(value) {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -4 || value > 2 || !Number.isInteger(value * 2)) {
    throw new TypeError('Pitch must be -4 to +2 semitones in half steps');
  }
  return value === 0 ? 0 : value;
}
function bytesOnly(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new TypeError('WAV bytes must be a Buffer or Uint8Array');
  // Shared backing stores cannot provide an immutable snapshot across threads.
  if (bytes.buffer instanceof SharedArrayBuffer) throw new TypeError('Shared WAV memory is unsupported');
}
function inspect(bytes) {
  bytesOnly(bytes);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => { throw new Error('Invalid or incomplete PCM WAV'); };
  if (b.length < 12 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE' || b.readUInt32LE(4) + 8 !== b.length) invalid();
  let fmt, dataSize;
  for (let p = 12; p < b.length;) {
    if (p + 8 > b.length) invalid();
    const tag = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    const start = p + 8, end = start + size;
    if (end > b.length || end + (size & 1) > b.length) invalid();
    if (tag === 'fmt ') {
      if (fmt || size < 16 || size === 17 || (size >= 18 && b.readUInt16LE(start + 16) > size - 18)) invalid();
      fmt = { format: b.readUInt16LE(start), channels: b.readUInt16LE(start + 2), sampleRate: b.readUInt32LE(start + 4), byteRate: b.readUInt32LE(start + 8), align: b.readUInt16LE(start + 12), pcmBits: b.readUInt16LE(start + 14) };
    }
    if (tag === 'data') { if (dataSize !== undefined) invalid(); dataSize = size; }
    p = end + (size & 1);
  }
  if (!fmt || dataSize === undefined) invalid();
  if (fmt.format !== 1) throw new Error('Unsupported WAV format: only integer PCM is supported');
  if (!fmt.channels || !fmt.sampleRate || ![8, 16, 24, 32].includes(fmt.pcmBits) || fmt.align !== fmt.channels * fmt.pcmBits / 8 || fmt.byteRate !== fmt.sampleRate * fmt.align || dataSize % fmt.align) invalid();
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, pcmBits: fmt.pcmBits, frameCount: dataSize / fmt.align };
}
export function readWavInfo(bytes) { return inspect(bytes); }
function abortError() { const e = new Error('Local pitch rendering cancelled'); e.name = 'AbortError'; return e; }
function timeoutError() { const e = new Error('Local pitch rendering exceeded its end-to-end deadline'); e.name = 'TimeoutError'; return e; }
function check(signal, deadline) { if (signal?.aborted) throw signal.reason ?? abortError(); if (now() >= deadline) throw timeoutError(); }
async function admit(signal, deadline) {
  check(signal, deadline);
  if (active < 2) { active++; return; }
  await new Promise((resolveWait, reject) => {
    const entry = { grant() { cleanup(); active++; resolveWait(); } };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); const i = waiters.indexOf(entry); if (i >= 0) waiters.splice(i, 1); };
    const abort = () => { cleanup(); reject(signal.reason ?? abortError()); };
    const timer = setTimeout(() => { cleanup(); reject(timeoutError()); }, Math.max(1, deadline - now()));
    signal?.addEventListener('abort', abort, { once: true }); waiters.push(entry);
  });
}
function release() { active--; if (waiters.length) waiters[0].grant(); }
function run(executable, args, directory, signal, deadline, stageLimit) {
  check(signal, deadline);
  return new Promise((resolveRun, reject) => {
    let failure, stderr = '';
    const child = spawn(executable, args, { shell: false, detached: process.platform !== 'win32', cwd: pythonRoot, stdio: ['ignore', 'ignore', 'pipe'], env: {
      // Preserve executable lookup/Windows loader facts, not provider credentials.
      ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'PATHEXT'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
      LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', HOME: directory, TMPDIR: directory, TEMP: directory, TMP: directory,
      OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', PYTHONDONTWRITEBYTECODE: '1',
    } });
    const kill = () => { if (child.pid) { try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') failure ??= e; } } };
    const abort = () => { failure ??= signal.reason ?? abortError(); kill(); };
    const timer = setTimeout(() => { failure ??= timeoutError(); kill(); }, Math.max(1, Math.min(stageLimit, deadline - now())));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk.toString().slice(0, 4096 - stderr.length); });
    child.on('error', e => { failure ??= new Error(`Local pitch runtime unavailable: ${e.message}`); });
    child.on('close', code => {
      // Also kill any owned descendant left behind after the direct child exits.
      kill(); clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Local pitch rendering failed (${code}): ${stderr}`));
      else resolveRun();
    });
  });
}

export async function renderPitchWav(bytes, semitones, { signal, python, ffmpeg } = {}) {
  const deadline = now() + DEADLINE_MS;
  const pitch = normalizePitch(semitones);
  bytesOnly(bytes);
  check(signal, deadline);
  // Identity deliberately does not inspect, normalize, or invoke external tools.
  if (pitch === 0) return Buffer.from(bytes);
  if (bytes.byteLength > MAX_BYTES) throw new Error('Local pitch source exceeds size limit');
  if (active >= 2 && waiters.length >= MAX_WAITERS) throw new Error('Local pitch render queue is full; retry later');
  // Snapshot synchronously before the first await: caller mutation while queued cannot affect DSP.
  const snapshot = Buffer.from(bytes);
  const info = inspect(snapshot);
  if (info.sampleRate !== 24000 || info.channels !== 1 || info.pcmBits !== 16) throw new Error('Nonzero pitch requires complete mono PCM16 WAV at 24000 Hz');
  if (!info.frameCount || info.frameCount > MAX_FRAMES) throw new Error('Local pitch requires nonempty audio of at most ten minutes');
  const temporaryRoot = resolve(tmpdir());
  let directory, admitted = false;
  try {
    await admit(signal, deadline); admitted = true;
    check(signal, deadline);
    directory = await mkdtemp(join(temporaryRoot, 'whalesong-pitch-'));
    const source = join(directory, 'baseline.wav'), output = join(directory, 'output.wav');
    check(signal, deadline);
    const ioSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(Math.max(1, Math.ceil(deadline - now())))]);
    await writeFile(source, snapshot, { mode: 0o600, flag: 'wx', signal: ioSignal });
    const programs = runtimePrograms({ python, ffmpeg });
    await run(programs.python, ['-I', '-B', join(pythonRoot, 'pitch.py'), source, output, String(pitch)], directory, signal, deadline, 180000);
    const result = await readFile(output, { signal: ioSignal });
    const actual = inspect(result);
    if (Object.keys(info).some(k => actual[k] !== info[k])) throw new Error('Local pitch output format or frame count mismatch');
    check(signal, deadline); return result;
  } finally {
    try {
      if (directory) {
        if (resolve(directory) !== directory || dirname(directory) !== temporaryRoot || !basename(directory).startsWith('whalesong-pitch-')) throw new Error('Unsafe pitch temporary-directory cleanup');
        await rm(directory, { recursive: true, force: true });
      }
    }
    finally { if (admitted) release(); }
  }
}
