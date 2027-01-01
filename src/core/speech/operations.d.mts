import type { SpeechRecipe } from './recipe.mjs'
export interface SpeechIntent {intentId: string; projectId: string; chapterId: string; lineId: string; expectedRevision: string; expectedRecipeKey: string; mode: 'reuse-or-generate' | 'new-take'; [key: string]: unknown}
export interface SpeechOperation {operationId: string; takeId: string; state: string; recipeKey: string; recipe: SpeechRecipe; intent: SpeechIntent; createdAt: string | number; sourceOperationId?: string; legacy?: boolean; legacyFingerprint?: string; sendStartedAt?: string; artifact: {rawAsset: string; rawSha256: string; durationSeconds: number}}
export interface SpeechGenerationResult {operation: SpeechOperation; reused: boolean; blocked?: string}
export interface SpeechJournal {
  getByIntent(intentId: string): SpeechOperation | undefined
  prepare(intent: SpeechIntent, recipe: SpeechRecipe): SpeechOperation
  reusable(recipeKey: string): SpeechOperation[]
  getOperation(operationId: string): SpeechOperation | undefined
  listTakes(filter: {projectId: string; chapterId?: string; lineId?: string}): SpeechOperation[]
  cancel(operationId: string): SpeechOperation
  [method: string]: unknown
}
export class SpeechOperations {
  constructor(options: {journal: unknown; transport: unknown; artifactDirectory: string; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; revalidate?: () => Promise<boolean>})
  preview(recipe: SpeechRecipe): {recipe: SpeechRecipe; reusable: boolean; providerCalls: 0}
  verify(operation: SpeechOperation): Promise<Buffer>
  generate(intent: SpeechIntent, recipe: SpeechRecipe, options?: {signal?: AbortSignal; revalidate?: (...args: unknown[]) => Promise<boolean>}): Promise<SpeechGenerationResult>
}
