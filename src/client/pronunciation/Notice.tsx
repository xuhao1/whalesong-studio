// SPDX-License-Identifier: LGPL-3.0-or-later
import { useT } from '../ui'
import { verifiedPreview } from './policy'

export function PronunciationNotice({ value }: { value: unknown }) {
  const t = useT()
  if (!verifiedPreview(value)) return <p role="alert" className="nv-note is-warn">{t('录音后台需要刷新。发音感知预览可用前不会提交新语音。', 'Recording backend needs refresh. New speech is disabled until pronunciation-aware previews are available.')}</p>
  const pronunciation = value.pronunciation
  return <section>
    {pronunciation.status === 'blocked' ? <p role="alert" className="nv-note is-warn">{t('请到设定集 → 发音处理此请求的读音。已有录音和本地音高仍可免费使用。', 'Resolve this request in Bible → Pronunciation. Existing recordings and local pitch remain free.')}</p> : null}
    {pronunciation.directives.length ? <details><summary>{t('应用的词典指导', 'Applied dictionary guidance')}</summary>
      <ul>{pronunciation.directives.map((rule, index) => <li key={index}>{rule.term} → {rule.readAs}{rule.articulation ? ` · ${rule.articulation}` : ''}</li>)}</ul>
    </details> : null}
    {pronunciation.blockers.length ? <ul>{pronunciation.blockers.map((problem, index) => <li key={index}>{problem.message ?? problem.code}</li>)}</ul> : null}
    {pronunciation.warnings.length ? <p className="nv-muted nv-small">{pronunciation.warnings.map(problem => problem.message ?? problem.code).join('; ')}</p> : null}
  </section>
}
