// SPDX-License-Identifier: LGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react'
import type { PronunciationDocument, PronunciationEntity } from '../../core/pronunciation/dto'
import { Button, Field, Select, TextArea, useProject, useStudio, useT } from '../ui'
import { SpeechFence } from '../native/policy'

interface ImportPlan { ready: boolean; expectedRevision: number; created: unknown[]; merged: unknown[]; conflicts: unknown[]; unresolved: unknown[] }
export function PronunciationTransfer({ dirty, onChanged }: { dirty: boolean; onChanged: () => Promise<void> }) {
  const { controller } = useStudio()
  const { root } = useProject()
  const t = useT()
  const [text, setText] = useState('')
  const [remaps, setRemaps] = useState('{}')
  const [policy, setPolicy] = useState<'keep' | 'replace'>('keep')
  const [plan, setPlan] = useState<{ value: ImportPlan; binding: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fence = useRef(new SpeechFence())
  const binding = JSON.stringify([root, text, remaps, policy])
  const latest = useRef(binding)
  latest.current = binding
  useEffect(() => () => { fence.current.invalidate() }, [root])
  const params = () => {
    const entityRemaps: unknown = JSON.parse(remaps)
    if (!entityRemaps || typeof entityRemaps !== 'object' || Array.isArray(entityRemaps)) throw Error('Entity remaps must be an object.')
    return { root, document: JSON.parse(text) as PronunciationDocument, entityRemaps: entityRemaps as Record<string, PronunciationEntity>, onConflict: policy, requireEntityRemaps: true }
  }
  const work = async (action: 'export' | 'preview' | 'import'): Promise<void> => {
    const current = fence.current.lease(); const requestBinding = binding
    setBusy(true); setError('')
    try {
      if (action === 'export') {
        const result = await controller.api.call('pronunciation.export', { root })
        if (current()) { setText(JSON.stringify(result.document, null, 2)); setPlan(undefined) }
      } else if (action === 'preview') {
        const result: ImportPlan = await controller.api.call('pronunciation.importPreview', params())
        if (current() && latest.current === requestBinding) setPlan({ value: result, binding: requestBinding })
      } else if (plan?.value.ready && plan.binding === requestBinding && !dirty) {
        await controller.api.call('pronunciation.import', { ...params(), expectedRevision: plan.value.expectedRevision })
        if (current() && latest.current === requestBinding) { setPlan(undefined); await onChanged() }
      }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (current()) setBusy(false) }
  }
  return <details>
    <summary>{t('导入 / 导出（高级）', 'Import / export (advanced)')}</summary>
    <p className="nv-muted nv-small">{t('服务器验证 JSON。导入前必须预览合并；关联实体必须明确重映射，即使另一本书使用相同 ID。不会猜测身份。', 'The server validates JSON. Preview the merge first; linked entities require explicit remaps even when another book uses the same IDs. Identity is never guessed.')}</p>
    <Field label={t('词典 JSON', 'Dictionary JSON')}><TextArea disabled={busy} minRows={5} value={text} onChange={event => { setText(event.target.value); setPlan(undefined) }} /></Field>
    <Field label={t('实体 ID 重映射 JSON', 'Entity ID remap JSON')}><TextArea disabled={busy} minRows={2} value={remaps} onChange={event => { setRemaps(event.target.value); setPlan(undefined) }} /></Field>
    <Select disabled={busy} value={policy} onChange={value => { setPolicy(value); setPlan(undefined) }} options={[{ value: 'keep', label: t('保留现有词条', 'Keep existing entries') }, { value: 'replace', label: t('明确替换同 ID 的作者字段', 'Explicitly replace same-ID owner fields') }]} />
    <div className="nv-row-wrap">
      <Button disabled={busy} onClick={() => work('export')}>{t('导出词典 · 免费', 'Export dictionary · free')}</Button>
      <Button disabled={busy || dirty || !text.trim()} onClick={() => work('preview')}>{t('预览导入 · 免费', 'Preview import · free')}</Button>
      <Button disabled={busy || dirty || !plan?.value.ready || plan.binding !== binding} onClick={() => work('import')}>{t('应用已预览的导入 · 免费', 'Apply previewed import · free')}</Button>
    </div>
    {plan ? <p role="status">{t(`新增 ${plan.value.created.length} · 合并 ${plan.value.merged.length} · 未解决 ${plan.value.unresolved.length} · 冲突 ${plan.value.conflicts.length}`, `New ${plan.value.created.length} · merged ${plan.value.merged.length} · unresolved ${plan.value.unresolved.length} · conflicts ${plan.value.conflicts.length}`)}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </details>
}
