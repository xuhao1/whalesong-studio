import type { Project } from '../project.js'
import type { PronunciationSource, PronunciationEntity, PronunciationScanOptions } from './dto.js'
export function sourceDigest(text: string): string
export function readPronunciationSource(project: Project, source: PronunciationSource): Promise<{source: PronunciationSource; text: string}>
export function validatePronunciationAnchor(project: Project, anchor: {source: PronunciationSource; start?: number; end?: number; surface?: string; sourceDigest?: string}): Promise<{source: PronunciationSource; sourceDigest: string; start: number; end: number; surface: string}>
export function pronunciationSources(project: Project, options?: PronunciationScanOptions): Promise<{source: PronunciationSource; text: string; sourceLabel?: string; speakerName?: string}[]>
export function pronunciationEntities(project: Project): Promise<(PronunciationEntity & {name: string; aliases: string[]; semanticKind: string})[]>
