// SPDX-License-Identifier: LGPL-3.0-or-later
/** Private Studio DTOs. Never spread these into public reader exports. */
export interface PronunciationEntity { type: 'character' | 'world'; id: string }
export interface PronunciationSource {
  type: 'script' | 'manuscript' | 'character' | 'world' | 'plan' | 'play'
  id: string; chapterId?: string; lineId?: string; digest?: string
  start?: number; end?: number; surface?: string; revision?: string | number
}
export interface PronunciationForm {
  id: string; text: string; case: 'exact' | 'unicode-insensitive'
  apostrophes: 'literal' | 'equivalent'; possessives: boolean; whitespace: 'literal' | 'flexible'
}
export interface PronunciationOption {
  id: string; state: 'proposed' | 'approved' | 'rejected'; readAs: string
  ipa?: string; editorialNotes?: string; articulation?: string; language?: string
  provenance?: PronunciationEvidence; contentDigest?: string
}
export interface PronunciationEvidence {
  id?: string; role?: string; jobId?: string; reason?: string; createdAt?: string
  sourceRefs?: PronunciationSource[]; options?: PronunciationOption[]; confidence?: number
}
export interface PronunciationContext {
  speaker?: PronunciationEntity | {type: 'narrator'; id: 'narrator'}
  chapterId?: string; sceneId?: string; language?: string; entities?: PronunciationEntity[]
}
export interface PronunciationRule { id: string; state: 'approved' | 'proposed' | 'rejected'; optionId: string; when: PronunciationContext }
export interface PronunciationOccurrenceChoice {
  source: PronunciationSource; sourceDigest: string; start: number; end: number; surface: string
  entryId: string; optionId: string; optionDigest: string; entities?: PronunciationEntity[]
}
export interface PronunciationEntry {
  id: string; editorialRevision: number; state: 'candidate' | 'active' | 'ignored' | 'archived'
  spelling: string; semanticKind?: 'person' | 'place' | 'house' | 'thing' | 'term'; sense?: string
  forms: PronunciationForm[]; options: PronunciationOption[]; defaultOptionId?: string | null
  entities: PronunciationEntity[]; matching: {scope: 'all-exact-matches' | 'entity-only'}
  contextRules: PronunciationRule[]; occurrenceChoices?: PronunciationOccurrenceChoice[]
  sourceRefs: PronunciationSource[]; proposals: PronunciationEvidence[]; reviewedProposalKeys?: string[]
  createdAt?: string; updatedAt?: string; history?: {action: string; at: string; editorialRevision: number; authority: string}[]
  links?: (PronunciationEntity & {status: 'linked' | 'orphaned'})[]; pendingProposalCount?: number
}
export interface PronunciationDocument { schema: 1; revision: number; entries: PronunciationEntry[]; orphans?: (PronunciationEntity & {entryId: string; status: 'orphaned'})[]; reviewWarnings?: {operation: string; code: string; at?: string}[] }
export interface PronunciationProposal {
  spelling: string; reason: string; forms?: PronunciationForm[]; entities?: PronunciationEntity[]
  matching?: PronunciationEntry['matching']; options?: PronunciationOption[]; sourceRefs?: PronunciationSource[]
  sense?: string; semanticKind?: PronunciationEntry['semanticKind']; confidence?: number
}
export type PronunciationCommand =
  | {action: 'save'; entry: Partial<PronunciationEntry> & {spelling?: string}; expectedEditorialRevision: number; expectedRevision?: number}
  | {action: 'ignore' | 'archive'; id: string; expectedEditorialRevision: number; expectedRevision?: number}
  | ({action: 'chooseOccurrence'; expectedEditorialRevision: number; expectedRevision?: number} & Omit<PronunciationOccurrenceChoice, 'sourceDigest'>)
  | {action: 'clearOccurrenceChoice'; entryId: string; source: PronunciationSource; start: number; end: number; expectedEditorialRevision: number; expectedRevision?: number}
export interface PronunciationDirective { term: string; readAs: string; articulation?: string }
export interface PronunciationProblem { code: string; message?: string; [key: string]: unknown }
export interface PronunciationResolution {
  status: 'ready' | 'blocked'; directives: PronunciationDirective[]; occurrences: Record<string, unknown>[]
  semanticProjection: unknown[]; auditSnapshot: Record<string, unknown>; warnings: PronunciationProblem[]; blockers: PronunciationProblem[]
}
export interface PronunciationScanOptions {chapterId?: string; signal?: AbortSignal; isSpoken?: (line: import('../../shared/types.js').AudioScript['lines'][number]) => boolean}
export interface PronunciationOccurrence {entryId: string; source: PronunciationSource; start: number; end: number; surface: string; [key: string]: unknown}
export interface PronunciationScanResult {document: PronunciationDocument; created: number; merged: number; ignored: number; counts: Record<string, number>; index: {sourceRevision: string; [key: string]: unknown}; occurrences: PronunciationOccurrence[]}
export interface PronunciationReadResult {
  document: PronunciationDocument; entities: (PronunciationEntity & {name: string; aliases: string[]; semanticKind: string})[]
  voices: string[]; defaultVoice: string; nativeEnabled: boolean; sourceRevision?: string
  countsByEntry?: Record<string, {script: number; manuscript: number; bible: number}>
  occurrenceWarning?: {code: string; message: string}
}
export interface PronunciationSampleParams {
  root: string; text: string; entryId?: string; optionId?: string; voice?: string
  draft?: Partial<Omit<PronunciationEntry, 'state'>> & Partial<Omit<PronunciationOption, 'state'>> & {state?: PronunciationEntry['state'] | PronunciationOption['state']}
  intentId?: string; expectedRevision?: string; expectedRecipeKey?: string; mode?: 'reuse-or-generate' | 'new-take'
}
export interface PronunciationSampleDTO {
  asset: string; operationId: string; recordingOperationId: string; sourceOperationId?: string; takeId: string
  recipeKey: string; sourceText: string; effectiveStyle: string; voice: string; model: string; createdAt: string | number
  pronunciationSnapshot: Record<string, unknown> | null; provenance: 'recorded' | 'legacy-unknown'
}
export interface PronunciationSamplePreview {
  recipe?: import('../speech/recipe.mjs').SpeechRecipe; reusable: boolean; providerCalls: number
  status: 'ready' | 'blocked'; revision: string; pronunciation: PronunciationResolution; voice: string; model: string; sourceText: string; samples: PronunciationSampleDTO[]
}
export interface PronunciationImportOptions {entityRemaps?: Record<string, PronunciationEntity | null>; onConflict?: 'keep' | 'replace'; requireEntityRemaps?: boolean; expectedRevision?: number}
