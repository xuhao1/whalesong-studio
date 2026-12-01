import type { Project } from '../project.js'
import type { SpeechRecipe } from '../speech/recipe.mjs'
import type { PronunciationDocument, PronunciationOption, PronunciationResolution } from './dto.js'
import type { ResolutionContext } from './resolve.mjs'
export interface PronunciationUtteranceOptions {text?: string; source?: {type: string; id: string; chapterId?: string; lineId?: string; digest?: string}; context?: ResolutionContext; dictionary?: PronunciationDocument; selection?: {entryId: string; optionId: string; draft?: PronunciationOption}}
export function pronunciationForUtterance(project: Project, options: PronunciationUtteranceOptions & {text: string}): Promise<PronunciationResolution>
export function previewPronunciationResolution(project: Project, options: PronunciationUtteranceOptions): Promise<PronunciationResolution>
export function withLegacyPronunciationWarnings(baseStyle: string | undefined, resolution: PronunciationResolution): PronunciationResolution
export function requireReadyPronunciation(resolution: PronunciationResolution): PronunciationResolution
export function applyPronunciationRecipe<T extends SpeechRecipe>(recipe: T, resolution: PronunciationResolution): T
export function resolvePronunciationRecipe(project: Project, recipe: SpeechRecipe, options?: PronunciationUtteranceOptions): Promise<{recipe?: SpeechRecipe; pronunciation: PronunciationResolution}>
