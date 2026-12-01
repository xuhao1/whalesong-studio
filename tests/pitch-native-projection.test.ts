// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest'
const hooks = vi.hoisted(() => ({ nativeRecipe: 'current', resolve: vi.fn(async (_project: any, request: any) => ({ asset: 'assets/audio/pitch/local.wav', semitones: request.semitones, frameCount: 8, sampleRate: 24000, recipeKey: 'local' })) }))
vi.mock('../src/core/pipelines/audio.js', () => ({
  openCast: async () => ({ taken: new Map(), extras: new Map(), save: () => { throw new Error('pitch must not save cast') } }),
  voiceFor: () => ({ voice: 'Kore' }), speakerCard: (cards: any[], name: string) => cards.find(card => card.name === name),
  isSkipped: (line: any) => line.skip === true || line.voiced === false,
  speechRenderKey: () => 'legacy-current', reelPath: () => 'audio/voices/reel.wav'
}))
vi.mock('../src/core/speech/studio.mjs', () => ({ lineSpeechContext: async () => ({ recipe: { recipeKey: hooks.nativeRecipe } }) }))
vi.mock('../src/core/pitch/audible.mjs', async importOriginal => ({ ...await importOriginal<any>(), resolvePitchAsset: hooks.resolve }))
vi.mock('../src/core/speech/casting.mjs', () => ({ nativeCastChoice: async () => ({ choice: { voice: 'Kore' } }) }))
import { audibleScript, audiblePerformance, retryLocalPitch, saveAuditionProof, withoutPitch, pitchPreview } from '../src/core/pitch/projection.mjs'
import { identityHash, sha256 } from '../src/core/pitch/audible.mjs'
import { encodeWav } from '../src/core/media/wav.js'

function fixture(pitch = 1) {
  const raw = Buffer.from(encodeWav({ sampleRate: 24000, pcm: new Int16Array(8) }))
  const script: any = { chapterId: 'chapter', lines: [{ id: 'n', kind: 'narration', text: 'synthetic', audio: 'assets/audio/base.wav', renderKey: 'legacy-current' }, { id: 'c', kind: 'dialogue', speaker: 'character', text: 'synthetic', audio: 'assets/audio/character.wav', renderKey: 'legacy-current' }] }
  const cards = [{ id: 'character', name: 'Synthetic', voiceProfile: { pitchSemitones: pitch } }]
  const project: any = { root: 'synthetic-project', characters: async () => cards, chapters: async () => [{ plan: { id: 'chapter' } }], lines: async () => [], audioScript: async () => script, findChapter: async () => ({ plan: { id: 'chapter' } }), readFile: async () => raw }
  const core: any = { settingsOf: async () => ({ tts: { provider: 'gemini', narratorPitchSemitones: pitch } }), requireSpeech: () => { throw new Error('paid speech forbidden') } }
  return { core, runtime: { project }, script, raw, cards }
}
describe('source projections never synthesize or mutate baselines', () => {
  it('projects narrator and character only into the returned view', async () => {
    const f = fixture(); const before = JSON.stringify(f.script)
    const projected = await audibleScript(f.core, f.runtime, f.script)
    expect(projected.lines.map((line: any) => line.audible.owner.kind)).toEqual(['narrator', 'character'])
    expect(projected.lines.every((line: any) => line.audio.includes('/pitch/'))).toBe(true)
    expect(JSON.stringify(f.script)).toBe(before)
  })
  it('preserves identity, skipped and unrecorded lines without paid calls', async () => {
    const f = fixture(0)
    f.script.lines.push({ id: 'missing', kind: 'narration', text: 'unrecorded' })
    f.script.lines[0].skip = true
    const view = await audibleScript(f.core, f.runtime, f.script)
    expect(view.lines[0].audible.status).toBe('skipped')
    expect(view.lines[1].audio).toBe(f.script.lines[1].audio)
    expect(view.lines[2].audio).toBeUndefined()
    const nonzero = fixture(1); delete nonzero.script.lines[0].audio
    const missing = await audibleScript(nonzero.core, nonzero.runtime, nonzero.script, undefined, { viewOnly: true })
    expect(missing.lines[0].audible.status).toBe('baseline-missing')
  })
  it('rejects stale profile hashes and refuses an unproven interactive baseline', async () => {
    const f = fixture(); f.script.lines[0].renderKey = 'old'
    await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow('CURRENT baseline')
    await expect(audiblePerformance(f.core, f.runtime, f.script.lines[1])).rejects.toThrow('provenance')
  })
  it('blocks a shared mixed-owner source with incompatible pitches', async () => {
    const f = fixture(); f.cards[0]!.voiceProfile.pitchSemitones = 2
    f.script.lines[1].audio = f.script.lines[0].audio
    await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow('mixed-speaker')
  })
  it('requires scoped completed native take + current recipe + exact raw hash', async () => {
    const f = fixture(); f.script.lines = [f.script.lines[0]]
    Object.assign(f.script.lines[0], { audio: 'assets/audio/takes/take.wav', selectedTakeId: 'take', speechRecipeKey: 'current' })
    const listTakes = vi.fn(() => [{ takeId: 'take', state: 'completed', recipeKey: 'current', projectId: 'synthetic-project', chapterId: 'chapter', lineId: 'n', artifact: { rawSha256: sha256(f.raw) } }])
    f.core.nativeSpeech = { cutoverRequested: true, journal: { listTakes } }
    hooks.nativeRecipe = 'current'
    await audibleScript(f.core, f.runtime, f.script)
    expect(listTakes).toHaveBeenCalledWith({ projectId: 'synthetic-project', chapterId: 'chapter', lineId: 'n' })
    hooks.nativeRecipe = 'changed'
    await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow('historical or changed')
    hooks.nativeRecipe = 'current'
    listTakes.mockReturnValue([{ takeId: 'take', state: 'completed', recipeKey: 'current', projectId: 'synthetic-project', chapterId: 'chapter', lineId: 'n', artifact: { rawSha256: 'tampered' } }])
    await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow('block publication')
    listTakes.mockReturnValue([{ takeId: 'take', state: 'completed', recipeKey: 'current', projectId: 'another-project', chapterId: 'chapter', lineId: 'n', artifact: { rawSha256: sha256(f.raw) } }])
    await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow('block publication')
  })
  it.each(['raw-sha', 'missing-operation', 'wrong-take', 'foreign-project', 'foreign-chapter', 'foreign-line', 'missing-asset'])(
    'blocks zero-pitch native publication with %s and never invokes DSP or paid speech', async failure => {
      const f = fixture(0); f.script.lines = [f.script.lines[0]]
      Object.assign(f.script.lines[0], { audio: 'assets/audio/takes/take.wav', selectedTakeId: 'take', speechRecipeKey: 'current' })
      const operation: any = { takeId: 'take', state: 'completed', recipeKey: 'current', projectId: 'synthetic-project', chapterId: 'chapter', lineId: 'n', artifact: { rawSha256: sha256(f.raw) } }
      if (failure === 'raw-sha') operation.artifact.rawSha256 = 'tampered'
      if (failure === 'wrong-take') operation.takeId = 'different-take'
      if (failure === 'foreign-project') operation.projectId = 'other-project'
      if (failure === 'foreign-chapter') operation.chapterId = 'other-chapter'
      if (failure === 'foreign-line') operation.lineId = 'other-line'
      if (failure === 'missing-asset') f.runtime.project.readFile = async () => { throw new Error('missing take asset') }
      const listTakes = vi.fn(() => failure === 'missing-operation' ? [] : [operation])
      f.core.nativeSpeech = { cutoverRequested: true, journal: { listTakes } }
      f.core.requireSpeech = vi.fn(() => { throw new Error('paid speech forbidden') })
      hooks.nativeRecipe = 'current'
      const dspCalls = hooks.resolve.mock.calls.length
      await expect(audibleScript(f.core, f.runtime, f.script)).rejects.toThrow(failure === 'missing-asset' ? 'missing take asset' : 'block publication')
      expect(hooks.resolve.mock.calls).toHaveLength(dspCalls)
      expect(f.core.requireSpeech).not.toHaveBeenCalled()
    }
  )
  it('allows valid zero-pitch native publication but preserves historical zero-pitch view-only playback', async () => {
    const f = fixture(0); f.script.lines = [f.script.lines[0]]
    Object.assign(f.script.lines[0], { audio: 'assets/audio/takes/take.wav', selectedTakeId: 'take', speechRecipeKey: 'current' })
    const listTakes = vi.fn(() => [{ takeId: 'take', state: 'completed', recipeKey: 'current', projectId: 'synthetic-project', chapterId: 'chapter', lineId: 'n', artifact: { rawSha256: sha256(f.raw) } }])
    f.core.nativeSpeech = { cutoverRequested: true, journal: { listTakes } }
    hooks.nativeRecipe = 'current'
    expect((await audibleScript(f.core, f.runtime, f.script)).lines[0].audio).toBe(f.script.lines[0].audio)
    hooks.nativeRecipe = 'changed'
    const reads = vi.fn(async () => { throw new Error('view-only identity must not read the baseline') })
    f.runtime.project.readFile = reads
    listTakes.mockClear()
    const view = await audibleScript(f.core, f.runtime, f.script, undefined, { viewOnly: true })
    expect(view.lines[0].audio).toBe(f.script.lines[0].audio)
    expect(view.lines[0].audible.semitones).toBe(0)
    expect(reads).not.toHaveBeenCalled()
    expect(listTakes).not.toHaveBeenCalled()
    hooks.nativeRecipe = 'current'
  })
  it('pins native runtime per project rather than a stale shared getter', async () => {
    const f = fixture()
    f.core.nativeSpeech = { cutoverRequested: true }
    f.core.ensureNativeSpeech = vi.fn(async () => undefined)
    await audibleScript(f.core, f.runtime, f.script)
    expect(f.core.ensureNativeSpeech).toHaveBeenCalledWith(f.runtime)
  })
  it('certifies native audition provenance and rejects a changed native model', async () => {
    const f = fixture(); f.script.lines = []
    const settings: any = { provider: 'gemini', narratorPitchSemitones: 1, nativeCloud: { model: 'gemini-3.8-flash-tts' } }
    f.core.settingsOf = async () => ({ tts: settings })
    f.runtime.project.manifest = async () => ({ language: 'en' })
    const records = new Map()
    f.runtime.project.writeRecord = async ([scope, name]: string[], proof: any) => { records.set(`${scope}/${name}`, proof) }
    f.runtime.project.readRecord = async (scope: string, name: string) => records.get(`${scope}/${name}`)
    const owner = { kind: 'narrator' }
    const result = await saveAuditionProof(f.core, f.runtime, {
      owner, text: 'synthetic', choice: { voice: 'Kore' }, request: { language: 'en' },
      path: 'assets/audio/auditions/0123456789-00000000-0000-0000-0000-000000000000.wav', bytes: f.raw,
      provider: 'gemini', sourceProfileHash: identityHash(withoutPitch({ settings })), nativeDelivery: true
    })
    expect(result).toBe(true)
    const proof = [...records.values()][0]
    expect(proof.identity.data.projectId).toBe('synthetic-project')
    expect(await pitchPreview(f.core, f.runtime, { owner, semitones: 1 })).toMatchObject({ asset: 'assets/audio/pitch/local.wav' })
    settings.nativeCloud.model = 'changed-model'
    await expect(pitchPreview(f.core, f.runtime, { owner, semitones: 1 })).rejects.toThrow('audition baseline')
  })
  it('explicit local retry reports stale and missing lines without speech', async () => {
    const f = fixture(); f.script.lines[0].renderKey = 'old'
    const result = await retryLocalPitch(f.core, f.runtime, { chapter: 'chapter', lines: ['n', 'absent'] })
    expect(result.ready).toEqual([])
    expect(result.unavailable.map((row: any) => row.lineId)).toEqual(['n', 'absent'])
  })
})
