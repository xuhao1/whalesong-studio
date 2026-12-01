// SPDX-License-Identifier: LGPL-3.0-or-later
/** Verify the nested wire receipt before allocating an interactive paid intent. */
export function interactiveBinding(preview: unknown): { expectedRevision: string; expectedRecipeKey: string } | undefined {
  if (!preview || typeof preview !== 'object') return undefined
  const value = preview as { revision?: unknown; freshTakesAvailable?: unknown; nativeEnabled?: unknown; recipe?: { recipeKey?: unknown; synthesisText?: unknown; effectiveStyle?: unknown; voice?: unknown; model?: unknown } }
  if (value.freshTakesAvailable !== true || value.nativeEnabled !== true) return undefined
  const recipe = value.recipe
  if (!recipe || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(value.revision)
    || typeof recipe.recipeKey !== 'string' || !/^[a-f0-9]{64}$/u.test(recipe.recipeKey)
    || typeof recipe.synthesisText !== 'string' || typeof recipe.effectiveStyle !== 'string'
    || typeof recipe.voice !== 'string' || typeof recipe.model !== 'string') return undefined
  return { expectedRevision: value.revision, expectedRecipeKey: recipe.recipeKey }
}

/** A completed stale-source candidate must not be presented as the selected current line. */
export function interactiveSelected(result: { selected?: boolean; candidate?: boolean }): boolean {
  return result.selected !== false && result.candidate !== true
}
