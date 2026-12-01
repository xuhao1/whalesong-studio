import type { Project } from '../project.js'
import type { TaskContext } from '../core.js'
import type { JobContext } from '../jobs.js'
import type { AudioScript, PlaySession } from '../../shared/types.js'
import type { PronunciationSource, PronunciationEntity } from './dto.js'
export function recordPronunciationReview(project: Project, operation: string, code?: string): Promise<void>
export function pronunciationSourceSaved(project: Project, source: PronunciationSource, job?: TaskContext | JobContext): Promise<unknown>
export function pronunciationScriptSaved(project: Project, script: AudioScript, job?: TaskContext | JobContext, previous?: AudioScript): Promise<unknown>
export function pronunciationPlaySaved(project: Project, session: PlaySession, job?: TaskContext | JobContext, previous?: PlaySession): Promise<unknown>
export function pronunciationEntityChanged(project: Project, change: {action: 'merge' | 'delete'; type: PronunciationEntity['type']; fromIds: string[]; intoId?: string}, job?: TaskContext | JobContext): Promise<unknown>
