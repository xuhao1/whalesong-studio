import type { NovelCore, ProjectRuntime } from '../core.js'
export function runPronunciationBibleAction(options: {runtime: ProjectRuntime; core: NovelCore; signal?: AbortSignal; action: string; fields?: Record<string, unknown>}): Promise<{text: string; data: unknown; record: false}>
