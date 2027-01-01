// SPDX-License-Identifier: LGPL-3.0-or-later
import { expect, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHandlers } from '../src/host/rpc'
import { Project } from '../src/core/project'
import type { NovelCore, ProjectRuntime } from '../src/core/core'
import type { NovelService } from '../src/host/service'
import type { TtsSettings } from '../src/shared/types'
import { interactiveBinding } from '../src/client/native/interactive-policy'

test('actual Host interactive preview matches the shared client contract before any paid intent', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'whalesong-native-contract-'))
  const project = await Project.create(join(folder, 'book'), { title: 'Synthetic contract', language: 'en' })
  let prepares = 0
  try {
    await project.savePlaySession({ schema: 1, id: 'synthetic', title: 'Synthetic', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', cast: [], situation: 'Synthetic fixture.', turns: [{ id: 'turn', narration: 'A synthetic opening.', lines: [{ speaker: 'Synthetic speaker', text: 'A synthetic line.' }], choices: [], createdAt: '2026-01-01T00:00:00Z' }] })
    const settings: TtsSettings = { provider: 'gemini', nativeCloud: { enabled: true, projectId: 'synthetic-project' }, narratorVoice: 'Kore' }
    const runtime = { project } as ProjectRuntime
    const native = { cloudProject: 'synthetic-project', operations: { preview: (recipe: unknown) => ({ recipe, reusable: false, providerCalls: 0 }), generate: () => { prepares++; throw Error('No generation permitted in preview fixture') } } }
    const core = { runtime: async (root: string) => { expect(root).toBe(project.root); return runtime }, settingsOf: async () => ({ tts: settings }), ensureNativeSpeech: async () => native } as unknown as NovelCore
    const handlers = createHandlers({ core } as NovelService)
    const value = await handlers['play.previewSpeech']({ root: project.root, id: 'synthetic', turn: 'turn', line: 0 }, new AbortController().signal)
    if (!value.recipe) throw Error('Expected a ready synthetic Host preview')
    expect(value.recipe.synthesisText).toBe('A synthetic line.')
    expect(value.revision).toMatch(/^[a-f0-9]{64}$/)
    expect(value.recipe.recipeKey).toMatch(/^[a-f0-9]{64}$/)
    const binding = interactiveBinding(value)
    expect(binding).toEqual({ expectedRevision: value.revision, expectedRecipeKey: value.recipe.recipeKey })
    expect(prepares).toBe(0)
  } finally {
    project.dispose()
    expect(dirname(folder)).toBe(tmpdir())
    expect(basename(folder).startsWith('whalesong-native-contract-')).toBe(true)
    await rm(folder, { recursive: true, force: true })
  }
})
