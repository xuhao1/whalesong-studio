import type { Project } from '../project.js'
import type { ProjectRuntime, TaskContext } from '../core.js'
import type { JobContext } from '../jobs.js'
import type { RoleTool } from '../roles.js'
import type { PronunciationProposal, PronunciationSource, PronunciationScanOptions, PronunciationEntry } from './dto.js'
import type { PronunciationAuthority, PronunciationProposalResult } from './store.mjs'
export const PRONUNCIATION_ROLE_POLICY: string
export function capturePronunciationHandin(raw: unknown): {value: unknown; proposals: PronunciationProposal[]}
export function proposeSavedPronunciations(project: Project, batch: unknown, authority: PronunciationAuthority): Promise<PronunciationProposalResult>
export function bufferRolePronunciations(project: Project, task: TaskContext | JobContext, role: string, batch: unknown): Promise<{buffered: number; discarded?: number; warning?: string; jobId?: string}>
export function discardPronunciationJob(job?: JobContext): void
export function flushPronunciationJob(job?: JobContext): Promise<{created: number; merged: number; ignored: number; rejected: number}>
export function observePronunciationSource(project: Project, source: PronunciationSource, job?: TaskContext | JobContext): Promise<unknown>
export function observePronunciationSources(project: Project, sources: PronunciationSource[], job?: TaskContext | JobContext): Promise<unknown>
export function rolePronunciationContext(project: Project, text?: string): Promise<{policy: string; entries: Partial<PronunciationEntry>[]; more: boolean}>
export function locatePronunciationSources(project: Project, query: string, options?: PronunciationScanOptions): Promise<PronunciationSource[]>
export function queryPronunciations(project: Project, query?: string, options?: PronunciationScanOptions): Promise<{policy: string; entries: Partial<PronunciationEntry>[]; more: boolean; sourceRefs: PronunciationSource[]}>
export function pronunciationRoleTools(runtime: ProjectRuntime, task: TaskContext, role: string): RoleTool[]
