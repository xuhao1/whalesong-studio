import type { Project } from '../project.js'
import type { PronunciationDocument, PronunciationProposal, PronunciationSource, PronunciationScanOptions, PronunciationScanResult, PronunciationOccurrence } from './dto.js'
export function discoverSourcePronunciations(project: Project, item: {source: PronunciationSource; text: string}, options?: {document?: PronunciationDocument; entities?: unknown[]}): Promise<PronunciationProposal[]>
export function scanPronunciations(project: Project, options?: PronunciationScanOptions): Promise<PronunciationScanResult>
export function listPronunciationOccurrences(project: Project, options?: PronunciationScanOptions & {entryId?: string; offset?: number; limit?: number}): Promise<{occurrences: PronunciationOccurrence[]; offset: number; limit: number; total: number; counts: {script: number; manuscript: number; bible: number; total: number}; sourceRevision: string; dictionaryRevision: number}>
