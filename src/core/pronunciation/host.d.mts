import type { NovelCore, ProjectRuntime, TaskContext } from '../core.js'
import type { PronunciationReadResult, PronunciationCommand, PronunciationDocument, PronunciationScanResult, PronunciationSampleParams, PronunciationSamplePreview, PronunciationImportOptions } from './dto.js'
import type { PronunciationImportPreview } from './portable.mjs'
import type { PronunciationProposalResult } from './store.mjs'
import type { listPronunciationOccurrences } from './scan.mjs'
export type PronunciationHostJob = (runtime: ProjectRuntime, kind: 'audio', title: string, target: string | undefined, run: (task: TaskContext) => Promise<unknown>) => Promise<{jobId: string}>
export interface PronunciationHandlers {
  'pronunciation.read'(params: {root: string}): Promise<PronunciationReadResult>
  'pronunciation.command'(params: {root: string; command: PronunciationCommand}): Promise<{document: PronunciationDocument; changedEntryIds: string[]}>
  'pronunciation.propose'(params: {root: string; proposals: unknown}): Promise<PronunciationProposalResult>
  'pronunciation.scan'(params: {root: string; chapterId?: string}): Promise<PronunciationScanResult>
  'pronunciation.occurrences'(params: {root: string; chapterId?: string; entryId?: string; offset?: number; limit?: number}): ReturnType<typeof listPronunciationOccurrences>
  'pronunciation.export'(params: {root: string}): Promise<{document: PronunciationDocument}>
  'pronunciation.importPreview'(params: {root: string; document: unknown} & PronunciationImportOptions): Promise<PronunciationImportPreview>
  'pronunciation.import'(params: {root: string; document: unknown} & PronunciationImportOptions): Promise<PronunciationImportPreview>
  'pronunciation.previewSample'(params: PronunciationSampleParams): Promise<PronunciationSamplePreview>
  'pronunciation.generateSample'(params: PronunciationSampleParams): Promise<{jobId: string}>
}
export function pronunciationHandlers(core: NovelCore, open: (root: string) => Promise<ProjectRuntime>, job: PronunciationHostJob): PronunciationHandlers
