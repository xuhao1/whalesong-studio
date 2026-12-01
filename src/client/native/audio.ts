// SPDX-License-Identifier: LGPL-3.0-or-later
interface Pausable { pause(): void }
/** A single comparison voice across native controls. No DOM or paid work here. */
export class SpeechAudioLease {
  private owner: Pausable | undefined
  claim(audio: Pausable): void {
    if (this.owner !== audio) this.owner?.pause()
    this.owner = audio
  }
  owns(audio: Pausable): boolean { return this.owner === audio }
  release(audio: Pausable): void {
    audio.pause()
    if (this.owner === audio) this.owner = undefined
  }
  stop(): void { this.owner?.pause(); this.owner = undefined }
}
export const speechAudio = new SpeechAudioLease()
