// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Regression fences for becoming unspoken during native admission/attachment.
// Real temporary Project + durable native journal/operations; no provider/ADC/network.
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {Project} from '../src/core/project';
import {encodeWav} from '../src/core/media/wav';
import {hashText} from '../src/shared/text';
import {sha256} from '../src/core/pitch/audible.mjs';
import {SpeechJournal} from '../src/core/speech/journal.mjs';
import {SpeechOperations} from '../src/core/speech/operations.mjs';
import {MODEL} from '../src/core/speech/recipe.mjs';
import {previewLineSpeech,generateLineSpeech,selectLineTake,preflightChapterSpeech,generateChapterSpeech} from '../src/core/speech/studio.mjs';

const wave=()=>Buffer.from(encodeWav({sampleRate:24000,pcm:Int16Array.from({length:4800},(_,i)=>Math.round(6000*Math.sin(2*Math.PI*220*i/24000)))}));
async function fixture(t,kind){
 const root=await mkdtemp(join(tmpdir(),'native-admission-skip-')),book=join(root,'book');await mkdir(book);
 await writeFile(join(book,'novel.json'),JSON.stringify({schema:1,id:'synthetic-skip',title:'Synthetic',language:'en',activeStyle:'default',createdAt:'2026-01-01T00:00:00Z'}));
 await writeFile(join(book,'outline.json'),JSON.stringify({schema:1,volumes:[{id:'v1',title:'Synthetic',chapters:[{id:'ch001',title:'Synthetic',status:'drafted'}]}],threads:[]}));
 const project=new Project(book),texts=['Zyrr arrived.','Zyrr departed.','An ordinary morning.'];
 await project.saveChapterText('ch001',texts.join('\n\n'));
 await project.saveAudioScript({schema:1,chapterId:'ch001',textHash:hashText(texts.join('\n\n')),lines:texts.map((text,index)=>({id:`l${index+1}`,kind:'narration',text,...kind==='speechTags'&&index<2?{tag:true}:{}})),cues:[]});
 let now=1000000,sleepHook,sendHook;const calls=[];
 const journal=new SpeechJournal({path:join(root,'journal.sqlite'),initialize:true,now:()=>now,leaseMs:3000});
 const transport={preflight:async recipe=>recipe,send:async recipe=>{calls.push(recipe);if(sendHook)await sendHook();const audio=wave();return {audio,rawSha256:sha256(audio),durationSeconds:0.2};}};
 const operations=new SpeechOperations({journal,transport,artifactDirectory:join(root,'recordings'),sleep:async ms=>{if(sleepHook)await sleepHook();now+=ms;}});
 const settings={provider:'gemini',model:MODEL,narratorVoice:'Charon',narratorPitchSemitones:0,speechTags:'read'};
 const core={nativeSpeech:{cloudProject:'synthetic-cloud',cutoverRequested:true,journal,operations,transport},settingsOf:async()=>({tts:settings})},runtime={project};
 core.ensureNativeSpeech=async()=>core.nativeSpeech;
 const preview=(line='l1')=>previewLineSpeech(core,runtime,{chapter:'ch001',line});
 const params=(value,intentId='explicit-skip-click',line='l1',mode='reuse-or-generate')=>({chapter:'ch001',line,intentId,mode,expectedRevision:value.revision,expectedRecipeKey:value.recipe.recipeKey});
 const makeUnspoken=async(line='l1')=>{if(kind==='speechTags'){settings.speechTags='drop';return;}const script=await project.audioScript('ch001');await project.saveAudioScript({...script,lines:script.lines.map(row=>row.id===line?{...row,voiced:false}:row)});};
 t.after(async()=>{journal.close();assert.equal(dirname(root),tmpdir());assert.ok(basename(root).startsWith('native-admission-skip-'));await rm(root,{recursive:true,force:true});});
 return {project,core,runtime,journal,operations,calls,preview,params,makeUnspoken,sleep:fn=>sleepHook=fn,response:fn=>sendHook=fn};
}

for(const kind of ['voiced','speechTags']){
 test(`${kind}: becoming unspoken during actual admission wait causes zero transmissions`,async t=>{
  const f=await fixture(t,kind),value=await f.preview(),blockPreview=await f.preview('l3');
  const blocker=f.journal.prepare({intentId:'synthetic-admission-blocker',projectId:f.project.root,chapterId:'ch001',lineId:'l3',expectedRevision:blockPreview.revision,expectedRecipeKey:blockPreview.recipe.recipeKey,mode:'reuse-or-generate'},blockPreview.recipe);
  assert.equal(f.journal.admit(blocker.operationId,'synthetic-worker').admitted,true);
  let waits=0;f.sleep(async()=>{waits++;f.sleep(undefined);await f.makeUnspoken();f.journal.cancel(blocker.operationId);});
  const result=await generateLineSpeech(f.core,f.runtime,f.params(value));
  assert.ok(waits>0);assert.equal(result.operation.state,'cancelled_before_send');assert.equal(result.operation.sendStartedAt,null);assert.equal(f.calls.length,0);assert.equal(f.journal.status().transmissions,0);
  const line=(await f.project.audioScript('ch001')).lines[0];assert.equal(line.audio,undefined);assert.equal(line.selectedTakeId,undefined);
 });

 test(`${kind}: second chapter line becoming unspoken after first send is not transmitted`,async t=>{
  const f=await fixture(t,kind),preflight=await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'});let waits=0;
  f.sleep(async()=>{assert.equal(f.calls.length,1);waits++;f.sleep(undefined);await f.makeUnspoken('l2');});
  const result=await generateChapterSpeech(f.core,f.runtime,{chapter:'ch001',intentId:'explicit-batch-skip',lines:preflight.lines.filter(row=>row.lineId!=='l3')},{});
  assert.ok(waits>0);assert.equal(f.calls.length,1);assert.equal(f.journal.status().transmissions,1);assert.equal(result.results.length,2);assert.equal(result.results[0].operation.state,'completed');assert.equal(result.results[1].operation.state,'cancelled_before_send');assert.equal(result.results[1].operation.sendStartedAt,null);
  const script=await f.project.audioScript('ch001');assert.ok(script.lines[0].audio);assert.equal(script.lines[1].audio,undefined);assert.equal(script.lines[1].selectedTakeId,undefined);
 });

 test(`${kind}: becoming unspoken after send retains immutable candidate without selecting it`,async t=>{
  const f=await fixture(t,kind),value=await f.preview();f.response(async()=>{f.response(undefined);await f.makeUnspoken();});
  const result=await generateLineSpeech(f.core,f.runtime,f.params(value));
  assert.equal(result.operation.state,'completed');assert.equal(result.selected,false);assert.equal(result.candidate,true);assert.equal(f.calls.length,1);assert.equal(f.journal.status().transmissions,1);assert.deepEqual(await f.project.readFile(result.asset),wave());assert.deepEqual(await f.operations.verify(result.operation),wave());
  const line=(await f.project.audioScript('ch001')).lines[0];assert.equal(line.audio,undefined);assert.equal(line.selectedTakeId,undefined);
 });

 test(`${kind}: explicit selection of an unspoken line rejects without project or journal writes`,async t=>{
  const f=await fixture(t,kind),value=await f.preview(),candidate=await generateLineSpeech(f.core,f.runtime,f.params(value,'explicit-candidate','l1','new-take'));
  assert.equal(candidate.selected,false);await f.makeUnspoken();const fresh=await f.preview(),before=await f.project.audioScript('ch001'),status=f.journal.status(),operations=f.journal.listTakes({projectId:f.project.root,chapterId:'ch001',lineId:'l1'});
  await assert.rejects(selectLineTake(f.core,f.runtime,{chapter:'ch001',line:'l1',takeId:candidate.operation.takeId,expectedRevision:fresh.revision}),/enable.*before selecting a take/);
  assert.deepEqual(await f.project.audioScript('ch001'),before);assert.deepEqual(f.journal.status(),status);assert.deepEqual(f.journal.listTakes({projectId:f.project.root,chapterId:'ch001',lineId:'l1'}),operations);assert.equal(f.calls.length,1);assert.deepEqual(await f.project.readFile(candidate.asset),wave());
 });
}
