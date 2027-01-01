// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { credentialCheckParams } from '../src/client/native/credential-scope'
import { speechReceipt } from '../src/client/native/receipt'
import { SpeechIntent } from '../src/client/native/policy'

describe('scope-bound credential checks without credential values', () => {
  it('omits root for the global pane, even if a book is open elsewhere', () => {
    expect(credentialCheckParams()).toEqual({ checkCredentials: true })
    expect(credentialCheckParams(undefined)).not.toHaveProperty('root')
  })
  it('uses only the explicitly selected book pane root', () => {
    expect(credentialCheckParams('fictional-book-root')).toEqual({ root: 'fictional-book-root', checkCredentials: true })
  })
})

describe('native recording job receipt interpretation', () => {
  it('recognizes completed recordings, not just resolved jobs', () => {
    expect(speechReceipt({ operation: { state: 'completed' } })).toEqual({ completed: true, retryBeforeSend: false, message: '' })
    expect(speechReceipt(undefined)).toMatchObject({ completed: false, retryBeforeSend: false })
  })
  it('explains ADC preflight failure without displaying raw credential errors', () => {
    const decision = speechReceipt({ operation: { state: 'failed_before_send', reasonCode: 'credential_preflight_failed', sendStartedAt: null }, reason: 'Do not display raw external errors' })
    expect(decision).toMatchObject({ completed: false, retryBeforeSend: true })
    expect(decision.message).toContain('ADC')
    expect(decision.message).toContain('No speech was sent')
    expect(decision.message).not.toContain('raw external errors')
  })
  it('retains uncertain/fenced intent and mode; never dispatches an automatic retry', () => {
    const intent = new SpeechIntent()
    let allocated = 0
    const binding = 'fictional-root/line/new-take/revision'
    const id = intent.get(binding, () => String(++allocated))
    for (const value of [{ operation: { state: 'outcome_uncertain' } }, { blocked: 'outcome_uncertain', operation: { state: 'prepared' } }, { operation: { state: 'send_started' } }]) {
      const decision = speechReceipt(value)
      expect(decision).toMatchObject({ completed: false, retryBeforeSend: false })
      expect(decision.message).toContain('Possibly sent')
      expect(intent.get(binding, () => String(++allocated))).toBe(id)
    }
    expect(allocated).toBe(1)
  })
  it('a definitely-before-send failure permits a new intent ONLY on the next explicit click', () => {
    const intent = new SpeechIntent()
    let allocated = 0
    const binding = 'fictional-root/line/reuse/revision'
    const first = intent.get(binding, () => String(++allocated))
    const decision = speechReceipt({ operation: { state: 'failed_before_send', sendStartedAt: null } })
    expect(decision.retryBeforeSend).toBe(true)
    expect(allocated).toBe(1)
    expect(intent.get(binding, () => String(++allocated))).toBe(first)
    // This is the next user click, not a receipt callback or timer.
    if (decision.retryBeforeSend) intent.completed()
    expect(intent.get(binding, () => String(++allocated))).not.toBe(first)
    expect(allocated).toBe(2)
    expect(speechReceipt({ operation: { state: 'failed_before_send', sendStartedAt: 1 } }).retryBeforeSend).toBe(false)
  })
})
