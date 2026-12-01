// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { SpeechFence, SpeechIntent, speechAvailability } from '../src/client/native/policy'
import { SpeechAudioLease } from '../src/client/native/audio'

describe('native speech UI policy without a DOM', () => {
  it('keeps ambiguous operation identity, including mode and exact revision', () => {
    const intent = new SpeechIntent()
    let calls = 0
    const allocate = (): string => `intent-${++calls}`
    expect(intent.get('root/line/revision/reuse', allocate)).toBe('intent-1')
    expect(intent.get('root/line/revision/reuse', allocate)).toBe('intent-1')
    expect(calls).toBe(1)
    expect(intent.get('root/line/revision/new-take', allocate)).toBe('intent-2')
    intent.completed()
    expect(intent.get('root/line/revision/new-take', allocate)).toBe('intent-3')
  })
  it('retains uncertain identity after switching options and back', () => {
    const intent = new SpeechIntent()
    expect(intent.get('one/reuse', () => 'one')).toBe('one')
    expect(intent.get('two/new-take', () => 'two')).toBe('two')
    expect(intent.get('one/reuse', () => 'duplicate')).toBe('one')
  })
  it('leases comparison playback without pausing its own play event', () => {
    const lease = new SpeechAudioLease()
    let first = 0
    let second = 0
    const one = { pause: () => { first++ } }
    const two = { pause: () => { second++ } }
    lease.claim(one)
    lease.claim(one)
    expect(first).toBe(0)
    lease.claim(two)
    expect(first).toBe(1)
    lease.stop()
    expect(second).toBe(1)
  })
  it('rejects late root, draft, option and playback completions', async () => {
    const fence = new SpeechFence()
    const current = fence.lease()
    let resolve!: () => void
    const pending = new Promise<void>(done => { resolve = done })
    let applied = false
    const finish = pending.then(() => { if (current()) applied = true })
    fence.invalidate()
    resolve()
    await finish
    expect(applied).toBe(false)
    expect(fence.lease()()).toBe(true)
  })
  it('never queues existing recordings or failed local pitch as unrecorded', () => {
    expect(speechAvailability([
      { audio: 'existing.wav' },
      { skip: true },
      {},
      { audible: { status: 'unavailable', baselineAsset: 'original.wav' } },
    ])).toEqual({ spoken: 3, recorded: 1, unrecorded: 1, unavailable: 1 })
  })
})
