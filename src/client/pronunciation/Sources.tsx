// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useState } from 'react'
import type { PronunciationSource } from '../../core/pronunciation/dto'
import { Button, Modal, useProject, useStudio, useT } from '../ui'
import { evidenceSource, sourceSpan } from './policy'

export function sourceLabel(source: PronunciationSource): string {
  return `${source.type} · ${source.chapterId ?? source.id}${source.lineId ? ` · ${source.lineId}` : ''}`
}

async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Read-only source navigation. No guessed offsets, voice playback or auto-paint. */
export function SourceDialog({ source, onClose }: { source: PronunciationSource; onClose: () => void }) {
  const { controller } = useStudio()
  const { root } = useProject()
  const t = useT()
  const [value, setValue] = useState<{ text: string; start: number; end: number }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const load = async (): Promise<void> => {
      if (!evidenceSource(source)) throw Error('This reference has no verified source span. Scan again.')
      let text: string | undefined
      if (source.type === 'manuscript') {
        text = (await controller.api.call('chapter.read', { root, id: source.chapterId ?? source.id })).text
      } else if (source.type === 'script') {
        const result = await controller.api.call('audio.script', { root, chapter: source.chapterId ?? source.id })
        text = result.script?.lines.find(line => line.id === (source.lineId ?? source.id))?.text
      } else if (source.type === 'play') {
        const at = source.lineId?.lastIndexOf(':') ?? -1
        const index = source.lineId?.slice(at + 1) ?? ''
        if (at < 1 || !/^(-1|0|[1-9][0-9]*)$/u.test(index)) throw Error('Invalid interlude source anchor. Scan again.')
        const session = await controller.api.call('play.get', { root, id: source.id })
        const turn = session.turns.find(item => item.id === source.lineId?.slice(0, at))
        text = Number(index) === -1 ? turn?.narration : turn?.lines[Number(index)]?.text
      } else throw Error('Open the linked character or world record directly; sentence highlighting is not available for this source.')
      if (text === undefined) throw Error('Source is unavailable. Scan again.')
      const span = sourceSpan(text, source, await digest(text))
      if (!span) throw Error('Source changed. Scan again; no guessed highlight was applied.')
      if (active) setValue({ text, ...span })
    }
    void load().catch(reason => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { active = false }
  }, [controller, root, source])
  return <Modal title={t('来源 · 只读', 'Source · read only')} onClose={onClose}>
    <p className="nv-muted nv-small">{sourceLabel(source)}</p>
    {value ? <blockquote style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {value.text.slice(0, value.start)}<mark>{value.text.slice(value.start, value.end)}</mark>{value.text.slice(value.end)}
    </blockquote> : null}
    {error ? <p role="alert">{error}</p> : null}
    {value && source.type === 'manuscript' ? <Button onClick={() => { controller.jumpTo(source.chapterId ?? source.id, value.start, value.end - value.start, 'write'); onClose() }}>{t('打开原文', 'Open manuscript')}</Button> : null}
    {value && source.type === 'script' ? <Button onClick={() => { controller.openReader('listen', source.chapterId ?? source.id); onClose() }}>{t('打开剧本', 'Open script')}</Button> : null}
    <p className="nv-muted nv-small">{t('查看来源不会改写书稿、选择配音或生成声音。', 'Viewing a source never rewrites the book, recasts a voice or generates audio.')}</p>
  </Modal>
}
