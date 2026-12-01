// SPDX-License-Identifier: LGPL-3.0-or-later
import { test, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { Project } from '../src/core/project'
import type { NovelCore, ProjectRuntime } from '../src/core/core'
import type { PlaySession, TtsSettings } from '../src/shared/types'
import { SpeechJournal } from '../src/core/speech/journal.mjs'
import { SpeechOperations } from '../src/core/speech/operations.mjs'
import { sha256 } from '../src/core/pitch/audible.mjs'
import { encodeWav, parseWav } from '../src/core/media/wav'
import { previewPlaySpeech, voicePlayLine, audiblePlaySession } from '../src/core/pipelines/play'

async function fixture(work: (f: Awaited<ReturnType<typeof makeFixture>>) => Promise<void>): Promise<void> {
  const f = await makeFixture()
  try { await work(f) } finally {
    f.project.dispose()
    f.journal.close()
    expect(dirname(f.folder)).toBe(tmpdir())
    expect(basename(f.folder)).toMatch(/^whalesong-native-play-/)
    await rm(f.folder, { recursive: true, force: true })
  }
}
async function makeFixture() {
  const folder = await mkdtemp(join(tmpdir(), 'whalesong-native-play-'))
  const project = await Project.create(join(folder, 'book'), { title: 'Synthetic interactive fixture', language: 'en' })
  const session: PlaySession = { schema: 1, id: 'synthetic-play', title: 'Synthetic', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', cast: [], situation: 'Synthetic only', turns: [{ id: 'turn1', narration: 'A synthetic morning.', lines: [{ speaker: 'Synthetic speaker', text: 'Synthetic dialogue.', emotion: 'Calm' }], choices: [], createdAt: '2026-01-01T00:00:00Z' }] }
  await project.savePlaySession(session)
  const settings: TtsSettings = { provider: 'gemini', nativeCloud: { enabled: true, projectId: 'synthetic-project' }, narratorVoice: 'Kore', narratorPitchSemitones: 0 }
  let clock = 1_000_000, auths = 0, sends = 0, hook: (() => Promise<void>) | undefined
  const journal = new SpeechJournal({ path: join(folder, 'journal.sqlite'), initialize: true, now: () => clock } as any)
  const bytes = Buffer.from(encodeWav({ sampleRate: 24000, pcm: Int16Array.from({ length: 2400 }, (_, index) => Math.round(5000 * Math.sin(2 * Math.PI * 220 * index / 24000))) }))
  const transport = { preflight: async (recipe: any) => { auths++; return recipe }, send: async () => { sends++; await hook?.(); return { audio: bytes, rawSha256: sha256(bytes), durationSeconds: 0.1 } } }
  const operations = new SpeechOperations({ journal, transport, artifactDirectory: join(folder, 'recordings'), sleep: async (ms: number) => { clock += ms } })
  const native = { cloudProject: 'synthetic-project', journal, operations }
  const core = { ensureNativeSpeech: async () => native, settingsOf: async () => ({ tts: settings }) } as unknown as NovelCore
  const runtime = { project } as ProjectRuntime
  const params = (line = 0) => ({ session: session.id, turn: 'turn1', line })
  const confirmed = async (id: string, line = 0) => { const preview = await previewPlaySpeech(core, runtime, params(line)); if (!preview.recipe) throw Error('Expected a ready synthetic preview'); return { ...params(line), intentId: id, expectedRevision: preview.revision, expectedRecipeKey: preview.recipe.recipeKey } }
  return { folder, project, session, settings, journal, core, runtime, params, confirmed, bytes, counts: () => ({ auths, sends }), onSend: (fn: () => Promise<void>) => { hook = fn } }
}

test.skipIf(!process.env.WHALESONG_PITCH_PYTHON)('legacy cached dialogue replays with historical proof after reload and pitch edits without another send', async () => {
  await fixture(async f => {
    f.settings.provider = 'openai'
    const card = await f.project.saveCharacter({ name: 'Synthetic speaker', role: 'supporting', voiceProfile: { provider: 'openai', voice: 'alloy', pitchSemitones: 0 } })
    const session = (await f.project.playSession(f.session.id))!
    session.turns[0]!.lines[0]!.character = card.id
    await f.project.savePlaySession(session)
    let sends = 0
    Object.assign(f.core, { ttsProvider: async () => ({ kind: 'openai', synthesize: async () => { sends++; return parseWav(f.bytes) } }), speechListener: async () => undefined })
    const first = await voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })
    const initialSends = sends
    expect(initialSends).toBeGreaterThan(0)
    const rawBytes = await f.project.readFile(first.path)
    await f.project.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, pitchSemitones: -1 } })
    const reopened = (await Project.open(f.project.root))!
    try {
      const runtime = { project: reopened } as ProjectRuntime
      const replay = await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })
      expect(replay.path).not.toBe(first.path)
      expect(await reopened.readFile(first.path)).toEqual(rawBytes)
      expect((await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).path).toBe(replay.path)
      await reopened.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, pitchSemitones: 0 } })
      expect((await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).path).toBe(first.path)
      await reopened.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, pitchSemitones: -1 } })
      const canonical = (await reopened.playSession(f.session.id))!
      const cached = canonical.turns[0]!.lines[0]!
      expect(cached.legacySpeechProof?.rawSha256).toBe(sha256(rawBytes))
      for (const change of [
        { text: 'Edited synthetic text.' }, { character: 'another-owner' },
        { speaker: 'Another speaker' }, { emotion: 'Angry' }, { action: 'Whisper' },
        { audio: 'assets/audio/another.wav' }, { legacySpeechProof: undefined },
      ]) {
        const edited = structuredClone(canonical)
        Object.assign(edited.turns[0]!.lines[0]!, change)
        await reopened.savePlaySession(edited)
        await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      }
      await reopened.savePlaySession(canonical)
      await reopened.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, voice: 'echo', pitchSemitones: -1 } })
      await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      await reopened.saveCharacter({ ...card, voiceProfile: { ...card.voiceProfile, pitchSemitones: -1 } })
      f.settings.model = 'changed-model'
      await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      delete f.settings.model
      await reopened.writeAsset(first.path.slice('assets/'.length), Buffer.from('Corrupt synthetic bytes'))
      await expect(voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).rejects.toThrow(/provenance/)
      expect(sends).toBe(initialSends)
    } finally { reopened.dispose() }
  })
})

test('actual native dialogue and narration persist raw scoped proof and replay after reload without another intent/auth/send', async () => {
  await fixture(async f => {
    for (const index of [0, -1]) {
      const result = await voicePlayLine(f.core, f.runtime, await f.confirmed(`explicit-${index}`, index), { origin: 'user' })
      expect(result.selected).toBe(true)
      const saved = (await f.project.playSession(f.session.id))!
      const recording = index < 0 ? saved.turns[0]!.narrationSpeech! : saved.turns[0]!.lines[0]!
      expect(recording.audio).toBe(result.path)
      expect(recording.rawAudio).toBe(result.path)
      expect(recording.selectedTakeId).toBe(result.takeId)
      expect(recording.speechProof?.rawSha256).toBe(sha256(f.bytes))
      expect(await f.project.readFile(recording.rawAudio!)).toEqual(f.bytes)
    }
    const counts = f.counts(), status = f.journal.status()
    const reopened = (await Project.open(f.project.root))!
    try {
      const runtime = { project: reopened } as ProjectRuntime
      const canonical = (await reopened.playSession(f.session.id))!
      const dto = await audiblePlaySession(f.core, runtime, canonical)
      expect(dto.turns[0]!.lines[0]!.audio).toBe(canonical.turns[0]!.lines[0]!.rawAudio)
      expect(dto.turns[0]!.narrationAudio).toBe(canonical.turns[0]!.narrationSpeech!.rawAudio)
      expect((await voicePlayLine(f.core, runtime, f.params(), { origin: 'user' })).path).toBe(canonical.turns[0]!.lines[0]!.rawAudio)
      expect((await voicePlayLine(f.core, runtime, f.params(-1), { origin: 'user' })).path).toBe(canonical.turns[0]!.narrationSpeech!.rawAudio)
      expect(f.counts()).toEqual(counts)
      expect(f.journal.status().logicalIntents).toBe(status.logicalIntents)
      expect(await reopened.playSession(f.session.id)).toEqual(canonical)
    } finally { reopened.dispose() }
  })
})

test('missing intent or stale interactive preview causes zero prepares/authentication/sends', async () => {
  await fixture(async f => {
    const confirmed = await f.confirmed('stale-click')
    await expect(voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })).rejects.toThrow(/confirm/)
    const session = (await f.project.playSession(f.session.id))!
    await f.project.savePlaySession({ ...session, turns: session.turns.map(turn => ({ ...turn, lines: turn.lines.map(line => ({ ...line, text: 'Changed before send.' })) })) })
    await expect(voicePlayLine(f.core, f.runtime, confirmed, { origin: 'user' })).rejects.toThrow(/confirm/)
    expect(f.journal.status().logicalIntents).toBe(0)
    expect(f.counts()).toEqual({ auths: 0, sends: 0 })
  })
})

test('post-send source edit keeps immutable candidate bytes but never attaches them to new dialogue', async () => {
  await fixture(async f => {
    const confirmed = await f.confirmed('changed-after-send')
    f.onSend(async () => {
      const session = (await f.project.playSession(f.session.id))!
      await f.project.savePlaySession({ ...session, turns: session.turns.map(turn => ({ ...turn, lines: turn.lines.map(line => ({ ...line, text: 'Newer source after send.' })) })) })
    })
    const result = await voicePlayLine(f.core, f.runtime, confirmed, { origin: 'user' })
    expect(result).toMatchObject({ selected: false, candidate: true })
    expect(await f.project.readFile(result.path)).toEqual(f.bytes)
    const saved = (await f.project.playSession(f.session.id))!
    expect(saved.turns[0]!.lines[0]!.text).toBe('Newer source after send.')
    expect(saved.turns[0]!.lines[0]!.audio).toBeUndefined()
    expect(saved.turns[0]!.lines[0]!.speechProof).toBeUndefined()
    expect(f.counts()).toEqual({ auths: 1, sends: 1 })
  })
})

test('post-send selection edit is not clobbered by native completion', async () => {
  await fixture(async f => {
    const confirmed = await f.confirmed('selection-changed-after-send')
    f.onSend(async () => {
      const session = (await f.project.playSession(f.session.id))!
      await f.project.savePlaySession({ ...session, turns: session.turns.map(turn => ({ ...turn, lines: turn.lines.map(line => ({ ...line, audio: 'assets/audio/newer-selection.wav', selectedTakeId: 'synthetic-newer-selection' })) })) })
    })
    const result = await voicePlayLine(f.core, f.runtime, confirmed, { origin: 'user' })
    expect(result).toMatchObject({ selected: false, candidate: true })
    expect(await f.project.readFile(result.path)).toEqual(f.bytes)
    const saved = (await f.project.playSession(f.session.id))!
    expect(saved.turns[0]!.lines[0]!.audio).toBe('assets/audio/newer-selection.wav')
    expect(saved.turns[0]!.lines[0]!.selectedTakeId).toBe('synthetic-newer-selection')
    expect(saved.turns[0]!.lines[0]!.speechProof).toBeUndefined()
    expect(f.counts()).toEqual({ auths: 1, sends: 1 })
  })
})

test.skipIf(!process.env.WHALESONG_PITCH_PYTHON)('narration pitch changes reproject persisted raw audio for free and zero restores original', async () => {
  await fixture(async f => {
    await voicePlayLine(f.core, f.runtime, await f.confirmed('narration-pitch', -1), { origin: 'user' })
    const canonical = (await f.project.playSession(f.session.id))!
    const raw = canonical.turns[0]!.narrationSpeech!.rawAudio!
    f.settings.narratorPitchSemitones = -1
    const shifted = await audiblePlaySession(f.core, f.runtime, canonical, { viewOnly: false })
    expect(shifted.turns[0]!.narrationAudio).not.toBe(raw)
    expect(await f.project.readFile(raw)).toEqual(f.bytes)
    expect(await f.project.playSession(f.session.id)).toEqual(canonical)
    f.settings.narratorPitchSemitones = 0
    expect((await audiblePlaySession(f.core, f.runtime, canonical)).turns[0]!.narrationAudio).toBe(raw)
    expect(f.journal.status().logicalIntents).toBe(1)
    expect(f.counts()).toEqual({ auths: 1, sends: 1 })
  })
})

test('cached native play rejects a changed source or corrupt raw bytes without preparing a replacement', async () => {
  await fixture(async f => {
    await voicePlayLine(f.core, f.runtime, await f.confirmed('initial-cached'), { origin: 'user' })
    const canonical = (await f.project.playSession(f.session.id))!
    const edited = { ...canonical, turns: canonical.turns.map(turn => ({ ...turn, lines: turn.lines.map(line => ({ ...line, text: 'Edited cached source.' })) })) }
    await f.project.savePlaySession(edited)
    await expect(voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })).rejects.toThrow(/historical/)
    expect((await audiblePlaySession(f.core, f.runtime, edited)).turns[0]!.lines[0]!.audio).toBeUndefined()
    await f.project.savePlaySession(canonical)
    await f.project.writeAsset(canonical.turns[0]!.lines[0]!.rawAudio!.slice('assets/'.length), Buffer.from('corrupt synthetic audio'))
    await expect(voicePlayLine(f.core, f.runtime, f.params(), { origin: 'user' })).rejects.toThrow(/hash/)
    const dto = await audiblePlaySession(f.core, f.runtime, canonical)
    expect(dto.turns[0]!.lines[0]!.audio).toBeUndefined()
    expect((await f.project.playSession(f.session.id))!.turns[0]!.lines[0]!.rawAudio).toBe(canonical.turns[0]!.lines[0]!.rawAudio)
    expect(f.journal.status().logicalIntents).toBe(1)
    expect(f.counts()).toEqual({ auths: 1, sends: 1 })
  })
})
