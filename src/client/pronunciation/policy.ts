// SPDX-License-Identifier: LGPL-3.0-or-later
import type {
  PronunciationCommand, PronunciationEntry, PronunciationOption, PronunciationSampleDTO,
  PronunciationSampleParams, PronunciationSamplePreview, PronunciationSource,
} from '../../core/pronunciation/dto'

export type PronunciationDraft = Omit<PronunciationEntry, 'id' | 'editorialRevision'> & { id?: string; editorialRevision?: number }
export type SampleMode = 'reuse-or-generate' | 'new-take'
export interface SampleResult {
  operation?: { state: string; sendStartedAt?: string | number | null }
  samples?: PronunciationSampleDTO[]
  superseded?: boolean
}
export interface SampleClient {
  preview(params: PronunciationSampleParams): Promise<PronunciationSamplePreview>
  generate(params: PronunciationSampleParams): Promise<SampleResult>
}

/** Keep exact UTF-16 source ranges, IPA and owner fields; remove server-only decoration. */
export function canonicalDraft(draft: PronunciationDraft): PronunciationDraft {
  const value = structuredClone(draft)
  delete value.links
  delete value.pendingProposalCount
  value.options = value.options.map(option => {
    const { contentDigest: _digest, ...editable } = option
    return editable
  })
  return value
}

export function newEntry(uuid: () => string): PronunciationDraft {
  const option = uuid()
  return {
    spelling: '', state: 'candidate', semanticKind: 'term', forms: [], entities: [],
    matching: { scope: 'all-exact-matches' }, options: [{ id: option, state: 'proposed', readAs: '' }],
    defaultOptionId: option, contextRules: [], sourceRefs: [], proposals: [],
  }
}

export function saveCommand(draft: PronunciationDraft, uuid: () => string): PronunciationCommand {
  const entry = canonicalDraft(draft)
  if (!entry.spelling.trim()) throw Error('Enter the written spelling.')
  const option = entry.options.find(item => item.id === entry.defaultOptionId)
  if (!option?.readAs.trim()) throw Error('Choose a default readable pronunciation.')
  option.state = 'approved'
  entry.state = 'active'
  if (!entry.forms.some(form => form.text === entry.spelling)) {
    entry.forms.unshift({ id: uuid(), text: entry.spelling, case: 'exact', apostrophes: 'literal', possessives: true, whitespace: 'flexible' })
  }
  return { action: 'save', entry, expectedEditorialRevision: entry.editorialRevision ?? 0 }
}

export function verifiedPreview(value: unknown): value is PronunciationSamplePreview {
  if (!value || typeof value !== 'object') return false
  const preview = value as Partial<PronunciationSamplePreview>
  const pronunciation = preview.pronunciation
  return (preview.status === 'ready' || preview.status === 'blocked') && pronunciation?.status === preview.status
    && Array.isArray(pronunciation.occurrences) && Array.isArray(pronunciation.directives)
    && Array.isArray(pronunciation.warnings) && Array.isArray(pronunciation.blockers)
}

export function requireReadyPreview(value: unknown): asserts value is PronunciationSamplePreview & { recipe: NonNullable<PronunciationSamplePreview['recipe']> } {
  if (!verifiedPreview(value)) throw Error('Recording backend needs refresh. No speech was generated.')
  if (value.status !== 'ready' || !value.recipe) throw Error('Resolve pronunciation before generating. Existing recordings remain free.')
  if (!/^[a-f0-9]{64}$/u.test(value.revision) || !/^[a-f0-9]{64}$/u.test(value.recipe.recipeKey)
    || typeof value.recipe.synthesisText !== 'string' || typeof value.recipe.effectiveStyle !== 'string') {
    throw Error('Exact preview receipt is invalid. No speech intent was submitted.')
  }
}

export function sampleParams(root: string, draft: PronunciationDraft, optionId: string, voice: string, mode: SampleMode): PronunciationSampleParams {
  if (!draft.spelling.trim() || !draft.options.find(option => option.id === optionId)?.readAs.trim()) {
    throw Error('Enter the written term and this readable pronunciation first.')
  }
  return {
    root, ...(draft.id ? { entryId: draft.id } : {}), optionId, draft: canonicalDraft(draft),
    text: draft.spelling, ...(voice ? { voice } : {}), mode,
  }
}

const emitted = (value = ''): string => value.normalize('NFC').trim().replace(/\s+/gu, ' ')
export function previewSemanticKey(root: string, draft: PronunciationDraft, optionId: string, voice: string): string {
  const option = draft.options.find(item => item.id === optionId)
  return JSON.stringify([root, draft.spelling, optionId, emitted(option?.readAs), emitted(option?.articulation), voice])
}

/** A failed/uncertain job never silently becomes a new charge after switching rows. */
export class PreviewSession {
  private pending = new Map<string, { id: string; mode: SampleMode; binding: string }>()
  private completed = new Set<string>()
  async run(client: SampleClient, request: { root: string; draft: PronunciationDraft; optionId: string; voice: string },
    current: () => boolean, uuid: () => string): Promise<{ preview: PronunciationSamplePreview; result: SampleResult } | undefined> {
    const { root, draft, optionId, voice } = request
    const key = previewSemanticKey(root, draft, optionId, voice)
    const pending = this.pending.get(key)
    const mode = pending?.mode ?? (this.completed.has(key) ? 'new-take' : 'reuse-or-generate')
    const params = sampleParams(root, draft, optionId, voice, mode)
    const preview = await client.preview(params)
    if (!current()) return undefined
    requireReadyPreview(preview)
    const binding = JSON.stringify([params, preview.revision, preview.recipe.recipeKey])
    if (pending && pending.binding !== binding) throw Error('Previous preview is unresolved and the request changed. Review it before creating another request.')
    const intent = pending ?? { id: uuid(), mode, binding }
    this.pending.set(key, intent)
    const result = await client.generate({ ...params, mode: intent.mode, intentId: intent.id,
      expectedRevision: preview.revision, expectedRecipeKey: preview.recipe.recipeKey })
    const operation = result?.operation
    if (!operation?.state) throw Error('Preview returned no operation receipt. No automatic retry.')
    if (operation.state === 'completed') {
      this.pending.delete(key)
      this.completed.add(key)
    } else if (['failed_before_send', 'cancelled_before_send'].includes(operation.state) && operation.sendStartedAt == null) this.pending.delete(key)
    if (!current()) return undefined
    return { preview, result }
  }
}

export function mergeSamples(previous: PronunciationSampleDTO[], next: PronunciationSampleDTO[]): PronunciationSampleDTO[] {
  const seen = new Set<string>()
  return [...next, ...previous].filter(sample => {
    const key = sample.takeId || sample.asset || sample.operationId
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function needsReview(entry: PronunciationEntry): boolean {
  return entry.state === 'candidate' || entry.state === 'active' && ((entry.pendingProposalCount ?? 0) > 0 || entry.links?.some(link => link.status === 'orphaned') === true)
}
export function linkedLabel(spelling: string, name: string, type: 'character' | 'world'): string {
  return emitted(spelling).toLocaleLowerCase() === emitted(name).toLocaleLowerCase() ? (type === 'character' ? 'Character record' : 'World record') : name
}
export function evidenceSource(ref: PronunciationSource): boolean {
  return ['script', 'play', 'manuscript', 'character', 'world'].includes(ref.type) && !!ref.id
    && Number.isInteger(ref.start) && Number.isInteger(ref.end) && (ref.start ?? -1) >= 0 && (ref.end ?? 0) > (ref.start ?? 0)
    && typeof ref.surface === 'string' && /^[a-f0-9]{64}$/iu.test(ref.digest ?? '')
}
export function sourceSpan(text: string, source: PronunciationSource, digest: string): { start: number; end: number } | undefined {
  const { start, end, surface } = source
  if (!evidenceSource(source) || start === undefined || end === undefined || end > text.length
    || text.slice(start, end) !== surface || digest !== source.digest) return undefined
  return { start, end }
}
export function optionPatch(options: PronunciationOption[], id: string, patch: Partial<PronunciationOption>): PronunciationOption[] {
  return options.map(option => option.id === id ? { ...option, ...patch } : option)
}
