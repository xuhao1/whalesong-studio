// SPDX-License-Identifier: LGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { resolveSpeechRecipe, canonical, validateLineDelivery } from './recipe.mjs';
import { readAuthorizedAudio, writeAuthorizedAudio } from '../pitch/audible.mjs';
import { speakerCard, changeScript, speechRenderKey, isSkipped } from '../pipelines/audio.js';
import { nativeCastChoice } from './casting.mjs';
import { resolvePronunciationRecipe, requireReadyPronunciation } from '../pronunciation/speech.mjs';
import { readPronunciations } from '../pronunciation/store.mjs';

const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));

/** Authorized callers must obtain runtime through the existing project open gate. */
export async function lineSpeechContext(core, runtime, chapter, lineId, draft, {dictionary} = {}) {
  const project = runtime.project;
  const located = await project.findChapter(chapter);
  if (!located) throw new Error('speech: chapter not found');
  const script = await project.audioScript(located.plan.id);
  const saved = script?.lines.find(line => line.id === lineId);
  if (!saved) throw new Error('speech: line not found');
  if (draft !== undefined && (!draft || typeof draft !== 'object' || Array.isArray(draft) || Object.keys(draft).some(key => !['delivery', 'direction'].includes(key)))) throw new Error('speech: invalid preview draft');
  if (draft?.delivery !== undefined && draft.delivery !== null) validateLineDelivery(draft.delivery);
  const line = { ...saved, ...draft };
  const settings = (await core.settingsOf(runtime)).tts;
  if (settings.provider !== 'gemini') throw new Error('speech: native controls require Gemini');
  const {characters,choice} = await nativeCastChoice(project,settings,script,line);
  const card = line.kind !== 'narration' ? characters.find(card => card.id === line.speaker) ?? (line.speaker === undefined ? speakerCard(characters, line.speakerName ?? '') : undefined) : undefined;
  const native = await core.ensureNativeSpeech(runtime);
  const baseRecipe = resolveSpeechRecipe({
    projectId: project.root,
    cloudProject: native?.cloudProject ?? 'unconfigured-project',
    model: settings.nativeCloud?.model,
    sourceText: line.text,
    voice: choice.voice ?? settings.narratorVoice ?? 'Kore',
    projectDefaults: defined({ instructions: settings.deliveryInstructions, delivery: settings.delivery }),
    ...(card ? { profile: card.voiceProfile ?? {} } : line.kind === 'narration' || !line.speaker && !line.speakerName ? { narrator: defined({ instructions: settings.narratorInstructions, delivery: settings.narratorDelivery }) } : { profile: {} }),
    lineDelivery: line.delivery ?? (line.direction ? { mode: 'append', value: { text: line.direction } } : { mode: 'inherit' })
  });
  const {recipe,pronunciation} = await resolvePronunciationRecipe(project,baseRecipe,{dictionary,source:{type:'script',id:located.plan.id,chapterId:located.plan.id,lineId},context:{chapterId:located.plan.id,language:(await project.manifest()).language,...(card?{speaker:{type:'character',id:card.id}}:line.kind==='narration'||!line.speaker&&!line.speakerName?{speaker:{type:'narrator',id:'narrator'}}:{})}});
  // Selected take changes fence initial auto-selection without invalidating paid recipe.
  // Dictionary editor/evidence revisions deliberately do not participate.
  const revision = digest({ recipeKey: recipe?.recipeKey ?? baseRecipe.recipeKey, ...!recipe?{pronunciationBlocked:true}:{}, lineId, spoken:!isSkipped(line,settings), audio: saved.audio ?? null, selectedTakeId: saved.selectedTakeId ?? null });
  return { project, script, line, saved, settings, choice: { ...choice, direction: recipe?.effectiveStyle ?? baseRecipe.effectiveStyle }, recipe, baseRecipe, pronunciation, revision, chapterId: located.plan.id };
}

export async function previewLineSpeech(core, runtime, params, options={}) {
  const context = await lineSpeechContext(core, runtime, params.chapter, params.line, params.draft, options);
  const service = (await core.ensureNativeSpeech(runtime))?.operations;
  const preview = service && context.recipe ? service.preview(context.recipe) : { recipe: context.recipe, reusable: false, providerCalls: 0 };
  const savedRevision = params.draft === undefined ? context.revision : (await lineSpeechContext(core, runtime, params.chapter, params.line,undefined,options)).revision;
  return { ...preview, status:context.pronunciation.status,pronunciation:context.pronunciation,sourceText:context.line.text,voice:context.baseRecipe.voice,model:context.baseRecipe.model, revision: context.revision, savedRevision, transport: service ? 'native-cloud' : 'bridge-compatibility', freshTakesAvailable: !!service, draft: params.draft !== undefined, selectedTakeId: context.saved.selectedTakeId, historicalAudio: !!service && !!context.saved.audio && (!context.recipe || context.saved.speechRecipeKey !== context.recipe.recipeKey), legacyAudio: !!context.saved.audio && !context.saved.speechRecipeKey };
}

async function requireNative(core, runtime) {
  if (runtime.project.sealed) throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book');
  const native = await core.ensureNativeSpeech(runtime);
  if (!native?.operations) throw new Error('speech: enable native Cloud in your own settings before generating');
  return native;
}

export async function generateLineSpeech(core, runtime, params, signal, {preSendGuard} = {}) {
  const native = await requireNative(core, runtime);
  if (params.draft !== undefined) throw new Error('speech: save delivery before generating');
  const context = await lineSpeechContext(core, runtime, params.chapter, params.line);
  if (isSkipped(context.line,context.settings)) throw new Error('speech: this line is marked unspoken; enable it before generating');
  const previous = typeof params.intentId === 'string' ? native.journal?.getByIntent(params.intentId) : undefined;
  if (previous) {
    const expected = { intentId: params.intentId, projectId: context.project.root, chapterId: context.chapterId, lineId: params.line, expectedRevision: params.expectedRevision, expectedRecipeKey: params.expectedRecipeKey, mode: params.mode };
    if (canonical(previous.intent) !== canonical(expected)) throw new Error('speech: intent payload conflict');
    if (!context.recipe || params.expectedRevision !== context.revision || params.expectedRecipeKey !== context.recipe.recipeKey) {
      const operation = previous.state === 'prepared' ? native.journal.cancel(previous.operationId) : previous;
      if (operation.state === 'completed') await native.operations.verify(operation);
      return { operation, reused: operation.state === 'completed', candidate: true, superseded: true };
    }
  }
  requireReadyPronunciation(context.pronunciation);
  if (params.expectedRevision !== context.revision || params.expectedRecipeKey !== context.recipe.recipeKey) throw new Error('speech: saved line changed; preview again before generating');
  await nativeCastChoice(context.project,context.settings,context.script,context.line,{persist:true});
  if ((await lineSpeechContext(core,runtime,params.chapter,params.line)).revision !== params.expectedRevision) throw new Error('speech: casting changed; preview again before generating');
  const intent = { intentId: params.intentId, projectId: context.project.root, chapterId: context.chapterId, lineId: params.line, expectedRevision: params.expectedRevision, expectedRecipeKey: params.expectedRecipeKey, mode: params.mode };
  const result = await native.operations.generate(intent, context.recipe, { signal, revalidate: async () => {
    const fresh=await lineSpeechContext(core,runtime,params.chapter,params.line);
    return !isSkipped(fresh.line,fresh.settings)&&fresh.pronunciation.status==='ready'&&fresh.revision===intent.expectedRevision&&(!preSendGuard||await preSendGuard());
  } });
  if (result.operation.state !== 'completed') return result;
  const operation = result.operation;
  const bytes = await native.operations.verify(operation);
  const asset = `assets/audio/takes/${operation.takeId}.wav`;
  // Take assets are immutable; repeated completion must verify before reusing.
  let existing;
  try { existing = await readAuthorizedAudio(context.project, asset, { baseline: true }); } catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'novel/not-found') throw error; }
  if (existing) {
    if (createHash('sha256').update(existing).digest('hex') !== operation.artifact.rawSha256) throw new Error('speech: take asset collision');
  } else await writeAuthorizedAudio(context.project, asset, bytes);
  let selected = false;
  await changeScript(context.project, context.chapterId, async current => {
    const fresh = await lineSpeechContext(core, runtime, context.chapterId, params.line);
    const target=current.lines.find(line=>line.id===params.line);
    if(!target||target.audio||target.selectedTakeId||isSkipped(fresh.line,fresh.settings)||fresh.revision!==intent.expectedRevision||intent.mode==='new-take')return undefined;
    return { ...current, lines: current.lines.map(line => {
      if (line.id !== params.line || line.audio || line.selectedTakeId || fresh.revision !== intent.expectedRevision || intent.mode === 'new-take') return line;
      selected = true;
      return { ...line, audio: asset, rawAudio: asset, rawRenderKey: speechRenderKey(context.settings, context.choice, line), renderKey: speechRenderKey(context.settings, context.choice, line), duration: operation.artifact.durationSeconds, speechRecipeKey: context.recipe.recipeKey, selectedTakeId: operation.takeId };
    }), updatedAt: new Date().toISOString() };
  });
  return { ...result, selected, asset, candidate: !selected };
}

export async function listLineTakes(core, runtime, params) {
  const native = await requireNative(core, runtime);
  const context = await lineSpeechContext(core, runtime, params.chapter, params.line);
  const unique = new Map();
  for (const row of native.journal.listTakes({ projectId: context.project.root, chapterId: context.chapterId, lineId: params.line })) {
    const operation = row.sourceOperationId ? native.journal.getOperation(row.sourceOperationId) : row;
    if (!unique.has(operation.takeId)) unique.set(operation.takeId, operation);
  }
  return { selectedTakeId: context.saved.selectedTakeId, status:context.pronunciation.status, pronunciation:context.pronunciation, takes: [...unique.values()].map(operation => ({ takeId: operation.takeId, operationId: operation.operationId, state: operation.state, legacy: operation.legacy === true, voice: operation.recipe.voice, model: operation.recipe.model, deliverySnapshot: operation.recipe.effectiveStyle, pronunciationSnapshot:operation.recipe.pronunciationSnapshot, createdAt: operation.createdAt, compatible: !!context.recipe && operation.recipeKey === context.recipe.recipeKey, selected: operation.takeId === context.saved.selectedTakeId, asset: operation.state === 'completed' ? `assets/audio/takes/${operation.takeId}.wav` : undefined })) };
}

export async function selectLineTake(core, runtime, params) {
  const native = await requireNative(core, runtime);
  const context = await lineSpeechContext(core, runtime, params.chapter, params.line);
  requireReadyPronunciation(context.pronunciation);
  if (isSkipped(context.line,context.settings)) throw new Error('speech: enable this line before selecting a take');
  if (context.revision !== params.expectedRevision) throw new Error('speech: selection conflict');
  const operation = native.journal.listTakes({ projectId: context.project.root, chapterId: context.chapterId, lineId: params.line }).find(row => row.takeId === params.takeId && row.state === 'completed');
  if (!operation || operation.recipeKey !== context.recipe.recipeKey) throw new Error('speech: take is not compatible with current saved delivery');
  const bytes = await native.operations.verify(operation);
  const asset = `assets/audio/takes/${operation.takeId}.wav`;
  // Candidate may have been completed before a project-publication crash.
  let old;
  try { old = await readAuthorizedAudio(context.project, asset, { baseline: true }); } catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'novel/not-found') throw error; }
  if (!old) await writeAuthorizedAudio(context.project, asset, bytes);
  else if (createHash('sha256').update(old).digest('hex') !== operation.artifact.rawSha256) throw new Error('speech: take asset collision');
  return changeScript(context.project, context.chapterId, async current => {
    const fresh=await lineSpeechContext(core,runtime,params.chapter,params.line);
    if(isSkipped(fresh.line,fresh.settings)||fresh.revision!==params.expectedRevision)throw new Error('speech: selection conflict');
    return { ...current, updatedAt: new Date().toISOString(), lines: current.lines.map(line => line.id !== params.line ? line : { ...line, audio: asset, rawAudio: asset, rawRenderKey: speechRenderKey(context.settings, context.choice, line), renderKey: speechRenderKey(context.settings, context.choice, line), duration: operation.artifact.durationSeconds, speechRecipeKey: context.recipe.recipeKey, selectedTakeId: operation.takeId }) };
  });
}


export async function preflightChapterSpeech(core, runtime, params) {
  const located = await runtime.project.findChapter(params.chapter);
  if (!located) throw new Error('speech: chapter not found');
  const script = await runtime.project.audioScript(located.plan.id);
  if (!script) throw new Error('speech: build the audio script first');
  const previews = [];
  let existingRecordings=0,historicalRecordings=0,legacyRecordings=0;
  const dictionary=await readPronunciations(runtime.project);
  const settings = (await core.settingsOf(runtime)).tts;
  for (const line of script.lines) {
    if (isSkipped(line, settings)) continue;
    if(line.audio){
      existingRecordings++;
      if(!line.speechRecipeKey){legacyRecordings++;historicalRecordings++;}
      else {const preview=await previewLineSpeech(core,runtime,{chapter:located.plan.id,line:line.id},{dictionary});if(!preview.recipe||line.speechRecipeKey!==preview.recipe.recipeKey)historicalRecordings++;}
      continue;
    }
    const preview = await previewLineSpeech(core, runtime, { chapter: located.plan.id, line: line.id },{dictionary});
    previews.push({lineId:line.id,status:preview.status,pronunciation:preview.pronunciation,expectedRevision:preview.revision,expectedRecipeKey:preview.recipe?.recipeKey,reusable:preview.reusable,hasSelectedRecording:false});
  }
  return {schemaVersion:2,queueMode:'unrecorded-only',chapterId:located.plan.id,status:previews.some(line=>line.status==='blocked')?'blocked':'ready',lines:previews,uncached:previews.filter(line=>!line.reusable&&line.status==='ready').length,existingRecordings,historicalRecordings,legacyRecordings,nativeEnabled:!!(await core.ensureNativeSpeech(runtime))?.operations,providerCalls:0};
}

export async function generateChapterSpeech(core, runtime, params, task) {
  await requireNative(core, runtime);
  if (typeof params.intentId !== 'string' || !params.intentId || !Array.isArray(params.lines) || params.lines.length > 1000) throw new Error('speech: invalid chapter intent');
  if(new Set(params.lines.map(line=>line.lineId)).size!==params.lines.length)throw new Error('speech: duplicate chapter lines');
  const validateBatch=async lines=>{
    const dictionary=await readPronunciations(runtime.project);
    for(const line of lines){
      const current=await lineSpeechContext(core,runtime,params.chapter,line.lineId,undefined,{dictionary});
      requireReadyPronunciation(current.pronunciation);
      if(current.saved.audio||current.saved.selectedTakeId||isSkipped(current.line,current.settings)||current.revision!==line.expectedRevision||current.recipe.recipeKey!==line.expectedRecipeKey)throw new Error('speech: unrecorded-line chapter preflight changed; use per-line New take for existing selections; no earlier line was sent by this validation');
    }
    return true;
  };
  // Validate EVERY selected line before the first reservation/authentication/send.
  await validateBatch(params.lines);
  const results = [];let transmitted=false;
  for (let index=0;index<params.lines.length;index++) {
    const line=params.lines[index];
    if (task.signal?.aborted) break;
    const lineIntent = digest({parentIntent:params.intentId,lineId:line.lineId});
    const result = await generateLineSpeech(core,runtime,{chapter:params.chapter,line:line.lineId,intentId:lineIntent,mode:'reuse-or-generate',expectedRevision:line.expectedRevision,expectedRecipeKey:line.expectedRecipeKey},task.signal,{preSendGuard:async()=>transmitted||await validateBatch(params.lines.slice(index))});
    transmitted ||= result.operation.sendStartedAt!==undefined&&result.operation.sendStartedAt!==null&&!result.reused;
    results.push({lineId:line.lineId,...result});
    task.job?.progress(results.length,params.lines.length,result.operation.state);
    task.job?.result({results});
    if (result.operation.state !== 'completed' || result.blocked) break;
  }
  return {results,cancelled:!!task.signal?.aborted};
}


export async function saveLineDelivery(core,runtime,params) {
 if(!params.delivery||typeof params.delivery!=='object')throw new Error('speech: invalid delivery');
 validateLineDelivery(params.delivery);
 const initial=await lineSpeechContext(core,runtime,params.chapter,params.line);
 if(initial.revision!==params.expectedRevision)throw new Error('speech: delivery save conflict; reload preview before saving');
 await changeScript(initial.project,initial.chapterId,async current=>{
  const fresh=await lineSpeechContext(core,runtime,params.chapter,params.line);
  if(fresh.revision!==params.expectedRevision)throw new Error('speech: delivery save conflict; nothing was generated');
  return {...current,updatedAt:new Date().toISOString(),lines:current.lines.map(line=>line.id===params.line?{...line,delivery:params.delivery}:line)};
 });
 return previewLineSpeech(core,runtime,{chapter:params.chapter,line:params.line});
}
