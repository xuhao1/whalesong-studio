// SPDX-License-Identifier: LGPL-3.0-or-later
// Local-audio compatibility only. Never use this projection to build a new paid request.
export function legacyDeliverySettings(settings) {
  const { delivery, narratorDelivery, deliveryInstructions, nativeSpeechDelivery, ...legacy } = settings;
  return legacy;
}
export function legacyDeliveryCharacters(characters) {
  return characters.map(card => {
    if (!card.voiceProfile || typeof card.voiceProfile !== 'object') return card;
    const { delivery, ...voiceProfile } = card.voiceProfile;
    return { ...card, voiceProfile };
  });
}
export function legacyDeliveryLine(line) {
  const { delivery, speechRecipeKey, selectedTakeId, ...legacy } = line;
  return legacy;
}
export function legacyDeliveryContext(context) {
  return { ...context, settings: legacyDeliverySettings(context.settings), characters: legacyDeliveryCharacters(context.characters) };
}
// Reconstruct only saved helper preferences for an existing audition. Original
// identity/text/instruction/voice fields still come from CURRENT canonical state.
// The caller must recompute and match the complete recorded identity, including style.
export function recordedLegacyAuditionContext(context, recorded) {
  const legacy = legacyDeliveryContext(context);
  if (recorded?.card?.voiceProfile && Object.hasOwn(recorded.card.voiceProfile, 'delivery')) {
    legacy.characters = legacy.characters.map(card => card.id !== recorded.card.id ? card : {
      ...card, voiceProfile: { ...card.voiceProfile, delivery: recorded.card.voiceProfile.delivery }
    });
  }
  if (recorded?.narrator) for (const key of ['delivery', 'narratorDelivery', 'deliveryInstructions']) {
    if (Object.hasOwn(recorded.narrator, key)) legacy.settings[key] = recorded.narrator[key];
  }
  return legacy;
}
