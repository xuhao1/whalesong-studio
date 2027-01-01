// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import type { AudioLine, LineDelivery } from '../../shared/types'
import { Button, Field, Select, TextArea, useProject, useStudio, useT } from '../ui'
import type { LinePlayer } from '../stage/player'
import { SpeechFence, SpeechIntent } from './policy'
import { DeliveryGuidance } from './Delivery'
import { speechAudio } from './audio'
import { speechReceipt } from './receipt'
import { PronunciationNotice } from '../pronunciation/Notice'
import { requireReadyPreview, verifiedPreview } from '../pronunciation/policy'
import { chapterQueue, type PronunciationPlan } from '../pronunciation/queue'
import { RecordingPronunciationNotice, type RecordingPronunciation } from '../pronunciation/Recording'

interface Preview {
  recipe?: { synthesisText: string; effectiveStyle: string; recipeKey: string; voice: string; model: string }
  revision: string
  savedRevision: string
  freshTakesAvailable: boolean
  reusable: boolean
  historicalAudio?: boolean
}
interface Take { takeId: string; state: string; selected?: boolean; compatible?: boolean; asset?: string; createdAt?: number | string; deliverySnapshot?: string }
type Plan = PronunciationPlan

function takeDate(value: number | string | undefined): string {
  if (value === undefined) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}

/** Native line operations are never dispatched through the legacy synthesis route. */
export function NativeSpeechLine({ line, chapter, player, onChanged }: { line: AudioLine & RecordingPronunciation; chapter: string; player?: LinePlayer; onChanged: () => void }) {
  const { controller } = useStudio()
  const { root, project } = useProject()
  const t = useT()
  const [delivery, setDelivery] = useState<LineDelivery>(line.delivery ?? { mode: line.direction ? 'append' : 'inherit', ...(line.direction ? { value: { text: line.direction } } : {}) })
  const [preview, setPreview] = useState<Preview>()
  const [takes, setTakes] = useState<Take[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fence = useRef(new SpeechFence())
  const intent = useRef(new SpeechIntent())
  const retryBeforeSend = useRef(false)
  const saved = useRef<string>()
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => { fence.current.invalidate(); audio.current?.pause() }, [root, chapter, line.id])
  const params = { root, chapter, line: line.id }
  const work = async (action: (current: () => boolean) => Promise<void>): Promise<void> => {
    if (busy) return
    const current = fence.current.lease()
    setBusy(true); setError('')
    try { await action(current) } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  const inspect = async (current: () => boolean): Promise<Preview> => {
    const value: Preview = await controller.api.call('audio.previewSpeech', { ...params, draft: { delivery } })
    if (current()) { setPreview(value); saved.current = value.savedRevision }
    if (value.freshTakesAvailable) {
      const history: { takes: Take[] } = await controller.api.call('audio.takes', params)
      if (current()) setTakes(history.takes)
    }
    return value
  }
  const save = async (): Promise<Preview> => {
    const revision = saved.current ?? (await controller.api.call('audio.previewSpeech', params)).savedRevision
    return await controller.api.call('audio.saveDelivery', { ...params, delivery, expectedRevision: revision })
  }
  const generate = (mode: 'reuse-or-generate' | 'new-take'): Promise<void> => work(async current => {
    audio.current?.pause(); player?.stop()
    const value = await save()
    if (!current()) return
    saved.current = value.savedRevision
    requireReadyPreview(value)
    if (!value.freshTakesAvailable) throw Error('Native generation unavailable; no paid intent was submitted.')
    if (!preview?.recipe || value.recipe.recipeKey !== preview.recipe.recipeKey) {
      setPreview(value)
      throw Error('The exact request changed. Review this preview before generating; no paid intent was submitted.')
    }
    if (retryBeforeSend.current) { intent.current.completed(); retryBeforeSend.current = false }
    const binding = JSON.stringify([root, chapter, line.id, mode, value.revision, value.recipe.recipeKey])
    const job = await controller.run('audio.generateRecording', { ...params, mode, intentId: intent.current.get(binding, () => crypto.randomUUID()), expectedRevision: value.revision, expectedRecipeKey: value.recipe.recipeKey })
    if (!current()) return
    const output = job.result?.output as { operation?: { state?: string } } | undefined
    const receipt = speechReceipt(output)
    retryBeforeSend.current = receipt.retryBeforeSend
    if (receipt.completed) intent.current.completed()
    else setError(receipt.message)
    onChanged(); await inspect(current)
  })
  return <details className="nv-native-speech">
    <summary>{t('Gemini 表演与录音', 'Gemini delivery & takes')}</summary>
    <RecordingPronunciationNotice line={line} />
    <p className="nv-muted nv-small">{t('保存、预览、播放、选择和本地音高均不生成语音。生成使用 Cloud 配额与结算：8 RPM，并发 1，不自动重念。', 'Save, preview, playback, selection and local pitch never generate speech. Generation uses Cloud quota/billing: 8 RPM, concurrency 1, no automatic retakes.')}</p>
    <Field label={t('表演方式', 'Delivery mode')}><Select value={delivery.mode} disabled={busy} options={(['inherit', 'append', 'replace'] as const).map(value => ({ value, label: value }))} onChange={mode => { setDelivery({ ...delivery, mode }); setPreview(undefined); fence.current.invalidate() }} /></Field>
    {delivery.mode !== 'inherit' ? <TextArea disabled={busy} value={delivery.value?.text ?? ''} onChange={event => { setDelivery({ ...delivery, value: { ...delivery.value, text: event.target.value } }); setPreview(undefined); fence.current.invalidate() }} /> : null}
    {delivery.mode !== 'inherit' ? <DeliveryGuidance disabled={busy} value={delivery.value} onChange={value => { setDelivery({ ...delivery, value }); setPreview(undefined); fence.current.invalidate() }} /> : null}
    <div className="nv-row-wrap">
      <Button disabled={busy} onClick={() => work(async current => { const value = await save(); if (current()) { saved.current = value.savedRevision; setPreview(value); onChanged() } })}>{t('保存表演 · 免费', 'Save delivery · free')}</Button>
      <Button disabled={busy} onClick={() => work(async current => { await inspect(current) })}>{t('预览精确请求 · 免费', 'Preview exact request · free')}</Button>
      <Button disabled={busy || !preview?.freshTakesAvailable || !verifiedPreview(preview) || preview.status !== 'ready'} onClick={() => generate('reuse-or-generate')}>{t('生成录音 · 优先复用', 'Generate recording · reuse first')}</Button>
      <Button disabled={busy || !preview?.freshTakesAvailable || !verifiedPreview(preview) || preview.status !== 'ready'} onClick={() => generate('new-take')}>{t('新录一遍 · 付费', 'New take · paid')}</Button>
    </div>
    {preview ? <PronunciationNotice value={preview} /> : null}
    {preview?.recipe ? <details><summary>{t('精确文本与表演', 'Exact text & delivery')}</summary><p>{preview.recipe.voice} · {preview.recipe.model}</p><pre>{preview.recipe.synthesisText}</pre><pre>{preview.recipe.effectiveStyle}</pre><p>{preview.reusable ? t('有兼容录音，可免费复用', 'Compatible recording available for free reuse') : t('生成可能产生费用', 'Generation may incur charges')}</p>{preview.historicalAudio ? <p>{t('当前录音来自旧设置；保留播放，不自动重录。', 'Existing recording uses older settings; kept for playback, never automatically retaken.')}</p> : null}</details> : null}
    {takes.map(take => (
      <article key={take.takeId}>
        <p>{take.selected ? t('已选择', 'Selected') : t('候选', 'Candidate')} · {take.state} · {takeDate(take.createdAt)}</p>
        <p>{take.deliverySnapshot}</p>
        {take.asset ? <audio controls preload="none"
          src={controller.api.media(project.manifest.id, take.asset, { version: take.takeId })}
          onPlay={event => { speechAudio.claim(event.currentTarget); player?.stop(); audio.current = event.currentTarget }}
        /> : null}
        <Button disabled={busy || take.selected || !take.compatible || take.state !== 'completed'}
          onClick={() => work(async current => {
            player?.stop(); audio.current?.pause()
            const value = await controller.api.call('audio.previewSpeech', params)
            if (!current()) return
            await controller.api.call('audio.selectTake', { ...params, takeId: take.takeId, expectedRevision: value.revision })
            if (current()) { onChanged(); await inspect(current) }
          })}>
          {t('使用此录音 · 免费', 'Use this take · free')}
        </Button>
      </article>
    ))}
    {error ? <p role="alert">{error}</p> : null}
  </details>
}

export function NativeSpeechChapter({ chapter, player, onChanged }: { chapter: string; player: LinePlayer; onChanged?: () => void }) {
  const { controller } = useStudio()
  const { root } = useProject()
  const t = useT()
  const [plan, setPlan] = useState<Plan>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fence = useRef(new SpeechFence())
  const intent = useRef(new SpeechIntent())
  useEffect(() => () => { fence.current.invalidate() }, [root, chapter])
  const work = async (start: boolean): Promise<void> => {
    const current = fence.current.lease(); setBusy(true); setError('')
    try {
      if (!start) { const next: Plan = await controller.api.call('audio.preflightSpeech', { root, chapter }); if (current()) setPlan(next) }
      else if (plan?.nativeEnabled) {
        const queue = chapterQueue(plan)
        if (!queue.verified || !queue.ready.length) throw Error('Pronunciation-aware preflight is unavailable. No paid intent submitted.')
        player.stop()
        await controller.run('audio.generateChapter', { root, chapter, lines: queue.ready, intentId: intent.current.get(JSON.stringify([root, chapter, queue.ready]), () => crypto.randomUUID()) })
        if (current()) { onChanged?.(); setPlan(undefined) }
      }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  const queue = chapterQueue(plan)
  return <section className="nv-note">
    <h4>{t('原生 Gemini 录音', 'Native Gemini recordings')}</h4>
    <Button disabled={busy} onClick={() => work(false)}>{t('检查未录音句子 · 免费', 'Preflight unrecorded lines · free')}</Button>
    {plan ? <>
      <p>{t(`保留 ${plan.existingRecordings} 个现有录音；${queue.ready.length} 句可排队，其中 ${plan.uncached} 句可能付费。`, `${plan.existingRecordings} existing recordings retained; ${queue.ready.length} ready lines, ${plan.uncached} potentially paid.`)}</p>
      {!queue.verified ? <p role="alert">{t('后台需要刷新；未提交生成意图。', 'Backend needs refresh; no generation intent submitted.')}</p> : null}
      {queue.blocked.map(line => <div key={line.lineId}><strong>{line.lineId}</strong><PronunciationNotice value={line} /></div>)}
      <Button disabled={busy || !plan.nativeEnabled || !queue.verified || !queue.ready.length} onClick={() => work(true)}>{t('补齐可排队的未录音句子 · 配额/结算', 'Fill ready unrecorded lines · quota/billing')}</Button>
    </> : null}
    <p className="nv-muted nv-small">{t('8 RPM，并发 1，不自动重念。停止保留已完成录音。不确定是否发出的请求不会自动重试。', '8 RPM, concurrency 1, no automatic retakes. Cancellation keeps completed recordings. Possibly sent requests are not automatically retried.')}</p>
    {error ? <p role="alert">{error}</p> : null}
  </section>
}
