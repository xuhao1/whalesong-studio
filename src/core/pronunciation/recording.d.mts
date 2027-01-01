import type { NovelCore, ProjectRuntime } from '../core.js'
import type { Project } from '../project.js'
import type { AudioLine, AudioScript, CharacterCard, TtsSettings } from '../../shared/types.js'
import type { VoiceChoice } from '../pipelines/audio.js'
import type { NativeSpeechRuntime } from '../speech/runtime.mjs'
import type { PronunciationContext } from './dto.js'
import type { SpeechRecipe } from '../speech/recipe.mjs'
import type { PronunciationSource } from './dto.js'
export function recordedPronunciationBaseCompatible(recorded: SpeechRecipe, currentBase: SpeechRecipe, owner: PronunciationContext['speaker'], source: PronunciationSource): boolean
export interface PronunciationRecordingCertificate {schema: 1; rawAsset: string; rawSha256: string; renderKey: string; baseRenderKey: string; baseIdentity: string; sourceText: string; owner?: PronunciationContext['speaker']; pronunciationSnapshot: Record<string, unknown>}
export function capturePronunciationRecording(project: Project, settings: TtsSettings, choice: VoiceChoice, line: AudioLine, characters: CharacterCard[], asset: string, bytes: Uint8Array, renderKey: string, baseRenderKey: string): Promise<PronunciationRecordingCertificate>
export function verifiedLegacyPronunciationBaseline(project: Project, settings: TtsSettings, choice: VoiceChoice, line: AudioLine, characters: CharacterCard[]): Promise<boolean>
export function verifiedHistoricalPronunciationBaseline(core: NovelCore, runtime: ProjectRuntime, script: AudioScript, line: AudioLine, context: {nativeSpeech?: NativeSpeechRuntime}, owner?: {kind: 'narrator'} | {kind: 'character'; characterId: string}): Promise<boolean>
