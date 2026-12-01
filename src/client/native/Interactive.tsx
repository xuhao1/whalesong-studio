// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import type { RpcResult } from '../../shared/rpc'
import { Button, useProject, useStudio, useT } from '../ui'
import { SpeechFence, SpeechIntent } from './policy'
import { speechAudio } from './audio'
import { interactiveBinding, interactiveSelected } from './interactive-policy'
import { PronunciationNotice } from '../pronunciation/Notice'
import { requireReadyPreview, verifiedPreview } from '../pronunciation/policy'

export function NativeInteractiveRecording({ session, turn, line, onChanged }: { session: string; turn: string; line: number; onChanged: () => Promise<void> }) {
  const { controller } = useStudio()
  const { root, project } = useProject()
  const t = useT()
  const [preview, setPreview] = useState<RpcResult<'play.previewSpeech'>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [path, setPath] = useState<string>()
  const fence = useRef(new SpeechFence())
  const intent = useRef(new SpeechIntent())
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => { fence.current.invalidate(); audio.current?.pause() }, [root, session, turn, line])
  const params = { root, id: session, turn, line }
  const work = async (generate: boolean): Promise<void> => {
    const current = fence.current.lease(); setBusy(true); setError(''); setNotice('')
    try {
      if (!generate) {
        const value = await controller.api.call('play.previewSpeech', params)
        if (current()) setPreview(value)
      } else {
        requireReadyPreview(preview)
        const binding = interactiveBinding(preview)
        if (!binding) throw Error('Native preview is unavailable or unverified. No speech intent was submitted.')
        const intentId = intent.current.get(JSON.stringify([params, binding]), () => crypto.randomUUID())
        const result = await controller.api.call('play.voice', { ...params, intentId, ...binding })
        if (!current()) return
        await onChanged()
        if (current()) {
          if (interactiveSelected(result)) setPath(result.path)
          else { setPath(undefined); setNotice(t('录音已完成，但来源已改变：作为历史候选保留，未选为当前台词。', 'Recording completed after the source changed: retained as a historical candidate, not selected for the current line.')) }
        }
      }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  return <section className="nv-note">
    <Button disabled={busy} onClick={() => work(false)}>{t('预览当前录音请求 · 免费', 'Preview this recording · free')}</Button>
    {preview ? <>
      <pre>{preview.recipe?.synthesisText}</pre>
      <pre>{preview.recipe?.effectiveStyle}</pre>
      <p>{preview.recipe?.voice} · {preview.recipe?.model}</p>
      <PronunciationNotice value={preview} />
      <Button disabled={busy || !interactiveBinding(preview) || !verifiedPreview(preview) || preview.status !== 'ready'} onClick={() => work(true)}>{t('生成此预览 · 配额/结算', 'Generate this preview · quota/billing')}</Button>
    </> : null}
    {path ? <audio ref={audio} controls preload="none" src={controller.api.media(project.manifest.id, path)} onPlay={event => { speechAudio.claim(event.currentTarget) }} /> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>
}
