// SPDX-License-Identifier: LGPL-3.0-or-later
import type { PronunciationEntity, PronunciationEntry, PronunciationOption, PronunciationReadResult, PronunciationSource } from '../../core/pronunciation/dto'
import { Button, Field, Select, TextInput, useT } from '../ui'
import { evidenceSource, linkedLabel, optionPatch, type PronunciationDraft } from './policy'
import { sourceLabel } from './Sources'

export interface EditorProps {
  draft: PronunciationDraft
  data: PronunciationReadResult
  busy: boolean
  conflict: boolean
  voice: string
  onVoice: (voice: string) => void
  edit: (patch: Partial<PronunciationDraft>) => void
  preview: (option: string) => void
  optionAudio: (option: string) => React.ReactNode
  onSource: (source: PronunciationSource) => void
  onEntity: (entity: PronunciationEntity) => void
}

export function PronunciationEditor({ draft, data, busy, conflict, voice, onVoice, edit, preview, optionAudio, onSource, onEntity }: EditorProps) {
  const t = useT()
  const updateOption = (id: string, patch: Partial<PronunciationOption>): void => { edit({ options: optionPatch(draft.options, id, patch) }) }
  const sourceButton = (source: PronunciationSource, index: number) => evidenceSource(source)
    ? <Button key={index} disabled={busy} onClick={() => onSource(source)}>{source.surface} · {sourceLabel(source)}</Button> : null
  return <>
    <Field label={t('书写形式', 'Written spelling')}>
      <TextInput disabled={busy} value={draft.spelling} onChange={event => { edit({ spelling: event.target.value }) }} />
    </Field>
    <fieldset disabled={busy} style={{ minWidth: 0 }}>
      <legend>{t('读音', 'Pronunciations')}</legend>
      {draft.options.map((option, index) => (
        <section key={option.id} className="nv-note" style={{ minWidth: 0 }}>
          <label className="nv-check">
            <input type="radio" name="pronunciation-default" checked={draft.defaultOptionId === option.id}
              aria-label={t(`默认读音 ${index + 1}`, `Default reading ${index + 1}`)}
              onChange={() => { edit({ defaultOptionId: option.id }) }} />
            {t('设为默认读音', 'Use as default')}
          </label>
          <div className="nv-row-wrap" style={{ alignItems: 'end' }}>
            <Field label={t('可读发音，如 Zeerr', 'Readable pronunciation, e.g. Zeerr')}>
              <TextInput value={option.readAs} onChange={event => { updateOption(option.id, { readAs: event.target.value }) }} />
            </Field>
            <Button disabled={conflict || !data.nativeEnabled || !option.readAs.trim() || !draft.spelling.trim()}
              onClick={() => preview(option.id)}
              title={t('使用语音配额。首次可复用；完成后再次点击会生成新预览。', 'Uses speech quota. First preview may reuse audio; after completion another click creates a fresh preview.')}>
              {t('预览', 'Preview')}
            </Button>
          </div>
          {optionAudio(option.id)}
          {draft.options.length > 1 ? <Button variant="ghost" onClick={() => {
            const options = draft.options.filter(item => item.id !== option.id)
            edit({ options, defaultOptionId: draft.defaultOptionId === option.id ? options[0]?.id : draft.defaultOptionId })
          }}>{t('删除此选项', 'Remove option')}</Button> : null}
        </section>
      ))}
      <Button onClick={() => { edit({ options: [...draft.options, { id: crypto.randomUUID(), state: 'proposed', readAs: '' }] }) }}>{t('添加读音选项', 'Add reading option')}</Button>
    </fieldset>
    <details>
      <summary>{t('高级设置', 'Advanced')}</summary>
      <details>
        <summary>{t('可选参考资料', 'Optional reference metadata')}</summary>
        <p className="nv-muted nv-small">{t('IPA 和编辑备注仅供参考，不发送给语音服务，也不影响发音。', 'IPA and editorial notes are reference only: not sent to speech and do not affect pronunciation.')}</p>
        {draft.options.map((option, index) => <section key={option.id}>
          <h5>{t(`读音 ${index + 1}`, `Reading ${index + 1}`)}</h5>
          <Field label={t('IPA（仅供参考）', 'IPA (reference only)')}><TextInput disabled={busy} value={option.ipa ?? ''} onChange={event => { updateOption(option.id, { ipa: event.target.value }) }} /></Field>
          <Field label={t('编辑备注（仅供参考）', 'Editorial note (reference only)')}><TextInput disabled={busy} value={option.editorialNotes ?? ''} onChange={event => { updateOption(option.id, { editorialNotes: event.target.value }) }} /></Field>
        </section>)}
      </details>
      <details>
        <summary>{t('语音补充提示', 'Speech hints')}</summary>
        <p className="nv-muted nv-small">{t('可选的发音补充提示会随可读发音一起发送给语音服务。', 'Optional articulation hints are sent to speech with the readable pronunciation.')}</p>
        {draft.options.map((option, index) => <Field key={option.id} label={t(`读音 ${index + 1} 的补充提示`, `Articulation hint for reading ${index + 1}`)}>
          <TextInput disabled={busy} value={option.articulation ?? ''} onChange={event => { updateOption(option.id, { articulation: event.target.value }) }} />
        </Field>)}
      </details>
      <Field label={t('试听声音', 'Preview voice')}>
        <Select disabled={busy} value={voice} onChange={onVoice}
          options={[{ value: '', label: t(`当前旁白 · ${data.defaultVoice}`, `Current narrator · ${data.defaultVoice}`) }, ...data.voices.map(value => ({ value, label: value }))]} />
      </Field>
      <p className="nv-muted nv-small">{t('试听始终朗读书写词条，不改变人物配音或默认读音。', 'Previews always speak the written term; they do not recast characters or change the default reading.')}</p>
      <Field label={t('匹配范围', 'Match scope')}>
        <Select disabled={busy} value={draft.matching.scope} onChange={scope => { edit({ matching: { scope } }) }}
          options={[{ value: 'all-exact-matches', label: t('所有精确匹配', 'All exact matches') }, { value: 'entity-only', label: t('仅关联实体', 'Linked entity only') }]} />
      </Field>
      <p className="nv-muted nv-small">{t('普通词建议使用实体或上下文范围。说话者不等于被提及的人；实体范围不会自动扩大为全局。', 'For ordinary words, prefer entity/context scope. The speaker is not the person mentioned; entity scope is never silently broadened.')}</p>
      <Field label={t('语义类别', 'Semantic kind')}>
        <Select disabled={busy} value={draft.semanticKind ?? 'term'} onChange={semanticKind => { edit({ semanticKind }) }}
          options={(['person', 'place', 'house', 'thing', 'term'] as const).map(value => ({ value, label: value }))} />
      </Field>
      <h4>{t('明确的别名（字面匹配）', 'Explicit aliases (literal matching)')}</h4>
      {draft.forms.map(form => <div key={form.id} className="nv-row-wrap">
        <TextInput disabled={busy} value={form.text} onChange={event => { edit({ forms: draft.forms.map(item => item.id === form.id ? { ...item, text: event.target.value } : item) }) }} />
        <Select disabled={busy} value={form.case} onChange={value => { edit({ forms: draft.forms.map(item => item.id === form.id ? { ...item, case: value } : item) }) }} options={[{ value: 'exact', label: t('精确大小写', 'Exact case') }, { value: 'unicode-insensitive', label: t('不区分大小写', 'Case insensitive') }]} />
        <Button disabled={busy} onClick={() => { edit({ forms: draft.forms.filter(item => item.id !== form.id) }) }}>{t('移除', 'Remove')}</Button>
      </div>)}
      <Button disabled={busy} onClick={() => { edit({ forms: [...draft.forms, { id: crypto.randomUUID(), text: '', case: 'exact', apostrophes: 'literal', possessives: true, whitespace: 'flexible' }] }) }}>{t('添加别名', 'Add alias')}</Button>
      <h4>{t('关联记录', 'Linked records')}</h4>
      {draft.entities.map(link => {
        const entity = data.entities.find(item => item.id === link.id && item.type === link.type)
        return <div key={`${link.type}:${link.id}`} className="nv-row-wrap">
          <Button disabled={busy || !entity} onClick={() => onEntity(link)}>{linkedLabel(draft.spelling, entity?.name ?? link.id, link.type)}{!entity ? t(' · 已失效', ' · orphaned') : ''}</Button>
          <Button disabled={busy} onClick={() => { edit({ entities: draft.entities.filter(item => item.id !== link.id || item.type !== link.type) }) }}>{t('取消关联', 'Unlink')}</Button>
        </div>
      })}
      <Select disabled={busy} value="" options={[{ value: '', label: t('选择已存在的记录…', 'Choose an existing record…') }, ...data.entities.filter(entity => !draft.entities.some(link => link.id === entity.id && link.type === entity.type)).map(entity => ({ value: JSON.stringify([entity.type, entity.id]), label: `${entity.name} · ${entity.type}` }))]}
        onChange={value => {
          const entity = data.entities.find(item => JSON.stringify([item.type, item.id]) === value)
          if (entity) edit({ entities: [...draft.entities, { type: entity.type, id: entity.id }] })
        }} />
      <details><summary>{t('上下文规则', 'Context rules')}</summary>
        {draft.contextRules.map(rule => <div key={rule.id} className="nv-note">
          <p>{rule.state} · {draft.options.find(option => option.id === rule.optionId)?.readAs} · {rule.when.chapterId ?? rule.when.language ?? rule.when.speaker?.id ?? t('实体范围', 'entity context')}</p>
          <Button disabled={busy} onClick={() => { edit({ contextRules: draft.contextRules.filter(item => item.id !== rule.id) }) }}>{t('移除规则', 'Remove rule')}</Button>
        </div>)}
        <p className="nv-muted nv-small">{t('已有精确来源规则会原样保留。通过下方出现位置可明确指定此处读音。', 'Existing exact-source rules are preserved. Use occurrences below to explicitly choose a reading at one mention.')}</p>
      </details>
    </details>
    <Suggestions entry={draft} sourceButton={sourceButton} />
  </>
}

function Suggestions({ entry, sourceButton }: { entry: PronunciationDraft; sourceButton: (source: PronunciationSource, index: number) => React.ReactNode }) {
  const t = useT()
  if (!entry.proposals.length && !entry.sourceRefs.length) return null
  return <details><summary>{t('建议与来源', 'Suggestions & evidence')}</summary>
    {entry.proposals.map((proposal, index) => <article key={proposal.id ?? index} className="nv-note">
      <p className="nv-muted nv-small">{(proposal.role ?? 'suggestion').replace(/[-_]/gu, ' ')}</p>
      {proposal.reason ? <p>{proposal.reason}</p> : null}
      {proposal.options?.length ? <p>{t('建议读音：', 'Suggested reading: ')}{[...new Set(proposal.options.map(option => option.readAs).filter(Boolean))].join(' / ')}</p> : null}
      <div className="nv-row-wrap">{proposal.sourceRefs?.map(sourceButton)}</div>
    </article>)}
    {!entry.proposals.length ? <div className="nv-row-wrap">{entry.sourceRefs.map(sourceButton)}</div> : null}
  </details>
}
