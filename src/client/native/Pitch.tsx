// SPDX-License-Identifier: LGPL-3.0-or-later
import { useState } from 'react'
import type { CharacterCard } from '../../shared/types'
import { Button, Field, useProject, useSnapshot, useStudio, useT } from '../ui'

function CharacterPitch({ card }: { card: CharacterCard }) {
  const { controller } = useStudio()
  const { root } = useProject()
  const t = useT()
  const [pitch, setPitch] = useState(card.voiceProfile?.pitchSemitones ?? 0)
  return <Field label={card.name}><input type="range" min={-4} max={2} step={0.5} value={pitch} onChange={event => { setPitch(Number(event.target.value)) }} aria-label={t(`${card.name} 本地音高`, `${card.name} local pitch`)} /><span>{pitch}</span><Button onClick={() => controller.guard(async () => { await controller.api.call('character.save', { root, card: { id: card.id, voiceProfile: { ...card.voiceProfile, pitchSemitones: pitch } } }); await controller.refreshProject() })}>{t('保存音高 · 免费', 'Save pitch · free')}</Button></Field>
}

export function NativeCastPitch() {
  const { project } = useProject()
  const global = useSnapshot(snapshot => snapshot.settings?.settings.tts)
  const tts = project.manifest.tts ?? global
  const t = useT()
  if (tts?.provider === 'none' || tts === undefined) return null
  return <details className="nv-card"><summary>{t('本地音高 · 半音', 'Local pitch · semitones')}</summary><p className="nv-muted nv-small">{t('−4 到 +2。本地处理并保存到声音元数据，不生成或重录语音。', '−4 to +2. Local processing saved in voice metadata; never generates or retakes speech.')}</p>{project.characters.map(card => <CharacterPitch key={`${card.id}:${card.voiceProfile?.pitchSemitones ?? 0}`} card={card} />)}</details>
}
