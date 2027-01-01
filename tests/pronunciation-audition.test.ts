// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Synthetic offline transport fixtures, following the PR1 native test convention.
import { SealedFiles } from '../src/core/util/vault';
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {Project} from '../src/core/project';
import {SpeechJournal} from '../src/core/speech/journal.mjs';
import {SpeechOperations} from '../src/core/speech/operations.mjs';
import {CloudTransport} from '../src/core/speech/cloud.mjs';
import {MODEL} from '../src/core/speech/recipe.mjs';
import {commandPronunciations,readPronunciations} from '../src/core/pronunciation/store.mjs';
import {previewPronunciationSample,generatePronunciationSample} from '../src/core/pronunciation/audition.mjs';
function wav(value=1){const b=Buffer.alloc(48);b.write('RIFF');b.writeUInt32LE(40,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4,40);b.writeInt16LE(value,44);return b;}
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'pronunciation-dictionary-audition-')),book=join(root,'book');await mkdir(book);
 await writeFile(join(book,'novel.json'),JSON.stringify({schema:1,id:'synthetic',title:'Synthetic',language:'en',activeStyle:'default',createdAt:'2026-01-01T00:00:00Z'}));await writeFile(join(book,'outline.json'),JSON.stringify({schema:1,volumes:[],threads:[]}));
 const project=await Project.open(book);const original=await project.writeAsset('reference/original.wav',wav(99));
 const card=await project.saveCharacter({name:'Fixture',role:'supporting',voiceProfile:{provider:'gemini',voice:'Kore',sample:original,pitchSemitones:2}});
 const settings={provider:'gemini',model:MODEL,narratorVoice:'Charon',narratorInstructions:'Measured narrator.',narratorPitchSemitones:0};
 let now=1e6,authHook,responseHook,sleepHook,failResponse=false;const calls=[];let authCalls=0;
 const journal=new SpeechJournal({path:join(root,'journal.sqlite'),initialize:true,now:()=>now});
 const request=(_url,_options,callback)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=body=>{calls.push(body);queueMicrotask(async()=>{if(responseHook)await responseHook();if(failResponse){req.emit('error',new Error('synthetic uncertain response'));return;}const res=new EventEmitter();Object.assign(res,{statusCode:200,headers:{'content-type':'application/json'},complete:true,destroy:()=>{}});callback(res);res.emit('data',Buffer.from(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{inlineData:{mimeType:'audio/wav',data:wav(calls.length).toString('base64')}}]}}]})));res.emit('end');});};return req;};
 const transport=new CloudTransport({cloudProject:'synthetic-cloud',request,getAuthorizationHeaders:async()=>{authCalls++;if(authHook)await authHook();return {authorization:'Bearer fake-offline'};}});
 const operations=new SpeechOperations({journal,transport,artifactDirectory:join(root,'recordings'),sleep:async ms=>{if(sleepHook)await sleepHook();now+=ms;}}),core={nativeSpeech:{journal,operations,cloudProject:'synthetic-cloud'},settingsOf:async()=>({tts:settings})},runtime={project};core.ensureNativeSpeech=async()=>core.nativeSpeech;
 const add=async(readAs='Zeerr',spelling='Zyrr')=>{const result=await commandPronunciations(project,{action:'save',expectedEditorialRevision:0,entry:{spelling,state:'active',options:[{id:'option',state:'approved',readAs}],defaultOptionId:'option'}},{kind:'owner'});return result.document.entries.find(item=>item.id===result.changedEntryIds[0]);};
 const update=async(entry,readAs)=>commandPronunciations(project,{action:'save',expectedEditorialRevision:entry.editorialRevision,entry:{...entry,options:entry.options.map(o=>({...o,readAs}))}},{kind:'owner'});
 const params=(entry,preview,id='one-explicit-click',extra={})=>({entryId:entry.id,optionId:entry.defaultOptionId,text:'Zyrr arrived.',intentId:id,expectedRevision:preview.revision,expectedRecipeKey:preview.recipe?.recipeKey,...extra});
 t.after(async()=>{project.dispose();journal.close();assert.equal(dirname(root),tmpdir());assert.ok(basename(root).startsWith('pronunciation-dictionary-audition-'));await rm(root,{recursive:true,force:true});});
 return {core,runtime,project,card,original,settings,calls,journal,add,update,params,authCalls:()=>authCalls,auth:fn=>authHook=fn,response:fn=>responseHook=fn,sleep:fn=>sleepHook=fn,uncertain:()=>failResponse=true,advance:()=>now+=7500};
}
test('dictionary preview zero calls; explicit one-option sample one transmission; replay preserves immutable raw/default/profile',async t=>{
 const f=await fixture(t),entry=await f.add(),before=await f.project.readFile(f.original),document=await readPronunciations(f.project);
 const preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});
 assert.equal(preview.status,'ready');assert.equal(preview.providerCalls,0);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.match(preview.recipe.effectiveStyle,/"Zyrr" as "Zeerr"/);assert.equal(preview.recipe.synthesisText,'Zyrr arrived.');assert.equal(preview.voice,'Charon');
 const params=f.params(entry,preview),result=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(result.operation.state,'completed');assert.match(result.asset,/^assets\/audio\/pronunciations\/[a-f0-9-]{36}\.wav$/);assert.equal(f.calls.length,1);assert.deepEqual(await f.project.readFile(result.asset),wav());
 const repeated=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(repeated.operation.operationId,result.operation.operationId);assert.equal(repeated.asset,result.asset);assert.equal(f.calls.length,1);
 assert.deepEqual(await readPronunciations(f.project),document);assert.deepEqual(await f.project.readFile(f.original),before);assert.equal((await f.project.findCharacter(f.card.id)).voiceProfile.sample,f.original);assert.equal((await f.project.findCharacter(f.card.id)).voiceProfile.pitchSemitones,2);
 const history=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});assert.equal(history.samples.length,1);assert.equal(f.calls.length,1);
});
test('full-entry unsaved draft and candidate/ignored proposed option audition never approve canonical data',async t=>{
 const f=await fixture(t),initial=await readPronunciations(f.project);const draft={spelling:'Zyrr',state:'candidate',forms:[],options:[{id:'draft-option',state:'proposed',readAs:'Zeerr',contentDigest:'read-only'}],defaultOptionId:'draft-option',matching:{scope:'all-exact-matches'},entities:[],contextRules:[],links:[]};
 const preview=await previewPronunciationSample(f.core,f.runtime,{draft,text:'Zyrr arrived.'});assert.equal(preview.status,'ready');assert.deepEqual(await readPronunciations(f.project),initial);
 const params={draft,optionId:'draft-option',text:'Zyrr arrived.',intentId:'draft-click',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey};const result=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(result.operation.state,'completed');assert.deepEqual(await readPronunciations(f.project),initial);assert.equal(f.calls.length,1);
 const saved=await commandPronunciations(f.project,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Zyrr',state:'candidate',options:[{id:'proposed',state:'proposed',readAs:'Zair'}]}},{kind:'owner'}),entry=saved.document.entries.find(item=>item.id===saved.changedEntryIds[0]);
 await commandPronunciations(f.project,{action:'ignore',id:entry.id,expectedEditorialRevision:entry.editorialRevision},{kind:'owner'});
 const ignored=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,optionId:'proposed',text:'Zyrr arrived.'});assert.equal(ignored.status,'ready');assert.match(ignored.recipe.effectiveStyle,/Zair/);assert.equal((await readPronunciations(f.project)).entries.find(item=>item.id===entry.id).state,'ignored');assert.equal(f.calls.length,1);
});
test('unrelated ambiguity blocks preview without a fake recipe and rejects before credentials or journal intent',async t=>{
 const f=await fixture(t),entry=await f.add();await f.add('keer','Qyrrith');await f.add('kair','Qyrrith');
 const params={entryId:entry.id,text:'Zyrr met Qyrrith.'},preview=await previewPronunciationSample(f.core,f.runtime,params);assert.equal(preview.status,'blocked');assert.equal(preview.recipe,undefined);assert.ok(preview.pronunciation.blockers.length);
 await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,intentId:'blocked',expectedRevision:'a'.repeat(64),expectedRecipeKey:'a'.repeat(64)}),/reading choice|pronunciation/i);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.equal(f.journal.status().logicalIntents,0);
});
test('editorial metadata changes preserve sample revision, recipe, frozen replay, and one cumulative POST',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview);
 const first=await generatePronunciationSample(f.core,f.runtime,params),frozen=first.operation.recipe;
 const next={...entry,options:entry.options.map(o=>({...o,editorialNotes:'Owner note changed.'}))};await commandPronunciations(f.project,{action:'save',entry:next,expectedEditorialRevision:entry.editorialRevision},{kind:'owner'});
 const updated=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});assert.equal(updated.revision,preview.revision);assert.equal(updated.recipe.recipeKey,preview.recipe.recipeKey);
 const repeat=await generatePronunciationSample(f.core,f.runtime,params);assert.deepEqual(repeat.operation.recipe,frozen);assert.equal(f.calls.length,1);assert.equal(repeat.superseded,undefined);
});
test('changed reading during credential preflight cancels zero transmissions',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});f.auth(()=>f.update(entry,'Zair'));
 const result=await generatePronunciationSample(f.core,f.runtime,f.params(entry,preview));assert.equal(result.operation.state,'cancelled_before_send');assert.equal(f.calls.length,0);assert.equal(f.journal.status().transmissions,0);
});
for(const relevant of [false,true])test(`actual admission wait revalidates ${relevant?'changed reading and cancels':'metadata-only note and proceeds'} before POST`,async t=>{
 const f=await fixture(t),entry=await f.add(),first=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});await generatePronunciationSample(f.core,f.runtime,f.params(entry,first));
 const preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr waits.'});let waited=0;
 f.sleep(async()=>{waited++;f.sleep(undefined);await commandPronunciations(f.project,{action:'save',expectedEditorialRevision:entry.editorialRevision,entry:{...entry,options:entry.options.map(option=>({...option,...relevant?{readAs:'Zair'}:{editorialNotes:'Metadata while queued.'}}))}},{kind:'owner'});});
 const result=await generatePronunciationSample(f.core,f.runtime,f.params(entry,preview,'queue-click',{text:'Zyrr waits.'}));assert.ok(waited>0);assert.equal(result.operation.state,relevant?'cancelled_before_send':'completed');assert.equal(f.calls.length,relevant?1:2);assert.equal(f.journal.status().transmissions,relevant?1:2);
});
test('an explicitly chosen proposed alternative stays separate from the canonical approved default',async t=>{
 const f=await fixture(t),entry=await f.add();await commandPronunciations(f.project,{action:'save',expectedEditorialRevision:entry.editorialRevision,entry:{...entry,options:[...entry.options,{id:'alternate',state:'proposed',readAs:'Zair'}]}},{kind:'owner'});
 const input={entryId:entry.id,optionId:'alternate',text:'Zyrr arrived.'},preview=await previewPronunciationSample(f.core,f.runtime,input),before=await readPronunciations(f.project);
 const result=await generatePronunciationSample(f.core,f.runtime,{...input,intentId:'alternate-click',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey});assert.equal(result.operation.state,'completed');assert.match(JSON.parse(f.calls[0]).contents[0].parts[0].speechMetadata.style,/Zair/);assert.deepEqual(await readPronunciations(f.project),before);assert.equal(before.entries.find(item=>item.id===entry.id).defaultOptionId,'option');assert.equal(before.entries.find(item=>item.id===entry.id).options[1].state,'proposed');
});
test('sample reuse reports original immutable recording provenance, not current dictionary associations',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),first=await generatePronunciationSample(f.core,f.runtime,f.params(entry,preview));
 await commandPronunciations(f.project,{action:'save',expectedEditorialRevision:entry.editorialRevision,entry:{...entry,options:entry.options.map(option=>({...option,editorialNotes:'New associations.'}))}},{kind:'owner'});
 const next=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),reused=await generatePronunciationSample(f.core,f.runtime,f.params(entry,next,'second-click'));
 assert.equal(reused.reused,true);assert.equal(reused.samples[0].recordingOperationId,first.operation.operationId);assert.deepEqual(reused.samples[0].pronunciationSnapshot,first.samples[0].pronunciationSnapshot);assert.equal(reused.asset,first.asset);assert.equal(f.calls.length,1);
});
test('changed same-intent draft cannot retarget old audio; late response retains only the captured draft candidate',async t=>{
 const f=await fixture(t),initial=await readPronunciations(f.project),draft={spelling:'Zyrr',forms:[],options:[{id:'draft-option',state:'proposed',readAs:'Zeerr'}],defaultOptionId:'draft-option'},input={draft,optionId:'draft-option',text:'Zyrr arrived.'},preview=await previewPronunciationSample(f.core,f.runtime,input),params={...input,intentId:'draft-click',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey};
 f.response(async()=>{draft.options[0].readAs='Zair';});const result=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(result.candidate,true);assert.match(result.operation.recipe.effectiveStyle,/Zeerr/);assert.deepEqual(await readPronunciations(f.project),initial);
 await assert.rejects(generatePronunciationSample(f.core,f.runtime,params),/conflict/);assert.equal(f.calls.length,1);assert.match(result.samples[0].pronunciationSnapshot.occurrences[0].readAs,/Zeerr/);
});
test('post-send changed reading retains old-request candidate and never changes canonical default or buys a retry',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview);f.response(()=>f.update(entry,'Zair'));
 const result=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(result.superseded,true);assert.equal(result.operation.state,'completed');assert.deepEqual(await f.project.readFile(result.asset),wav());assert.equal(f.calls.length,1);
 const repeated=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(repeated.operation.operationId,result.operation.operationId);assert.equal(repeated.superseded,true);assert.equal(f.calls.length,1);assert.equal((await readPronunciations(f.project)).entries.find(item=>item.id===entry.id).options[0].readAs,'Zair');
});
test('sample asset hash collision is rejected without overwriting raw or transmitting again',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview),first=await generatePronunciationSample(f.core,f.runtime,params),original=await readFile(first.operation.artifact.rawAsset);
 await f.project.writeAsset(first.asset.slice('assets/'.length),wav(99));await assert.rejects(generatePronunciationSample(f.core,f.runtime,params),/immutable sample asset collision/);assert.deepEqual(await readFile(first.operation.artifact.rawAsset),original);assert.deepEqual(await f.project.readFile(first.asset),wav(99));assert.equal(f.calls.length,1);
});
test('explicit sample intent/preview fences and bounded option lists reject before credentials',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview);
 for(const delta of [{intentId:undefined},{intentId:123},{expectedRevision:undefined},{expectedRecipeKey:'a'.repeat(64)},{expectedRevision:'b'.repeat(64)},{voice:'../../credentials'}])await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,...delta}));
 const draft={spelling:'Zyrr',options:Array.from({length:17},(_,index)=>({id:'option-'+index,readAs:'Zeerr'})),defaultOptionId:'option-0'},bounded=await previewPronunciationSample(f.core,f.runtime,{draft,text:'Zyrr arrived.'});assert.equal(bounded.status,'blocked');assert.equal(bounded.recipe,undefined);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.equal(f.journal.status().logicalIntents,0);
});
test('corrupt dictionary and sample without the chosen term fail closed before auth or journal prepare',async t=>{
 const f=await fixture(t),entry=await f.add();
 const missing=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'No chosen spelling here.'});assert.equal(missing.status,'blocked');assert.equal(missing.recipe,undefined);
 await f.project.write(f.project.path('bible','pronunciation.json'),'{broken');const params={entryId:entry.id,text:'Zyrr arrived.'},corrupt=await previewPronunciationSample(f.core,f.runtime,params);assert.equal(corrupt.status,'blocked');assert.equal(corrupt.recipe,undefined);assert.ok(corrupt.pronunciation.blockers.some(blocker=>blocker.code==='pronunciation/corrupt'));
 await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,intentId:'corrupt-click',expectedRevision:'a'.repeat(64),expectedRecipeKey:'a'.repeat(64)}),/reading choice/);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.equal(f.journal.status().logicalIntents,0);
});
test('new draft with caller-supplied stable IDs remains transient and bound to its own option',async t=>{
 const f=await fixture(t),before=await readPronunciations(f.project),draft={id:'unsaved-zyrr',spelling:'Zyrr',forms:[],options:[{id:'explicit-option',state:'proposed',readAs:'Zeerr'}],defaultOptionId:'explicit-option'};
 const input={draft,text:'Zyrr arrived.'},preview=await previewPronunciationSample(f.core,f.runtime,input);assert.equal(preview.status,'ready');assert.equal(preview.pronunciation.occurrences[0].entryId,'unsaved-zyrr');
 await generatePronunciationSample(f.core,f.runtime,{...input,intentId:'draft-id-click',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey});assert.deepEqual(await readPronunciations(f.project),before);assert.equal(f.calls.length,1);
});
test('combined sample guidance exceeding the actual Cloud body limit is blocked without truncation or requests',async t=>{
 const f=await fixture(t),seed=await f.add('x'.repeat(160),'t00'),document=await readPronunciations(f.project),terms=Array.from({length:42},(_,index)=>'t'+String(index).padStart(2,'0'));
 const {links,pendingProposalCount,...canonicalSeed}=seed;document.entries=terms.map((spelling,index)=>({...canonicalSeed,id:'term-'+index,spelling,forms:seed.forms.map(form=>({...form,text:spelling}))}));await f.project.writeDoc(f.project.path('bible','pronunciation.json'),{schema:document.schema,revision:document.revision,entries:document.entries});
 const preview=await previewPronunciationSample(f.core,f.runtime,{entryId:'term-0',text:terms.join(' ')});assert.equal(preview.status,'blocked');assert.equal(preview.recipe,undefined);assert.ok(preview.pronunciation.blockers.some(blocker=>blocker.code==='pronunciation/request-limit'),JSON.stringify(preview.pronunciation.blockers));assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);
});
test('default narrator context resolves other matched rules without inferring ownership for an explicit equal stock voice',async t=>{
 const f=await fixture(t),entry=await f.add();await commandPronunciations(f.project,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Qyrrith',state:'active',defaultOptionId:'base',options:[{id:'base',state:'approved',readAs:'keer'},{id:'narrator',state:'approved',readAs:'kair'}],contextRules:[{id:'narrator-rule',state:'approved',optionId:'narrator',when:{speaker:{type:'narrator',id:'narrator'}}}]}},{kind:'owner'});
 const input={entryId:entry.id,text:'Zyrr met Qyrrith.'},narrator=await previewPronunciationSample(f.core,f.runtime,input),stock=await previewPronunciationSample(f.core,f.runtime,{...input,voice:'Charon'});
 assert.equal(narrator.status,'ready');assert.equal(narrator.pronunciation.directives.find(d=>d.term==='Qyrrith').readAs,'kair');assert.equal(stock.pronunciation.directives.find(d=>d.term==='Qyrrith').readAs,'keer');assert.equal(f.calls.length,0);
});
test('uncertain sample is never automatically retried; changed draft or chosen scope cannot reuse an intent',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview);f.uncertain();
 const first=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(first.operation.state,'outcome_uncertain');await generatePronunciationSample(f.core,f.runtime,params);assert.equal(f.calls.length,1);
 await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,text:'Zyrr left.'}),/conflict|changed/i);assert.equal(f.calls.length,1);
});
test('written-term sample stays Zyrr while readable pronunciation is Zeerr; respelling is not a sample alias',async t=>{
 const f=await fixture(t),entry=await f.add();
 const wrong=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zeerr'});assert.equal(wrong.status,'blocked');
 const ready=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr'});assert.equal(ready.status,'ready');assert.equal(ready.recipe.synthesisText,'Zyrr');assert.match(ready.recipe.effectiveStyle,/"Zyrr" as "Zeerr"/);assert.equal(f.calls.length,0);
});
test('visible saved draft audition cannot silently substitute a concurrently changed stored reading',async t=>{
 const f=await fixture(t),entry=await f.add(),draft=structuredClone(entry);await f.update(entry,'Zair');const before=await readPronunciations(f.project),input={entryId:entry.id,optionId:entry.defaultOptionId,draft,text:'Zyrr'};
 const preview=await previewPronunciationSample(f.core,f.runtime,input);assert.equal(preview.status,'ready');assert.equal(preview.recipe.synthesisText,'Zyrr');assert.match(preview.recipe.effectiveStyle,/"Zyrr" as "Zeerr"/);assert.doesNotMatch(preview.recipe.effectiveStyle,/as "Zair"/);
 const result=await generatePronunciationSample(f.core,f.runtime,{...input,intentId:'visible-reading-preview',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey});assert.equal(result.operation.state,'completed');assert.match(JSON.parse(f.calls[0]).contents[0].parts[0].speechMetadata.style,/"Zyrr" as "Zeerr"/);assert.deepEqual(await readPronunciations(f.project),before);assert.equal(before.entries.find(row=>row.id===entry.id).options[0].readAs,'Zair');
});
test('explicit repeated new-take previews get fresh samples while identical intent replay stays idempotent',async t=>{
 const f=await fixture(t),entry=await f.add(),before=await readPronunciations(f.project),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'});
 const first=await generatePronunciationSample(f.core,f.runtime,f.params(entry,preview,'preview-first'));
 const cached=await generatePronunciationSample(f.core,f.runtime,f.params(entry,preview,'preview-cached'));assert.equal(cached.reused,true);assert.equal(cached.asset,first.asset);assert.equal(f.calls.length,1);
 f.advance();const params=f.params(entry,preview,'preview-again',{mode:'new-take'}),second=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(second.operation.state,'completed');assert.notEqual(second.asset,first.asset);assert.equal(f.calls.length,2);assert.equal(second.operation.intent.mode,'new-take');assert.deepEqual(f.calls[0],f.calls[1]);
 const replay=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(replay.asset,second.asset);assert.equal(f.calls.length,2);
 f.advance();const third=await generatePronunciationSample(f.core,f.runtime,{...params,intentId:'preview-again-three'});assert.notEqual(third.asset,second.asset);assert.equal(f.calls.length,3);assert.deepEqual(await readPronunciations(f.project),before);assert.deepEqual(await f.project.readFile(first.asset),wav());
});
test('invalid sample modes fail closed and uncertain fresh previews keep their exact intent',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr arrived.'}),params=f.params(entry,preview,'preview-uncertain',{mode:'new-take'});
 for(const mode of ['retake',false,{},'']){await assert.rejects(previewPronunciationSample(f.core,f.runtime,{entryId:entry.id,text:'Zyrr',mode}),/sample mode/);await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,mode}),/sample mode/);}assert.equal(f.calls.length,0);assert.equal(f.journal.status().logicalIntents,0);
 f.uncertain();const result=await generatePronunciationSample(f.core,f.runtime,params);assert.equal(result.operation.state,'outcome_uncertain');await generatePronunciationSample(f.core,f.runtime,params);assert.equal(f.calls.length,1);await assert.rejects(generatePronunciationSample(f.core,f.runtime,{...params,mode:'reuse-or-generate'}),/conflict/i);assert.equal(f.calls.length,1);
});

test('actual encrypted dictionary remains authorable and previewable; sample generation rejects before native wait',async t=>{
 const f=await fixture(t),root=join(f.project.root,'sealed-synthetic'),files=new SealedFiles(root,Buffer.alloc(32,7));
 const sealed=Reflect.construct(Project,[root,files]);
 await sealed.writeDoc(sealed.path('novel.json'),{schema:1,id:'sealed-synthetic',title:'Synthetic',language:'en'});
 await sealed.writeDoc(sealed.path('outline.json'),{schema:1,volumes:[],threads:[]});
 const saved=await commandPronunciations(sealed,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Zyrr',state:'active',options:[{id:'o',state:'approved',readAs:'Zeerr'}],defaultOptionId:'o'}},{kind:'owner'}),entry=saved.document.entries[0];
 const physical=files.physical(sealed.path('bible','pronunciation.json')),before=await readFile(physical);
 assert.equal(before.includes(Buffer.from('Zyrr')),false);assert.equal(before.includes(Buffer.from('Zeerr')),false);
 const runtime={project:sealed},input={root,text:'Zyrr',entryId:entry.id},preview=await previewPronunciationSample(f.core,runtime,input);
 assert.equal(preview.status,'ready');assert.equal(preview.recipe.synthesisText,'Zyrr');
 let nativeWait=0;f.core.ensureNativeSpeech=async()=>{nativeWait++;throw Error('must reject before native wait');};
 await assert.rejects(generatePronunciationSample(f.core,runtime,{...input,intentId:'sealed-click',expectedRevision:preview.revision,expectedRecipeKey:preview.recipe.recipeKey}),/sealed books/);
 assert.equal(nativeWait,0);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.equal(f.journal.status().logicalIntents,0);assert.deepEqual(await readFile(physical),before);
});
