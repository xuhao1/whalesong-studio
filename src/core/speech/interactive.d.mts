import type { NovelCore, ProjectRuntime } from '../core.js'
import type { PronunciationSource, PronunciationContext } from '../pronunciation/dto.js'
import type { SpeechOperation } from './operations.mjs'
export function synthesizeInteractive(core: NovelCore, runtime: ProjectRuntime, options: {intentId: string; sessionId: string; turnId: string; lineIndex: number; request: {voice: string; text: string; direction?: string}; binding: string; baseDirection?: string; source?: PronunciationSource; context?: PronunciationContext; expectedNativeRecipeKey?: string; revalidate?: () => Promise<boolean>; signal?: AbortSignal}): Promise<{bytes: Buffer; operation: SpeechOperation}>
