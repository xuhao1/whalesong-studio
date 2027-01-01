// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, expect, test, vi } from 'vitest'
import { createTestBed } from './support/harness'
import { commandPronunciations } from '../src/core/pronunciation/store.mjs'
import { encodeWav } from '../src/core/media/wav'
import type { Project } from '../src/core/project'

const activate = (project: Project) => commandPronunciations(project, { action: 'save', expectedEditorialRevision: 0, entry: { spelling: 'Zyrr', state: 'active', options: [{ id: 'reading', state: 'approved', readAs: 'Zeerr' }], defaultOptionId: 'reading' } }, { kind: 'owner' })
afterEach(() => vi.unstubAllGlobals())

test('actual Core/provider rejects unsupported matching terms before credential acquisition or HTTP', async () => {
  const f = await createTestBed({ language: 'en', settings: { tts: { provider: 'openai', model: 'tts-1', baseURL: 'http://127.0.0.1:1', narratorVoice: 'alloy' } } })
  let auths = 0, posts = 0
  try {
    f.core.credentials.forEndpoint = async () => { auths++; return 'synthetic-placeholder' }
    vi.stubGlobal('fetch', async () => { posts++; throw Error('No HTTP permitted') })
    await activate(f.runtime.project)
    const provider = await f.core.ttsProvider(f.runtime)
    await expect(provider!.synthesize({ text: 'Zyrr entered.' })).rejects.toThrow(/pronunciation|adapter|unsupported/i)
    expect({ auths, posts }).toEqual({ auths: 0, posts: 0 })
  } finally { await f.cleanup() }
})

test('actual OpenAI wire callback revalidates after awaited credentials; a new unsupported match sends zero HTTP', async () => {
  const f = await createTestBed({ language: 'en', settings: { tts: { provider: 'openai', baseURL: 'http://127.0.0.1:1', narratorVoice: 'alloy' } } })
  let enter!: () => void, release!: () => void, posts = 0
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
  try {
    f.core.credentials.forEndpoint = async () => { enter(); await held; return 'synthetic-placeholder' }
    vi.stubGlobal('fetch', async () => { posts++; throw Error('No HTTP permitted') })
    const provider = await f.core.ttsProvider(f.runtime)
    const pending = provider!.synthesize({ text: 'Zyrr entered.' })
    const rejected = expect(pending).rejects.toThrow(/pronunciation|adapter|unsupported/i)
    await entered
    await activate(f.runtime.project)
    release()
    await rejected
    expect(posts).toBe(0)
  } finally { release?.(); await f.cleanup() }
})

test('empty pronunciation projection preserves the actual legacy HTTP text and body without private symbols', async () => {
  const f = await createTestBed({ language: 'en', settings: { tts: { provider: 'openai', baseURL: 'http://127.0.0.1:1', narratorVoice: 'alloy' } } })
  const requests: Record<string, unknown>[] = []
  try {
    f.core.credentials.forEndpoint = async () => 'synthetic-placeholder'
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      return new Response(new Uint8Array(encodeWav({ sampleRate: 24000, pcm: new Int16Array(2400) })))
    })
    const provider = await f.core.ttsProvider(f.runtime)
    await provider!.synthesize({ text: '  An ordinary morning.  ', direction: 'Calm.' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ input: '  An ordinary morning.  ', instructions: 'Calm.', voice: 'alloy' })
    expect(JSON.stringify(requests)).not.toMatch(/pronunciation|sourceRefs|dictionaryRevision/)
  } finally { await f.cleanup() }
})
