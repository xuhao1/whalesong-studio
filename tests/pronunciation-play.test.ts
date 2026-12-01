// SPDX-License-Identifier: LGPL-3.0-or-later
// Actual preview -> interactive compilation -> durable journal -> session selection.
// Only authentication/transport are synthetic. Optional DSP uses a caller-selected
// interpreter supplied by environment, never a deployment path in this fixture.
import { test, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { Project } from '../src/core/project'
import type { NovelCore, ProjectRuntime } from '../src/core/core'
import type { PlaySession, TtsSettings } from '../src/shared/types'
import { SpeechJournal } from '../src/core/speech/journal.mjs'
import { SpeechOperations } from '../src/core/speech/operations.mjs'
import { cloudBody } from '../src/core/speech/recipe.mjs'
import { sha256 } from '../src/core/pitch/audible.mjs'
import { encodeWav, parseWav } from '../src/core/media/wav'
import { previewPlaySpeech, voicePlayLine, audiblePlaySession } from '../src/core/pipelines/play'
import { commandPronunciations, readPronunciations } from '../src/core/pronunciation/store.mjs'
import { sourceDigest } from '../src/core/pronunciation/sources.mjs'
import { hashText } from '../src/shared/text'

const owner = { kind: 'owner' } as const
const text = '  Zyrr arrived — “here”.\n'
const wave = (frequency = 220) => Buffer.from(encodeWav({ sampleRate: 24000, pcm: Int16Array.from({ length: 4800 }, (_, index) => Math.round(5000 * Math.sin(2 * Math.PI * frequency * index / 24000))) }))

async function fixture(work: (f: Awaited<ReturnType<typeof makeFixture>>) => Promise<void>): Promise<void> {
  const f = await makeFixture()
  try { await work(f) } finally {
    f.project.dispose()
    f.journal.close()
    expect(dirname(f.folder)).toBe(tmpdir())
    expect(basename(f.folder)).toMatch(/^pronunciation-play-/)
    await rm(f.folder, { recursive: true, force: true })
  }
}
async function makeFixture() {
  const folder = await mkdtemp(join(tmpdir(), 'pronunciation-play-'))
  const project = await Project.create(join(folder, 'book'), { title: 'Synthetic pronunciation play', language: 'en' })
  const mentioned = await project.saveCharacter({ name: 'Zyrr', voiceProfile: { provider: 'gemini', voice: 'Kore', instructions: 'Synthetic mentioned entity.' } })
  const first = await project.saveCharacter({ name: 'Syrr', voiceProfile: { provider: 'gemini', voice: 'Puck', instructions: 'Quiet synthetic delivery.', pitchSemitones: 0 } })
  const second = await project.saveCharacter({ name: 'Zeerr', voiceProfile: { provider: 'gemini', voice: 'Orus', instructions: 'Quiet synthetic delivery.', pitchSemitones: 0 } })
  const session: PlaySession = { schema: 1, id: 'synthetic-play', title: 'Synthetic', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', cast: [first.id, second.id], situation: 'Synthetic only', turns: [{ id: 'turn1', narration: text, lines: [{ speaker: first.name, character: first.id, text }, { speaker: second.name, character: second.id, text }], choices: [], createdAt: '2026-01-01T00:00:00Z' }] }
  await project.savePlaySession(session)
  const saved = await commandPronunciations(project, { action: 'save', expectedEditorialRevision: 0, entry: { spelling: 'Zyrr', entities: [{ type: 'character', id: mentioned.id }], state: 'active', defaultOptionId: 'approved', options: [{ id: 'approved', state: 'approved', readAs: 'Zeerr', editorialNotes: 'Synthetic private editorial note.' }] } }, owner)
  const entryId = saved.changedEntryIds[0]!
  const settings: TtsSettings = { provider: 'gemini', nativeCloud: { enabled: true, projectId: 'synthetic-project' }, narratorVoice: 'Charon', narratorInstructions: 'Measured synthetic narrator.', narratorPitchSemitones: 0 }
  let clock = 1_000_000, auths = 0
  const calls: Array<{ body: ReturnType<typeof cloudBody>; recipe: any }> = []
  const journal = new SpeechJournal({ path: join(folder, 'journal.sqlite'), initialize: true, now: () => clock } as any)
  const bytes = wave()
  const transport = { preflight: async (recipe: any) => { auths++; return recipe }, send: async (recipe: any) => { calls.push({ body: cloudBody(recipe), recipe: structuredClone(recipe) }); return { audio: bytes, rawSha256: sha256(bytes), durationSeconds: 0.2 } } }
  const operations = new SpeechOperations({ journal, transport, artifactDirectory: join(folder, 'recordings'), sleep: async (ms: number) => { clock += ms } })
  const native = { cloudProject: 'synthetic-project', journal, operations }
  const core = { ensureNativeSpeech: async () => native, settingsOf: async () => ({ tts: settings }) } as unknown as NovelCore
  const runtime = { project } as ProjectRuntime
  const params = (line = 0) => ({ session: session.id, turn: 'turn1', line })
  const generate = async (line = 0, intentId = `synthetic-click-${line}`) => {
    const preview = await previewPlaySpeech(core, runtime, params(line))
    if (!preview.recipe) throw new Error('Expected ready synthetic pronunciation preview')
    return { preview, result: await voicePlayLine(core, runtime, { ...params(line), intentId, expectedRevision: preview.revision, expectedRecipeKey: preview.recipe.recipeKey }, { origin: 'user' }) }
  }
  const reading = async (readAs: string) => {
    const entry = (await readPronunciations(project)).entries.find(entry => entry.id === entryId)!
    await commandPronunciations(project, { action: 'save', expectedEditorialRevision: entry.editorialRevision, entry: { ...entry, options: entry.options.map(option => ({ ...option, readAs })) } }, owner)
  }
  return { folder, project, first, second, mentioned, session, settings, journal, core, runtime, params, generate, reading, calls, bytes, entryId, counts: () => ({ auths, sends: calls.length, intents: journal.status().logicalIntents }) }
}

test.skipIf(!process.env.WHALESONG_PITCH_PYTHON)('non-native interactive pronunciation preserves base proof and guided recipe across pitched cached replay', async () => {
  await fixture(async f => {
    f.settings.provider = 'openai'
    f.settings.model = 'gpt-4o-mini-tts'
    f.settings.narratorVoice = 'alloy'
    const card = await f.project.saveCharacter({ ...f.first, voiceProfile: { provider: 'openai', voice: 'alloy', instructions: 'Quiet synthetic delivery.', pitchSemitones: 0 } })
    const requests: Array<{ text: string; direction?: string; voice?: string }> = []
    Object.assign(f.core, { ttsProvider: async () => ({ kind: 'openai', synthesize: async (request: typeof requests[number]) => { requests.push(structuredClone(request)); return parseWav(f.bytes) } }), speechListener: async () => undefined })
    const first = await voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })
    const narration = await voicePlayLine(f.core, f.runtime, f.params(-1), { origin: 'user' })
    const spoken = requests.filter(request => request.text === text)
    expect(spoken).toHaveLength(2)
    for (const request of spoken) {
      expect(request.text).toBe(text)
      expect(request.voice).toBe('alloy')
      expect(request.direction?.match(/Pronunciation dictionary/g)).toHaveLength(1)
      expect(request.direction).toContain('Zyrr')
      expect(request.direction).toContain('Zeerr')
    }
    const canonical = (await f.project.playSession(f.session.id))!
    const proof = canonical.turns[0]!.lines[0]!.legacySpeechProof!
    expect(proof).toBeDefined()
    expect(proof.recipeKey).toBe(hashText(['openai', 'alloy', spoken[0]!.direction ?? '', text].join('|')))
    const initialSends = requests.length
    const raw = await f.project.readFile(first.path)
    await f.project.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, pitchSemitones: -1 } })
    f.settings.narratorPitchSemitones = -1
    const reopened = (await Project.open(f.project.root))!
    try {
      const runtime = { project: reopened } as ProjectRuntime
      const replay = await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })
      expect(replay.path).not.toBe(first.path)
      expect((await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).path).toBe(replay.path)
      const narrationReplay = await voicePlayLine(f.core, runtime, f.params(-1), { origin: 'user' })
      expect(narrationReplay.path).not.toBe(narration.path)
      expect((await voicePlayLine(f.core, runtime, f.params(-1), { origin: 'user' })).path).toBe(narrationReplay.path)
      expect(await reopened.readFile(first.path)).toEqual(raw)
      expect((await reopened.playSession(f.session.id))!.turns[0]!.lines[0]!.legacySpeechProof).toEqual(proof)
      for (const change of [{ text: 'Edited Zyrr.' }, { emotion: 'Angry' }, { character: f.second.id }]) {
        const edited = structuredClone(canonical)
        Object.assign(edited.turns[0]!.lines[0]!, change)
        await reopened.savePlaySession(edited)
        await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      }
      await reopened.savePlaySession(canonical)
      await reopened.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, voice: 'echo', pitchSemitones: -1 } })
      await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      expect(requests).toHaveLength(initialSends)
    } finally { reopened.dispose() }
  })
})

// This crosses the actual Node contracts, including full revision binding and the
// separate baseDirection hand-off that prevents guiding an already-guided style.
test('actual dialogue and narration keep exact text and performer voices, with one guide and frozen play-source snapshots', async () => {
  await fixture(async f => {
    const canonical = (await f.project.playSession(f.session.id))!
    const expectedVoices = new Map([[0, 'Puck'], [1, 'Orus'], [-1, 'Charon']])
    for (const index of [0, 1, -1]) {
      const preview = await previewPlaySpeech(f.core, f.runtime, f.params(index))
      expect(preview.status).toBe('ready')
      expect(preview.revision).toMatch(/^[a-f0-9]{64}$/)
      expect(preview.source).toEqual({ type: 'play', id: f.session.id, lineId: `turn1:${index}` })
      expect(preview.sourceText).toBe(text)
      expect(preview.recipe!.synthesisText).toBe(text)
      expect(preview.recipe!.voice).toBe(expectedVoices.get(index))
      expect(preview.pronunciation.directives).toEqual([{ term: 'Zyrr', readAs: 'Zeerr' }])
    }
    expect(f.counts()).toEqual({ auths: 0, sends: 0, intents: 0 })
    expect(await f.project.playSession(f.session.id)).toEqual(canonical)
    const frozen: Array<{ id: string; recipe: any }> = []
    for (const index of [0, 1, -1]) {
      const { preview, result } = await f.generate(index)
      expect(result.selected).toBe(true)
      const call = f.calls.at(-1)!
      expect(call.body.contents[0].parts[0].text).toBe(text)
      expect(call.body.generationConfig.speechConfig.voiceConfig.voice).toBe(expectedVoices.get(index))
      expect(call.body.contents[0].parts[0].speechMetadata.style).toBe(preview.recipe!.effectiveStyle)
      expect(call.body.contents[0].parts[0].speechMetadata.style.match(/Pronunciation dictionary/g)).toHaveLength(1)
      expect(JSON.stringify(call.body)).not.toMatch(/Synthetic private editorial|entryId|sourceDigest/)
      const operation = f.journal.getOperation(result.operationId!)!
      expect((operation.recipe as any).pronunciationSnapshot.source).toEqual({ type: 'play', id: f.session.id, lineId: `turn1:${index}`, digest: sourceDigest(text) })
      expect((operation.recipe as any).pronunciationOwner).toEqual(index < 0 ? { type: 'narrator', id: 'narrator' } : { type: 'character', id: index === 0 ? f.first.id : f.second.id })
      expect(operation.recipe.synthesisText).toBe(text)
      expect(await f.project.readFile(result.path)).toEqual(f.bytes)
      frozen.push({ id: operation.operationId, recipe: structuredClone(operation.recipe) })
    }
    await f.reading('Syrr')
    for (const old of frozen) expect(f.journal.getOperation(old.id)!.recipe).toEqual(old.recipe)
    const persisted = (await f.project.playSession(f.session.id))!
    expect(persisted.turns[0]!.lines.map(line => line.text)).toEqual([text, text])
    expect(persisted.turns[0]!.narration).toBe(text)
    expect(f.counts()).toEqual({ auths: 3, sends: 3, intents: 3 })
  })
})

test('dictionary-only readAs edits preserve free historical raw playback but block strict publication without new intents', async () => {
  await fixture(async f => {
    for (const index of [0, -1]) await f.generate(index)
    const canonical = (await f.project.playSession(f.session.id))!
    const before = f.counts()
    const originalRecipe = structuredClone(f.journal.getOperation(canonical.turns[0]!.lines[0]!.speechProof!.operationId)!.recipe)
    await f.reading('Syrr')
    const fresh = await previewPlaySpeech(f.core, f.runtime, f.params())
    expect(fresh.recipe!.effectiveStyle).toContain('Syrr')
    expect(fresh.recipe!.recipeKey).not.toBe(canonical.turns[0]!.lines[0]!.speechRecipeKey)
    const dto = await audiblePlaySession(f.core, f.runtime, canonical)
    expect(dto.turns[0]!.lines[0]!.audio).toBe(canonical.turns[0]!.lines[0]!.rawAudio)
    expect(dto.turns[0]!.narrationAudio).toBe(canonical.turns[0]!.narrationSpeech!.rawAudio)
    for (const index of [0, -1]) expect((await voicePlayLine(f.core, f.runtime, f.params(index), { origin: 'user' })).selected).toBe(true)
    await expect(audiblePlaySession(f.core, f.runtime, canonical, { viewOnly: false })).rejects.toThrow(/historical/)
    expect(f.journal.getOperation(canonical.turns[0]!.lines[0]!.speechProof!.operationId)!.recipe).toEqual(originalRecipe)
    expect((originalRecipe as any).effectiveStyle).toContain('Zeerr')
    expect(await f.project.playSession(f.session.id)).toEqual(canonical)
    expect(f.counts()).toEqual(before)
  })
})

test.skipIf(!process.env.WHALESONG_PITCH_PYTHON)('dictionary-only history permits real nonzero character/narrator pitch and reset without revising the recorded guide or canonical session', async () => {
  await fixture(async f => {
    for (const index of [0, -1]) await f.generate(index)
    const canonical = (await f.project.playSession(f.session.id))!, before = f.counts()
    const operationId = canonical.turns[0]!.lines[0]!.speechProof!.operationId
    const frozen = structuredClone(f.journal.getOperation(operationId)!.recipe)
    await f.reading('Syrr')
    await f.project.saveCharacter({ id: f.first.id, voiceProfile: { pitchSemitones: -1 } })
    f.settings.narratorPitchSemitones = 2
    const dto = await audiblePlaySession(f.core, f.runtime, canonical)
    expect(dto.turns[0]!.lines[0]!.audio).toMatch(/^assets\/audio\/pitch\//)
    expect(dto.turns[0]!.narrationAudio).toMatch(/^assets\/audio\/pitch\//)
    const replay = await voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })
    expect(replay.path).toBe(dto.turns[0]!.lines[0]!.audio)
    expect(parseWav(await f.project.readFile(replay.path)).pcm.length).toBe(4800)
    expect(await f.project.readFile(canonical.turns[0]!.lines[0]!.rawAudio!)).toEqual(f.bytes)
    await expect(audiblePlaySession(f.core, f.runtime, canonical, { viewOnly: false })).rejects.toThrow(/historical/)
    await f.project.saveCharacter({ id: f.first.id, voiceProfile: { pitchSemitones: 0 } })
    f.settings.narratorPitchSemitones = 0
    expect((await audiblePlaySession(f.core, f.runtime, canonical)).turns[0]!.lines[0]!.audio).toBe(canonical.turns[0]!.lines[0]!.rawAudio)
    expect(f.journal.getOperation(operationId)!.recipe).toEqual(frozen)
    expect(await f.project.playSession(f.session.id)).toEqual(canonical)
    expect(f.counts()).toEqual(before)
  })
})

for (const change of ['source', 'owner', 'voice', 'base-style', 'source-digest', 'snapshot-owner', 'snapshot-base', 'scope', 'selected-key', 'raw-sha', 'raw-bytes'] as const) {
  test(`historical interactive recording rejects changed ${change} without authentication or a replacement intent`, async () => {
    await fixture(async f => {
      await f.generate()
      await f.reading('Syrr')
      const before = f.counts()
      const canonical = (await f.project.playSession(f.session.id))!
      if (change === 'source') await f.project.savePlaySession({ ...canonical, turns: canonical.turns.map(turn => ({ ...turn, lines: turn.lines.map((line, index) => index === 0 ? { ...line, text: 'Zyrr departed.' } : line) })) })
      if (change === 'owner') {
        await f.project.saveCharacter({ id: f.second.id, voiceProfile: { voice: 'Puck' } })
        await f.project.savePlaySession({ ...canonical, turns: canonical.turns.map(turn => ({ ...turn, lines: turn.lines.map((line, index) => index === 0 ? { ...line, character: f.second.id, speaker: f.second.name } : line) })) })
      }
      if (change === 'voice') await f.project.saveCharacter({ id: f.first.id, voiceProfile: { voice: 'Orus' } })
      if (change === 'base-style') await f.project.saveCharacter({ id: f.first.id, voiceProfile: { instructions: 'Changed synthetic base style.' } })
      if (change === 'selected-key' || change === 'raw-sha') await f.project.savePlaySession({ ...canonical, turns: canonical.turns.map(turn => ({ ...turn, lines: turn.lines.map((line, index) => index === 0 ? change === 'selected-key' ? { ...line, speechRecipeKey: 'f'.repeat(64) } : { ...line, speechProof: { ...line.speechProof!, rawSha256: 'f'.repeat(64) } } : line) })) })
      if (change === 'raw-bytes') await f.project.writeAsset(canonical.turns[0]!.lines[0]!.rawAudio!.slice('assets/'.length), wave(330))
      if (['source-digest', 'snapshot-owner', 'snapshot-base', 'scope'].includes(change)) {
        const original = f.journal.getOperation.bind(f.journal)
        f.journal.getOperation = (id: string) => {
          const row = structuredClone(original(id)) as any
          if (row && id === canonical.turns[0]!.lines[0]!.speechProof!.operationId) {
            if (change === 'source-digest') row.recipe.pronunciationSnapshot.source.digest = '0'.repeat(64)
            if (change === 'snapshot-owner') row.recipe.pronunciationOwner = { type: 'character', id: f.second.id }
            if (change === 'snapshot-base') row.recipe.pronunciationBaseStyle = 'Forged synthetic base style.'
            if (change === 'scope') row.lineId = 'turn1:1'
          }
          return row
        }
      }
      const current = (await f.project.playSession(f.session.id))!
      const dto = await audiblePlaySession(f.core, f.runtime, current)
      expect(dto.turns[0]!.lines[0]!.audio).toBeUndefined()
      await expect(voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })).rejects.toThrow()
      expect(await f.project.playSession(f.session.id)).toEqual(current)
      expect(f.counts()).toEqual(before)
    })
  })
}
