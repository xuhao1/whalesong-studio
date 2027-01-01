import type { Project } from '../project.js'
import type { PronunciationDocument, PronunciationImportOptions } from './dto.js'
import type { PronunciationAuthority } from './store.mjs'
export interface PronunciationImportPreview {document: PronunciationDocument; created: string[]; merged: string[]; conflicts: {entryId: string; reason: string; resolution: string}[]; unresolved: Record<string, unknown>[]; expectedRevision: number; ready: boolean}
export function exportPronunciations(project: Project): Promise<PronunciationDocument>
export function previewPronunciationImport(project: Project, input: unknown, options?: PronunciationImportOptions): Promise<PronunciationImportPreview>
export function importPronunciations(project: Project, input: unknown, options: PronunciationImportOptions, authority: PronunciationAuthority): Promise<PronunciationImportPreview>
export const dryRunPronunciationImport: typeof previewPronunciationImport
