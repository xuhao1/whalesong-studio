// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import type { PronunciationCommand, PronunciationEntry, PronunciationOccurrence, PronunciationSource } from '../../core/pronunciation/dto'
import { Button, Select, useProject, useStudio, useT } from '../ui'
import { evidenceSource } from './policy'
import { SpeechFence } from '../native/policy'
import { sourceLabel } from './Sources'

export interface OccurrencePage {
  occurrences: PronunciationOccurrence[]
  offset: number; limit: number; total: number
  counts: Record<string, number>
  sourceRevision: string; dictionaryRevision: number
}
export function PronunciationOccurrences({ entry, entries, dirty, busy, revision, onCommand, onSource }: {
  entry: PronunciationEntry; entries: PronunciationEntry[]; dirty: boolean; busy: boolean; revision: number
  onCommand: (command: PronunciationCommand) => Promise<void>; onSource: (source: PronunciationSource) => void
}) {
  const { controller } = useStudio()
  const { root } = useProject()
  const t = useT()
  const [page, setPage] = useState<OccurrencePage>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const fence = useRef(new SpeechFence())
  useEffect(() => {
    fence.current.invalidate(); setPage(undefined); setLoading(false)
    return () => { fence.current.invalidate() }
  }, [root, entry.id, revision])
  const load = async (offset: number): Promise<void> => {
    const current = fence.current.lease()
    setLoading(true); setError('')
    try {
      const result = await controller.api.call('pronunciation.occurrences', { root, entryId: entry.id, offset, limit: 25 })
      if (current()) setPage(result)
    }
    catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setLoading(false) }
  }
  return <section>
    <h4>{t('出现位置', 'Occurrences')}</h4>
    <Button disabled={busy || loading} onClick={() => load(0)}>{t('读取当前出现位置 · 免费', 'Load current occurrences · free')}</Button>
    {page ? <p className="nv-muted nv-small">{t(`剧本 ${page.counts.script} · 正文 ${page.counts.manuscript} · 设定 ${page.counts.bible}`, `Script ${page.counts.script} · manuscript ${page.counts.manuscript} · Bible ${page.counts.bible}`)}</p> : null}
    {page?.occurrences.map((item, index) => <Occurrence key={`${revision}:${index}`} item={item} entries={entries}
      busy={busy || dirty || loading} onSource={onSource} onCommand={async command => { await onCommand(command); setPage(undefined) }} />)}
    {page ? <div className="nv-row-wrap">
      <Button disabled={busy || loading || page.offset === 0} onClick={() => load(Math.max(0, page.offset - 25))}>{t('上一页', 'Previous')}</Button>
      <Button disabled={busy || loading || page.offset + page.occurrences.length >= page.total} onClick={() => load(page.offset + 25)}>{t('下一页', 'Next')}</Button>
    </div> : null}
    {entry.occurrenceChoices?.length ? <details><summary>{t('来源绑定的读音选择 · 审阅 / 清除', 'Source-bound reading choices · review / clear')}</summary>
      {entry.occurrenceChoices.map((choice, index) => <article key={index} className="nv-note">
        <p>{choice.surface} · {sourceLabel(choice.source)} · {choice.start}–{choice.end}</p>
        <Button disabled={busy || dirty} onClick={() => onCommand({ action: 'clearOccurrenceChoice', entryId: entry.id, source: choice.source,
          start: choice.start, end: choice.end, expectedEditorialRevision: entry.editorialRevision })}>{t('清除此处的已存选择 · 免费', 'Clear this stored choice · free')}</Button>
      </article>)}
    </details> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>
}

function Occurrence({ item, entries, busy, onCommand, onSource }: {
  item: PronunciationOccurrence; entries: PronunciationEntry[]; busy: boolean
  onCommand: (command: PronunciationCommand) => Promise<void>; onSource: (source: PronunciationSource) => void
}) {
  const t = useT()
  const [choice, setChoice] = useState('')
  const performed = item.source.type === 'script' || item.source.type === 'play'
  const unresolved = ['conflict', 'blocked', 'needs-context'].includes(String(item.state))
  const rawCandidates = item.candidates ?? item.alternatives
  const ids = new Set<string>([item.entryId])
  if (Array.isArray(rawCandidates)) for (const candidate of rawCandidates) {
    if (typeof candidate === 'string') ids.add(candidate)
    else if (candidate && typeof candidate === 'object' && 'entryId' in candidate && typeof candidate.entryId === 'string') ids.add(candidate.entryId)
  }
  const candidates = entries.filter(entry => ids.has(entry.id) || entry.state === 'active' && entry.spelling === item.surface)
  const options = candidates.flatMap(entry => entry.options.filter(option => option.state === 'approved' && option.contentDigest)
    .map(option => ({ entry, option, value: JSON.stringify([entry.id, option.id]) })))
  const source = { ...item.source, start: item.start, end: item.end, surface: item.surface }
  return <article className="nv-note" style={{ overflowWrap: 'anywhere' }}>
    <Button disabled={busy || !evidenceSource(source)} onClick={() => onSource(source)}>{item.surface} · {sourceLabel(source)}</Button>
    {typeof item.excerpt === 'string' ? <blockquote>{item.excerpt}</blockquote> : null}
    <p className="nv-muted nv-small">{performed ? t('演出台词。只读来源预览，不自动配音。', 'Performed utterance. Read-only source preview, never automatic speech.') : t('正文或设定引用，不是演出台词。', 'Manuscript/Bible reference, not a performed utterance.')}</p>
    {performed && unresolved ? <>
      <p>{t('此处需要明确选择；只阻止受影响的新生成，已有录音仍可播放。', 'This mention needs a decision; only affected new generation is blocked. Existing recordings remain playable.')}</p>
      <Select disabled={busy} value={choice} onChange={setChoice}
        options={[{ value: '', label: t('选择此处的读音…', 'Choose the reading here…') }, ...options.map(({ value, entry, option }) => ({ value, label: `${entry.spelling} · ${option.readAs}` }))]} />
      <Button disabled={busy || !choice} onClick={async () => {
        const selected = options.find(option => option.value === choice)
        if (!selected?.option.contentDigest) return
        await onCommand({ action: 'chooseOccurrence', entryId: selected.entry.id, optionId: selected.option.id,
          optionDigest: selected.option.contentDigest, expectedEditorialRevision: selected.entry.editorialRevision,
          source: item.source, start: item.start, end: item.end, surface: item.surface })
      }}>{t('应用于此处 · 免费', 'Apply here · free')}</Button>
      <p className="nv-muted nv-small">{t('选择绑定当前来源摘要和 UTF-16 文本范围；来源修改后需重新审阅。', 'Choice binds the current source digest and UTF-16 span; source edits require review.')}</p>
    </> : null}
  </article>
}
