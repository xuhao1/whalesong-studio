import type { NovelCore, ProjectRuntime, TaskContext } from '../core.js'
import type { PronunciationSampleParams, PronunciationSamplePreview, PronunciationSampleDTO } from './dto.js'
export function previewPronunciationSample(core: NovelCore, runtime: ProjectRuntime, params: PronunciationSampleParams): Promise<PronunciationSamplePreview>
export function generatePronunciationSample(core: NovelCore, runtime: ProjectRuntime, params: PronunciationSampleParams, task?: Partial<TaskContext>): Promise<{operation: import('../speech/operations.mjs').SpeechOperation; reused: boolean; samples: PronunciationSampleDTO[]; asset?: string; path?: string; duration?: number; candidate?: boolean; superseded?: boolean}>
