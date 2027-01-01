// SPDX-License-Identifier: LGPL-3.0-or-later
import type { PronunciationResolution } from '../../core/pronunciation/dto'
import { verifiedPreview } from './policy'

export interface PlanLine {
  lineId: string; expectedRevision: string; expectedRecipeKey?: string
  reusable?: boolean; hasSelectedRecording?: boolean; status: 'ready' | 'blocked'; pronunciation: PronunciationResolution
}
export interface PronunciationPlan {
  schemaVersion: number; queueMode: string; lines: PlanLine[]
  nativeEnabled: boolean; existingRecordings: number; historicalRecordings: number; legacyRecordings?: number; uncached: number
}
type ReadyLine = PlanLine & { expectedRecipeKey: string; reusable: boolean; status: 'ready' }
const count = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)

/** A legacy/partial plan cannot create paid intents; only verified unrecorded lines enter the queue. */
export function chapterQueue(value: unknown): { verified: boolean; ready: ReadyLine[]; blocked: PlanLine[] } {
  const empty = { verified: false, ready: [], blocked: [] }
  if (!value || typeof value !== 'object') return empty
  const plan = value as Partial<PronunciationPlan>
  if (plan.schemaVersion !== 2 || plan.queueMode !== 'unrecorded-only' || typeof plan.nativeEnabled !== 'boolean' || !Array.isArray(plan.lines)) return empty
  if (![plan.existingRecordings, plan.historicalRecordings, plan.legacyRecordings, plan.uncached].every(count)
    || plan.historicalRecordings! > plan.existingRecordings! || plan.legacyRecordings! > plan.existingRecordings!) return empty
  const ready: ReadyLine[] = []
  const blocked: PlanLine[] = []
  const seen = new Set<string>()
  for (const line of plan.lines) {
    if (!verifiedPreview(line) || line.hasSelectedRecording !== false || typeof line.lineId !== 'string' || !line.lineId || seen.has(line.lineId) || !hash(line.expectedRevision)) return empty
    seen.add(line.lineId)
    if (line.status === 'blocked') blocked.push(line)
    else {
      if (!hash(line.expectedRecipeKey) || typeof line.reusable !== 'boolean') return empty
      ready.push(line as ReadyLine)
    }
  }
  if (plan.uncached !== ready.filter(line => line.reusable === false).length) return empty
  return { verified: true, ready, blocked }
}
