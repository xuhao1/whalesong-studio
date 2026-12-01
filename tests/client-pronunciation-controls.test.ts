// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import type { PronunciationSampleParams, PronunciationSamplePreview } from '../src/core/pronunciation/dto'
import {
  canonicalDraft, evidenceSource, linkedLabel, newEntry, PreviewSession, sampleParams, saveCommand, sourceSpan,
  type PronunciationDraft, type SampleClient, type SampleResult,
} from '../src/client/pronunciation/policy'
import { chapterQueue } from '../src/client/pronunciation/queue'
import { SpeechFence } from '../src/client/native/policy'
import { SpeechAudioLease } from '../src/client/native/audio'

const revision = 'a'.repeat(64)
const recipeKey = 'b'.repeat(64)
const pronunciation = { status: 'ready' as const, directives: [], occurrences: [], semanticProjection: [], auditSnapshot: {}, warnings: [], blockers: [] }
function draft(): PronunciationDraft {
  const value = newEntry(() => 'reading-one')
  value.spelling = 'Zyrr'
  value.options[0]!.readAs = 'Zeerr'
  value.options[0]!.ipa = 'zɪəɹ'
  value.options[0]!.editorialNotes = 'Reference only'
  value.options[0]!.articulation = 'One syllable'
  return value
}
function preview(): PronunciationSamplePreview {
  return {
    status: 'ready', revision, providerCalls: 0, pronunciation, reusable: false, voice: 'Kore', model: 'gemini-3.8-flash-tts', sourceText: 'Zyrr', samples: [],
    recipe: { schemaVersion: 1, compilerVersion: 1, projectId: 'fictional-book', provider: 'gemini-cloud', model: 'gemini-3.8-flash-tts', location: 'global', cloudProject: 'fictional-project', voice: 'Kore', sourceText: 'Zyrr', synthesisText: 'Zyrr', effectiveStyle: 'Pronounce Zyrr as Zeerr', provenance: [], warnings: [], recipeKey },
  }
}
const completed = (): SampleResult => ({ operation: { state: 'completed' }, samples: [] })

describe('source pronunciation controls, pure callback contracts', () => {
  it('every reading request sends the full canonical visible draft and WRITTEN term, even a saved clean draft', () => {
    const value = draft()
    value.id = 'term-one'; value.editorialRevision = 7
    value.options.push({ id: 'reading-two', state: 'proposed', readAs: 'Zair', ipa: 'zɛəɹ' })
    value.links = [{ type: 'character', id: 'fictional-person', status: 'linked' }]
    value.pendingProposalCount = 3
    value.options[0]!.contentDigest = 'server-only'
    for (const option of value.options) {
      const params = sampleParams('fictional-root', value, option.id, '', 'reuse-or-generate')
      expect(params.text).toBe('Zyrr')
      expect(params.optionId).toBe(option.id)
      expect(params.draft?.options).toHaveLength(2)
      expect(params.draft).not.toHaveProperty('links')
      expect(params.draft).not.toHaveProperty('pendingProposalCount')
      expect(params.draft?.options?.[0]).not.toHaveProperty('contentDigest')
      expect(params.draft?.options?.[0]?.ipa).toBe('zɪəɹ')
      expect(params.draft?.options?.[0]?.articulation).toBe('One syllable')
    }
    expect(value.options[0]!.contentDigest).toBe('server-only')
  })
  it('canonicalization and owner save preserve exact source refs, UTF-16, IPA, notes and written spelling', () => {
    const value = draft()
    value.sourceRefs = [{ type: 'manuscript', id: 'chapter-one', digest: revision, start: 3, end: 7, surface: 'Zyrr' }]
    const canonical = canonicalDraft(value)
    expect(canonical.sourceRefs).toEqual(value.sourceRefs)
    const command = saveCommand(value, () => 'written-form')
    expect(command.action).toBe('save')
    if (command.action !== 'save') throw Error('Unexpected command')
    expect(command.entry.spelling).toBe('Zyrr')
    expect(command.entry.forms?.[0]?.text).toBe('Zyrr')
    expect(command.entry.options?.[0]).toMatchObject({ state: 'approved', ipa: 'zɪəɹ', editorialNotes: 'Reference only' })
    expect(value.options[0]?.state).toBe('proposed')
  })
  it('first completed preview may reuse; the next explicit click uses a fresh paid take', async () => {
    const calls: PronunciationSampleParams[] = []
    const client: SampleClient = { preview: async () => preview(), generate: async params => { calls.push(params); return completed() } }
    const session = new PreviewSession()
    let id = 0
    const request = { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }
    await session.run(client, request, () => true, () => `intent-${++id}`)
    await session.run(client, request, () => true, () => `intent-${++id}`)
    expect(calls.map(call => call.mode)).toEqual(['reuse-or-generate', 'new-take'])
    expect(calls.map(call => call.intentId)).toEqual(['intent-1', 'intent-2'])
    expect(calls[0]).toMatchObject({ text: 'Zyrr', expectedRevision: revision, expectedRecipeKey: recipeKey })
  })
  it('uncertain id AND mode survive switching an option away and back', async () => {
    const calls: PronunciationSampleParams[] = []
    const client: SampleClient = { preview: async () => preview(), generate: async params => { calls.push(params); return { operation: { state: 'outcome_uncertain', sendStartedAt: 1 } } } }
    const session = new PreviewSession()
    const value = draft()
    value.options.push({ id: 'reading-two', state: 'proposed', readAs: 'Zair' })
    let id = 0
    const request = { root: 'fictional-root', draft: value, optionId: 'reading-one', voice: '' }
    await session.run(client, request, () => true, () => `intent-${++id}`)
    await session.run(client, { ...request, optionId: 'reading-two' }, () => true, () => `intent-${++id}`)
    await session.run(client, request, () => true, () => `intent-${++id}`)
    expect(calls[2]?.intentId).toBe(calls[0]?.intentId)
    expect(calls[2]?.mode).toBe(calls[0]?.mode)
    expect(id).toBe(2)
  })
  it('rejects unresolved changed payload without allocating another intent', async () => {
    const session = new PreviewSession()
    let allocations = 0
    const client: SampleClient = { preview: async () => preview(), generate: async () => ({ operation: { state: 'outcome_uncertain' } }) }
    const request = { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }
    await session.run(client, request, () => true, () => String(++allocations))
    request.draft.options[0]!.editorialNotes = 'A changed visible draft'
    await expect(session.run(client, request, () => true, () => String(++allocations))).rejects.toThrow('unresolved')
    expect(allocations).toBe(1)
  })
  it('blocked or old-backend preview creates ZERO intents and ZERO generation calls', async () => {
    for (const value of [undefined, { recipe: preview().recipe }, { ...preview(), status: 'blocked', pronunciation: { ...pronunciation, status: 'blocked' } }]) {
      let calls = 0
      const client: SampleClient = { preview: async () => value as PronunciationSamplePreview, generate: async () => { calls++; return completed() } }
      const request = { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }
      await expect(new PreviewSession().run(client, request, () => true, () => { calls++; return 'forbidden' })).rejects.toThrow()
      expect(calls).toBe(0)
    }
  })
  it('late root/draft/option lease rejects preview before intent allocation', async () => {
    let release!: (value: PronunciationSamplePreview) => void
    const pending = new Promise<PronunciationSamplePreview>(resolve => { release = resolve })
    let calls = 0
    const client: SampleClient = { preview: async () => pending, generate: async () => { calls++; return completed() } }
    const fence = new SpeechFence()
    const operation = new PreviewSession().run(client, { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }, fence.lease(), () => { calls++; return 'forbidden' })
    fence.invalidate(); release(preview())
    expect(await operation).toBeUndefined()
    expect(calls).toBe(0)
  })
  it('waits for the generation completion callback rather than treating enqueue as done', async () => {
    let release!: (value: SampleResult) => void
    const pending = new Promise<SampleResult>(resolve => { release = resolve })
    const client: SampleClient = { preview: async () => preview(), generate: async () => pending }
    let finished = false
    const operation = new PreviewSession().run(client, { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }, () => true, () => 'one').then(value => { finished = true; return value })
    await Promise.resolve()
    expect(finished).toBe(false)
    release(completed())
    expect((await operation)?.result.operation?.state).toBe('completed')
  })
  it('does not deliver a late sample or autoplay after the draft/audio lease changes', async () => {
    let release!: (value: SampleResult) => void
    const pending = new Promise<SampleResult>(resolve => { release = resolve })
    const fence = new SpeechFence()
    const client: SampleClient = { preview: async () => preview(), generate: async () => pending }
    const operation = new PreviewSession().run(client, { root: 'fictional-root', draft: draft(), optionId: 'reading-one', voice: '' }, fence.lease(), () => 'one')
    await Promise.resolve(); await Promise.resolve()
    fence.invalidate(); release(completed())
    expect(await operation).toBeUndefined()
  })
  it('uses exact UTF-16 anchors and digest, without guessed navigation', () => {
    const text = '🌙 Zyrr waits.'
    const source = { type: 'manuscript' as const, id: 'chapter-one', digest: revision, start: 3, end: 7, surface: 'Zyrr' }
    expect(evidenceSource(source)).toBe(true)
    expect(sourceSpan(text, source, revision)).toEqual({ start: 3, end: 7 })
    expect(sourceSpan(text, { ...source, start: 2 }, revision)).toBeUndefined()
    expect(sourceSpan(text, source, recipeKey)).toBeUndefined()
  })
  it('a late playback completion cannot own a newer comparison audio lease', () => {
    const lease = new SpeechAudioLease()
    const first = { pause: () => {} }
    const second = { pause: () => {} }
    lease.claim(first)
    expect(lease.owns(first)).toBe(true)
    lease.claim(second)
    expect(lease.owns(first)).toBe(false)
    expect(lease.owns(second)).toBe(true)
    lease.release(first)
    expect(lease.owns(second)).toBe(true)
  })
  it('does not repeat entity names on the compact term list', () => {
    expect(linkedLabel('Zyrr', 'Zyrr', 'character')).toBe('Character record')
    expect(linkedLabel('Zyrr', 'Nelara', 'world')).toBe('Nelara')
  })
})

describe('pronunciation-aware chapter plan admission', () => {
  const line = { lineId: 'line-one', status: 'ready' as const, pronunciation, expectedRevision: revision, expectedRecipeKey: recipeKey, reusable: false, hasSelectedRecording: false }
  const plan = { schemaVersion: 2, queueMode: 'unrecorded-only', nativeEnabled: true, lines: [line], existingRecordings: 2, historicalRecordings: 1, legacyRecordings: 1, uncached: 1 }
  it('only queues verified unrecorded ready lines; blocked ones are not silently purchased', () => {
    const blocked = { ...line, lineId: 'line-two', status: 'blocked', pronunciation: { ...pronunciation, status: 'blocked' }, expectedRecipeKey: undefined }
    const queue = chapterQueue({ ...plan, lines: [line, blocked] })
    expect(queue.verified).toBe(true)
    expect(queue.ready.map(item => item.lineId)).toEqual(['line-one'])
    expect(queue.blocked.map(item => item.lineId)).toEqual(['line-two'])
  })
  it('rejects old namespace plans, duplicates, selected recordings and inconsistent charged counts', () => {
    expect(chapterQueue({ ...plan, schemaVersion: undefined }).verified).toBe(false)
    expect(chapterQueue({ ...plan, lines: [line, line] }).verified).toBe(false)
    expect(chapterQueue({ ...plan, lines: [{ ...line, hasSelectedRecording: true }] }).verified).toBe(false)
    expect(chapterQueue({ ...plan, uncached: 0 }).verified).toBe(false)
  })
})
