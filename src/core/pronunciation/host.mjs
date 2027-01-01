// SPDX-License-Identifier: LGPL-3.0-or-later
import {readPronunciations,commandPronunciations} from './store.mjs';
import {optionDigest} from './schema.mjs';
import {pronunciationEntities} from './sources.mjs';
import {scanPronunciations,listPronunciationOccurrences} from './scan.mjs';
import {proposeSavedPronunciations} from './agents.mjs';
import {exportPronunciations,previewPronunciationImport,importPronunciations} from './portable.mjs';
import {STOCK_VOICES} from '../speech/recipe.mjs';
import {isSkipped} from '../pipelines/audio.js';

const importOptions=params=>({entityRemaps:params.entityRemaps??params.entityRemap??{},onConflict:params.onConflict??'keep',requireEntityRemaps:true,...(params.expectedRevision!==undefined?{expectedRevision:params.expectedRevision}:{})});
const dto=document=>({...document,entries:document.entries.map(entry=>({...entry,options:entry.options.map(option=>({...option,contentDigest:optionDigest(option)}))}))});

/** Every route is mounted behind the application's existing open/unlock gate. */
export function pronunciationHandlers(core,open,job){
 const scanOptions=async(runtime,params)=>{const tts=(await core.settingsOf(runtime)).tts;return {chapterId:params.chapterId,offset:params.offset,limit:params.limit,entryId:params.entryId,isSpoken:line=>!isSkipped(line,tts)};};
 const readyRuntime=async params=>open(params.root);
 return {
  'pronunciation.read':async params=>{
   const runtime=await open(params.root);const settings=(await core.settingsOf(runtime)).tts;
   let document=await readPronunciations(runtime.project),countsByEntry,sourceRevision,occurrenceWarning;
   try{
    const scan=await scanPronunciations(runtime.project,{isSpoken:line=>!isSkipped(line,settings)});document=scan.document;sourceRevision=scan.index.sourceRevision;
    const sets=new Map();for(const item of scan.occurrences){let counts=sets.get(item.entryId);if(!counts){counts={script:new Set(),manuscript:new Set(),bible:new Set()};sets.set(item.entryId,counts);}const category=['script','play'].includes(item.source.type)?'script':item.source.type==='manuscript'?'manuscript':'bible';counts[category].add(JSON.stringify([item.source.type,item.source.id,item.source.lineId,item.start,item.end]));}
    countsByEntry=Object.fromEntries([...sets].map(([key,value])=>[key,{script:value.script.size,manuscript:value.manuscript.size,bible:value.bible.size}]));for(const entry of document.entries)countsByEntry[entry.id]??={script:0,manuscript:0,bible:0};
   }catch(error){if(!error?.code?.startsWith('pronunciation/'))throw error;occurrenceWarning={code:error.code,message:error.message};}
   return {document:dto(document),entities:await pronunciationEntities(runtime.project),voices:[...STOCK_VOICES],defaultVoice:STOCK_VOICES.includes(settings.narratorVoice)?settings.narratorVoice:'Kore',nativeEnabled:!!(await core.ensureNativeSpeech(runtime))?.operations,countsByEntry,sourceRevision,occurrenceWarning};
  },
  'pronunciation.command':async params=>{
   const result=await commandPronunciations((await open(params.root)).project,params.command,{kind:'owner'});return {...result,document:dto(result.document)};
  },
  'pronunciation.propose':async params=>proposeSavedPronunciations((await open(params.root)).project,params.proposals??params.batch,{kind:'agent',role:'owner-suggestion'}),
  'pronunciation.scan':async params=>{const runtime=await readyRuntime(params);return scanPronunciations(runtime.project,await scanOptions(runtime,params));},
  'pronunciation.occurrences':async params=>{const runtime=await readyRuntime(params);return listPronunciationOccurrences(runtime.project,await scanOptions(runtime,params));},
  'pronunciation.export':async params=>({document:await exportPronunciations((await open(params.root)).project)}),
  'pronunciation.importPreview':async params=>previewPronunciationImport((await open(params.root)).project,params.document,importOptions(params)),
  'pronunciation.import':async params=>importPronunciations((await open(params.root)).project,params.document,importOptions(params),{kind:'owner'}),
  'pronunciation.previewSample':async params=>{const runtime=await open(params.root);return (await import('./audition.mjs')).previewPronunciationSample(core,runtime,params);},
  'pronunciation.generateSample':async params=>{
   const runtime=await open(params.root);
   return job(runtime,'audio','pronunciation sample',params.entryId,async task=>(await import('./audition.mjs')).generatePronunciationSample(core,runtime,params,task));
  }
 };
}
