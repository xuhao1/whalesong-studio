// SPDX-License-Identifier: LGPL-3.0-or-later
import { castLocks, openCast, voiceFor } from '../pipelines/audio.js';

const order = (a,b) => a < b ? -1 : a > b ? 1 : 0;

/** Reuse the existing provider/model cast; preview must never save a voice sheet. */
export async function nativeCastChoice(project, settings, script, line, { persist = false } = {}) {
  const nativeSettings = { ...settings, nativeSpeechDelivery: true };
  const choose = async () => {
    const characters = await project.characters();
    const cast = await openCast(project,settings);
    const taken = new Map(cast.taken), extras = new Map(cast.extras);
    // Explicit current profile voices must also reserve their stock voice while
    // automatic roles are allocated, without rewriting historical cast entries.
    const reservations = [];
    for (const card of characters) {
      const profile=card.voiceProfile;
      if (profile?.voice !== undefined && (profile.provider === undefined || profile.provider === settings.provider)) {
        const key=Symbol(card.id);reservations.push(key);taken.set(key,profile.voice);
      }
    }
    for (const card of [...characters].sort((a,b)=>order(a.id,b.id))) voiceFor({kind:'dialogue',speaker:card.id,speakerName:card.name,text:''},characters,nativeSettings,taken,extras);
    // Extras are canonicalized independently of script traversal/playback order.
    // Existing map entries remain authoritative: no new allocation can recast one.
    const lines=[...(script?.lines ?? []),line];
    lines.sort((a,b)=>order(`${a.speaker ?? ''}\u0000${a.speakerName ?? ''}\u0000${a.id ?? ''}`,`${b.speaker ?? ''}\u0000${b.speakerName ?? ''}\u0000${b.id ?? ''}`));
    for(const candidate of lines)voiceFor(candidate,characters,nativeSettings,taken,extras);
    const choice=voiceFor(line,characters,nativeSettings,taken,extras);
    for(const key of reservations)taken.delete(key);
    if (persist) {
      for(const [id,voice]of taken)cast.taken.set(id,voice);
      for(const [name,voice]of extras)cast.extras.set(name,voice);
      await cast.save();
    }
    return {choice,characters};
  };
  return persist ? await castLocks.run(project.root,choose) : await choose();
}
