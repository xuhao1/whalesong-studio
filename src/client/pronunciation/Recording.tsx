// SPDX-License-Identifier: LGPL-3.0-or-later
import type { PronunciationDirective, PronunciationProblem } from '../../core/pronunciation/dto'
import { useT } from '../ui'

export interface RecordingPronunciation {
  pronunciationCurrency?: 'current' | 'historical' | 'review' | 'unknown'
  pronunciationReview?: {
    recorded?: { status?: string; directives?: PronunciationDirective[] }
    current?: { status?: string; directives?: PronunciationDirective[]; blockers?: PronunciationProblem[] }
    blockers?: PronunciationProblem[]; message?: string
  }
}
/** Never infer current dictionary provenance for an older recording. */
export function RecordingPronunciationNotice({ line }: { line: RecordingPronunciation }) {
  const t = useT()
  if (!line.pronunciationCurrency && !line.pronunciationReview) return null
  const review = line.pronunciationReview
  const labels = {
    current: t('词典指导与当前一致', 'Dictionary guidance current'),
    historical: t('先前的词典指导', 'Previous dictionary guidance'),
    review: t('需要审阅；已有录音保留', 'Review needed; existing recording retained'),
    unknown: t('未记录词典快照', 'No recorded dictionary snapshot'),
  }
  const rules = (values: PronunciationDirective[]) => <ul>{values.map((rule, index) => <li key={index}>{rule.term} → {rule.readAs}{rule.articulation ? ` · ${rule.articulation}` : ''}</li>)}</ul>
  return <details>
    <summary>{labels[line.pronunciationCurrency ?? 'unknown']}</summary>
    <p className="nv-muted nv-small">{t('已有录音和本地音高仍可免费使用；读音修改不会自动重录。', 'Existing recordings and local pitch remain free; pronunciation edits never automatically regenerate speech.')}</p>
    <h5>{t('此录音的已记录指导', 'Guidance recorded with this take')}</h5>
    {review?.recorded?.status === 'known' ? review.recorded.directives?.length ? rules(review.recorded.directives) : <p>{t('此录音未应用词典指导。', 'No dictionary guidance was applied to this take.')}</p>
      : <p>{t('旧录音没有可验证的词典快照，不会追认当前读音。', 'This older recording has no verifiable dictionary snapshot; current readings are not retroactively attributed to it.')}</p>}
    <h5>{t('当前请求指导', 'Current request guidance')}</h5>
    {review?.current?.directives?.length ? rules(review.current.directives) : <p>{t('请免费预览精确请求以查看当前指导。', 'Use the free exact-request preview to inspect current guidance.')}</p>}
    {review?.message ? <p>{review.message}</p> : null}
    {(review?.current?.blockers ?? review?.blockers)?.map((problem, index) => <p key={index}>{problem.message ?? problem.code}</p>)}
  </details>
}
