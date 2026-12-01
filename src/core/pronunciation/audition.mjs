// SPDX-License-Identifier: LGPL-3.0-or-later
// Explicit one-option dictionary auditions. No canonical entry, cast, voice
// profile/sample, pitch setting or selection is written by this module.
import {resolveSpeechRecipe,validateUnicode,canonical} from '../speech/recipe.mjs';
import {identityHash,sha256,readAuthorizedAudio,writeAuthorizedAudio} from '../pitch/audible.mjs';
import {readPronunciations} from './store.mjs';
import {validateEntry,validateOption,id,list,fail} from './schema.mjs';
import {resolvePronunciationRecipe,requireReadyPronunciation} from './speech.mjs';

const defined=object=>Object.fromEntries(Object.entries(object).filter(([,value])=>value!==undefined&&value!==null));
const hashString=value=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
function inputs(params,generating){
 if(!params||typeof params!=='object'||Array.isArray(params))throw TypeError('pronunciation: invalid sample parameters');
 if(typeof params.text!=='string'||params.text.length>600||!params.text.trim()||[...params.text].length>300)throw TypeError('pronunciation: sample text must contain 1–300 Unicode characters');
 validateUnicode(params.text);
 if(params.entryId!==undefined)id(params.entryId,'entryId');
 if(params.optionId!==undefined)id(params.optionId,'optionId');
 if(params.voice!==undefined&&typeof params.voice!=='string')throw TypeError('pronunciation: invalid sample voice');
 if(params.mode!==undefined&&!['reuse-or-generate','new-take'].includes(params.mode))throw TypeError('pronunciation: invalid sample mode');
 if(params.draft!==undefined&&(!params.draft||typeof params.draft!=='object'||Array.isArray(params.draft)))throw TypeError('pronunciation: invalid sample draft');
 if(!params.entryId&&!params.draft)throw TypeError('pronunciation: choose a term or a visible draft');
 if(generating&&(typeof params.intentId!=='string'||!/^[A-Za-z0-9:_-]{1,128}$/u.test(params.intentId)||!hashString(params.expectedRevision)||!hashString(params.expectedRecipeKey)))throw TypeError('pronunciation: explicit intent and expected sample revision/recipe are required');
}
function optionData(value,optionId){
 const keys=['readAs','ipa','editorialNotes','articulation','language','provenance'];
 return validateOption({id:optionId,state:'approved',...Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]))});
}
function formData(form,index){
 return {id:form.id??`sample-form-${index}`,text:form.text,case:form.case??'exact',apostrophes:form.apostrophes??'literal',possessives:form.possessives??true,whitespace:form.whitespace??'flexible'};
}
async function validateDraftLinks(project,entry){
 const refs=[...entry.entities,...entry.contextRules.flatMap(rule=>[...(rule.when?.entities??[]),...(rule.when?.speaker?[rule.when.speaker]:[])])];
 for(const ref of refs){const entity=ref.type==='character'?await project.findCharacter(ref.id):await project.findWorld(ref.id);if(entity?.id!==ref.id)fail('entity','draft sample references an unknown entity');}
}
async function selectionOf(project,params){
 const document=await readPronunciations(project),draft=params.draft;
 const entryId=params.entryId??draft?.id;
 const stored=entryId?document.entries.find(entry=>entry.id===entryId):undefined;
 if(params.entryId&&!stored)fail('missing','pronunciation entry no longer exists');
 if(draft?.id!==undefined)id(draft.id,'draft.id');
 if(params.entryId&&draft?.id&&params.entryId!==draft.id)fail('invalid','draft belongs to another pronunciation entry');
 const fullDraft=draft&&Array.isArray(draft.options);
 if(fullDraft)list(draft.options,'sample draft options',16);
 if(!stored&&!fullDraft)fail('invalid','an unsaved sample needs its complete visible term draft');
 const optionId=params.optionId??(fullDraft?draft.defaultOptionId:stored?.defaultOptionId);
 if(!optionId)fail('invalid','choose exactly one readable pronunciation option');
 id(optionId,'optionId');
 const rawOption=fullDraft?draft.options.find(option=>option.id===optionId):draft?{...stored?.options.find(option=>option.id===optionId),...draft}:stored?.options.find(option=>option.id===optionId);
 if(!rawOption)fail('missing','chosen pronunciation option no longer exists');
 const option=optionData(rawOption,optionId);
 const spelling=(fullDraft?draft.spelling:stored.spelling);
 const rawForms=(fullDraft?draft.forms:stored?.forms)??[];
 const forms=list(rawForms,'sample draft forms',32).map(formData);
 if(!forms.some(form=>form.text===spelling))forms.unshift(formData({text:spelling},'primary'));
 const temporaryId=stored?.id??draft?.id??`draft-${identityHash({spelling,forms:forms.map(({id,...form})=>form)})}`;
 // The temporary selected entry deliberately has no old contextual/occurrence
 // choices: this explicit sample overrides only its registered actual spans.
 const temporary=validateEntry({id:temporaryId,editorialRevision:stored?.editorialRevision??0,state:'candidate',spelling,semanticKind:fullDraft?draft.semanticKind??'term':stored.semanticKind??'term',forms,options:[option],entities:fullDraft?draft.entities??[]:stored.entities,matching:fullDraft?draft.matching??{scope:'all-exact-matches'}:stored.matching,contextRules:[],sourceRefs:[],proposals:[]});
 if(fullDraft)await validateDraftLinks(project,temporary);
 const dictionary={schema:document.schema,revision:document.revision,entries:[...document.entries.filter(entry=>entry.id!==temporaryId),temporary]};
 const selectionKey=identityHash({entryId:stored?.id??temporaryId,optionId,voice:params.resolvedVoice});
 // Only caller-owned semantic draft fields bind an intent. Agent evidence,
 // editorial notes, option content digests and global revisions do not.
 const draftSemantics=draft?{spelling,forms:forms.map(({id,...form})=>form),readAs:option.readAs,...option.articulation?{articulation:option.articulation}:{}}:undefined;
 return {dictionary,selection:{entryId:temporaryId,optionId,draft:option},entryId:stored?.id??temporaryId,optionId,selectionKey,draftSemantics};
}
async function context(core,runtime,params){
 const {project}=runtime,settings=(await core.settingsOf(runtime)).tts;
 const native=await core.ensureNativeSpeech(runtime);
 if(settings.provider!=='gemini')throw TypeError('pronunciation: dictionary samples require the supported native Gemini adapter');
 const voice=params.voice??settings.narratorVoice??'Kore';
 const baseRecipe=resolveSpeechRecipe({projectId:project.root,cloudProject:native?.cloudProject??'unconfigured-project',model:settings.nativeCloud?.model,sourceText:params.text,voice,projectDefaults:defined({instructions:settings.deliveryInstructions,delivery:settings.delivery}),...params.voice===undefined?{narrator:defined({instructions:settings.narratorInstructions,delivery:settings.narratorDelivery})}:{profile:{}},lineDelivery:{mode:'inherit'}});
 let selected;
 try{selected=await selectionOf(project,{...params,resolvedVoice:voice});}
 catch(error){
  if(!error?.code?.startsWith('pronunciation/'))throw error;
  const pronunciation={status:'blocked',occurrences:[],directives:[],warnings:[],blockers:[{code:error.code,message:error.message}],semanticProjection:[],auditSnapshot:{}};
  return {pronunciation,voice:baseRecipe.voice,model:baseRecipe.model,revision:identityHash({blocked:pronunciation.blockers,text:params.text,voice})};
 }
 const {recipe,pronunciation}=await resolvePronunciationRecipe(project,baseRecipe,{dictionary:selected.dictionary,selection:selected.selection,...params.voice===undefined?{context:{speaker:{type:'narrator',id:'narrator'}}}:{},source:{type:'dictionary-audition',id:identityHash({selection:selected.selectionKey,text:params.text})}});
 const inputKey=identityHash({entryId:selected.entryId,optionId:selected.optionId,text:params.text,voice,...selected.draftSemantics?{draft:selected.draftSemantics}:{}});
 const lineId=identityHash({selection:selected.selectionKey,...selected.draftSemantics?{draft:selected.draftSemantics}:{}});
 const revision=identityHash({...(recipe?{recipeKey:recipe.recipeKey}:{blocked:pronunciation.blockers}),inputKey});
 return {recipe,pronunciation,revision,inputKey,lineId,selectionKey:selected.selectionKey,voice:baseRecipe.voice,model:baseRecipe.model};
}
const samplePath=operation=>{
 if(typeof operation.takeId!=='string'||!/^[a-f0-9-]{36}$/u.test(operation.takeId))throw Error('pronunciation: invalid immutable sample take');
 return `assets/audio/pronunciations/${operation.takeId}.wav`;
};
function sampleDTO(native,operation,asset){
 const recorded=operation.sourceOperationId?native.journal.getOperation(operation.sourceOperationId):operation;
 if(!recorded||recorded.recipe.projectId!==operation.recipe.projectId)throw Error('pronunciation: sample recording scope mismatch');
 return {asset,operationId:operation.operationId,recordingOperationId:recorded.operationId,...operation.sourceOperationId?{sourceOperationId:operation.sourceOperationId}:{},takeId:operation.takeId,recipeKey:operation.recipeKey,sourceText:recorded.recipe.synthesisText,effectiveStyle:recorded.recipe.effectiveStyle,voice:recorded.recipe.voice,model:recorded.recipe.model,createdAt:recorded.createdAt,pronunciationSnapshot:recorded.legacyFingerprint?null:recorded.recipe.pronunciationSnapshot??null,provenance:recorded.legacyFingerprint?'legacy-unknown':'recorded'};
}
async function samplesOf(core,runtime,current){
 const project=runtime.project,native=await core.ensureNativeSpeech(runtime);
 if(!current.selectionKey||!native?.journal)return [];
 const rows=native.journal.listTakes({projectId:project.root,chapterId:'dictionary'}).filter(operation=>operation.intent.dictionarySelectionKey===current.selectionKey).slice(0,50);
 const samples=[],seen=new Set();
 for(const operation of rows){
  if(seen.has(operation.takeId))continue;
  const asset=samplePath(operation);
  try{const bytes=await readAuthorizedAudio(project,asset,{baseline:true});if(sha256(bytes)!==operation.artifact.rawSha256)continue;}
  catch(error){if(error.code==='ENOENT'||error.code==='novel/not-found')continue;throw error;}
  seen.add(operation.takeId);samples.push(sampleDTO(native,operation,asset));
 }
 return samples;
}
export async function previewPronunciationSample(core,runtime,params){
 inputs(params,false);params=structuredClone(params);
 const current=await context(core,runtime,params);
 const native=await core.ensureNativeSpeech(runtime);
 const preview=current.recipe?native?.operations?.preview(current.recipe)??{recipe:current.recipe,reusable:false,providerCalls:0}:{reusable:false,providerCalls:0};
 return {...preview,status:current.pronunciation.status,revision:current.revision,pronunciation:current.pronunciation,voice:current.voice,model:current.model,sourceText:params.text,samples:await samplesOf(core,runtime,current)};
}
export async function generatePronunciationSample(core,runtime,params,task={}){
 if (runtime.project.sealed) throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book');
 inputs(params,true);params=structuredClone(params);
 const native=await core.ensureNativeSpeech(runtime);
 if(!native?.operations||!native.journal)throw Error('pronunciation: native sample generation is unavailable');
 const current=await context(core,runtime,params);
 requireReadyPronunciation(current.pronunciation);
 const intent={intentId:params.intentId,projectId:runtime.project.root,chapterId:'dictionary',lineId:current.lineId,expectedRevision:params.expectedRevision,expectedRecipeKey:params.expectedRecipeKey,mode:params.mode??'reuse-or-generate',dictionaryInputKey:current.inputKey,dictionarySelectionKey:current.selectionKey};
 const previous=native.journal.getByIntent(params.intentId);
 let result,superseded=false;
 if(previous){
  if(canonical(previous.intent)!==canonical(intent))throw Error('pronunciation: sample intent payload conflict');
  if(previous.recipeKey!==current.recipe.recipeKey||params.expectedRevision!==current.revision){
   const operation=previous.state==='prepared'?native.journal.cancel(previous.operationId):previous;
   if(operation.state!=='completed')return {operation,reused:false,samples:[],superseded:true};
   result={operation,reused:true};superseded=true;
  }
 }
 if(!result){
  if(params.expectedRevision!==current.revision||params.expectedRecipeKey!==current.recipe.recipeKey)throw Error('pronunciation: sample changed; preview again before generating');
  task.job?.progress(0,2,'Preparing one pronunciation option sample');
  result=await native.operations.generate(intent,current.recipe,{signal:task.signal,revalidate:async()=>{
   const fresh=await context(core,runtime,params);
   return fresh.pronunciation.status==='ready'&&fresh.revision===current.revision&&fresh.recipe?.recipeKey===current.recipe.recipeKey;
  }});
 }
 if(result.operation.state!=='completed')return {...result,samples:[]};
 const operation=result.operation,bytes=await native.operations.verify(operation),asset=samplePath(operation);
 let existing;
 try{existing=await readAuthorizedAudio(runtime.project,asset,{baseline:true});}
 catch(error){if(error.code!=='ENOENT'&&error.code!=='novel/not-found')throw error;}
 if(existing){if(sha256(existing)!==operation.artifact.rawSha256)throw Error('pronunciation: immutable sample asset collision');}
 else await writeAuthorizedAudio(runtime.project,asset,bytes);
 try{const fresh=await context(core,runtime,params);if(fresh.pronunciation.status!=='ready'||fresh.revision!==current.revision||fresh.recipe?.recipeKey!==current.recipe.recipeKey)superseded=true;}
 catch{superseded=true;}
 // Samples are immutable candidates only. There is intentionally no canonical
 // default, voiceProfile.sample, pitch-proof or selected-take attachment here.
 task.job?.progress(2,2,'Pronunciation option sample retained');
 return {...result,asset,path:asset,duration:operation.artifact.durationSeconds,samples:[sampleDTO(native,operation,asset)],candidate:true,...superseded?{superseded:true}:{}};
}
