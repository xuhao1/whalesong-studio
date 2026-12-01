// SPDX-License-Identifier: LGPL-3.0-or-later
// Explicit native auditions share the same journal/admission/one-shot transport.
import { resolveSpeechRecipe, canonical, validateUnicode, validateLineDelivery } from './recipe.mjs';
import { identityHash, sha256, readAuthorizedAudio, writeAuthorizedAudio } from '../pitch/audible.mjs';
import { saveAuditionProof, withoutPitch, auditionSampleHash } from '../pitch/proof.mjs';
import { nativeCastChoice } from './casting.mjs';
import { resolvePronunciationRecipe, requireReadyPronunciation } from '../pronunciation/speech.mjs';

const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));
const invalid = () => { throw new TypeError('speech: invalid native audition'); };
function inputs(params, generating) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) invalid();
  if (typeof params.text !== 'string' || params.text.length > 600) invalid();
  validateUnicode(params.text);
  if (!params.text.trim() || [...params.text].length > 300) invalid();
  if (params.character !== undefined && (typeof params.character !== 'string' || !params.character || params.voice !== undefined)) invalid();
  if (params.voice !== undefined && typeof params.voice !== 'string') invalid();
  if (params.direction !== undefined) validateUnicode(params.direction);
  if (params.delivery !== undefined) validateLineDelivery(params.delivery);
  if (params.delivery !== undefined && params.direction !== undefined) invalid();
  if (generating && (typeof params.intentId !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/u.test(params.intentId) || /\s/u.test(params.intentId))) invalid();
  if (params.mode !== undefined && !['reuse-or-generate', 'new-take'].includes(params.mode)) invalid();
  for (const key of ['expectedRevision', 'expectedRecipeKey']) if (params[key] !== undefined && (typeof params[key] !== 'string' || !/^[a-f0-9]{64}$/u.test(params[key]) || params[key].length !== 64)) invalid();
}
async function context(core, runtime, params) {
  const { project } = runtime;
  const native = await core.ensureNativeSpeech(runtime);
  const settings = (await core.settingsOf(runtime)).tts;
  if (settings.provider !== 'gemini') invalid();
  const card = params.character !== undefined ? await project.findCharacter(params.character) : undefined;
  if (params.character !== undefined && !card) throw new Error('speech: audition character not found');
  const line = {
    kind: card ? 'dialogue' : 'narration',
    ...(card ? { speaker: card.id, speakerName: card.name } : {}),
    ...(params.direction !== undefined ? { direction: params.direction } : {}),
    ...(params.delivery !== undefined ? { delivery: params.delivery } : {}),
  };
  const resolved = (await nativeCastChoice(project,settings,{lines:[line]},line)).choice;
  const owner = card ? { kind: 'character', characterId: card.id } : params.voice === undefined ? { kind: 'narrator' } : undefined;
  const baseRecipe = resolveSpeechRecipe({
    projectId: project.root,
    cloudProject: native?.cloudProject ?? 'unconfigured-project',
    model: settings.nativeCloud?.model,
    sourceText: params.text,
    voice: params.voice ?? resolved.voice ?? settings.narratorVoice ?? 'Kore',
    projectDefaults: defined({ instructions: settings.deliveryInstructions, delivery: settings.delivery }),
    ...(card ? { profile: card.voiceProfile ?? {} } : params.voice === undefined ? { narrator: defined({ instructions: settings.narratorInstructions, delivery: settings.narratorDelivery }) } : { profile: {} }),
    lineDelivery: params.delivery ?? (params.direction !== undefined ? { mode: 'append', value: { text: params.direction } } : { mode: 'inherit' }),
  });
  // Voice ownership identifies the performer, never the person/thing mentioned.
  const {recipe,pronunciation} = await resolvePronunciationRecipe(project,baseRecipe,{
    source:{type:'audition',id:identityHash({text:params.text,owner:owner??null})},
    context:card ? {speaker:{type:'character',id:card.id}} : owner?.kind==='narrator' ? {speaker:{type:'narrator',id:'narrator'}} : {},
  });
  const choice = { ...resolved, voice: baseRecipe.voice };
  if (recipe?.effectiveStyle) choice.direction = recipe.effectiveStyle;
  else delete choice.direction;
  if (params.voice !== undefined) delete choice.sample;
  const sourceProfileHash = identityHash(withoutPitch({ settings, card }));
  const sourceSampleSha256 = await auditionSampleHash(project, choice.sample);
  const revision = identityHash({ ...(recipe ? {recipeKey:recipe.recipeKey} : {blocked:pronunciation.blockers}), sourceProfileHash, sourceSampleSha256, owner: owner ?? null });
  const language = (await project.manifest()).language;
  return { recipe, pronunciation, revision, owner, choice, sourceProfileHash, sourceSampleSha256, language, line, settings, voice:baseRecipe.voice, model:baseRecipe.model };
}
export async function previewAudition(core, runtime, params) {
  inputs(params, false);
  params = structuredClone(params);
  const current = await context(core, runtime, params);
  const native = await core.ensureNativeSpeech(runtime);
  const preview = current.recipe ? native?.operations?.preview(current.recipe) ?? { recipe: current.recipe, reusable: false, providerCalls: 0 } : {reusable:false,providerCalls:0};
  return { ...preview, status:current.pronunciation.status, pronunciation:current.pronunciation, voice:current.voice, model:current.model, sourceText:params.text, revision: current.revision, nativeEnabled: !!native?.operations, freshTakesAvailable: !!native?.operations&&!!current.recipe };
}

export async function nativeAudition(core, runtime, params, task = {}) {
  if (runtime.project.sealed) throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book');
  inputs(params, true);
  params = structuredClone(params);
  const native = await core.ensureNativeSpeech(runtime);
  if (!native?.operations || !native.journal) throw new Error('speech: enable native Cloud before auditioning');
  const current = await context(core, runtime, params);
  requireReadyPronunciation(current.pronunciation);
  const mode = params.mode ?? 'reuse-or-generate';
  const previous = native.journal.getByIntent(params.intentId);
  const expectedRevision = params.expectedRevision ?? previous?.intent.expectedRevision ?? current.revision;
  const expectedRecipeKey = params.expectedRecipeKey ?? previous?.intent.expectedRecipeKey ?? current.recipe.recipeKey;
  const ownerKey = current.owner ? identityHash(current.owner) : `voice-${current.recipe.voice}`;
  const intent = { intentId: params.intentId, projectId: runtime.project.root, chapterId: 'audition', lineId: ownerKey, expectedRevision, expectedRecipeKey, mode };
  // Bind caller text/direction and owner as well as the resolved snapshot. An
  // identical retry may return old completion, but a changed input may not.
  const inputKey = identityHash({ text: params.text, character: params.character, voice: params.voice, direction: params.direction, delivery: params.delivery });
  intent.auditionInputKey = inputKey;
  let result;
  let superseded = false;
  if (previous) {
    if (canonical(previous.intent) !== canonical(intent)) throw new Error('speech: audition intent payload conflict');
    if (previous.recipe.recipeKey !== current.recipe.recipeKey || expectedRevision !== current.revision) {
      const operation = previous.state === 'prepared' ? native.journal.cancel(previous.operationId) : previous;
      if (operation.state !== 'completed') return { operation, reused: false, baselineSaved: false, proofEligible: false, superseded: true, reason: 'Saved audition settings changed; no automatic retry.' };
      result = { operation, reused: true };
      superseded = true;
    }
  }
  if (!result) {
    if (expectedRevision !== current.revision || expectedRecipeKey !== current.recipe.recipeKey) throw new Error('speech: saved audition changed; preview again before generating');
    if(current.owner?.kind === 'character') await nativeCastChoice(runtime.project,current.settings,{lines:[current.line]},current.line,{persist:true});
    task.job?.progress(0, 2, 'Preparing native audition');
    result = await native.operations.generate(intent, current.recipe, {
      signal: task.signal,
      revalidate: async () => {
        const fresh = await context(core, runtime, params);
        return fresh.pronunciation.status === 'ready' && fresh.revision === current.revision && fresh.recipe?.recipeKey === current.recipe.recipeKey;
      },
    });
  }
  if (result.operation.state !== 'completed') return { ...result, baselineSaved: false, proofEligible: false };
  const operation = result.operation;
  const bytes = await native.operations.verify(operation);
  // The take UUID is immutable and matches the existing pitch audition path
  // allowlist; repeated intents/reuse do not allocate a mutable voice-key path.
  const path = `assets/audio/auditions/${operation.recipeKey.slice(0, 10)}-${operation.takeId}.wav`;
  let existing;
  try { existing = await readAuthorizedAudio(runtime.project, path, { baseline: true }); }
  catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'novel/not-found') throw error; }
  if (existing) {
    if (sha256(existing) !== operation.artifact.rawSha256) throw new Error('speech: immutable audition asset collision');
  } else await writeAuthorizedAudio(runtime.project, path, bytes);
  // Recheck after the paid result and immediately before any proof/attachment.
  // Changed semantics retain immutable old-request bytes, never a fresh proof.
  try {
    const fresh = await context(core,runtime,params);
    if(fresh.pronunciation.status!=='ready'||fresh.revision!==current.revision||fresh.recipe?.recipeKey!==current.recipe.recipeKey)superseded=true;
  } catch { superseded=true; }
  let proven = false;
  // The legacy proof has no dictionary projection identity. Conservatively keep
  // matched auditions proof-ineligible; no-match legacy proof behavior survives.
  if (!superseded && params.delivery === undefined && !current.pronunciation.directives.length) {
    try {
      proven = await saveAuditionProof(core, runtime, {
        owner: current.owner, direction: params.direction, text: params.text,
        choice: current.choice, request: { language: current.language }, path, bytes,
        provider: 'gemini', sourceProfileHash: current.sourceProfileHash,
        sourceSampleSha256: current.sourceSampleSha256, nativeDelivery: true,
      }) === true;
    } catch { /* Raw take remains usable; no interpretation, replay or raw errors. */ }
  }
  task.job?.progress(2, 2, 'Native audition complete');
  return { ...result, path, duration: operation.artifact.durationSeconds, baselineSaved: true, proofEligible: proven, ...(superseded ? { superseded: true } : {}),
    ...!proven ? { reason: 'Audition saved; current profile provenance is ineligible for local pitch preview. No automatic retry.' } : {} };
}
