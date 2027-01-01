// SPDX-License-Identifier: LGPL-3.0-or-later
import {normalizePitch} from './renderer.mjs';
const own=(object,key)=>object!==null && typeof object==='object' && Object.prototype.hasOwnProperty.call(object,key);

/** Validate only supplied fields; omission must preserve existing nested data. */
export function validateCharacterPitchPatch(patch){
  if(patch===null||typeof patch!=='object')return patch;
  const profile=patch.voiceProfile;
  if(!own(profile,'pitchSemitones')||profile.pitchSemitones===undefined)return patch;
  return {...patch,voiceProfile:{...profile,pitchSemitones:normalizePitch(profile.pitchSemitones)}};
}
export function validatePitchSettingsPatch(patch){
  if(patch===null||typeof patch!=='object')return patch;
  const tts=patch.tts;
  if(!own(tts,'narratorPitchSemitones')||tts.narratorPitchSemitones===undefined)return patch;
  return {...patch,tts:{...tts,narratorPitchSemitones:normalizePitch(tts.narratorPitchSemitones)}};
}

/** Narrator render pitch is independent of the book's paid TTS service choice. */
export function narratorPitchFor(globalTts,bookTts){
  const value=bookTts?.narratorPitchSemitones!==undefined?bookTts.narratorPitchSemitones:globalTts?.narratorPitchSemitones;
  return normalizePitch(value);
}
