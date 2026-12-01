import type { PronunciationDocument, PronunciationEntity, PronunciationForm, PronunciationOption, PronunciationEntry, PronunciationSource, PronunciationEvidence, PronunciationRule, PronunciationOccurrenceChoice } from './dto.js'
export const LIMITS: Readonly<Record<string, number>>
export class PronunciationError extends Error {readonly code: string; constructor(code: string, message: string)}
export function fail(code: string, message: string): never
export function record(value: unknown, label?: string): Record<string, unknown>
export function string(value: unknown, label: string, max?: number, empty?: boolean): string
export function id(value: unknown, label?: string): string
export function integer(value: unknown, label: string): number
export function list<T>(value: T[], label: string, max: number): T[]
export function normalizedForm(text: string): string
export function validateDocument(value: unknown): PronunciationDocument
export function emptyDocument(): PronunciationDocument
export function validateEntity(value: unknown): PronunciationEntity
export function validateSpeaker(value: unknown): PronunciationEntity | {type: 'narrator'; id: 'narrator'}
export function validateForm(value: unknown): PronunciationForm
export function validateOption(value: unknown): PronunciationOption
export function validateEntry(value: unknown): PronunciationEntry
export function validateSource(value: unknown): PronunciationSource
export function validateEvidence(value: unknown): PronunciationEvidence
export function validateRule(value: unknown, options: PronunciationOption[]): PronunciationRule
export function validateOccurrenceChoice(value: unknown): PronunciationOccurrenceChoice
export function optionDigest(value: PronunciationOption): string
export function proposalDigest(value: PronunciationEvidence): string
