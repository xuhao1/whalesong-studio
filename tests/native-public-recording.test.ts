// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { sharedPlay, sideMedia } from '../src/core/reader'
import type { PlaySession } from '../src/shared/types'

describe('public interactive recording projection', () => {
  it('retains playback paths but never spreads private native operation proofs', () => {
    const recording = { audio: 'assets/audio/derived.wav', rawAudio: 'assets/audio/raw.wav', renderKey: 'private-render-key', speechRecipeKey: 'private-recipe-key', selectedTakeId: 'private-take-id', speechProof: { operationId: 'private-operation-id', rawSha256: 'private-raw-sha', revision: 'private-revision' } }
    const session: PlaySession = { schema: 1, id: 'synthetic', title: 'Synthetic interlude', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', cast: [], situation: 'A synthetic scene.', turns: [{ id: 'turn', narration: 'A synthetic opening.', narrationAudio: 'assets/audio/narration.wav', narrationSpeech: recording, lines: [{ speaker: 'Synthetic speaker', text: 'A synthetic line.', ...recording }], choices: [], createdAt: '2026-01-01T00:00:00Z' }] }
    const result = sharedPlay(session)
    expect(result.turns[0]?.lines[0]?.audio).toBe('assets/audio/derived.wav')
    expect(result.turns[0]?.narrationAudio).toBe('assets/audio/narration.wav')
    expect(JSON.stringify(result)).not.toContain('private-')
    expect(JSON.stringify(result)).not.toContain('rawAudio')
    expect(result.turns[0]).not.toHaveProperty('narrationSpeech')
    expect(sideMedia(result)).toEqual(['assets/audio/narration.wav', 'assets/audio/derived.wav'])
    expect(session.turns[0]?.lines[0]?.speechProof?.operationId).toBe('private-operation-id')
  })
})
