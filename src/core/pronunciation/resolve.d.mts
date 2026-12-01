import type { PronunciationEntry, PronunciationContext, PronunciationSource, PronunciationOccurrenceChoice, PronunciationResolution } from './dto.js'
export { optionDigest } from './schema.mjs'
export interface ResolutionContext extends PronunciationContext {source?: PronunciationSource | {type: string; id: string; digest?: string}; sourceDigest?: string; entityBindings?: {start: number; end: number; sourceDigest: string; entities: import('./dto.js').PronunciationEntity[]; surface?: string}[]}
export function resolvePronunciations(options: {text: string; entries: PronunciationEntry[]; context?: ResolutionContext; occurrenceChoices?: PronunciationOccurrenceChoice[]}): PronunciationResolution
export function compilePronunciationStyle(base: string | undefined, resolution: PronunciationResolution): string | undefined
