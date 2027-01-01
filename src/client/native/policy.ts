// SPDX-License-Identifier: LGPL-3.0-or-later
/** UI-only intent identity. Ambiguous requests keep their id and mode until resolved. */
export class SpeechIntent {
  private pending = new Map<string, string>()
  private current: string | undefined
  get(binding: string, allocate: () => string): string {
    this.current = binding
    let id = this.pending.get(binding)
    if (id === undefined) { id = allocate(); this.pending.set(binding, id) }
    return id
  }
  completed(): void {
    if (this.current !== undefined) this.pending.delete(this.current)
    this.current = undefined
  }
}

/** Async results may only affect the root/draft/option which requested them. */
export class SpeechFence {
  private revision = 0
  invalidate(): void { this.revision++ }
  lease(): () => boolean {
    const revision = this.revision
    return () => revision === this.revision
  }
}

export function speechAvailability(lines: readonly { skip?: boolean; audio?: string; audible?: { status?: string; baselineAsset?: string } }[]) {
  const spoken = lines.filter(line => line.skip !== true)
  const missing = spoken.filter(line => line.audio === undefined)
  const unavailable = missing.filter(line => line.audible?.status === 'unavailable' || line.audible?.status === 'baseline-missing' || line.audible?.baselineAsset !== undefined)
  return { spoken: spoken.length, recorded: spoken.length - missing.length, unrecorded: missing.length - unavailable.length, unavailable: unavailable.length }
}
