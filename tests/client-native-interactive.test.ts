// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { interactiveBinding, interactiveSelected } from '../src/client/native/interactive-policy'

describe('interactive preview wire binding', () => {
  const revision = 'a'.repeat(64)
  const recipeKey = 'b'.repeat(64)
  const preview = { revision, freshTakesAvailable: true, nativeEnabled: true,
    recipe: { recipeKey, synthesisText: 'Zyrr', effectiveStyle: 'Calm', voice: 'Kore', model: 'gemini-3.8-flash-tts' } }
  it('maps the actual nested API receipt to both expected wire hashes', () => {
    expect(interactiveBinding(preview)).toEqual({ expectedRevision: revision, expectedRecipeKey: recipeKey })
  })
  it('does not publish a stale-source historical candidate as the current line', () => {
    expect(interactiveSelected({ selected: false, candidate: true })).toBe(false)
    expect(interactiveSelected({ selected: true, candidate: false })).toBe(true)
  })
  it('fails closed on legacy flat receipts and missing native readiness flags', () => {
    expect(interactiveBinding({ expectedRevision: revision, synthesisText: 'Zyrr' })).toBeUndefined()
    expect(interactiveBinding({ ...preview, nativeEnabled: undefined })).toBeUndefined()
    expect(interactiveBinding({ ...preview, freshTakesAvailable: false })).toBeUndefined()
    expect(interactiveBinding({ ...preview, recipe: { ...preview.recipe, recipeKey: '' } })).toBeUndefined()
  })
})
