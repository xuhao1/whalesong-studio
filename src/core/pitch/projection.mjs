// SPDX-License-Identifier: LGPL-3.0-or-later
// Pitch-only source port; see docs/local-pitch.md for provenance.
import { openCast, voiceFor, speakerCard, isSkipped, speechRenderKey, reelPath } from '../pipelines/audio.js';
import { describesVoices, AUDIOGEN_NARRATOR } from '../media/voices.js';
import { encodeWav, parseWav } from '../media/wav.js';
import { identityHash, sha256, readAuthorizedAudio, resolvePitchAsset } from './audible.mjs';
import { normalizePitch, readWavInfo } from './renderer.mjs';
import { legacyDeliveryContext, legacyDeliveryLine, recordedLegacyAuditionContext } from './legacy.mjs';
import { importedLegacyPublicationProof } from './imported-legacy.mjs';
import { verifiedHistoricalPronunciationBaseline, verifiedLegacyPronunciationBaseline } from '../pronunciation/recording.mjs';
import { preparePronunciationChoice } from '../pronunciation/providers.mjs';
const errorMessage = error => error instanceof Error ? error.message : String(error);
function hasMeaningfulDeliverySpec(value) {
  if (value === void 0 || value === null) return false;
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return true;
  return Object.entries(value).some(([key, text]) => {
    if (!["text", "pace", "emotion", "intensity", "accent", "pronunciation"].includes(key) || typeof text !== "string") return true;
    if (key === "pace" || key === "intensity") return true;
    return text.trim().length > 0;
  });
}
// Read-only pitch context: never save the cast or mutate canonical scripts.
function pitchOwner(line, characters) {
  if (line.kind === "narration" || line.speaker === void 0 && line.speakerName === void 0) return { kind: "narrator" };
  const card = characters.find(card => card.id === line.speaker) ?? (line.speaker === void 0 && line.speakerName !== void 0 ? speakerCard(characters, line.speakerName) : void 0);
  return card ? { kind: "character", characterId: card.id } : void 0;
}
function pitchOwnerKey(owner) { return owner?.kind === "narrator" ? "narrator" : owner?.kind === "character" ? `character:${owner.characterId}` : "unresolved"; }
async function pitchContext(core, runtime) {
  const nativeSpeech = typeof core.ensureNativeSpeech === 'function' ? await core.ensureNativeSpeech(runtime) : core.nativeSpeech;
  const settings = (await core.settingsOf(runtime)).tts;
  const characters = await runtime.project.characters();
  const cast = await openCast(runtime.project, settings);
  return { settings, characters, cast, nativeSpeech };
}
function ownerPitch(context, owner) {
  if (owner?.kind === "narrator") return normalizePitch(context.settings.narratorPitchSemitones);
  if (owner?.kind === "character") return normalizePitch(context.characters.find(card => card.id === owner.characterId)?.voiceProfile?.pitchSemitones);
  return 0;
}
function ownerProfileHash(context, owner) {
  if (owner?.kind !== "narrator" && (owner?.kind !== "character" || !context.characters.some(card => card.id === owner.characterId))) throw new Error("pitch: unknown owner");
  const card = owner.kind === "character" ? context.characters.find(card => card.id === owner.characterId) : void 0;
  return identityHash({ owner, settings: context.settings, card, cast: { characters: Object.fromEntries(context.cast.taken), extras: Object.fromEntries(context.cast.extras) } });
}
async function pitchProfileHash(core, runtime, owner) { return ownerProfileHash(await pitchContext(core, runtime), owner); }
async function pitchScripts(project, canonical) {
  const chapters = [...await project.chapters()];
  for (const branch of await project.lines()) chapters.push(...await project.chapters(branch.id));
  const scripts = new Map();
  for (const chapter of chapters) if (!scripts.has(chapter.plan.id)) {
    const script = await project.audioScript(chapter.plan.id);
    if (script) scripts.set(chapter.plan.id, script);
  }
  if (canonical && !scripts.has(canonical.chapterId)) scripts.set(canonical.chapterId, canonical);
  return [...scripts.values()];
}
function pitchLineIdentity(context, script, line) {
  const owner = pitchOwner(line, context.characters);
  const choice = voiceFor(line, context.characters, context.settings, new Map(context.cast.taken), new Map(context.cast.extras));
  const expectedKey = speechRenderKey(context.settings, choice, line);
  return { chapterId: script.chapterId, lineId: line.id, owner, profileHash: owner ? ownerProfileHash(context, owner) : void 0, line, expectedKey };
}
function matchesLegacyDeliveryBaseline(context, line) {
  if (context.settings.provider !== "gemini" || line.speechRecipeKey != null || line.selectedTakeId != null || !line.audio || !line.renderKey) return false;
  const legacy = legacyDeliveryContext(context);
  const source = legacyDeliveryLine(line);
  const choice = voiceFor(source, legacy.characters, legacy.settings, new Map(legacy.cast.taken), new Map(legacy.cast.extras));
  return line.renderKey === speechRenderKey(legacy.settings, choice, source);
}
async function currentImportedLegacyProof(core, runtime, line, context) {
  if (!context.nativeSpeech?.cutoverRequested || context.settings.provider !== "gemini" || line.speaker !== undefined && !pitchOwner(line, context.characters) || ['speechRecipeKey', 'selectedTakeId'].some(key => Object.hasOwn(line, key))) return undefined;
  const legacy = legacyDeliveryContext(context), source = legacyDeliveryLine(line);
  const choice = voiceFor(source, legacy.characters, legacy.settings, new Map(legacy.cast.taken), new Map(legacy.cast.extras));
  if (!line.renderKey || line.renderKey !== speechRenderKey(legacy.settings, choice, source) || choice.sample) return undefined;
  return await importedLegacyPublicationProof(runtime.project, context.nativeSpeech.journal, line, {text: source.text, direction: choice.direction ?? "", voice: choice.voice ?? "", model: legacy.settings.model ?? "gemini-3.8-flash-tts"});
}
async function verifiedNativeBaseline(core, runtime, script, line, context) {
  if (!context.nativeSpeech?.journal || !line.selectedTakeId || !line.speechRecipeKey || line.audio !== `assets/audio/takes/${line.selectedTakeId}.wav`) return false;
  const operation = context.nativeSpeech.journal.listTakes({ projectId: runtime.project.root, chapterId: script.chapterId, lineId: line.id }).find(row => row.takeId === line.selectedTakeId && row.state === "completed" && row.recipeKey === line.speechRecipeKey && row.projectId === runtime.project.root && row.chapterId === script.chapterId && row.lineId === line.id);
  if (!operation || !operation.artifact?.rawSha256) return false;
  const { lineSpeechContext } = await import('../speech/studio.mjs');
  const current = await lineSpeechContext(core, runtime, script.chapterId, line.id);
  return current.recipe?.recipeKey === line.speechRecipeKey && sha256(await readAuthorizedAudio(runtime.project, line.audio, { baseline: true })) === operation.artifact.rawSha256;
}
async function eligibleBaseline(core, runtime, context, script, line, selected, importedProof, allowHistorical = false) {
  if (Object.hasOwn(line, 'selectedTakeId') || Object.hasOwn(line, 'speechRecipeKey')) {
    if (await verifiedNativeBaseline(core,runtime,script,line,context)) return true;
    return allowHistorical && await verifiedHistoricalPronunciationBaseline(core,runtime,script,line,context,pitchOwner(line,context.characters));
  }
  if (line.pronunciationRecording) {
    const choice=voiceFor(line,context.characters,context.settings,new Map(context.cast.taken),new Map(context.cast.extras));
    return verifiedLegacyPronunciationBaseline(runtime.project,context.settings,choice,line,context.characters);
  }
  if (context.nativeSpeech?.cutoverRequested && context.settings.provider === 'gemini') return !!importedProof;
  return line.renderKey === selected.expectedKey || matchesLegacyDeliveryBaseline(context, line);
}
async function pitchedLine(core, runtime, script, line, context, scripts, override, signal, readinessOnly = false, allowHistorical = false) {
  if (line.audible !== void 0) throw new Error("pitch: expected canonical script, not an audible projection");
  const owner = pitchOwner(line, context.characters);
  if (isSkipped(line, context.settings)) return { ...line, audible: { status: "skipped", baselineAsset: line.audio, baselineRenderKey: line.renderKey, semitones: 0, owner } };
  const semitones = override ?? ownerPitch(context, owner);
  if (semitones === 0) return { ...line, audible: { baselineAsset: line.audio, baselineRenderKey: line.renderKey, semitones: 0, owner } };
  if (line.audio === void 0) return { ...line, audible: { status: "baseline-missing", baselineAsset: void 0, baselineRenderKey: line.renderKey, semitones, owner } };
  const importedProof = context.nativeSpeech?.cutoverRequested && context.settings.provider === "gemini" && !Object.hasOwn(line, 'speechRecipeKey') && !Object.hasOwn(line, 'selectedTakeId') ? await currentImportedLegacyProof(core, runtime, line, context) : undefined;
  const selected = pitchLineIdentity(context, script, line);
  const recordedWithPreviousDelivery = line.renderKey !== selected.expectedKey;
  if (!owner || !line.audio || !line.renderKey || !await eligibleBaseline(core, runtime, context, script, line, selected, await currentImportedLegacyProof(core, runtime, line, context), allowHistorical) || context.settings.provider === "none") throw new Error("pitch: no eligible CURRENT baseline for this owner/provider/voice; no speech was purchased");
  const peers = scripts.flatMap(script => script.lines.filter(other => !isSkipped(other, context.settings) && other.audio === line.audio).map(other => ({ script, other })));
  const mixedIdentity = () => peers.map(({ script, other }) => pitchLineIdentity(context, script, other));
  for (const { other } of peers) {
    const peerOwner = pitchOwner(other, context.characters);
    const pitch = pitchOwnerKey(peerOwner) === pitchOwnerKey(owner) ? semitones : ownerPitch(context, peerOwner);
    if (pitch !== semitones) throw new Error("pitch: shared mixed-speaker baseline has incompatible pitches");
  }
  if (readinessOnly) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    const info = readWavInfo(await readAuthorizedAudio(runtime.project, line.audio, { baseline: true }));
    if (info.sampleRate !== 24000 || info.channels !== 1 || info.pcmBits !== 16) throw new Error(`pitch: line ${line.id}: nonzero pitch requires mono PCM16 WAV at 24 kHz`);
    return { ...line, duration: info.frameCount / info.sampleRate, audible: { status: "checked-only", lineId: line.id, baselineAsset: line.audio, baselineRenderKey: line.renderKey, owner, semitones, recordedWithPreviousDelivery } };
  }
  const identity = identityHash({ selected, peers: mixedIdentity(), semitones, importedProof });
  const result = await resolvePitchAsset(runtime.project, { asset: line.audio, semitones, identity, recheck: async expected => {
    const currentContext = await pitchContext(core, runtime);
    const currentScript = await runtime.project.audioScript(script.chapterId);
    const currentLine = currentScript?.lines.find(other => other.id === line.id);
    if (!currentLine || !await eligibleBaseline(core, runtime, currentContext, currentScript, currentLine, pitchLineIdentity(currentContext, currentScript, currentLine), await currentImportedLegacyProof(core, runtime, currentLine, currentContext), allowHistorical)) return false;
    const currentScripts = await pitchScripts(runtime.project);
    const currentPeers = currentScripts.flatMap(script => script.lines.filter(other => !isSkipped(other, currentContext.settings) && other.audio === line.audio).map(other => pitchLineIdentity(currentContext, script, other)));
    const currentProof = importedProof ? await currentImportedLegacyProof(core, runtime, currentLine, currentContext) : undefined;
    if (importedProof && !currentProof) return false;
    return identityHash({ selected: pitchLineIdentity(currentContext, currentScript, currentLine), peers: currentPeers, semitones, importedProof: currentProof }) === expected;
  } }, signal);
  return { ...line, audio: result.asset, duration: result.frameCount / result.sampleRate, renderKey: result.recipeKey, audible: { ...result, baselineAsset: line.audio, baselineRenderKey: line.renderKey, owner, expectedProfileHash: selected.profileHash, recordedWithPreviousDelivery } };
}
function pitchCancellation(error, signal) { return signal?.aborted === true || error?.name === "AbortError"; }
async function projectAudibleScript(core, runtime, canonicalScript, signal, { viewOnly = false, readinessOnly = false } = {}) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  const context = await pitchContext(core, runtime);
  const importedProofs = new Map();
  if (!viewOnly && context.settings.provider !== 'gemini') {
    for (const line of canonicalScript.lines) if (line.audio && line.pronunciationRecording && !isSkipped(line,context.settings)) {
      let compatible=false;
      try {
        const base=voiceFor(line,context.characters,context.settings,new Map(context.cast.taken),new Map(context.cast.extras));
        const choice=await preparePronunciationChoice(runtime.project,context.settings,base,line,{source:{type:'script',id:canonicalScript.chapterId,chapterId:canonicalScript.chapterId,lineId:line.id},context:{chapterId:canonicalScript.chapterId,language:(await runtime.project.manifest()).language}});
        compatible=speechRenderKey(context.settings,choice,line)===line.renderKey && await verifiedLegacyPronunciationBaseline(runtime.project,context.settings,base,line,context.characters);
      } catch { /* Publication fails closed; view-only playback is handled independently. */ }
      if (!compatible) throw new Error(`speech: changed pronunciation recordings block publication: ${line.id}; choose a compatible take; no automatic regeneration`);
    }
  }
  if (!viewOnly && context.nativeSpeech?.cutoverRequested && context.settings.provider === "gemini") {
    const { lineSpeechContext } = await import('../speech/studio.mjs');
    const stale = [];
    for (const line of canonicalScript.lines) if (line.audio && !isSkipped(line, context.settings)) {
      const importedProof = await currentImportedLegacyProof(core, runtime, line, context);
      if (importedProof) { importedProofs.set(line.id, importedProof); continue; }
      const current = await lineSpeechContext(core, runtime, canonicalScript.chapterId, line.id);
      // Publication must prove the selected raw take even at pitch 0, where
      // pitchedLine deliberately preserves historical playback without DSP.
      if (!line.speechRecipeKey || line.speechRecipeKey !== current.recipe?.recipeKey || !await verifiedNativeBaseline(core, runtime, canonicalScript, line, context)) stale.push(line.id);
    }
    if (stale.length) throw new Error(`speech: historical or changed selected recordings block publication: ${stale.join(", ")}. Select compatible takes; export never regenerates.`);
  }
  const scripts = await pitchScripts(runtime.project, canonicalScript);
  const lines = [];
  for (const line of canonicalScript.lines) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    try {
      lines.push(await pitchedLine(core, runtime, canonicalScript, line, context, scripts, void 0, signal, readinessOnly, viewOnly));
    } catch (error) {
      if (pitchCancellation(error, signal)) throw error;
      if (!viewOnly) {
        if (error instanceof Error) { error.message = `pitch: line ${line.id}: ${error.message}`; throw error; }
        throw new Error(`pitch: line ${line.id}: ${errorMessage(error)}`, { cause: error });
      }
      const owner = pitchOwner(line, context.characters);
      let semitones;
      try { semitones = ownerPitch(context, owner); } catch { /* invalid saved pitch is also unavailable, never coerced */ }
      const reason = `Line ${line.id}: ${errorMessage(error)}`;
      const warning = `Local pitch unavailable for line ${line.id}. This recording may predate the current voice/delivery. Set pitch to 0 to play the original recording (reset is never automatic); request a new take only if you want the new delivery. ${reason}`;
      const { audio: _audio, renderKey: _renderKey, audible: _audible, ...readable } = line;
      lines.push({ ...readable, error: warning, audible: { status: "unavailable", lineId: line.id, baselineAsset: line.audio, baselineRenderKey: line.renderKey, owner, ...semitones !== void 0 ? { semitones } : {}, reason } });
    }
  }
  if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  if (importedProofs.size) {
    const currentContext = await pitchContext(core, runtime);
    const currentScript = await runtime.project.audioScript(canonicalScript.chapterId);
    for (const [id, proof] of importedProofs) {
      const before = canonicalScript.lines.find(line => line.id === id), current = currentScript?.lines.find(line => line.id === id);
      const currentProof = current && await currentImportedLegacyProof(core, runtime, current, currentContext);
      if (!currentProof || identityHash(pitchLineIdentity(context, canonicalScript, before)) !== identityHash(pitchLineIdentity(currentContext, currentScript, current)) || identityHash(currentProof) !== identityHash(proof)) throw new Error(`pitch: imported legacy proof changed for line ${id}`);
    }
  }
  return { ...canonicalScript, lines };
}
// Explicit free retry: only requested canonical lines, never speech or cast writes.
async function retryLocalPitch(core, runtime, { chapter, lines: requested }, signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  const located = await runtime.project.findChapter(chapter);
  const script = located && await runtime.project.audioScript(located.plan.id);
  if (!script) throw new Error("pitch: this chapter has no audio script");
  const context = await pitchContext(core, runtime);
  const scripts = await pitchScripts(runtime.project, script);
  const wanted = requested === void 0 ? void 0 : new Set(requested);
  const ready = [], unavailable = [];
  for (const line of script.lines) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    if (wanted && !wanted.has(line.id)) continue;
    try {
      const projected = await pitchedLine(core, runtime, script, line, context, scripts, void 0, signal, false, true);
      if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
      if (projected.audible?.status === "baseline-missing" || !projected.audio && projected.audible?.status !== "skipped") throw new Error("pitch: baseline missing");
      ready.push(line.id);
    } catch (error) {
      if (pitchCancellation(error, signal)) throw error;
      unavailable.push({ lineId: line.id, reason: errorMessage(error) });
    }
  }
  if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  for (const id of wanted ?? []) if (!script.lines.some(line => line.id === id)) unavailable.push({ lineId: id, reason: "pitch: line no longer exists" });
  return { chapterId: script.chapterId, ready, unavailable };
}
async function audibleScript(core, runtime, canonicalScript, signal, { viewOnly = false } = {}) {
  return await projectAudibleScript(core, runtime, canonicalScript, signal, { viewOnly });
}
async function audiblePerformance(core, runtime, line, { signal, legacyRecipeKey, recheck } = {}) {
  const context = await pitchContext(core, runtime);
  const owner = pitchOwner(line, context.characters);
  if (line.audible !== void 0) throw new Error("pitch: expected canonical performance");
  if (isSkipped(line, context.settings)) return { ...line, audible: { status: "skipped", baselineAsset: line.audio, baselineRenderKey: line.renderKey, semitones: 0, owner } };
  const semitones = ownerPitch(context, owner);
  if (semitones === 0) return { ...line, audible: { baselineAsset: line.audio, baselineRenderKey: line.renderKey, semitones: 0, owner } };
  if (!owner || !line.audio || !legacyRecipeKey || line.renderKey !== legacyRecipeKey || typeof recheck !== "function" || context.settings.provider === "none") throw new Error("pitch: performance baseline provenance is unproven; no paid fallback");
  const expectedProfileHash = ownerProfileHash(context, owner);
  const scripts = await pitchScripts(runtime.project);
  for (const script of scripts) for (const peer of script.lines) if (!isSkipped(peer, context.settings) && peer.audio === line.audio && ownerPitch(context, pitchOwner(peer, context.characters)) !== semitones) throw new Error("pitch: shared mixed-speaker baseline has incompatible pitches");
  const sharedSignature = (context, scripts) => identityHash(scripts.flatMap(script => script.lines.filter(peer => !isSkipped(peer, context.settings) && peer.audio === line.audio).map(peer => pitchLineIdentity(context, script, peer))));
  const shared = sharedSignature(context, scripts);
  const identity = identityHash({ line, legacyRecipeKey, expectedProfileHash, shared });
  const result = await resolvePitchAsset(runtime.project, { asset: line.audio, semitones, identity, recheck: async () => {
    if (await recheck() !== true) return false;
    const current = await pitchContext(core, runtime);
    return ownerProfileHash(current, owner) === expectedProfileHash && sharedSignature(current, await pitchScripts(runtime.project)) === shared;
  } }, signal);
  return { ...line, audio: result.asset, duration: result.frameCount / result.sampleRate, renderKey: result.recipeKey, audible: { ...result, baselineAsset: line.audio, baselineRenderKey: line.renderKey, owner, expectedProfileHash } };
}
function auditionProofName(owner) { return `${identityHash(owner)}.json`; }
function withoutPitch(value) {
  if (Array.isArray(value)) return value.map(withoutPitch);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key, item]) => key !== "pitchSemitones" && key !== "narratorPitchSemitones" && key !== "updatedAt" && !(["delivery", "narratorDelivery"].includes(key) && !hasMeaningfulDeliverySpec(item)) && !(key === "deliveryInstructions" && (item == null || typeof item === "string" && !item.trim()))).map(([key, item]) => [key, withoutPitch(item)]));
  return value;
}
async function auditionSampleHash(project, asset) {
  if (!asset) return void 0;
  try { return sha256(await readAuthorizedAudio(project, asset, { baseline: true })); } catch { return "unavailable"; }
}
async function auditionIdentity(runtime, context, owner, direction, text, conditioning) {
  const card = owner.kind === "character" ? context.characters.find(card => card.id === owner.characterId) : void 0;
  if (owner.kind === "character" && !card) throw new Error("pitch: audition owner no longer exists");
  const deliverySettings = conditioning?.nativeDelivery === true || conditioning?.legacyCompilerOptIn === true ? { ...context.settings, nativeSpeechDelivery: true } : context.settings;
  let choice = card ? voiceFor({ kind: "dialogue", speaker: card.id, speakerName: card.name, ...direction !== void 0 ? { direction } : {} }, context.characters, deliverySettings, new Map(context.cast.taken), new Map(context.cast.extras)) : conditioning?.nativeDelivery === true || conditioning?.legacyCompilerOptIn === true ? voiceFor({ kind: "narration", ...direction !== void 0 ? { direction } : {} }, context.characters, deliverySettings, new Map(context.cast.taken), new Map(context.cast.extras)) : { voice: context.settings.narratorVoice ?? (describesVoices(context.settings.provider) ? AUDIOGEN_NARRATOR : void 0), ...direction !== void 0 ? { direction } : {} };
  if (conditioning?.nativeDelivery === true) {
    const { nativeCastChoice } = await import('../speech/casting.mjs');
    const { compileDelivery } = await import('../speech/recipe.mjs');
    const line = { kind: card ? 'dialogue' : 'narration', ...(card ? { speaker: card.id, speakerName: card.name } : {}), ...(direction !== undefined ? { direction } : {}) };
    choice = { ...(await nativeCastChoice(runtime.project, context.settings, { lines: [line] }, line)).choice };
    choice.voice ??= context.settings.narratorVoice ?? 'Kore';
    const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));
    const { effectiveStyle } = compileDelivery({
      projectDefaults: defined({ instructions: context.settings.deliveryInstructions, delivery: context.settings.delivery }),
      ...(card ? { profile: card.voiceProfile ?? {} } : { narrator: defined({ instructions: context.settings.narratorInstructions, delivery: context.settings.narratorDelivery }) }),
      lineDelivery: direction !== undefined ? { mode: 'append', value: { text: direction } } : { mode: 'inherit' }
    });
    if (effectiveStyle) choice.direction = effectiveStyle; else delete choice.direction;
  }
  const language = (await runtime.project.manifest()).language;
  const sampleSha256 = await auditionSampleHash(runtime.project, choice.sample);
  let referenceSha256;
  if (conditioning?.referenceAsset) referenceSha256 = sha256(encodeWav(parseWav(await readAuthorizedAudio(runtime.project, conditioning.referenceAsset, { baseline: true }))));
  const data = { owner, provider: context.settings.provider, model: context.settings.model, choice, text, direction, language, card: withoutPitch(card), narrator: owner.kind === "narrator" ? withoutPitch(context.settings) : void 0, sampleSha256, referenceAsset: conditioning?.referenceAsset, referenceSha256, ...conditioning?.nativeDelivery === true ? { nativeDelivery: true, projectId: runtime.project.root, nativeSettings: withoutPitch(context.settings) } : {} };
  return { data, recipe: identityHash(data) };
}
async function saveAuditionProof(core, runtime, { owner, direction, text, choice, request, path, bytes, provider, sourceProfileHash, sourceSampleSha256, nativeDelivery = false }) {
  if (!owner) return;
  const context = await pitchContext(core, runtime);
  let referenceAsset;
  if (request.reference) {
    const expected = sha256(encodeWav(request.reference));
    for (const candidate of [`assets/${reelPath(context.settings, choice)}`, choice.sample].filter(Boolean)) {
      try { if (sha256(encodeWav(parseWav(await readAuthorizedAudio(runtime.project, candidate, { baseline: true })))) === expected) { referenceAsset = candidate; break; } } catch { /* no proof for unidentifiable conditioning */ }
    }
    if (!referenceAsset) return;
  }
  const identity = await auditionIdentity(runtime, context, owner, direction, text, { referenceAsset, nativeDelivery });
  // Do not certify a recording if its profile changed while the paid call ran.
  if (identityHash(identity.data.choice) !== identityHash(choice) || identity.data.provider !== provider || identity.data.language !== request.language || identityHash(withoutPitch({ settings: context.settings, card: identity.data.card })) !== sourceProfileHash || identity.data.sampleSha256 !== sourceSampleSha256) return;
  const proof = { schema: 1, owner, direction, text, asset: path, baseSha256: sha256(bytes), identity, referenceAsset, ...nativeDelivery ? { nativeDelivery: true } : {} };
  await runtime.project.writeRecord(["pitch-auditions", auditionProofName(owner)], proof);
  return true;
}
async function auditionPitchPreview(core, runtime, params, semitones, expectedProfileHash, signal) {
  if (params.lineId !== void 0 || params.chapter !== void 0) return void 0;
  const project = runtime.project;
  const proof = await project.readRecord("pitch-auditions", auditionProofName(params.owner));
  if (!proof) return void 0;
  if (proof.schema !== 1 || pitchOwnerKey(proof.owner) !== pitchOwnerKey(params.owner) || typeof proof.asset !== "string" || !/^assets\/audio\/auditions\/[a-f0-9]{10}(?:-[a-f0-9-]{36})?\.wav$/.test(proof.asset)) throw new Error("pitch: invalid audition provenance");
  const proofHash = identityHash(proof);
  let recordedWithPreviousDelivery = false;
  const assertProof = async () => {
    if (signal?.aborted) throw signal.reason ?? new Error("pitch: aborted");
    const context = await pitchContext(core, runtime);
    const current = await auditionIdentity(runtime, context, params.owner, proof.direction, proof.text, proof);
    const intactIdentity = !!proof.identity?.data && identityHash(proof.identity.data) === proof.identity.recipe;
    let compatible = intactIdentity && (current.recipe === proof.identity.recipe || identityHash(withoutPitch(current.data)) === identityHash(withoutPitch(proof.identity.data)));
    if (!compatible && context.settings.provider === "gemini" && !proof.nativeDelivery && !proof.identity?.data?.nativeDelivery && proof.identity?.data && identityHash(proof.identity.data) === proof.identity.recipe) {
      const recordedContext = recordedLegacyAuditionContext(context, proof.identity.data);
      for (const legacyCompilerOptIn of [false, true]) {
        const recorded = await auditionIdentity(runtime, recordedContext, params.owner, proof.direction, proof.text, { ...proof, legacyCompilerOptIn });
        if (identityHash(withoutPitch(recorded.data)) === identityHash(withoutPitch(proof.identity.data))) { compatible = true; break; }
      }
      recordedWithPreviousDelivery = compatible;
    }
    if (ownerProfileHash(context, params.owner) !== expectedProfileHash || !compatible || identityHash(await project.readRecord("pitch-auditions", auditionProofName(params.owner))) !== proofHash || sha256(await readAuthorizedAudio(project, proof.asset, { baseline: true })) !== proof.baseSha256) throw new Error("pitch: audition baseline, conditioning or profile changed; no speech was purchased");
    // Audition paths are legacy voice-based: another used owner may share it.
    for (const script of await pitchScripts(project)) for (const line of script.lines) if (!isSkipped(line, context.settings) && line.audio === proof.asset && pitchOwnerKey(pitchOwner(line, context.characters)) !== pitchOwnerKey(params.owner) && ownerPitch(context, pitchOwner(line, context.characters)) !== semitones) throw new Error("pitch: shared mixed-speaker baseline has incompatible pitches");
    for (const owner of [{ kind: "narrator" }, ...context.characters.map(card => ({ kind: "character", characterId: card.id }))]) {
      if (pitchOwnerKey(owner) === pitchOwnerKey(params.owner)) continue;
      const other = await project.readRecord("pitch-auditions", auditionProofName(owner));
      if (other?.asset === proof.asset && other.baseSha256 === proof.baseSha256 && ownerPitch(context, owner) !== semitones) throw new Error("pitch: shared mixed-speaker audition baseline has incompatible pitches");
    }
  };
  await assertProof();
  if (semitones === 0) {
    const bytes = await readAuthorizedAudio(project, proof.asset, { baseline: true });
    const info = readWavInfo(bytes);
    await assertProof();
    return { asset: proof.asset, recipeKey: proof.identity.recipe, expectedProfileHash, baseSha256: sha256(bytes), frameCount: info.frameCount, sampleRate: info.sampleRate, recordedWithPreviousDelivery };
  }
  const result = await resolvePitchAsset(project, { asset: proof.asset, semitones, identity: proofHash, recheck: async () => { await assertProof(); return true; } }, signal);
  return { ...result, expectedProfileHash, recordedWithPreviousDelivery };
}
async function pitchPreview(core, runtime, params, signal) {
  const semitones = normalizePitch(params.semitones);
  const context = await pitchContext(core, runtime);
  const expectedProfileHash = ownerProfileHash(context, params.owner);
  if (params.expectedProfileHash !== void 0 && params.expectedProfileHash !== expectedProfileHash) throw new Error("pitch: profile changed; request a fresh preview");
  let scripts = await pitchScripts(runtime.project);
  const allScripts = scripts;
  if (params.chapter !== void 0) {
    const chapter = await runtime.project.findChapter(params.chapter);
    if (!chapter) throw new Error("pitch: chapter not found");
    scripts = scripts.filter(script => script.chapterId === chapter.plan.id);
  }
  const candidates = scripts.flatMap(script => script.lines.filter(line => !isSkipped(line, context.settings) && (!params.lineId || line.id === params.lineId) && pitchOwnerKey(pitchOwner(line, context.characters)) === pitchOwnerKey(params.owner)).map(line => ({ script, line })));
  let last;
  for (const { script, line } of candidates) {
    try {
      // Eligibility is required even when preview requests zero.
      const selected = pitchLineIdentity(context, script, line);
      if (!line.audio || !line.renderKey || !await eligibleBaseline(core, runtime, context, script, line, selected, await currentImportedLegacyProof(core, runtime, line, context), true) || context.settings.provider === "none") throw new Error("pitch: stale baseline");
      for (const peerScript of allScripts) for (const peer of peerScript.lines) if (!isSkipped(peer, context.settings) && peer.audio === line.audio && pitchOwnerKey(pitchOwner(peer, context.characters)) !== pitchOwnerKey(params.owner) && ownerPitch(context, pitchOwner(peer, context.characters)) !== semitones) throw new Error("pitch: shared mixed-speaker baseline has incompatible pitches");
      const projected = await pitchedLine(core, runtime, script, line, context, allScripts, semitones, signal, false, true);
      if (semitones !== 0) return { ...projected.audible, expectedProfileHash };
      const bytes = await readAuthorizedAudio(runtime.project, line.audio, { baseline: true });
      const info = readWavInfo(bytes);
      if (await pitchProfileHash(core, runtime, params.owner) !== expectedProfileHash || identityHash(await runtime.project.audioScript(script.chapterId)) !== identityHash(script) || sha256(await readAuthorizedAudio(runtime.project, line.audio, { baseline: true })) !== sha256(bytes)) throw new Error("pitch: baseline/profile changed");
      return { asset: line.audio, recipeKey: line.renderKey, expectedProfileHash, baseSha256: sha256(bytes), frameCount: info.frameCount, sampleRate: info.sampleRate };
    } catch (error) { if (signal?.aborted) throw error; last = error; }
  }
  const audition = await auditionPitchPreview(core, runtime, params, semitones, expectedProfileHash, signal);
  if (audition) return audition;
  throw last ?? new Error("pitch: no eligible CURRENT same-owner baseline; preview does not buy speech, and legacy audition/reference samples without provenance are not eligible");
}

export { audibleScript, audiblePerformance, retryLocalPitch, pitchPreview, pitchProfileHash, saveAuditionProof, withoutPitch, auditionSampleHash };
