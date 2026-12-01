// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { encodeWav } from '../src/core/media/wav.js'
import { legacyBridgeFingerprint } from '../src/core/speech/recipe.mjs'
import { sha256 } from '../src/core/pitch/audible.mjs'
import { historicalLegacyPublication, importedLegacyPublicationProof, LEGACY_PUBLICATION_VERSION } from '../src/core/pitch/imported-legacy.mjs'

function fixture() {
  const raw = Buffer.from(encodeWav({ sampleRate: 24000, pcm: Int16Array.from({ length: 24000 }, (_, i) => i < 5000 || i > 19000 ? 0 : Math.round(1000 * Math.sin(i * .06))) }))
  const body = { text: 'Synthetic legacy proof', direction: '', voice: 'Kore', model: 'gemini-3.8-flash-tts' }
  const fingerprint = legacyBridgeFingerprint(body)
  const imported: any = { fingerprint, status: 'done', legacy: true, sourceDigest: 'synthetic-migration', audio: raw, rawSha256: sha256(raw) }
  const membership: any = { requests: [{ fingerprint, status: 'done', audioSha256: sha256(raw) }] }
  let selected = raw
  const project = { readFile: async () => Buffer.from(selected) }
  const journal = { lookupLegacy: () => imported, getMigration: () => membership }
  const line: any = { audio: 'assets/audio/legacy.wav', renderKey: 'legacy-key' }
  return { raw, body, imported, membership, project, journal, line, select: (bytes: Uint8Array) => { selected = Buffer.from(bytes) } }
}
describe('read-only imported legacy publication proof', () => {
  it('proves exact imported raw bytes or the pinned historical publication', async () => {
    const f = fixture()
    expect(await importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).toMatchObject({ publication: 'raw-v1', rawSha256: sha256(f.raw) })
    f.select(historicalLegacyPublication(f.raw))
    expect(await importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).toMatchObject({ publication: LEGACY_PUBLICATION_VERSION })
  })
  it('never adopts arbitrary selected bytes or unrelated migration membership', async () => {
    const f = fixture()
    const changed = Buffer.from(f.raw); changed[11000] = changed[11000]! ^ 1; f.select(changed)
    expect(await importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).toBeUndefined()
    f.select(f.raw); f.membership.requests[0].audioSha256 = 'unrelated'
    expect(await importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).toBeUndefined()
  })
  it('fails closed on raw journal tampering and excludes selected native takes', async () => {
    const f = fixture(); f.imported.audio = Buffer.from('corrupt')
    await expect(importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).rejects.toThrow('raw identity changed')
    f.line.selectedTakeId = 'native'
    expect(await importedLegacyPublicationProof(f.project, f.journal, f.line, f.body)).toBeUndefined()
  })
})
