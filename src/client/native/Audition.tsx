// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import { Button, Select, TextArea, useProject, useStudio, useT } from '../ui'
import { SpeechFence, SpeechIntent } from './policy'
import { speechAudio } from './audio'
import { speechReceipt } from './receipt'
import { PronunciationNotice } from '../pronunciation/Notice'
import { requireReadyPreview, verifiedPreview } from '../pronunciation/policy'

interface AuditionPreview { recipe?: { recipeKey: string; synthesisText: string; effectiveStyle: string; voice: string; model: string }; revision: string; freshTakesAvailable: boolean; reusable: boolean }
export function NativeAudition({ character, initialText = '', direction }: { character?: string; initialText?: string; direction?: string }) {
  const { controller } = useStudio()
  const { root, project } = useProject()
  const t = useT()
  const [who, setWho] = useState(character ?? '')
  const [text, setText] = useState(initialText)
  const [preview, setPreview] = useState<AuditionPreview>()
  const [path, setPath] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fence = useRef(new SpeechFence())
  const intent = useRef(new SpeechIntent())
  const retryBeforeSend = useRef(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => { fence.current.invalidate(); audio.current?.pause() }, [root])
  const params = { root, text, ...(who ? { character: who } : {}), ...(direction !== undefined ? { direction } : {}) }
  const change = (): void => { fence.current.invalidate(); setPreview(undefined); audio.current?.pause(); setPath(undefined) }
  const work = async (mode?: 'reuse-or-generate' | 'new-take'): Promise<void> => {
    const current = fence.current.lease(); setBusy(true); setError('')
    try {
      if (!mode) { const next: AuditionPreview = await controller.api.call('voice.previewSpeech', params); if (current()) setPreview(next) }
      else if (preview?.freshTakesAvailable) {
        setPath(undefined)
        if (retryBeforeSend.current) { intent.current.completed(); retryBeforeSend.current = false }
        requireReadyPreview(preview)
        audio.current?.pause()
        const binding = JSON.stringify([params, mode, preview.revision, preview.recipe.recipeKey])
        const job = await controller.run('voice.audition', { ...params, mode, intentId: intent.current.get(binding, () => crypto.randomUUID()), expectedRevision: preview.revision, expectedRecipeKey: preview.recipe.recipeKey })
        if (!current()) return
        const output = job.result?.output as { path?: string; operation?: { state?: string } } | undefined
        const receipt = speechReceipt(output)
        retryBeforeSend.current = receipt.retryBeforeSend
        if (receipt.completed) { intent.current.completed(); if (output?.path) setPath(output.path) }
        else setError(receipt.message)
      }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  return <section className="nv-note"><Select disabled={busy} value={who} onChange={value => { change(); setWho(value) }} options={[{ value: '', label: t('旁白', 'Narrator') }, ...project.characters.map(card => ({ value: card.id, label: card.name }))]} /><TextArea disabled={busy} value={text} onChange={event => { change(); setText(event.target.value) }} /><Button disabled={busy || !text.trim()} onClick={() => work()}>{t('预览请求 · 免费', 'Preview request · free')}</Button>{preview ? <><PronunciationNotice value={preview} /><p>{preview.recipe?.voice} · {preview.recipe?.model}</p><pre>{preview.recipe?.synthesisText}</pre><pre>{preview.recipe?.effectiveStyle}</pre><p>{t('8 RPM，并发 1；可能使用 Google Cloud 配额与结算。不自动重试。', '8 RPM, concurrency 1; may use Google Cloud quota/billing. No automatic retries.')}</p><Button disabled={busy || !preview.freshTakesAvailable || !verifiedPreview(preview) || preview.status !== 'ready'} onClick={() => work('reuse-or-generate')}>{t('试听 · 优先复用', 'Audition · reuse first')}</Button><Button disabled={busy || !preview.freshTakesAvailable || !verifiedPreview(preview) || preview.status !== 'ready'} onClick={() => work('new-take')}>{t('新试听 · 付费', 'New audition · paid')}</Button></> : null}{path ? <audio controls preload="none" src={controller.api.media(project.manifest.id, path)} ref={audio} onPlay={event => { speechAudio.claim(event.currentTarget) }} /> : null}{error ? <p role="alert">{error}</p> : null}</section>
}
