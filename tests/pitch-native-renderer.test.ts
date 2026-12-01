// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { encodeWav, parseWav } from '../src/core/media/wav.js'
import { normalizePitch, readWavInfo, renderPitchWav, runtimePrograms } from '../src/core/pitch/renderer.mjs'

const interpreter = process.env.WHALESONG_PITCH_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')
const numpyAvailable = spawnSync(interpreter, ['-I', '-B', '-c', 'import numpy'], { stdio: 'ignore' }).status === 0
function tone(frames = 48000, hz = 220) {
  return Buffer.from(encodeWav({ sampleRate: 24000, pcm: Int16Array.from({ length: frames }, (_, i) => Math.round(10000 * Math.sin(2 * Math.PI * hz * i / 24000))) }))
}
function frequency(bytes: Uint8Array) {
  const pcm = parseWav(bytes).pcm
  const crossings: number[] = []
  for (let i = 5000; i < pcm.length - 5000; i++) if (pcm[i - 1]! <= 0 && pcm[i]! > 0) crossings.push(i)
  return 24000 * (crossings.length - 1) / (crossings.at(-1)! - crossings[0]!)
}

describe('portable pitch renderer (no speech provider)', () => {
  it('keeps zero byte-exact without a runtime or valid WAV', async () => {
    const bytes = Buffer.from('opaque original recording metadata')
    const result = await renderPitchWav(bytes, 0, { python: 'definitely-no-python' })
    expect(result).toEqual(bytes)
    expect(result).not.toBe(bytes)
  })
  it('validates the local-only half-step range', () => {
    for (const value of [-4, -3.5, 0, .5, 2, undefined]) expect(() => normalizePitch(value)).not.toThrow()
    for (const value of [-4.5, 2.5, .1, NaN, Infinity, '1', null]) expect(() => normalizePitch(value as any)).toThrow()
  })
  it('uses portable program selection and explicit overrides', () => {
    expect(runtimePrograms({ python: 'my-python', ffmpeg: 'my-ffmpeg' })).toEqual({ python: 'my-python', ffmpeg: 'my-ffmpeg' })
    expect(runtimePrograms().python).toBe(interpreter)
    const saved = process.env.WHALESONG_PITCH_PYTHON
    try {
      delete process.env.WHALESONG_PITCH_PYTHON
      expect(runtimePrograms().python).toBe(process.platform === 'win32' ? 'python' : 'python3')
    } finally {
      if (saved !== undefined) process.env.WHALESONG_PITCH_PYTHON = saved
    }
  })
  it('rejects malformed or noncanonical WAV before runtime admission', async () => {
    await expect(renderPitchWav(Buffer.from('bad'), 1)).rejects.toThrow('WAV')
    const wav = tone(); wav.writeUInt32LE(44100, 24)
    await expect(renderPitchWav(wav, 1)).rejects.toThrow()
  })
  it('fails clearly when the configured runtime is absent', async () => {
    await expect(renderPitchWav(tone(2400), 1, { python: 'whalesong-test-nonexistent-interpreter' })).rejects.toThrow('runtime unavailable')
  })
  it('honors cancellation before identity or DSP', async () => {
    const controller = new AbortController(); controller.abort(new Error('test cancelled'))
    await expect(renderPitchWav(tone(), 1, { signal: controller.signal })).rejects.toThrow('test cancelled')
  })
  it('bounds concurrent waiting requests without buying speech', async () => {
    const requests = Array.from({ length: 20 }, () => renderPitchWav(tone(2400), 1, { python: 'whalesong-test-nonexistent-interpreter' }))
    const results = await Promise.allSettled(requests)
    expect(results.some(result => result.status === 'rejected' && /queue is full/.test(result.reason.message))).toBe(true)
    expect(results.every(result => result.status === 'rejected')).toBe(true)
  })
  it.skipIf(!numpyAvailable)('fails nonzero clearly when NumPy is unavailable, without installing it', () => {
    const script = fileURLToPath(new URL('../python/pitch.py', import.meta.url))
    const result = spawnSync(interpreter, ['-I', '-S', '-B', script, 'unused.wav', 'unused-output.wav', '1'], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('requires NumPy in the configured Python interpreter')
  })
  it.skipIf(!numpyAvailable)('shifts synthetic f0 at both bounds while preserving exact PCM frames', async () => {
    for (const semitones of [-4, .5, 2]) {
      const input = tone()
      const output = await renderPitchWav(input, semitones)
      expect(readWavInfo(output)).toEqual(readWavInfo(input))
      expect(Math.abs(frequency(output) / (220 * 2 ** (semitones / 12)) - 1)).toBeLessThan(.025)
    }
    const odd = tone(17333)
    expect(readWavInfo(await renderPitchWav(odd, -2)).frameCount).toBe(17333)
  }, 30000)
  it.skipIf(!numpyAvailable)('takes a synchronous immutable snapshot before queueing', async () => {
    const bytes = tone()
    const expected = Buffer.from(bytes)
    const promise = renderPitchWav(bytes, 1)
    bytes.fill(0)
    expect(readWavInfo(await promise)).toEqual(readWavInfo(expected))
  }, 30000)
})
