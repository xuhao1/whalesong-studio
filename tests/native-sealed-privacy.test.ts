// SPDX-License-Identifier: LGPL-3.0-or-later
import type { NovelCore, ProjectRuntime } from '../src/core/core'
import { test, expect } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { Project, BOOK_ENTRIES } from '../src/core/project'
import { newKey, sealTree, writeStub, SealedFiles } from '../src/core/util/vault'
import { createNativeSpeech } from '../src/core/speech/runtime.mjs'
import { generateLineSpeech, generateChapterSpeech } from '../src/core/speech/studio.mjs'
import { nativeAudition } from '../src/core/speech/audition.mjs'
import { synthesizeInteractive } from '../src/core/speech/interactive.mjs'

test.each(['line/chapter', 'audition', 'interactive'] as const)('%s: sealed book native generation never journals source, authenticates or sends', async kind => {
  const folder = await mkdtemp(join(tmpdir(), 'whalesong-native-sealed-'))
  const key = newKey()
  let project: Project | undefined
  let native: Awaited<ReturnType<typeof createNativeSpeech>>
  try {
    const root = join(folder, 'book')
    const plain = await Project.create(root, { title: 'Synthetic private fixture', language: 'en' })
    const manifest = await plain.manifest()
    await plain.saveAudioScript({ schema: 1, chapterId: 'ch001', textHash: 'synthetic', updatedAt: '2026-01-01T00:00:00Z', lines: [{ id: 'l1', kind: 'narration', text: 'Synthetic sealed utterance.', direction: 'Synthetic private delivery.' }], cues: [] })
    plain.dispose()
    await new SealedFiles(root, key).writeJson(join(root, 'novel.json'), manifest)
    await sealTree(root, BOOK_ENTRIES, key)
    await writeStub(root, { schema: 1, id: manifest.id, title: 'Synthetic sealed fixture', sealed: { v: 1, slots: [] } })
    project = await Project.open(root, key)
    expect(project?.sealed).toBe(true)
    const before = await project!.audioScript('ch001')
    let auths = 0, posts = 0, runtimeResolutions = 0
    native = await createNativeSpeech({ config: { enabled: true, projectId: 'synthetic-project' }, stateDirectory: join(folder, 'native-state'), getAuthorizationHeaders: async () => { auths++; return { authorization: 'Bearer offline-placeholder' } }, request: () => { posts++; throw new Error('No network permitted') } })
    const core = { ensureNativeSpeech: async () => { runtimeResolutions++; return native }, settingsOf: async () => ({ tts: { provider: 'gemini', nativeCloud: { enabled: true, projectId: 'synthetic-project' } } }) } as unknown as NovelCore
    const runtime = { project: project! } as ProjectRuntime
    const rejected = /native generation for sealed books is not supported/
    if (kind === 'line/chapter') {
      await expect(generateLineSpeech(core, runtime, { chapter: 'ch001', line: 'l1', intentId: 'synthetic-line-intent' })).rejects.toThrow(rejected)
      await expect(generateChapterSpeech(core, runtime, { chapter: 'ch001', intentId: 'synthetic-chapter-intent', lines: [] }, { origin: 'user' })).rejects.toThrow(rejected)
    } else if (kind === 'audition') {
      await expect(nativeAudition(core, runtime, { text: 'Synthetic sealed audition.', voice: 'Kore', intentId: 'synthetic-audition-intent' })).rejects.toThrow(rejected)
    } else {
      await expect(synthesizeInteractive(core, runtime, { intentId: 'synthetic-play-intent', sessionId: 's1', turnId: 't1', lineIndex: 0, request: { voice: 'Kore', text: 'Synthetic sealed play.', direction: 'Private style.' }, binding: 'synthetic', revalidate: async () => true, signal: undefined })).rejects.toThrow(rejected)
    }
    expect(native!.journal.status().logicalIntents).toBe(0)
    expect(native!.journal.status().transmissions).toBe(0)
    expect({ auths, posts, runtimeResolutions }).toEqual({ auths: 0, posts: 0, runtimeResolutions: 0 })
    expect(await project!.audioScript('ch001')).toEqual(before)
    expect(await project!.manifest()).toEqual(manifest)
    // The only plaintext database created remains empty of sealed source/style.
    for (const name of ['journal.sqlite', 'journal.sqlite-wal']) {
      const bytes = await readFile(join(folder, 'native-state', name))
      expect(bytes.includes(Buffer.from('Synthetic sealed utterance.'))).toBe(false)
      expect(bytes.includes(Buffer.from('Synthetic private delivery.'))).toBe(false)
    }
  } finally {
    project?.dispose()
    native?.close()
    key.fill(0)
    expect(dirname(folder)).toBe(tmpdir())
    expect(basename(folder)).toMatch(/^whalesong-native-sealed-/)
    await rm(folder, { recursive: true, force: true })
  }
})
