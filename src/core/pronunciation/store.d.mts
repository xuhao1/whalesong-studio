import type { Project } from '../project.js'
import type { PronunciationCommand, PronunciationDocument, PronunciationEntity, PronunciationProposal } from './dto.js'
export { optionDigest, proposalDigest } from './schema.mjs'
export interface PronunciationAuthority {kind: 'owner' | 'agent'; role?: string; jobId?: string; signal?: AbortSignal; assertCurrent?: () => Promise<void>}
export interface PronunciationProposalResult {created: number; merged: number; ignored: number; revision: number; document: PronunciationDocument}
export function readPronunciations(project: Project): Promise<PronunciationDocument>
export function commandPronunciations(project: Project, command: PronunciationCommand, authority: PronunciationAuthority): Promise<{document: PronunciationDocument; changedEntryIds: string[]}>
export function validateProposal(input: unknown): PronunciationProposal
export function proposalKey(proposal: PronunciationProposal): string
export function proposePronunciations(project: Project, batch: PronunciationProposal[], authority: PronunciationAuthority): Promise<PronunciationProposalResult>
export function pruneObviousScanCandidates(project: Project, options?: {protectedEntryIds?: string[]}): Promise<{removed: number; removedEntryIds: string[]; revision: number}>
export function reconcilePronunciationEntity(project: Project, change: {action: 'merge' | 'delete'; type: PronunciationEntity['type']; fromIds: string[]; intoId?: string}): Promise<{document: PronunciationDocument; changedEntryIds: string[]}>
