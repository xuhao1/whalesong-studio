// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef } from 'react'
import type { PronunciationSampleDTO } from '../../core/pronunciation/dto'
import { useProject, useStudio, useT } from '../ui'
import { speechAudio } from '../native/audio'

export function PronunciationSample({ sample, autoplay, current, historical = false }: {
  sample: PronunciationSampleDTO; autoplay?: string; current: () => boolean; historical?: boolean
}) {
  const { controller } = useStudio()
  const { root, project } = useProject()
  const t = useT()
  const date = new Date(sample.createdAt)
  const createdAt = Number.isNaN(date.getTime()) ? String(sample.createdAt) : date.toLocaleString()
  const audio = useRef<HTMLAudioElement | null>(null)
  const autoplayPending = useRef(false)
  useEffect(() => {
    const element = audio.current
    if (!autoplay || !element || !current()) return
    speechAudio.claim(element)
    autoplayPending.current = true
    void element.play().then(() => {
      if (!current() || !speechAudio.owns(element)) element.pause()
      autoplayPending.current = false
    }, () => { autoplayPending.current = false })
    return () => { autoplayPending.current = false; element.pause() }
  }, [autoplay, root, sample.takeId])
  useEffect(() => {
    const element = audio.current
    return () => { if (element) speechAudio.release(element) }
  }, [root, sample.takeId])
  return <section>
    <audio ref={audio} controls preload="none" style={{ maxWidth: '100%', height: '2.2rem' }}
      aria-label={t('发音预览', 'Pronunciation preview')}
      src={controller.api.media(project.manifest.id, sample.asset, { version: sample.takeId || sample.operationId })}
      onPlay={event => {
        // Historical manual playback is free; late autoplay cannot steal a newer audio lease.
        if (autoplayPending.current && (!current() || !speechAudio.owns(event.currentTarget))) {
          event.currentTarget.pause(); return
        }
        speechAudio.claim(event.currentTarget)
      }} />
    <details><summary>{historical ? t('历史录音详情', 'Historical recording details') : t('录音详情', 'Recording details')}</summary>
      <blockquote>{sample.sourceText}</blockquote>
      <p className="nv-muted nv-small">{sample.voice} · {sample.model} · {createdAt}</p>
      <p>{t('不可变样本。默认读音、人物声音及原书稿未改变。', 'Immutable sample. Dictionary default, character casting and manuscript are unchanged.')}</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{sample.effectiveStyle}</pre>
    </details>
  </section>
}
