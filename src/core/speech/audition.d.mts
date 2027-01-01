import type { NovelCore, ProjectRuntime, TaskContext } from '../core.js'
import type { LineDelivery } from '../../shared/types.js'
import type { SpeechRecipe } from './recipe.mjs'
import type { SpeechGenerationResult } from './operations.mjs'
import type { PronunciationResolution } from '../pronunciation/dto.js'
export interface NativeAuditionParams {text: string; character?: string; voice?: string; direction?: string; delivery?: LineDelivery; intentId?: string; mode?: 'reuse-or-generate' | 'new-take'; expectedRevision?: string; expectedRecipeKey?: string}
export interface NativeAuditionPreview {recipe?: SpeechRecipe; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution; sourceText: string; voice: string; model: string; revision: string; reusable: boolean; providerCalls: number; nativeEnabled: boolean; freshTakesAvailable: boolean}
export function previewAudition(core: NovelCore, runtime: ProjectRuntime, params: NativeAuditionParams): Promise<NativeAuditionPreview>
export function nativeAudition(core: NovelCore, runtime: ProjectRuntime, params: NativeAuditionParams, task?: Partial<TaskContext>): Promise<SpeechGenerationResult & {baselineSaved: boolean; proofEligible: boolean; superseded?: boolean; reason?: string; path?: string; duration?: number}>
