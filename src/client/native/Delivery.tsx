// SPDX-License-Identifier: LGPL-3.0-or-later
import type { DeliverySpec } from '../../shared/types'
import { Field, Select, TextInput, useT } from '../ui'

export function DeliveryGuidance({ value = {}, onChange, disabled = false }: { value?: DeliverySpec; onChange: (value: DeliverySpec) => void; disabled?: boolean }) {
  const t = useT()
  const set = <K extends keyof DeliverySpec>(key: K, text: DeliverySpec[K] | ''): void => {
    const next = { ...value }
    if (text === '') delete next[key]
    else next[key] = text
    onChange(next)
  }
  return <details><summary>{t('高级表演提示', 'Advanced delivery guidance')}</summary><p className="nv-muted nv-small">{t('自然语言表演指导，不保证精确控制。默认不添加任何指令。', 'Natural-language guidance, not exact numeric API controls. Defaults add no directions.')}</p>
    <Field label={t('语速', 'Pace')}><Select disabled={disabled} value={value.pace ?? ''} onChange={text => { set('pace', text) }} options={(['', 'slower', 'natural', 'faster'] as const).map(text => ({ value: text, label: text || t('沿用', 'Inherit') }))} /></Field>
    <Field label={t('强度', 'Intensity')}><Select disabled={disabled} value={value.intensity ?? ''} onChange={text => { set('intensity', text) }} options={(['', 'restrained', 'moderate', 'strong'] as const).map(text => ({ value: text, label: text || t('沿用', 'Inherit') }))} /></Field>
    {(['emotion', 'accent', 'pronunciation'] as const).map(key => <Field key={key} label={key}><TextInput disabled={disabled} value={value[key] ?? ''} onChange={event => { set(key, event.target.value) }} /></Field>)}
  </details>
}
