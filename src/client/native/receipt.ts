// SPDX-License-Identifier: LGPL-3.0-or-later
export interface SpeechReceipt {
  operation?: { state?: string; reasonCode?: string; sendStartedAt?: number | string | null }
  blocked?: boolean | string
}
export interface ReceiptDecision { completed: boolean; retryBeforeSend: boolean; message: string }

/** A job finishing is not proof that a recording completed or that nothing was billed. */
export function speechReceipt(value: unknown): ReceiptDecision {
  const receipt = value && typeof value === 'object' ? value as SpeechReceipt : undefined
  const operation = receipt?.operation
  if (operation?.state === 'completed') return { completed: true, retryBeforeSend: false, message: '' }
  if (receipt?.blocked || operation?.state === 'outcome_uncertain' || operation?.state === 'send_started') {
    return { completed: false, retryBeforeSend: false, message: 'Possibly sent or generation fenced. The outcome may be charged; no automatic retry. The same intent and mode are retained. Review the recording status before trying again.' }
  }
  const beforeSend = ['failed_before_send', 'cancelled_before_send'].includes(operation?.state ?? '') && operation?.sendStartedAt == null
  if (beforeSend) return {
    completed: false, retryBeforeSend: true,
    message: operation?.reasonCode === 'credential_preflight_failed'
      ? 'Google Cloud ADC credentials were unavailable during preflight. No speech was sent. Check saved project/ADC readiness; only another explicit click may start a new request.'
      : 'Recording stopped before transmission. No speech was sent. Nothing was automatically retried; another explicit click may start a new request.',
  }
  return { completed: false, retryBeforeSend: false, message: 'Recording has not completed or returned no verifiable receipt. No automatic retry; the same intent and mode are retained. Existing recordings are unchanged.' }
}
