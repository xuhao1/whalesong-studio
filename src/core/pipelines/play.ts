// SPDX-License-Identifier: LGPL-3.0-or-later
import { createHash } from 'node:crypto'
import { recordedPronunciationBaseCompatible } from '../pronunciation/recording.mjs'
import { resolvePronunciationRecipe, requireReadyPronunciation } from '../pronunciation/speech.mjs'
import { preparePronunciationChoice } from '../pronunciation/providers.mjs'
import type { PronunciationResolution, PronunciationSource } from '../pronunciation/dto'
import type { ResolutionContext } from '../pronunciation/resolve.mjs'
/**
 * Interludes: a playable scene branched off the canon.
 *
 * The author steps into one character (or directs from outside) at a chosen
 * point of the book; a director model plays everyone else, turn by turn, from
 * the same bible and memory the writer uses. With portraits, backgrounds,
 * voices and ambience it runs as a small visual novel. Nothing in the
 * manuscript changes until the author decides what the scene was: thrown away,
 * kept as a side story, or novelized into a chapter.
 */
import type { AmbiencePreset, CharacterCard, PlayLine, PlaySession, PlayTurn, PlaySpeechRecording } from '../../shared/types'
import { PLAY_CONTEXT_DEFAULT } from '../../shared/types'
import { clip, hashText, newId, sameName } from '../../shared/text'
import type { NovelCore, ProjectRuntime, TaskContext } from '../core'
import { asArray, asList, asRecord, asText, completeJson } from '../llm'
import { encodeWav } from '../media/wav'
import type { Project } from '../project'
import { ProjectError } from '../project'
import { directorSystem, directorTask, novelizeSystem } from '../prompts'
import { L, promptLanguage, renderStyle, withStyleExtra } from '../render'
import { AMBIENCE, audiblePerformance, earsFor, openCast, requireSpeech, retakesOf, speakChecked, speechRequest, voiceBank, voiceFor, speakerCard, readAuthorizedAudio, writeAuthorizedAudio, sha256 } from './audio'
import { KeyedMutex } from '../util/async'
import type { SpeechRecipe } from '../speech/recipe.mjs'
import { resolveSpeechRecipe, canonical } from '../speech/recipe.mjs'
import { synthesizeInteractive } from '../speech/interactive.mjs'
import { withoutPitch } from '../pitch/projection.mjs'
import { nativeCastChoice } from '../speech/casting.mjs'
import { scheduleDigest } from './digest'
import { artDirectionOf, illustrate, renderImage } from './illustrate'
import { cleanProse } from './write'
import { pictureSize } from '../../shared/art'

const AMBIENCE_KEYS = Object.keys(AMBIENCE) as AmbiencePreset[]

export interface StartPlayParams {
  title?: string
  /** Chapter the scene branches from; canon through it is known. Defaults to the latest written chapter. */
  anchor?: string
  /** Character the human plays; omit to direct from outside. */
  player?: string
  cast: string[]
  location?: string
  situation: string
  tone?: string
}

async function requireSession(project: Project, id: string): Promise<PlaySession> {
  const session = await project.playSession(id)
  if (session === undefined) throw new ProjectError('novel/not-found', `no interlude "${id}"`)
  return session
}

function transcriptOf(session: PlaySession, characters: CharacterCard[], zh: boolean, maxChars = 9000): string {
  const playerName = characters.find(card => card.id === session.player)?.name
  const blocks = session.turns.map((turn) => {
    const parts: string[] = []
    if (turn.input !== undefined) {
      const who = playerName ?? (zh ? '导演' : 'Director')
      const verb = turn.input.kind === 'do' ? (zh ? '（行动）' : ' (action)') : turn.input.kind === 'direct' ? (zh ? '（指示）' : ' (direction)') : ''
      parts.push(`▶ ${who}${verb}${zh ? '：' : ': '}${turn.input.text}`)
    }
    if (turn.narration !== undefined && turn.narration.length > 0) parts.push(turn.narration)
    for (const line of turn.lines) parts.push(`${line.speaker}${line.action !== undefined ? `（${line.action}）` : ''}${zh ? '：' : ': '}${line.text}`)
    return parts.join('\n')
  })
  // The opening and the recent turns matter most; the middle of a long scene is elided.
  let text = blocks.join('\n\n')
  if (text.length > maxChars && blocks.length > 8) {
    const head = blocks.slice(0, 2).join('\n\n')
    const tail: string[] = []
    let length = head.length
    for (let i = blocks.length - 1; i >= 2 && length + blocks[i]!.length < maxChars; i--) {
      tail.unshift(blocks[i]!)
      length += blocks[i]!.length
    }
    text = `${head}\n\n${zh ? '……（中间若干回合略）……' : '… (turns omitted) …'}\n\n${tail.join('\n\n')}`
  }
  return text
}

async function runTurn(core: NovelCore, runtime: ProjectRuntime, session: PlaySession, input: PlayTurn['input'] | undefined, task: TaskContext): Promise<PlayTurn> {
  const { project } = runtime
  const manifest = await project.manifest()
  const lang = promptLanguage(manifest.language)
  const characters = await project.characters()
  const route = await core.route('director', runtime, task)
  const anchor = session.anchorChapter !== undefined ? await project.findChapter(session.anchorChapter) : undefined
  const pack = await core.pack(runtime, route, {
    purpose: 'play',
    ...(anchor !== undefined ? { canonThrough: anchor.index } : {}),
    brief: `${session.situation}\n${session.location ?? ''}\n${input?.text ?? ''}`,
    characters: [...session.cast, ...(session.player !== undefined ? [session.player] : [])],
    // A turn has to come back while the player waits: it carries what the author set for a turn, not what the model could read.
    limit: (await core.settingsOf(runtime)).context.playTokens ?? PLAY_CONTEXT_DEFAULT,
    ...(task.signal !== undefined ? { signal: task.signal } : {}),
  })
  const player = characters.find(card => card.id === session.player)
  const base = { lang, language: manifest.language, title: manifest.title }
  const state = session.state !== undefined ? Object.entries(session.state).map(([key, value]) => `${key}: ${value}`).join('\n') : undefined
  const { value } = await completeJson(core.llm, {
    route,
    system: await (async () => { const style = await project.activeStyle(); return withStyleExtra(directorSystem({ ...base, style: renderStyle(style, lang), ...(player !== undefined ? { player: player.name } : {}) }), style, lang, true) })(),
    prompt: directorTask({
      ...base,
      context: pack.text,
      situation: [session.situation, session.location !== undefined ? `${L(lang, '地点', 'Location')}: ${session.location}` : undefined, session.tone !== undefined ? `${L(lang, '基调', 'Tone')}: ${session.tone}` : undefined].filter(Boolean).join('\n'),
      transcript: transcriptOf(session, characters, lang === 'zh'),
      ambience: AMBIENCE_KEYS.join(', '),
      ...(state !== undefined ? { state } : {}),
      ...(input !== undefined ? { input: input.text } : {}),
    }),
    ...(task.signal !== undefined ? { signal: task.signal } : {}),
    validate: (raw) => {
      const record = asRecord(raw)
      if (asText(record.narration) === undefined && asArray(record.lines).length === 0) throw new Error('the turn has neither narration nor lines')
      return record
    },
  })
  const lines: PlayLine[] = []
  for (const raw of asArray(value.lines)) {
    const item = asRecord(raw)
    const speaker = asText(item.speaker)
    const text = asText(item.text)
    if (speaker === undefined || text === undefined) continue
    const card = characters.find(candidate => sameName(candidate.name, speaker) || candidate.aliases?.some(alias => sameName(alias, speaker)) === true)
    // The player's character is never voiced by the director, whatever the model tried.
    if (card !== undefined && card.id === session.player) continue
    const emotion = asText(item.emotion)
    const action = asText(item.action)
    lines.push({
      speaker: card?.name ?? speaker,
      ...(card !== undefined ? { character: card.id } : {}),
      text: text.replace(/^["“「『]+|["”」』]+$/g, ''),
      ...(emotion !== undefined ? { emotion } : {}),
      ...(action !== undefined ? { action } : {}),
    })
  }
  const sceneRaw = asRecord(value.scene)
  const ambience = asText(sceneRaw.ambience) as AmbiencePreset | undefined
  const scene: NonNullable<PlayTurn['scene']> = {
    ...(asText(sceneRaw.location) !== undefined ? { location: asText(sceneRaw.location)! } : {}),
    ...(asText(sceneRaw.time) !== undefined ? { time: asText(sceneRaw.time)! } : {}),
    ...(asText(sceneRaw.mood) !== undefined ? { mood: asText(sceneRaw.mood)! } : {}),
    ...(ambience !== undefined && AMBIENCE_KEYS.includes(ambience) ? { ambience } : {}),
  }
  const narration = asText(value.narration)
  const stateRaw = asRecord(value.state)
  const nextState: Record<string, string | number> = { ...session.state }
  for (const [key, entry] of Object.entries(stateRaw)) {
    if (typeof entry === 'string' || typeof entry === 'number') nextState[key.slice(0, 40)] = typeof entry === 'string' ? entry.slice(0, 120) : entry
  }
  const turn: PlayTurn = {
    id: newId('t'),
    ...(input !== undefined ? { input } : {}),
    ...(narration !== undefined ? { narration } : {}),
    lines,
    choices: asList(value.choices).slice(0, 4),
    ...(Object.keys(scene).length > 0 ? { scene } : {}),
    ...(value.ended === true ? { ended: true } : {}),
    createdAt: new Date().toISOString(),
  }
  await playSpeechLocks.run(`${project.root}|${session.id}`, async () => {
    const fresh = await requireSession(project, session.id)
    if (JSON.stringify(fresh.turns.map(turn => turn.id)) !== JSON.stringify(session.turns.map(turn => turn.id))) throw new Error('play: session changed while directing the next turn')
    const updated: PlaySession = { ...fresh, turns: [...fresh.turns, turn], ...(Object.keys(nextState).length > 0 ? { state: nextState } : {}) }
    await project.savePlaySession(updated)
  })
  return turn
}

/** Set up an interlude and play its opening turn. */
export async function startPlay(core: NovelCore, runtime: ProjectRuntime, params: StartPlayParams, task: TaskContext): Promise<PlaySession> {
  const { project } = runtime
  const manifest = await project.manifest()
  const zh = promptLanguage(manifest.language) === 'zh'
  if (params.situation.trim().length === 0) throw new ProjectError('novel/invalid', 'an interlude needs a starting situation')
  const cast: string[] = []
  for (const ref of params.cast) {
    const card = await project.findCharacter(ref)
    if (card === undefined) throw new ProjectError('novel/not-found', `no character matches "${ref}"`)
    if (!cast.includes(card.id)) cast.push(card.id)
  }
  const player = params.player !== undefined && params.player.trim().length > 0 ? await project.findCharacter(params.player) : undefined
  if (params.player !== undefined && params.player.trim().length > 0 && player === undefined) throw new ProjectError('novel/not-found', `no character matches "${params.player}"`)
  let anchor = params.anchor !== undefined ? await project.findChapter(params.anchor) : undefined
  if (params.anchor !== undefined && anchor === undefined) throw new ProjectError('novel/not-found', `no chapter matches "${params.anchor}"`)
  if (anchor === undefined) {
    const written = (await project.chapterInfos()).filter(info => info.hasText).at(-1)
    anchor = written !== undefined ? await project.findChapter(written.id) : undefined
  }
  const now = new Date().toISOString()
  const session: PlaySession = {
    schema: 1,
    id: newId('play'),
    title: params.title?.trim() || clip(params.situation, 24, '…') || (zh ? '幕间' : 'Interlude'),
    createdAt: now,
    updatedAt: now,
    ...(anchor !== undefined ? { anchorChapter: anchor.plan.id } : {}),
    ...(player !== undefined ? { player: player.id } : {}),
    cast: cast.filter(id => id !== player?.id),
    ...(params.location !== undefined && params.location.trim().length > 0 ? { location: params.location.trim() } : {}),
    situation: params.situation.trim(),
    ...(params.tone !== undefined && params.tone.trim().length > 0 ? { tone: params.tone.trim() } : {}),
    turns: [],
    outcome: 'open',
  }
  await project.savePlaySession(session)
  await runTurn(core, runtime, session, undefined, task)
  return await requireSession(project, session.id)
}

/** Play one turn from the human's input. */
export async function playTurn(core: NovelCore, runtime: ProjectRuntime, params: { session: string; kind?: NonNullable<PlayTurn['input']>['kind']; text: string }, task: TaskContext): Promise<{ session: PlaySession; turn: PlayTurn }> {
  const session = await requireSession(runtime.project, params.session)
  if (params.text.trim().length === 0) throw new ProjectError('novel/invalid', 'say or do something')
  const turn = await runTurn(core, runtime, session, { kind: params.kind ?? (session.player !== undefined ? 'say' : 'direct'), text: params.text.trim() }, task)
  return { session: await requireSession(runtime.project, session.id), turn }
}

/** Drop the last turn so the human can try something else. */
export async function rewindPlay(runtime: ProjectRuntime, id: string): Promise<PlaySession> {
  return await playSpeechLocks.run(`${runtime.project.root}|${id}`, async () => {
    const session = await requireSession(runtime.project, id)
    if (session.turns.length <= 1) return session
    const next: PlaySession = { ...session, turns: session.turns.slice(0, -1) }
    await runtime.project.savePlaySession(next)
    return next
  })
}

export async function setPlayOutcome(runtime: ProjectRuntime, id: string, outcome: NonNullable<PlaySession['outcome']>): Promise<PlaySession> {
  return await playSpeechLocks.run(`${runtime.project.root}|${id}`, async () => {
    const session = await requireSession(runtime.project, id)
    const next: PlaySession = { ...session, outcome }
    await runtime.project.savePlaySession(next)
    return next
  })
}

export interface PlaySpeechParams { session: string; turn: string; line: number }
export interface PlaySpeechPreview { recipe?: SpeechRecipe; revision: string; reusable: boolean; providerCalls: number; nativeEnabled: boolean; freshTakesAvailable: boolean; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution; sourceText: string; voice: string; model: string; baseDirection: string; baseRecipe: SpeechRecipe; source: PronunciationSource; context: ResolutionContext }
export interface PlaySpeechResult { path: string; selected?: boolean; candidate?: boolean; operationId?: string; takeId?: string }
const playSpeechLocks = new KeyedMutex()
const recordingOf = (turn: PlayTurn, index: number): PlaySpeechRecording | undefined => index < 0 ? turn.narrationSpeech : turn.lines[index]
const recordingIdentity = (value: PlaySpeechRecording | undefined): string => JSON.stringify([value?.audio ?? null, value?.rawAudio ?? null, value?.renderKey ?? null, value?.speechRecipeKey ?? null, value?.selectedTakeId ?? null, value?.speechProof ?? null])

/** Resolve a native interactive request without buying or changing a take. */
export async function previewPlaySpeech(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams): Promise<PlaySpeechPreview> {
  const session = await requireSession(runtime.project, params.session)
  const turn = session.turns.find(candidate => candidate.id === params.turn)
  const saved = params.line < 0 ? undefined : turn?.lines[params.line]
  if (!turn || params.line >= 0 && !saved) throw new ProjectError('novel/not-found', 'no such line')
  const native = await core.ensureNativeSpeech(runtime)
  if (!native) throw new Error('speech: enable native Cloud before previewing interactive speech')
  const settings = (await core.settingsOf(runtime)).tts
  const line = saved === undefined ? { kind: 'narration', text: turn.narration ?? '' } : { kind: 'dialogue', speaker: saved.character, speakerName: saved.speaker, text: saved.text, direction: [saved.emotion, saved.action].filter(Boolean).join('，') }
  const choice = (await nativeCastChoice(runtime.project, settings, { lines: [line] }, line)).choice
  const characters = await runtime.project.characters()
  const card = saved?.character ? characters.find(card => card.id === saved.character) : saved ? speakerCard(characters, saved.speaker) : undefined
  const defined = (value: Record<string, unknown>): any => Object.fromEntries(Object.entries(value).filter(([, value]) => value !== undefined && value !== null))
  const baseRecipe = resolveSpeechRecipe({ projectId: runtime.project.root, cloudProject: native.cloudProject, model: settings.nativeCloud?.model, sourceText: line.text, voice: choice.voice ?? settings.narratorVoice ?? 'Kore', projectDefaults: defined({ instructions: settings.deliveryInstructions, delivery: settings.delivery }), ...(card ? { profile: card.voiceProfile ?? {} } : !saved ? { narrator: defined({ instructions: settings.narratorInstructions, delivery: settings.narratorDelivery }) } : { profile: {} }), lineDelivery: line.direction ? { mode: 'append', value: { text: line.direction } } : { mode: 'inherit' } })
  const source: PronunciationSource = { type: 'play', id: session.id, lineId: `${turn.id}:${params.line}` }
  const context: ResolutionContext = { language: (await runtime.project.manifest()).language, ...(!saved ? { speaker: { type: 'narrator' as const, id: 'narrator' as const } } : saved.character ? { speaker: { type: 'character' as const, id: saved.character } } : {}) }
  const { recipe, pronunciation } = await resolvePronunciationRecipe(runtime.project, baseRecipe, { source, context })
  const revision = createHash('sha256').update(canonical({ session: session.id, turn: turn.id, index: params.line, line: Object.fromEntries(Object.entries(line).filter(([, value]) => value !== undefined)), recipeKey: recipe?.recipeKey ?? baseRecipe.recipeKey, ...(!recipe ? { pronunciationBlocked: true } : {}) })).digest('hex')
  return { ...(recipe ? native.operations.preview(recipe) : { reusable: false, providerCalls: 0 }), recipe, revision, nativeEnabled: true, freshTakesAvailable: !!recipe, status: pronunciation.status, pronunciation, sourceText: line.text, voice: baseRecipe.voice, model: baseRecipe.model, baseDirection: baseRecipe.effectiveStyle, baseRecipe, source, context }
}

/** Verify durable scope, current source/delivery, selected take and both raw copies.
 * This helper never prepares an intent, acquires credentials or calls a provider. */
async function verifyPlayRecording(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams, expected: PlaySpeechRecording, allowRecordedGuidance = false): Promise<void> {
  const native = await core.ensureNativeSpeech(runtime)
  const proof = expected.speechProof
  const current = await requireSession(runtime.project, params.session)
  const turn = current.turns.find(turn => turn.id === params.turn)
  const saved = turn && recordingOf(turn, params.line)
  if (!native || !proof || !turn || recordingIdentity(saved) !== recordingIdentity(expected)) throw new Error('speech: interactive selection changed or has no native proof')
  const operation = native.journal.getOperation(proof.operationId)
  const raw = expected.rawAudio
  if (!operation || operation.state !== 'completed' || operation.projectId !== runtime.project.root || operation.chapterId !== `play:${params.session}` || operation.lineId !== `${params.turn}:${params.line}` || operation.takeId !== expected.selectedTakeId || operation.intent?.expectedRevision !== proof.revision || operation.intent?.expectedRecipeKey !== expected.speechRecipeKey || operation.recipeKey !== expected.speechRecipeKey || expected.renderKey !== operation.recipeKey || raw !== `assets/audio/play/${params.session}/${operation.takeId}.wav` || expected.audio !== raw || operation.artifact?.rawSha256 !== proof.rawSha256) throw new Error('speech: interactive recording provenance is unproven')
  const preview = await previewPlaySpeech(core, runtime, params)
  if (preview.revision !== proof.revision || preview.recipe?.recipeKey !== expected.speechRecipeKey) {
    if (!allowRecordedGuidance || !recordedPronunciationBaseCompatible(operation.recipe, preview.baseRecipe, preview.context.speaker, preview.source)) throw new Error('speech: interactive recording is historical; explicitly preview a new recording')
    // Reconstruct the recorded revision with today's exact source/owner fields and the frozen recorded wire key.
    const savedLine = params.line < 0 ? undefined : turn.lines[params.line]
    const sourceLine = savedLine === undefined ? { kind: 'narration', text: turn.narration ?? '' } : { kind: 'dialogue', speaker: savedLine.character, speakerName: savedLine.speaker, text: savedLine.text, direction: [savedLine.emotion, savedLine.action].filter(Boolean).join('，') }
    const recordedRevision = createHash('sha256').update(canonical({ session: current.id, turn: turn.id, index: params.line, line: Object.fromEntries(Object.entries(sourceLine).filter(([, value]) => value !== undefined)), recipeKey: operation.recipeKey })).digest('hex')
    if (recordedRevision !== proof.revision) throw new Error('speech: interactive recorded source or owner changed')
  }
  const [published, immutable] = await Promise.all([readAuthorizedAudio(runtime.project, raw, { baseline: true }), native.operations.verify(operation)])
  if (sha256(published) !== proof.rawSha256 || sha256(immutable) !== proof.rawSha256) throw new Error('speech: interactive raw recording hash mismatch')
}

async function projectPlayRecording(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams, recording: PlaySpeechRecording, signal?: AbortSignal, allowRecordedGuidance = false): Promise<string> {
  await verifyPlayRecording(core, runtime, params, recording, allowRecordedGuidance)
  const session = await requireSession(runtime.project, params.session)
  const turn = session.turns.find(turn => turn.id === params.turn)!
  const saved = params.line < 0 ? undefined : turn.lines[params.line]
  const result = await audiblePerformance(core, runtime, {
    id: `${turn.id}:${params.line}`, kind: saved ? 'dialogue' : 'narration',
    ...(saved?.character ? { speaker: saved.character } : {}), ...(saved?.speaker ? { speakerName: saved.speaker } : {}),
    text: saved?.text ?? turn.narration ?? '', audio: recording.rawAudio, rawAudio: recording.rawAudio,
    renderKey: recording.renderKey, speechRecipeKey: recording.speechRecipeKey,
  }, { signal, legacyRecipeKey: recording.renderKey, recheck: async () => { try { await verifyPlayRecording(core, runtime, params, recording, allowRecordedGuidance); return true } catch { return false } } })
  await verifyPlayRecording(core, runtime, params, recording, allowRecordedGuidance)
  return result.audio ?? recording.rawAudio!
}

/** Read-only audible DTO: canonical session assets always remain raw. A pitch
 * change is resolved again on every read; an invalid proof never falls back to
 * buying speech or silently substituting the unshifted recording. */
export async function audiblePlaySession(core: NovelCore, runtime: ProjectRuntime, session: PlaySession, { signal, viewOnly = true }: { signal?: AbortSignal; viewOnly?: boolean } = {}): Promise<PlaySession> {
  const turns: PlayTurn[] = []
  for (const turn of session.turns) {
    const projected: PlayTurn = { ...turn, lines: turn.lines.map(line => ({ ...line })) }
    for (let index = -1; index < turn.lines.length; index++) {
      const recording = recordingOf(turn, index)
      if (!recording?.speechProof) continue
      try {
        const audio = await projectPlayRecording(core, runtime, { session: session.id, turn: turn.id, line: index }, recording, signal, viewOnly)
        if (index < 0) projected.narrationAudio = audio
        else projected.lines[index]!.audio = audio
      } catch (error) {
        if (!viewOnly || signal?.aborted) throw error
        if (index < 0) delete projected.narrationAudio
        else delete projected.lines[index]!.audio
      }
    }
    turns.push(projected)
  }
  return { ...session, turns }
}

// Ignore local render controls, but bind the historical source/owner, provider,
// voice/direction/sample choice and synthesis configuration to its original scope.
async function legacyPlayBinding(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams, expectedProfile?: string): Promise<string> {
  const session = await requireSession(runtime.project, params.session)
  const turn = session.turns.find(turn => turn.id === params.turn)
  const line = params.line < 0 ? undefined : turn?.lines[params.line]
  if (!turn || (params.line >= 0 && !line)) throw new Error('speech: interactive source disappeared')
  const settings = (await core.settingsOf(runtime)).tts
  const characters = await runtime.project.characters()
  const source = line ? { kind: 'dialogue' as const, speaker: line.character, speakerName: line.speaker, text: line.text, direction: [line.emotion, line.action].filter(Boolean).join('，') || undefined } : { kind: 'narration' as const, text: turn.narration ?? '' }
  const cast = await openCast(runtime.project, settings)
  const choice = voiceFor(source, characters, settings, cast.taken, cast.extras)
  if (expectedProfile !== undefined && JSON.stringify(withoutPitch({ settings, characters, choice, source: line ? [line.speaker, line.character, line.text, line.emotion, line.action] : turn.narration })) !== expectedProfile) throw new Error('speech: legacy interactive voice changed before recording')
  const sampleHash = choice.sample ? sha256(await readAuthorizedAudio(runtime.project, choice.sample, { baseline: true })) : null
  return hashText(JSON.stringify(withoutPitch({ scope: [params.session, params.turn, params.line], source, settings, characters, choice, sampleHash, language: (await runtime.project.manifest()).language })))
}

async function projectLegacyPlayRecording(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams, line: PlayLine, signal?: AbortSignal): Promise<string> {
  const proof = line.legacySpeechProof
  // Older cached audio remains playable at zero, but cannot acquire provenance
  // from today's settings merely because its voice happens to match.
  const recheck = async (): Promise<boolean> => {
    const current = (await requireSession(runtime.project, params.session)).turns.find(turn => turn.id === params.turn)?.lines[params.line]
    return !!proof && current?.audio === proof.asset && line.audio === proof.asset && JSON.stringify(current.legacySpeechProof) === JSON.stringify(proof)
      && await legacyPlayBinding(core, runtime, params) === proof.binding
      && sha256(await readAuthorizedAudio(runtime.project, proof.asset, { baseline: true })) === proof.rawSha256
  }
  if (proof && !await recheck()) throw new Error('speech: legacy interactive recording provenance is unproven')
  const projected = await audiblePerformance(core, runtime, { id: `${params.turn}:${params.line}`, kind: 'dialogue', speaker: line.character, speakerName: line.speaker, text: line.text, audio: line.audio, rawAudio: line.audio, renderKey: proof?.recipeKey }, { signal, legacyRecipeKey: proof?.recipeKey, recheck })
  if (proof && !await recheck()) throw new Error('speech: legacy interactive recording changed during projection')
  return projected.audio ?? line.audio!
}

/** Voice one line of a turn on demand; rendered audio is cached on the turn. */
export async function voicePlayLine(core: NovelCore, runtime: ProjectRuntime, params: PlaySpeechParams & { intentId?: string; expectedRevision?: string; expectedRecipeKey?: string }, task: TaskContext): Promise<PlaySpeechResult> {
  const { project } = runtime
  const session = await requireSession(project, params.session)
  const turn = session.turns.find(candidate => candidate.id === params.turn)
  // line -1 addresses the narration.
  const line = params.line < 0 ? undefined : turn?.lines[params.line]
  if (turn === undefined || (params.line >= 0 && line === undefined)) throw new ProjectError('novel/not-found', 'no such line')
  const settings = (await core.settingsOf(runtime)).tts
  if (settings.provider === 'gemini' && settings.nativeCloud?.enabled) {
    const initialRecording = recordingOf(turn, params.line)
    if (!params.intentId && initialRecording?.speechProof) return { path: await projectPlayRecording(core, runtime, params, initialRecording, task.signal, true), selected: true }
    const preview = await previewPlaySpeech(core, runtime, params)
    requireReadyPronunciation(preview.pronunciation)
    if (!preview.recipe) throw new Error('speech: pronunciation review required before generating')
    if (!params.intentId || params.expectedRevision !== preview.revision || params.expectedRecipeKey !== preview.recipe.recipeKey) throw new Error('speech: preview interactive speech and confirm its current revision before generating')
    if (project.sealed) throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book')
    const binding = preview.revision
    const initialSelection = recordingIdentity(initialRecording)
    const revalidate = async (): Promise<boolean> => { try { return (await previewPlaySpeech(core, runtime, params)).revision === binding } catch { return false } }
    const castLine = line ? { kind: 'dialogue', speaker: line.character, speakerName: line.speaker, text: line.text, direction: [line.emotion, line.action].filter(Boolean).join('，') } : { kind: 'narration', text: turn.narration ?? '' }
    await nativeCastChoice(project, settings, { lines: [castLine] }, castLine, { persist: true })
    if (!await revalidate()) throw new Error('speech: interactive source or casting changed before dispatch; preview again')
    const result = await synthesizeInteractive(core, runtime, { intentId: params.intentId, sessionId: session.id, turnId: turn.id, lineIndex: params.line, binding, baseDirection: preview.baseDirection, source: preview.source, context: preview.context, expectedNativeRecipeKey: preview.recipe.recipeKey, request: { voice: preview.recipe.voice, text: preview.recipe.sourceText, direction: preview.recipe.effectiveStyle }, revalidate, signal: task.signal })
    const native = await core.ensureNativeSpeech(runtime)
    const immutable = native && await native.operations.verify(result.operation)
    if (!immutable || sha256(immutable) !== result.operation.artifact.rawSha256 || sha256(result.bytes) !== result.operation.artifact.rawSha256) throw new Error('speech: interactive immutable response hash mismatch')
    const path = `assets/audio/play/${session.id}/${result.operation.takeId}.wav`
    let existing: Buffer | undefined
    try { existing = await readAuthorizedAudio(project, path, { baseline: true }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (existing && sha256(existing) !== result.operation.artifact.rawSha256) throw new Error('speech: immutable interactive asset collision')
    if (!existing) await writeAuthorizedAudio(project, path, immutable)
    const recording: PlaySpeechRecording = {
      audio: path, rawAudio: path, renderKey: result.operation.recipeKey,
      speechRecipeKey: result.operation.recipeKey, selectedTakeId: result.operation.takeId,
      speechProof: { operationId: result.operation.operationId, rawSha256: result.operation.artifact.rawSha256, revision: binding },
    }
    const selected = await playSpeechLocks.run(`${project.root}|${session.id}`, async () => {
      if (!await revalidate()) return false
      const fresh = await requireSession(project, session.id)
      const currentTurn = fresh.turns.find(turn => turn.id === params.turn)
      if (!currentTurn || recordingIdentity(recordingOf(currentTurn, params.line)) !== initialSelection) return false
      if (sha256(await readAuthorizedAudio(project, path, { baseline: true })) !== recording.speechProof!.rawSha256) throw new Error('speech: interactive raw asset changed before selection')
      await project.savePlaySession({ ...fresh, turns: fresh.turns.map(turn => turn.id !== params.turn ? turn : params.line < 0 ? { ...turn, narrationAudio: path, narrationSpeech: recording } : { ...turn, lines: turn.lines.map((entry, index) => index === params.line ? { ...entry, ...recording } : entry) }) })
      return true
    })
    // A response whose source/selection changed remains an immutable candidate.
    // It is never attached to newer text or substituted into the audible DTO.
    if (!selected) return { path, selected: false, candidate: true, operationId: result.operation.operationId, takeId: result.operation.takeId }
    return { path: await projectPlayRecording(core, runtime, params, recording, task.signal), selected: true, candidate: false, operationId: result.operation.operationId, takeId: result.operation.takeId }
  }
  if (line?.audio !== undefined) {
    return { path: await projectLegacyPlayRecording(core, runtime, params, line, task.signal) }
  }
  const provider = await requireSpeech(core, runtime)
  const manifest = await project.manifest()
  const characters = await project.characters()
  const profileBinding = JSON.stringify({ settings, characters })
  const text = line?.text ?? turn.narration ?? ''
  if (text.length === 0) throw new ProjectError('novel/empty', 'nothing to speak')
  // The interlude speaks with the book's voices: whoever was cast for the audio drama sounds the same here.
  const cast = await openCast(project, settings)
  const baseChoice = voiceFor(
    line === undefined ? { kind: 'narration' } : { kind: 'dialogue', ...(line.character !== undefined ? { speaker: line.character } : {}), speakerName: line.speaker, ...(line.emotion !== undefined || line.action !== undefined ? { direction: [line.emotion, line.action].filter(Boolean).join('，') } : {}) },
    characters,
    settings,
    cast.taken,
    cast.extras,
  )
  const choice = await preparePronunciationChoice(project, settings, baseChoice, { kind: line ? 'dialogue' : 'narration', text, ...(line?.character ? { speaker: line.character } : {}) }, { source: { type: 'play', id: session.id, lineId: `${turn.id}:${params.line}` }, context: { language: manifest.language, ...(!line ? { speaker: { type: 'narrator' as const, id: 'narrator' as const } } : line.character ? { speaker: { type: 'character' as const, id: line.character } } : {}) } })
  const key = hashText([settings.provider, choice.voice ?? '', choice.direction ?? '', text].join('|')).slice(0, 10)
  const relative = `audio/play/${session.id}/${key}.wav`
  // Bind source/voice evidence to the base choice; the recipe key below retains the actual guided direction.
  const binding = await legacyPlayBinding(core, runtime, params, JSON.stringify(withoutPitch({ settings, characters, choice: baseChoice, source: line ? [line.speaker, line.character, line.text, line.emotion, line.action] : turn.narration })))
  let legacySpeechProof: PlaySpeechRecording['legacySpeechProof']
  if (!(await project.has(`assets/${relative}`))) {
    const ears = await earsFor(core, runtime)
    const reference = voiceBank(core, runtime, provider, settings, manifest.language, task.signal, undefined, ears)
    // A turn is waited for: one retake at most.
    const take = await speakChecked(provider, await speechRequest(choice, text, manifest.language, reference, task.signal), { ears, retakes: Math.min(1, retakesOf(settings)) })
    const bytes = Buffer.from(encodeWav(take.audio))
    await project.writeAsset(relative, bytes)
    legacySpeechProof = { binding, recipeKey: hashText([settings.provider, choice.voice ?? '', choice.direction ?? '', text].join('|')), rawSha256: sha256(bytes), asset: `assets/${relative}` }
  }
  await cast.save().catch(() => {})
  const path = `assets/${relative}`
  if (line !== undefined) await playSpeechLocks.run(`${project.root}|${session.id}`, async () => {
    const fresh = await requireSession(project, session.id)
    const source = (entry: PlayLine): string => JSON.stringify([entry.speaker, entry.character, entry.text, entry.emotion, entry.action])
    await project.savePlaySession({
      ...fresh,
      turns: fresh.turns.map(candidate => candidate.id !== turn.id ? candidate : { ...candidate, lines: candidate.lines.map((entry, index) => index === params.line && !entry.audio && source(entry) === source(line) ? { ...entry, audio: path, ...(legacySpeechProof ? { legacySpeechProof } : {}) } : entry) }),
    })
  })
  if (line !== undefined) {
    const saved = (await requireSession(project, session.id)).turns.find(candidate => candidate.id === turn.id)?.lines[params.line]
    if (!saved || saved.audio !== path) throw new Error('speech: interactive source or selection changed')
    return { path: await projectLegacyPlayRecording(core, runtime, params, saved, task.signal) }
  }
  const legacyRecipeKey = hashText([settings.provider, choice.voice ?? '', choice.direction ?? '', text].join('|'))
  const projected = await audiblePerformance(core, runtime, { id: `${turn.id}:${params.line}`, kind: 'narration', text, audio: path, rawAudio: path, renderKey: legacyRecipeKey }, { signal: task.signal, legacyRecipeKey, recheck: async () => {
    if (JSON.stringify({ settings: (await core.settingsOf(runtime)).tts, characters: await project.characters() }) !== profileBinding) return false
    const current = (await requireSession(project, session.id)).turns.find(candidate => candidate.id === turn.id)
    return !!current && current.narration === turn.narration
  } })
  return { path: projected.audio ?? path }
}

/** Paint the background of a turn's scene; one picture per location is reused across turns. */
export async function paintPlayScene(core: NovelCore, runtime: ProjectRuntime, params: { session: string; turn: string }, task: TaskContext): Promise<{ path: string }> {
  const { project } = runtime
  const session = await requireSession(project, params.session)
  const at = session.turns.findIndex(candidate => candidate.id === params.turn)
  if (at < 0) throw new ProjectError('novel/not-found', 'no such turn')
  // The scene in force is the latest one declared at or before this turn.
  let sceneTurn = at
  while (sceneTurn > 0 && session.turns[sceneTurn]!.scene?.location === undefined) sceneTurn--
  const scene = session.turns[sceneTurn]!.scene
  const location = scene?.location ?? session.location ?? session.situation
  const existing = session.turns.slice(0, at + 1).reverse().find(turn => turn.scene?.background !== undefined && (turn.scene.location ?? '') === (scene?.location ?? ''))?.scene?.background
  if (existing !== undefined) return { path: existing }
  const manifest = await project.manifest()
  const lang = promptLanguage(manifest.language)
  const world = await project.world()
  const entry = world.find(candidate => sameName(candidate.name, location) || location.includes(candidate.name))
  const art = await artDirectionOf(core, runtime, { pin: true })
  const subject = [
    L(lang, '视觉小说背景图，无人物，横幅', 'visual-novel background, no people, landscape'),
    entry?.visualPrompt ?? location,
    scene?.time,
    scene?.mood,
  ].filter(Boolean).join(lang === 'zh' ? '，' : ', ')
  const info = await renderImage(core, runtime, {
    subject,
    kind: 'background',
    target: session.id,
    // The backdrop of an interlude is a stage like a panel is.
    size: pictureSize((await core.imageOf(runtime)), 'panel'),
    name: `bg-${session.id}`,
    record: false,
    art,
    // A place with reference art keeps its look when the time of day or the mood changes.
    ...(entry?.visualImage !== undefined ? { references: [{ path: entry.visualImage, label: L(lang, `场所「${entry.name}」`, `the place "${entry.name}"`) }] } : {}),
  }, task)
  await playSpeechLocks.run(`${project.root}|${session.id}`, async () => {
    const fresh = await requireSession(project, session.id)
    await project.savePlaySession({
      ...fresh,
      turns: fresh.turns.map(turn => turn.id === session.turns[sceneTurn]?.id ? { ...turn, scene: { ...turn.scene, background: info.path } } : turn),
    })
  })
  return { path: info.path }
}

/** Make sure a character has a portrait for the stage. @returns the portrait path. */
export async function ensurePortrait(core: NovelCore, runtime: ProjectRuntime, ref: string, task: TaskContext): Promise<{ path: string }> {
  const { project } = runtime
  const card = await project.findCharacter(ref)
  if (card === undefined) throw new ProjectError('novel/not-found', `no character matches "${ref}"`)
  if (card.visual?.portrait !== undefined && await project.has(card.visual.portrait)) return { path: card.visual.portrait }
  // The same portrait the gallery draws — anchor, sheet reference, the book's art direction and avoid list — but plain:
  // on the stage it is a figure standing before a backdrop of its own, and a turn of the play does not wait for a scene to be picked.
  const info = await illustrate(core, runtime, { kind: 'portrait', target: card.id, plain: true }, task)
  return { path: info.path }
}

/**
 * Rewrite an interlude as a chapter of prose and add it to the book — after the
 * chapter it branched off (`as: 'chapter'`, the default), or as the first
 * chapter of a line of the plot of its own that leaves there (`as: 'line'`):
 * what was played is then another way the story goes, beside the one written.
 * @param params.choice - `line`: what is decided to go this way; the player's first move when left out.
 */
export async function novelizePlay(core: NovelCore, runtime: ProjectRuntime, params: { session: string; title?: string; after?: string; as?: 'chapter' | 'line'; choice?: string }, task: TaskContext): Promise<{ chapterId: string; title: string; words: number; line?: { id: string; title: string } }> {
  const { project } = runtime
  const session = await requireSession(project, params.session)
  if (session.turns.length === 0) throw new ProjectError('novel/empty', 'the interlude has no turns')
  const manifest = await project.manifest()
  const lang = promptLanguage(manifest.language)
  const characters = await project.characters()
  const route = await core.route('writer', runtime, task)
  const anchor = session.anchorChapter !== undefined ? await project.findChapter(session.anchorChapter) : undefined
  const pack = await core.pack(runtime, route, {
    purpose: 'draft',
    ...(anchor !== undefined ? { canonThrough: anchor.index } : {}),
    ...(anchor?.line !== undefined ? { line: anchor.line } : {}),
    brief: session.situation,
    characters: [...session.cast, ...(session.player !== undefined ? [session.player] : [])],
    ...(task.signal !== undefined ? { signal: task.signal } : {}),
  })
  const transcript = transcriptOf(session, characters, lang === 'zh', 40_000)
  const base = { lang, language: manifest.language, title: manifest.title }
  const response = await core.llm.complete({
    route,
    system: await (async () => { const style = await project.activeStyle(); return withStyleExtra(novelizeSystem({ ...base, style: renderStyle(style, lang) }), style, lang) })(),
    ...(pack.stable.length > 0 ? { stable: pack.stable } : {}),
    prompt: `${pack.rest}\n\n---\n## ${L(lang, '幕间情境', 'The interlude\'s situation')}\n\n${session.situation}\n\n## ${L(lang, '演出记录', 'The log')}\n\n${transcript}\n\n---\n${L(lang, '把这段演出改写成一章小说正文。', 'Rewrite this scene as one chapter of prose.')}`,
    ...(task.signal !== undefined ? { signal: task.signal } : {}),
    onText: (_delta, total) => { task.job?.rewrite(total) },
  })
  const text = cleanProse(response.text)
  if (text.length === 0) throw new ProjectError('novel/empty', L(lang, '写手模型的回复里没有正文（只有标题或空白）。请再试一次。', 'the writer model\'s reply held no prose (only a heading or blank lines) — try again'))
  const after = params.after !== undefined ? await project.findChapter(params.after) : anchor
  const title = params.title?.trim() || session.title
  // Played out as another way the story goes: a line of its own, leaving where the scene branched off.
  const firstMove = session.turns.find(turn => turn.input !== undefined)?.input?.text
  const choice = params.choice?.trim() || (firstMove !== undefined ? clip(firstMove.replace(/\s+/g, ' ').trim(), 80) : undefined)
  const line = params.as === 'line'
    ? await project.addLine({ title, ...(after !== undefined ? { from: after.plan.id } : {}), ...(choice !== undefined && choice.length > 0 ? { choice } : {}), premise: clip(session.situation, 200), origin: 'interlude', play: session.id })
    : undefined
  const plan = await project.addChapter({
    title,
    status: 'drafted',
    synopsis: session.situation,
    characters: [...new Set([...(session.player !== undefined ? [session.player] : []), ...session.cast])],
    ...(session.location !== undefined ? { location: session.location } : {}),
    notes: L(lang, `由幕间「${session.title}」改写`, `Novelized from the interlude "${session.title}"`),
  }, line !== undefined ? { line: line.id } : after !== undefined ? { after: after.plan.id } : {})
  const saved = await project.saveChapterText(plan.id, text, { snapshot: false, status: 'drafted' })
  await playSpeechLocks.run(`${project.root}|${session.id}`, async () => {
    await project.savePlaySession({ ...(await requireSession(project, session.id)), outcome: 'novelized', novelizedChapter: plan.id, ...(line !== undefined ? { novelizedLine: line.id } : {}) })
  })
  await scheduleDigest(core, runtime, plan.id, task)
  task.job?.result({ chapterId: plan.id })
  return { chapterId: plan.id, title, words: saved.words, ...(line !== undefined ? { line: { id: line.id, title: line.title } } : {}) }
}
