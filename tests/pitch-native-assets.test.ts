// SPDX-License-Identifier: LGPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeWav } from '../src/core/media/wav.js'
const dsp = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../src/core/pitch/renderer.mjs', async importOriginal => {
  const original = await importOriginal<any>()
  return { ...original, renderPitchWav: async (bytes: Uint8Array) => { dsp.calls++; return Buffer.from(bytes) } }
})
import { identityHash, readAuthorizedAudio, resolvePitchAsset, sha256 } from '../src/core/pitch/audible.mjs'
function fixture() {
  const raw = Buffer.from(encodeWav({ sampleRate: 24000, pcm: new Int16Array([1, 2, 3, 4]) }))
  const files = new Map([['assets/audio/base.wav', raw]])
  const project = {
    readFile: async (path: string) => { if (!files.has(path)) throw new Error('missing'); return Buffer.from(files.get(path)!) },
    writeAsset: vi.fn(async (path: string, bytes: Uint8Array) => { const asset = `assets/${path}`; files.set(asset, Buffer.from(bytes)); return asset })
  }
  return { project, raw, files, request: { asset: 'assets/audio/base.wav', semitones: 1, identity: 'current', recheck: vi.fn(async () => true) } }
}
beforeEach(() => { dsp.calls = 0 })
describe('authorized pitch assets, hashes, cache and rechecks', () => {
  it('does not read or record an identity projection', async () => {
    const f = fixture()
    expect(await resolvePitchAsset({}, { ...f.request, semitones: 0 })).toEqual({ asset: f.request.asset, semitones: 0 })
    expect(dsp.calls).toBe(0)
  })
  it('uses canonical object hashing', () => {
    expect(identityHash({ b: 2, a: 1 })).toBe(identityHash({ a: 1, b: 2 }))
    expect(sha256('x')).not.toBe(sha256('y'))
  })
  it('rejects traversal, derived baselines and oversized reads', async () => {
    const f = fixture()
    for (const asset of ['assets/../x', '/tmp/x', 'assets/a\\b', 'assets/a:b', 'assets/audio/pitch/derived.wav']) {
      await expect(readAuthorizedAudio(f.project, asset, { baseline: true })).rejects.toThrow()
    }
    await expect(readAuthorizedAudio(f.project, f.request.asset, { maxBytes: 2 })).rejects.toThrow('bound')
  })
  it('revalidates cached bytes and rebuilds tampered derivatives locally', async () => {
    const f = fixture()
    const first = await resolvePitchAsset(f.project, f.request)
    await resolvePitchAsset(f.project, f.request)
    expect(dsp.calls).toBe(1)
    f.files.set(first.asset, Buffer.from('tampered'))
    const rebuilt = await resolvePitchAsset(f.project, f.request)
    expect(dsp.calls).toBe(2)
    expect(f.files.get(rebuilt.asset)).toEqual(f.raw)
    expect(f.request.recheck.mock.calls.length).toBeGreaterThan(5)
  })
  it('rejects stale owners/profiles even on a verified cache hit', async () => {
    const f = fixture(); await resolvePitchAsset(f.project, f.request)
    f.request.recheck.mockResolvedValue(false)
    await expect(resolvePitchAsset(f.project, f.request)).rejects.toThrow('baseline or profile changed')
    expect(dsp.calls).toBe(1)
  })
  it('detects raw source tampering during authoritative recheck', async () => {
    const f = fixture()
    f.request.recheck.mockImplementation(async () => { f.files.set(f.request.asset, Buffer.from('changed')); return true })
    await expect(resolvePitchAsset(f.project, f.request)).rejects.toThrow('baseline bytes changed')
    expect(dsp.calls).toBe(0)
  })
  it('requires cancellation and never writes after an aborted request', async () => {
    const f = fixture(); const controller = new AbortController(); controller.abort(new Error('cancelled'))
    await expect(resolvePitchAsset(f.project, f.request, controller.signal)).rejects.toThrow('cancelled')
    expect(f.project.writeAsset).not.toHaveBeenCalled()
  })
})
