import type { PronunciationEntry, PronunciationForm } from './dto.js'
export interface PronunciationMatch {entryId: string; formId: string; start: number; end: number; surface: string; [key: string]: unknown}
export function normalizeWithOffsets(text: string, form: PronunciationForm): {value: string; starts: number[]; ends: number[]}
export function matchPronunciations(text: string, entries: Pick<PronunciationEntry, 'id' | 'forms'>[]): PronunciationMatch[]
export function selectNonoverlapping<T extends {start: number; end: number}>(matches: T[], explicit?: T[]): T[]
