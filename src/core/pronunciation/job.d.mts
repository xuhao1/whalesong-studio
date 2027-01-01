import type { TaskContext } from '../core.js'
import type { JobContext } from '../jobs.js'
export function currentPronunciationJob(): TaskContext | JobContext | undefined
export function runPronunciationJob<T>(task: TaskContext | JobContext, work: () => Promise<T>): Promise<T>
