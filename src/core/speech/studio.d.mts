import type { NovelCore, ProjectRuntime, TaskContext } from '../core.js'
import type { Project } from '../project.js'
import type { AudioScript, AudioLine, TtsSettings, LineDelivery } from '../../shared/types.js'
import type { VoiceChoice } from '../pipelines/audio.js'
import type { SpeechRecipe } from './recipe.mjs'
import type { SpeechGenerationResult } from './operations.mjs'
import type { PronunciationDocument, PronunciationResolution } from '../pronunciation/dto.js'
export interface LineSpeechParams {chapter: string; line: string; draft?: {delivery?: LineDelivery; direction?: string}; expectedRevision?: string; expectedRecipeKey?: string; intentId?: string; mode?: 'reuse-or-generate' | 'new-take'}
export interface LineSpeechContext {project: Project; script: AudioScript; line: AudioLine; saved: AudioLine; settings: TtsSettings; choice: VoiceChoice; recipe?: SpeechRecipe; baseRecipe: SpeechRecipe; pronunciation: PronunciationResolution; revision: string; chapterId: string}
export function lineSpeechContext(core: NovelCore, runtime: ProjectRuntime, chapter: string, lineId: string, draft?: LineSpeechParams['draft'], options?: {dictionary?: PronunciationDocument}): Promise<LineSpeechContext>
export interface LineSpeechPreview {recipe?: SpeechRecipe; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution; sourceText: string; voice: string; model: string; reusable: boolean; providerCalls: number; revision: string; savedRevision: string; transport: string; freshTakesAvailable: boolean; draft: boolean; selectedTakeId?: string; historicalAudio: boolean; legacyAudio: boolean}
export function previewLineSpeech(core: NovelCore, runtime: ProjectRuntime, params: LineSpeechParams, options?: {dictionary?: PronunciationDocument}): Promise<LineSpeechPreview>
export function generateLineSpeech(core: NovelCore, runtime: ProjectRuntime, params: LineSpeechParams, signal?: AbortSignal, options?: {preSendGuard?: () => Promise<boolean>}): Promise<SpeechGenerationResult & {candidate?: boolean; superseded?: boolean; selected?: boolean; asset?: string}>
export function listLineTakes(core: NovelCore, runtime: ProjectRuntime, params: LineSpeechParams): Promise<{selectedTakeId?: string; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution; takes: {takeId: string; operationId: string; state: string; legacy: boolean; voice: string; model: string; deliverySnapshot: string; pronunciationSnapshot?: unknown; createdAt: string | number; compatible: boolean; selected: boolean; asset?: string}[]}>
export function selectLineTake(core: NovelCore, runtime: ProjectRuntime, params: LineSpeechParams & {takeId: string}): Promise<AudioScript | undefined>
export interface ChapterSpeechLine {lineId: string; expectedRevision: string; expectedRecipeKey?: string; reusable: boolean; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution; hasSelectedRecording: boolean}
export interface ChapterSpeechPreview {schemaVersion: 2; queueMode: 'unrecorded-only'; chapterId: string; status: 'ready' | 'blocked'; lines: ChapterSpeechLine[]; uncached: number; existingRecordings: number; historicalRecordings: number; legacyRecordings: number; nativeEnabled: boolean; providerCalls: number}
export function preflightChapterSpeech(core: NovelCore, runtime: ProjectRuntime, params: {chapter: string}): Promise<ChapterSpeechPreview>
export function generateChapterSpeech(core: NovelCore, runtime: ProjectRuntime, params: {chapter: string; intentId: string; lines: Pick<ChapterSpeechLine, 'lineId' | 'expectedRevision' | 'expectedRecipeKey'>[]}, task: TaskContext): Promise<{results: (SpeechGenerationResult & {lineId: string})[]; cancelled: boolean}>
export function saveLineDelivery(core: NovelCore, runtime: ProjectRuntime, params: LineSpeechParams & {delivery: LineDelivery}): Promise<LineSpeechPreview>
