// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import type { PronunciationCommand, PronunciationEntity, PronunciationEntry, PronunciationReadResult, PronunciationSampleDTO, PronunciationSource } from '../../core/pronunciation/dto'
import { Button, Field, Select, TextInput, useProject, useStudio, useT } from '../ui'
import { SpeechFence } from '../native/policy'
import { speechAudio } from '../native/audio'
import { PronunciationEditor } from './Editor'
import { PronunciationOccurrences } from './Occurrences'
import { PronunciationSample } from './Samples'
import { SourceDialog } from './Sources'
import { PronunciationTransfer } from './Transfer'
import { mergeSamples, needsReview, newEntry, PreviewSession, saveCommand, type PronunciationDraft, type SampleResult } from './policy'

type Filter = 'candidate' | 'active' | 'ignored' | 'all'
interface Retained { draft?: PronunciationDraft; dirty: boolean; filter: Filter; search: string }
interface SampleView { option: string; samples: PronunciationSampleDTO[]; nonce?: string; current: () => boolean }
const retained = new Map<string, Retained>()
const sessions = new Map<string, PreviewSession>()

export function PronunciationBible() {
  const { root } = useProject()
  return <Dictionary key={root} />
}

function Dictionary() {
  const { controller } = useStudio()
  const { root, project } = useProject()
  const t = useT()
  const remembered = retained.get(root)
  const [data, setData] = useState<PronunciationReadResult>()
  const [draft, setDraft] = useState<PronunciationDraft | undefined>(remembered?.draft)
  const [dirty, setDirty] = useState(remembered?.dirty ?? false)
  const [conflict, setConflict] = useState(false)
  const [filter, setFilter] = useState<Filter>(remembered?.filter ?? 'candidate')
  const [search, setSearch] = useState(remembered?.search ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [voice, setVoice] = useState('')
  const [samples, setSamples] = useState<SampleView>()
  const [source, setSource] = useState<PronunciationSource>()
  const fence = useRef(new SpeechFence())
  const mediaVersion = useRef(0)
  const live = useRef({ draft, dirty, filter, search, voice })
  live.current = { draft, dirty, filter, search, voice }
  if (!sessions.has(root)) sessions.set(root, new PreviewSession())
  const session = sessions.get(root)!
  const invalidate = (): void => {
    fence.current.invalidate(); mediaVersion.current++; speechAudio.stop(); setSamples(undefined)
  }
  const edit = (patch: Partial<PronunciationDraft>): void => {
    invalidate(); setDraft(previous => previous ? { ...previous, ...patch } : previous); setDirty(true)
  }
  const load = async (current: () => boolean): Promise<PronunciationReadResult> => {
    const value = await controller.api.call('pronunciation.read', { root })
    if (!current()) return value
    setData(value)
    const state = live.current
    if (state.draft?.id) {
      const saved = value.document.entries.find(entry => entry.id === state.draft?.id)
      if (state.dirty) setConflict(!saved || saved.editorialRevision !== state.draft.editorialRevision)
      else { setDraft(saved ? structuredClone(saved) : undefined); setConflict(false) }
    }
    return value
  }
  const work = async (action: (current: () => boolean) => Promise<void>): Promise<void> => {
    if (busy) return
    const current = fence.current.lease(); setBusy(true); setError(''); setNotice('')
    try { await action(current) }
    catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  useEffect(() => {
    const current = fence.current.lease()
    setBusy(true)
    void load(current).catch(reason => { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { if (current()) setBusy(false) })
    return () => {
      retained.set(root, { ...live.current, draft: live.current.draft ? structuredClone(live.current.draft) : undefined })
      fence.current.invalidate(); mediaVersion.current++; speechAudio.stop()
    }
  }, [root])
  // Saves elsewhere refresh the document without throwing away a visible owner draft.
  useEffect(() => {
    if (!data || busy) return
    void work(async current => { await load(current) })
  }, [project.revision])

  const select = (entry: PronunciationEntry): void => {
    if (dirty) { setNotice(t('请先保存或放弃草稿。', 'Save or discard the draft first.')); return }
    invalidate(); setDraft(structuredClone(entry)); setConflict(false); setError('')
  }
  const discard = (): void => {
    invalidate()
    const saved = data?.document.entries.find(entry => entry.id === draft?.id)
    setDraft(saved ? structuredClone(saved) : undefined); setDirty(false); setConflict(false)
  }
  const commit = (action: 'save' | 'ignore' | 'archive'): Promise<void> => work(async current => {
    if (!draft || conflict) return
    const command: PronunciationCommand = action === 'save' ? saveCommand(draft, () => crypto.randomUUID())
      : { action, id: draft.id!, expectedEditorialRevision: draft.editorialRevision ?? 0 }
    try {
      const value = await controller.api.call('pronunciation.command', { root, command })
      if (!current()) return
      const saved = value.document.entries.find(entry => draft.id ? entry.id === draft.id : entry.spelling === draft.spelling && entry.defaultOptionId === draft.defaultOptionId)
      setData(previous => previous ? { ...previous, document: value.document } : previous)
      setDraft(saved ? structuredClone(saved) : undefined); setDirty(false); setConflict(false); setSamples(undefined)
      setFilter(action === 'save' ? saved && needsReview(saved) ? 'candidate' : 'active' : action === 'ignore' ? 'ignored' : 'all')
      setNotice(action === 'save' ? t('已保存并使用默认读音；未生成语音。', 'Default reading saved and enabled. No speech generated.') : t('已更新；未生成语音。', 'Updated. No speech generated.'))
    } catch (reason) { await load(current).catch(() => {}); throw reason }
  })
  const command = async (value: PronunciationCommand): Promise<void> => work(async current => {
    await controller.api.call('pronunciation.command', { root, command: value })
    if (current()) { setSamples(undefined); await load(current) }
  })
  const preview = (optionId: string): Promise<void> => work(async current => {
    if (!draft || conflict || !data?.nativeEnabled) return
    const snapshot = structuredClone(draft)
    const binding = JSON.stringify([root, snapshot, voice])
    const lease = ++mediaVersion.current
    speechAudio.stop()
    const stillCurrent = (): boolean => current() && lease === mediaVersion.current
      && JSON.stringify([root, live.current.draft, live.current.voice]) === binding
    const completed = await session.run({
      preview: async params => await controller.api.call('pronunciation.previewSample', params),
      generate: async params => {
        const queued = await controller.api.call('pronunciation.generateSample', params)
        await controller.refreshJobs().catch(() => {})
        const job = await controller.follow(queued.jobId).done
        await controller.refreshJobs().catch(() => {})
        return job.result?.output as SampleResult
      },
    }, { root, draft: snapshot, optionId, voice }, stillCurrent, () => crypto.randomUUID())
    if (!completed || !stillCurrent()) return
    const { result } = completed
    if (result.superseded) { setNotice(t('来源在请求期间改变。保留旧样本，请重新预览。', 'Source changed during this request. Old sample retained; preview again.')); return }
    const done = result.operation?.state === 'completed'
    if (done) {
      setSamples(previous => ({ option: optionId, samples: mergeSamples(previous?.option === optionId ? previous.samples : [], result.samples ?? []), nonce: crypto.randomUUID(), current: stillCurrent }))
      setNotice(t('样本已保留；默认读音未改变。', 'Sample retained; the default reading was not changed.'))
    } else setNotice(result.operation?.state === 'outcome_uncertain'
      ? t('请求结果不确定；请勿自动重试。已有录音和默认读音未改变。', 'Outcome uncertain; do not retry automatically. Existing recordings and default reading are unchanged.')
      : t(`样本未完成（${result.operation?.state ?? 'unknown'}），未自动重试。`, `Sample not completed (${result.operation?.state ?? 'unknown'}); no automatic retry.`))
  })
  const onEntity = (entity: PronunciationEntity): void => {
    if (entity.type === 'character') controller.openCharacter(entity.id)
    else controller.openWorld(entity.id)
  }
  const openSource = (value: PronunciationSource): void => {
    if (value.type === 'character' || value.type === 'world') {
      const entity = data?.entities.find(item => item.type === value.type && item.id === value.id)
      if (entity) onEntity(entity)
      else setNotice(t('关联记录不存在。请重新扫描。', 'Linked record is unavailable. Scan again.'))
    } else setSource(value)
  }
  const saved = data?.document.entries.find(entry => entry.id === draft?.id)
  const entries = (data?.document.entries ?? []).filter(entry => (filter === 'all' || (filter === 'candidate' ? needsReview(entry) : entry.state === filter))
    && [entry.spelling, ...entry.forms.map(form => form.text), ...entry.options.map(option => option.readAs)].join(' ').toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const option = draft?.options.find(item => item.id === draft.defaultOptionId)
  return <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
    <h2>{t('发音', 'Pronunciation')}</h2>
    <p className="nv-muted">{t('书写形式不变。保存和扫描免费；音频预览使用语音配额。', 'Written words stay unchanged. Save and scan are free; audio previews use speech quota.')}</p>
    <div className="nv-row-wrap">
      <Button disabled={busy || dirty} onClick={() => { invalidate(); setDraft(newEntry(() => crypto.randomUUID())); setDirty(true); setConflict(false) }}>{t('添加词条', 'Add term')}</Button>
      <Button disabled={busy} onClick={() => work(async current => { await controller.api.call('pronunciation.scan', { root }); await load(current); if (current()) setNotice(t('扫描完成，草稿已保留。', 'Scan complete; draft retained.')) })}>{t('扫描剧本 · 免费', 'Scan script · free')}</Button>
      <Button disabled={busy} onClick={() => work(async current => { await load(current) })}>{t('刷新 · 保留草稿', 'Refresh · keep draft')}</Button>
    </div>
    {busy ? <p role="status">{t('正在处理…', 'Working…')}</p> : null}
    {error ? <p role="alert" className="nv-note is-warn">{error}</p> : null}
    {notice ? <p role="status" className="nv-note">{notice}</p> : null}
    {data?.occurrenceWarning ? <p className="nv-note is-warn">{data.occurrenceWarning.message}</p> : null}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,19rem),1fr))', gap: '1rem', alignItems: 'start' }}>
      <section className="nv-card" style={{ minWidth: 0 }} aria-label={t('词条列表', 'Terms')}>
        <Select value={filter} onChange={setFilter} options={[
          { value: 'candidate', label: t('待审阅', 'Needs review') }, { value: 'active', label: t('已启用', 'Active') },
          { value: 'ignored', label: t('已忽略', 'Ignored') }, { value: 'all', label: t('全部', 'All') },
        ]} />
        <Field label={t('搜索', 'Search')}><TextInput type="search" value={search} onChange={event => { setSearch(event.target.value) }} /></Field>
        {!data ? <p>{t('正在读取词典…', 'Loading dictionary…')}</p> : !entries.length ? <p className="nv-muted">{t('没有匹配的词条。添加词条或扫描剧本。', 'No matching terms. Add a term or scan the script.')}</p> : <ul>
          {entries.map(entry => <li key={entry.id}>
            <Button disabled={busy} aria-current={draft?.id === entry.id ? 'true' : undefined} onClick={() => select(entry)}>{entry.spelling}</Button>
            <span className="nv-muted nv-small"> · {entry.options.find(item => item.id === entry.defaultOptionId)?.readAs ?? t('未批准', 'Not approved')} · {entry.state} · {t('剧本', 'script')}: {data.countsByEntry?.[entry.id]?.script ?? '—'}{entry.pendingProposalCount ? t(` · ${entry.pendingProposalCount} 条新建议`, ` · ${entry.pendingProposalCount} new suggestions`) : ''}</span>
          </li>)}
        </ul>}
      </section>
      <section className="nv-card" style={{ minWidth: 0 }} aria-label={t('词条详情', 'Term detail')}>
        {draft && data ? <>
          <h3>{draft.spelling || t('新词条', 'New term')}</h3>
          <p className="nv-muted nv-small">{draft.state} · {dirty ? t('未保存草稿', 'Unsaved draft') : t('已保存', 'Saved')}</p>
          {conflict ? <div role="alert" className="nv-note is-warn">
            <p>{t('此词条已在别处改变。草稿仍保留，请明确比较后重试。', 'This term changed elsewhere. Draft retained; compare before retrying.')}</p>
            <p>{t('已保存的默认读音：', 'Saved default: ')}{saved?.options.find(item => item.id === saved.defaultOptionId)?.readAs ?? t('未批准', 'Not approved')}</p>
            <Button disabled={busy} onClick={discard}>{t('使用已保存版本', 'Use saved version')}</Button>
            {saved ? <Button disabled={busy} onClick={() => { setDraft({ ...draft, editorialRevision: saved.editorialRevision }); setConflict(false); setNotice(t('请审阅后再次保存。', 'Review your fields, then save again.')) }}>{t('保留编辑，基于最新版本重试', 'Keep fields; retry against latest')}</Button> : null}
          </div> : null}
          {!data.nativeEnabled ? <p className="nv-muted nv-small">{t('本书未启用原生 Google Cloud；可免费编辑词典，试听不可用。', 'Native Google Cloud is not enabled for this book. Dictionary editing is free; audio previews are unavailable.')}</p> : null}
          <PronunciationEditor draft={draft} data={data} busy={busy} conflict={conflict} voice={voice}
            onVoice={value => { invalidate(); setVoice(value) }} edit={edit} preview={id => { void preview(id) }} onSource={openSource} onEntity={onEntity}
            optionAudio={id => samples?.option === id && samples.samples.length ? <>
              <PronunciationSample sample={samples.samples[0]!} autoplay={samples.nonce} current={samples.current} />
              {samples.samples.length > 1 ? <details><summary>{t('先前的预览', 'Earlier previews')}</summary>{samples.samples.slice(1).map(sample => <PronunciationSample key={sample.takeId} sample={sample} current={() => false} historical />)}</details> : null}
            </> : null} />
          <div className="nv-row-wrap">
            <Button variant="primary" disabled={busy || conflict || !draft.spelling.trim() || !option?.readAs.trim()} onClick={() => commit('save')}>{t('保存并使用 · 免费', 'Save & use · free')}</Button>
            <Button disabled={busy || dirty || conflict || !draft.id} onClick={() => commit('ignore')}>{t('忽略', 'Ignore')}</Button>
            <Button disabled={busy || dirty || conflict || !draft.id} onClick={() => commit('archive')}>{t('归档', 'Archive')}</Button>
            <Button disabled={busy || !dirty} onClick={discard}>{t('放弃草稿', 'Discard draft')}</Button>
          </div>
          {saved ? <PronunciationOccurrences key={`${root}:${saved.id}`} entry={saved} entries={data.document.entries} busy={busy || conflict} dirty={dirty}
            revision={data.document.revision} onCommand={command} onSource={openSource} /> : null}
        </> : <p>{t('选择词条，或添加名称和可读发音。', 'Choose a term, or add a spelling and readable pronunciation.')}</p>}
      </section>
    </div>
    <PronunciationTransfer dirty={dirty} onChanged={async () => { await load(fence.current.lease()) }} />
    {source ? <SourceDialog source={source} onClose={() => { setSource(undefined) }} /> : null}
  </div>
}
