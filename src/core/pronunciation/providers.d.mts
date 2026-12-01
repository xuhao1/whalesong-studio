import type { Project } from '../project.js'
import type { TtsSettings, AudioLine } from '../../shared/types.js'
import type { VoiceChoice } from '../pipelines/audio.js'
import type { TtsProvider, TtsRequest } from '../media/tts.js'
import type { PronunciationDocument, PronunciationResolution, PronunciationSource } from './dto.js'
import type { ResolutionContext } from './resolve.mjs'
export const PRONUNCIATION_REQUEST: unique symbol
export const PRONUNCIATION_BEFORE_SEND: unique symbol
export function preparePronunciationChoice(project: Project, settings: TtsSettings, choice: VoiceChoice, line: string | Pick<AudioLine, 'text' | 'kind' | 'speaker'>, options?: {source?: PronunciationSource; context?: ResolutionContext; dictionary?: PronunciationDocument}): Promise<VoiceChoice>
export function pronunciationChoiceResolution(choice: VoiceChoice): PronunciationResolution | undefined
export function basePronunciationChoice(choice: VoiceChoice): VoiceChoice
export function bindPronunciationRequest<T extends TtsRequest>(choice: VoiceChoice, request: T): T
export function bindPreparedPronunciationRequest<T extends TtsRequest>(request: T, options: {project: Project; settings: TtsSettings; baseDirection?: string; source?: PronunciationSource; context?: ResolutionContext; pronunciation: PronunciationResolution}): T
export function preparePronunciationRequest(project: Project, settings: TtsSettings, request: TtsRequest): Promise<TtsRequest>
export function revalidatePronunciationRequest(request: TtsRequest): Promise<PronunciationResolution | undefined>
export function guardPronunciationProvider<T extends TtsProvider>(project: Project, settings: TtsSettings, provider: T): T
export function pronunciationAnchorTexts(language?: string): string[]
export function assertPronunciationAnchor(project: Project, settings: TtsSettings, options?: {language?: string}): Promise<void>
export function assertPronunciationDesignPreview(project: Project, request: {previewText?: string; language?: string}, settings?: TtsSettings): Promise<void>
