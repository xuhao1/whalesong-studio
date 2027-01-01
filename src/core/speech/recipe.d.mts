import type { DeliverySpec, LineDelivery } from '../../shared/types.js'
export const MODEL: 'gemini-3.8-flash-tts'
export const LOCATION: 'global'
export const MAX_BODY_BYTES: number
export const STOCK_VOICES: readonly string[]
export interface SpeechRecipe {
  schemaVersion: number
  compilerVersion: number
  projectId: string
  provider: 'gemini-cloud'
  model: typeof MODEL
  location: typeof LOCATION
  cloudProject: string
  voice: string
  sourceText: string
  synthesisText: string
  effectiveStyle: string
  pronunciationBaseStyle?: string
  pronunciationOwner?: import('../pronunciation/dto.js').PronunciationContext['speaker']
  pronunciationSnapshot?: Record<string, unknown>
  provenance: any[]
  warnings: string[]
  recipeKey: string
}
export function canonical(value: unknown): string
export function validateUnicode(value: unknown): string
export function validateCloudProject(value: unknown): string
export function validateDeliverySpec(value: unknown): DeliverySpec
export function validateLineDelivery(value: unknown): LineDelivery
export function compileDelivery(input?: {projectDefaults?: any;profile?: any;narrator?: any;lineDelivery?: LineDelivery}): {effectiveStyle: string;provenance: any[];warnings: string[]}
export function resolveSpeechRecipe(input: {projectId: string;cloudProject: string;voice: string;sourceText: string;model?: string;location?: string;provider?: string;projectDefaults?: any;profile?: any;narrator?: any;lineDelivery?: LineDelivery;synthesisText?: string}): SpeechRecipe
export function cloudBody(recipe: Partial<SpeechRecipe>): any
export function encodeCloudBody(body: any): string
export function recipeIdentity(recipe: Partial<SpeechRecipe>): string
export function legacyBridgeFingerprint(body: any): string
