// SPDX-License-Identifier: LGPL-3.0-or-later
import { validateDeliverySpec, validateLineDelivery } from './recipe.mjs';

export function validateSpeechSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('speech: settings patch must be an object');
  if (patch.tts && typeof patch.tts === 'object') {
    for (const key of ['delivery', 'narratorDelivery']) if (Object.hasOwn(patch.tts, key) && patch.tts[key] !== null) validateDeliverySpec(patch.tts[key]);
    if (Object.hasOwn(patch.tts, 'deliveryInstructions') && patch.tts.deliveryInstructions !== null && (typeof patch.tts.deliveryInstructions !== 'string' || patch.tts.deliveryInstructions.length > 4000)) throw new TypeError('speech: invalid project delivery');
  }
  return patch;
}
export function validateCharacterSpeechPatch(patch) {
  if (patch?.voiceProfile && Object.hasOwn(patch.voiceProfile, 'delivery') && patch.voiceProfile.delivery !== null) validateDeliverySpec(patch.voiceProfile.delivery);
  return patch;
}
export function validateLineSpeechPatch(patch) {
  if (Object.hasOwn(patch, 'delivery') && patch.delivery !== null) validateLineDelivery(patch.delivery);
  return patch;
}
