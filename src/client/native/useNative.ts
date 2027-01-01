// SPDX-License-Identifier: LGPL-3.0-or-later
import { useProject, useSnapshot } from '../ui'
export function useNativeSpeech(): boolean {
  const { project } = useProject()
  const global = useSnapshot(snapshot => snapshot.settings?.settings.tts)
  const tts = project.manifest.tts ?? global
  // Even disabled native configurations must never fall into legacy paid dispatch.
  return tts?.provider === 'gemini'
}
