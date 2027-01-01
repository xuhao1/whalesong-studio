import type { NovelCore, ProjectRuntime } from '../core.js'
import type { AudioScript } from '../../shared/types.js'
export function annotatePronunciationCurrency(core: NovelCore, runtime: ProjectRuntime, canonical: AudioScript, audible: AudioScript): Promise<AudioScript>
