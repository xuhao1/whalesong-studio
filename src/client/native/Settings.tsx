// SPDX-License-Identifier: LGPL-3.0-or-later
import { useState } from 'react'
import type { TtsSettings } from '../../shared/types'
import { Button, Field, TextInput, useStudio, useT } from '../ui'
import { DeliveryGuidance } from './Delivery'
import { credentialCheckParams } from './credential-scope'

/** Native transport is opt-in. Never asks for or displays credential values. */
export function NativeSpeechSettings({ value, onChange, credentialRoot }: { value: TtsSettings; onChange: (next: TtsSettings) => void; credentialRoot?: string }) {
  const { controller } = useStudio()
  const t = useT()
  const [status, setStatus] = useState<string>()
  if (value.provider !== 'gemini') return null
  const config = value.nativeCloud ?? { enabled: false, projectId: '', location: 'global' as const, rpm: 8 }
  return <section className="nv-note">
    <h4>{t('原生 Google Cloud 配音', 'Native Google Cloud speech')}</h4>
    <label className="nv-check"><input type="checkbox" checked={config.enabled} onChange={event => { onChange({ ...value, nativeCloud: { ...config, enabled: event.target.checked } }) }} />{t('启用自己的 Cloud 项目', 'Enable my own Cloud project')}</label>
    <p className="nv-muted nv-small">{t('默认关闭。使用你自己的项目、结算与标准 Application Default Credentials (ADC)。不会读取或显示密钥。原有的 OpenRouter / OpenAI 兼容 Gemini 服务仍可另选使用。', 'Off by default. Uses your own project, billing and standard Application Default Credentials (ADC). No credential values are shown. Existing OpenRouter / OpenAI-compatible Gemini services remain separately available.')}</p>
    <Field label={t('Google Cloud 项目 ID', 'Google Cloud project ID')}><TextInput value={config.projectId} onChange={event => { onChange({ ...value, nativeCloud: { ...config, projectId: event.target.value.trim() } }) }} /></Field>
    <p>{t('global · 每分钟最多 8 次 · 并发 1 · 不自动重试或重念', 'global · at most 8 requests/minute · concurrency 1 · no automatic retries or retakes')}</p>
    <Button onClick={() => controller.guard(async () => {
      const result = await controller.api.call('speech.status', credentialCheckParams(credentialRoot))
      setStatus(`${result.projectId || t('未设置项目', 'No project')} · ${result.credentialsAvailable ? t('ADC 可用', 'ADC available') : result.credentialsChecked ? t('ADC 不可用', 'ADC unavailable') : t('ADC 未检查', 'ADC not checked')} · ${result.fenced ? t('请求状态不确定，已阻止新请求', 'Uncertain request: new requests fenced') : t('未报告围栏', 'No fence reported')}`)
    })}>{t('检查 Google Cloud 凭据 · 0 次配音', 'Check Google Cloud credentials · 0 TTS calls')}</Button>
    <p className="nv-muted nv-small">{t('检查已保存的设置，不证明有权限生成语音，也不产生付费语音。修改后先保存设置。', 'Checks saved settings; does not qualify paid speech permission or generate audio. Save changes first.')}</p>
    {status !== undefined ? <p role="status">{status}</p> : null}
    <DeliveryGuidance value={value.narratorDelivery} onChange={narratorDelivery => { onChange({ ...value, narratorDelivery }) }} />
  </section>
}

/** Provider-independent local correction, saved with the regular settings form. */
export function NarratorPitch({ value, onChange }: { value: TtsSettings; onChange: (next: TtsSettings) => void }) {
  const t = useT()
  if (value.provider === 'none') return null
  return <Field label={t('旁白本地音高（半音）', 'Narrator local pitch (semitones)')}
    hint={t('本地处理，不调用语音服务；需要当前声音可验证的原始样本。', 'Local processing; no speech generation. Requires a verifiable baseline for the current voice.')}>
    <input type="range" min={-4} max={2} step={0.5} value={value.narratorPitchSemitones ?? 0}
      onChange={event => { onChange({ ...value, narratorPitchSemitones: Number(event.target.value) }) }} />
    <span>{value.narratorPitchSemitones ?? 0}</span>
  </Field>
}
