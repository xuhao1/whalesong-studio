// SPDX-License-Identifier: LGPL-3.0-or-later
import {readPronunciations} from './store.mjs';
import {lineSpeechContext} from '../speech/studio.mjs';
import {preparePronunciationChoice,pronunciationChoiceResolution} from './providers.mjs';
import {openCast,voiceFor,speechRenderKey,isSkipped} from '../pipelines/audio.js';

const clean=value=>value.normalize('NFC').trim().replace(/\s+/gu,' ');
function directivesFromSnapshot(snapshot){
 if(!snapshot||!Array.isArray(snapshot.occurrences))return undefined;
 const unique=new Map();
 for(const occurrence of snapshot.occurrences){
  if(occurrence.state!==undefined&&occurrence.state!=='approved')continue;
  if(typeof occurrence.surface!=='string'||typeof occurrence.readAs!=='string')return undefined;
  const directive={term:clean(occurrence.surface),readAs:clean(occurrence.readAs),...(occurrence.articulation?.trim()?{articulation:clean(occurrence.articulation)}:{})};
  unique.set(JSON.stringify(directive),directive);
 }
 return [...unique.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
const semantics=directives=>JSON.stringify([...new Set(directives.map(d=>JSON.stringify({term:clean(d.term),readAs:clean(d.readAs),...(d.articulation?.trim()?{articulation:clean(d.articulation)}:{})})))].sort());
function recordedProjection(native,project,chapterId,line,provider){
 let snapshot,recipeKey,takeId;
 if(provider==='gemini'){
  if(line.selectedTakeId&&native?.journal&&line.audio===`assets/audio/takes/${line.selectedTakeId}.wav`){
   const journal=native.journal;
   let operation=journal.listTakes({projectId:project.root,chapterId,lineId:line.id}).find(row=>row.takeId===line.selectedTakeId&&row.state==='completed'&&row.recipeKey===line.speechRecipeKey);
   const seen=new Set();
   while(operation?.sourceOperationId){
    if(seen.has(operation.operationId)||seen.size>=32){operation=undefined;break;}
    seen.add(operation.operationId);
    const source=journal.getOperation?.(operation.sourceOperationId);
    if(!source||source.state!=='completed'||source.recipeKey!==operation.recipeKey){operation=undefined;break;}
    operation=source;
   }
   if(operation){snapshot=operation.recipe?.pronunciationSnapshot;recipeKey=operation.recipeKey;takeId=operation.takeId;}
  }
 }else{
  const recording=line.pronunciationRecording;
  if(recording?.schema===1&&recording.rawAsset===line.audio&&recording.renderKey===line.renderKey){snapshot=recording.pronunciationSnapshot;recipeKey=recording.renderKey;}
 }
 const directives=directivesFromSnapshot(snapshot);
 return {status:directives?'known':'unknown',directives:directives??[],...(recipeKey?{recipeKey}:{}),...(takeId?{takeId}:{})};
}

/** Private Studio annotation only. This compares emitted dictionary semantics,
 * not dictionary IDs/revisions or unrelated voice/delivery edits. No audio,
 * canonical selections, snapshots, intents or journals are written here. */
export async function annotatePronunciationCurrency(core,runtime,canonical,audible){
 const native=await core.ensureNativeSpeech(runtime);
  const project=runtime.project,settings=(await core.settingsOf(runtime)).tts;
 let dictionary;
 try{dictionary=await readPronunciations(project);}catch(error){
  if(!error?.code?.startsWith('pronunciation/'))throw error;
  return {...audible,lines:audible.lines.map(line=>line.audio||line.audible?.baselineAsset?{...line,pronunciationCurrency:'review',pronunciationReview:{recorded:{status:'unknown',directives:[]},current:{status:'blocked',directives:[],blockers:[{code:error.code}]},code:error.code,message:'Dictionary validation needs review; saved audio is still playable.'}}:line)};
 }
 const characters=settings.provider==='gemini'?undefined:await project.characters();
 const cast=characters?await openCast(project,settings):undefined;
 const lines=[];
 for(const projected of audible.lines){
  const line=canonical.lines.find(row=>row.id===projected.id);
  if(!line?.audio||isSkipped(line,settings)){lines.push(projected);continue;}
  let recorded={status:'unknown',directives:[]};
  try{
   recorded=recordedProjection(native,project,canonical.chapterId,line,settings.provider);
   let current,currentKey;
   if(settings.provider==='gemini'){
    const context=await lineSpeechContext(core,runtime,canonical.chapterId,line.id,undefined,{dictionary});current=context.pronunciation;currentKey=context.recipe?.recipeKey;
   }else{
    const choice=voiceFor(line,characters,settings,new Map(cast.taken),new Map(cast.extras));
    const resolved=await preparePronunciationChoice(project,settings,choice,line,{dictionary,source:{type:'script',id:canonical.chapterId,chapterId:canonical.chapterId,lineId:line.id},context:{chapterId:canonical.chapterId,language:(await project.manifest()).language}});
    current=pronunciationChoiceResolution(resolved);currentKey=speechRenderKey(settings,resolved,line);
   }
   const now={status:current.status,directives:current.directives??[],...(currentKey?{recipeKey:currentKey}:{}),...(current.blockers?.length?{blockers:current.blockers}:{})};
   const review={recorded,current:now,terms:now.directives.map(rule=>rule.term),...(current.blockers?.length?{blockers:current.blockers}:{})};
   if(current.status==='blocked'){lines.push({...projected,pronunciationCurrency:'review',pronunciationReview:review});continue;}
   if(!recorded.directives.length&&!now.directives.length){lines.push(projected);continue;}
   const currency=recorded.status==='unknown'?'unknown':semantics(recorded.directives)===semantics(now.directives)?'current':'historical';
   lines.push({...projected,pronunciationCurrency:currency,pronunciationReview:review});
  }catch(error){
   lines.push({...projected,pronunciationCurrency:'review',pronunciationReview:{recorded,current:{status:'blocked',directives:[],blockers:error.blockers??[{code:error.code??'speech/preview-unavailable'}]},code:error.code??'speech/preview-unavailable',message:'Current request preview needs review; saved audio and local pitch are unaffected. No speech was generated.'}});
  }
 }
 return {...audible,lines};
}
