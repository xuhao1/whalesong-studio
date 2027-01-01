// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
// Synthetic offline transport fixtures, following the PR1 native test convention.
// Provenance/projection tests mock only local DSP; renderer algorithm tests are separate.
import { vi } from 'vitest';
vi.mock('../src/core/pitch/renderer.mjs', async importOriginal => ({...await importOriginal(), renderPitchWav: async bytes => Buffer.from(bytes)}));
// Studio/chapter/history/replay integration. Actual Project and native SQLite +
// Operations + Cloud classes; all authorization/HTTPS/audio are synthetic.
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {Project} from '../src/core/project';
import {audibleScript,exportChapterAudio,pitchPreview,playable,synthesizeChapter} from '../src/core/pipelines/audio';
import {createTtsProvider} from '../src/core/media/tts';
import {encodeWav,parseWav} from '../src/core/media/wav';
import {hashText} from '../src/shared/text';
import {sha256} from '../src/core/pitch/audible.mjs';
import {SpeechJournal} from '../src/core/speech/journal.mjs';
import {SpeechOperations} from '../src/core/speech/operations.mjs';
import {CloudTransport} from '../src/core/speech/cloud.mjs';
import {MODEL,resolveSpeechRecipe,cloudBody} from '../src/core/speech/recipe.mjs';
import {lineSpeechContext,previewLineSpeech,generateLineSpeech,listLineTakes,preflightChapterSpeech,generateChapterSpeech,saveLineDelivery} from '../src/core/speech/studio.mjs';
import {commandPronunciations,readPronunciations,proposePronunciations} from '../src/core/pronunciation/store.mjs';
import {scanPronunciations,listPronunciationOccurrences} from '../src/core/pronunciation/scan.mjs';
import {guardPronunciationProvider} from '../src/core/pronunciation/providers.mjs';
import {annotatePronunciationCurrency} from '../src/core/pronunciation/currency.mjs';
const owner={kind:'owner'};
function wav(seed=1){return Buffer.from(encodeWav({sampleRate:24000,pcm:Int16Array.from({length:4800},(_,i)=>Math.round(6000*Math.sin(2*Math.PI*(180+seed*20)*i/24000)))}));}
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'pronunciation-studio-')),book=join(root,'book');await mkdir(book);
 await writeFile(join(book,'novel.json'),JSON.stringify({schema:1,id:'synthetic-studio',title:'Synthetic',language:'en',activeStyle:'default',createdAt:'2026-01-01T00:00:00Z'}));await writeFile(join(book,'outline.json'),JSON.stringify({schema:1,volumes:[{id:'v1',title:'Synthetic',chapters:[{id:'ch001',title:'Synthetic',status:'drafted'}]}],threads:[]}));
 const project=await Project.open(book),character=await project.saveCharacter({name:'Fixture',role:'supporting',voiceProfile:{provider:'gemini',voice:'Kore',instructions:'Quiet character.',pitchSemitones:0}}),text='Zyrr arrived.\n\nAn ordinary morning.\n\nQyrrith arrived.';await project.saveChapterText('ch001',text);
 await project.saveAudioScript({schema:1,chapterId:'ch001',textHash:hashText(text),lines:[{id:'l1',kind:'dialogue',speaker:character.id,speakerName:'Fixture',text:'Zyrr arrived.'},{id:'l2',kind:'narration',text:'An ordinary morning.'},{id:'l3',kind:'narration',text:'Qyrrith arrived.'}],cues:[]});
 let now=1e6,authHook,responseHook,sleepHook,authCalls=0;const calls=[];
 const journal=new SpeechJournal({path:join(root,'journal.sqlite'),initialize:true,now:()=>now,leaseMs:3000});
 const request=(url,_options,callback)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=body=>{calls.push({url:String(url),body:JSON.parse(body)});const bytes=wav(calls.length);queueMicrotask(async()=>{if(responseHook)await responseHook();const res=new EventEmitter();Object.assign(res,{statusCode:200,headers:{'content-type':'application/json'},complete:true,destroy:()=>{}});callback(res);res.emit('data',Buffer.from(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{inlineData:{mimeType:'audio/wav',data:bytes.toString('base64')}}]}}]})));res.emit('end');});};return req;};
 const transport=new CloudTransport({cloudProject:'synthetic-cloud',request,getAuthorizationHeaders:async()=>{authCalls++;if(authHook)await authHook();return {authorization:'Bearer synthetic-offline'};}}),operations=new SpeechOperations({journal,transport,artifactDirectory:join(root,'recordings'),sleep:async ms=>{if(sleepHook)await sleepHook();now+=ms;}}),settings={provider:'gemini',model:MODEL,narratorVoice:'Charon',narratorInstructions:'Measured narrator.',narratorPitchSemitones:0};
 const core={nativeSpeech:{cloudProject:'synthetic-cloud',cutoverRequested:true,journal,operations,transport},settingsOf:async()=>({tts:settings}),speechListener:async()=>undefined,parallelFor:async()=>1,log:()=>{},ttsProvider:async()=>{throw Error('No legacy provider allowed');}},runtime={project};core.ensureNativeSpeech=async()=>core.nativeSpeech;
 const preview=(line='l1')=>previewLineSpeech(core,runtime,{chapter:'ch001',line}),params=(preview,id='explicit-click',line='l1',mode='reuse-or-generate')=>({chapter:'ch001',line,intentId:id,mode,expectedRevision:preview.revision,expectedRecipeKey:preview.recipe?.recipeKey}),generate=async(line='l1',id='explicit-click')=>generateLineSpeech(core,runtime,params(await preview(line),id,line));
 const add=async(spelling='Zyrr',readAs='Zeerr',extra={})=>{const result=await commandPronunciations(project,{action:'save',expectedEditorialRevision:0,entry:{spelling,state:'active',defaultOptionId:'option',options:[{id:'option',state:'approved',readAs}],...extra}},owner);return result.document.entries.find(entry=>entry.id===result.changedEntryIds[0]);};
 const current=async entry=>(await readPronunciations(project)).entries.find(value=>value.id===entry.id),edit=async(entry,patch)=>{const value=await current(entry);return commandPronunciations(project,{action:'save',expectedEditorialRevision:value.editorialRevision,entry:{...value,...patch}},owner);},reading=async(entry,readAs)=>{const value=await current(entry);return edit(value,{options:value.options.map(option=>({...option,readAs}))});};
 t.after(async()=>{project.dispose();journal.close();assert.equal(dirname(root),tmpdir());assert.ok(basename(root).startsWith('pronunciation-studio-'));await rm(root,{recursive:true,force:true});});
 return {root,project,character,text,core,runtime,settings,calls,journal,operations,preview,params,generate,add,current,edit,reading,auth:fn=>authHook=fn,response:fn=>responseHook=fn,sleep:fn=>sleepHook=fn,authCalls:()=>authCalls,advance:()=>now+=7500};
}
test('actual line preview/generation keep text and performer voice exact, emit matched guide once, and keep editorial notes private',async t=>{
 const f=await fixture(t),person=await f.project.saveCharacter({name:'Zyrr',voiceProfile:{provider:'gemini',voice:'Puck'}});await f.add('Zyrr','Zeerr',{entities:[{type:'character',id:person.id}],options:[{id:'option',state:'approved',readAs:'Zeerr',editorialNotes:'Private owner pronunciation note'}]});
 const preview=await f.preview();assert.equal(preview.status,'ready');assert.equal(preview.recipe.voice,'Kore');assert.equal(preview.recipe.synthesisText,'Zyrr arrived.');assert.equal(preview.providerCalls,0);assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);
 const result=await generateLineSpeech(f.core,f.runtime,f.params(preview));assert.equal(result.selected,true);assert.equal(f.calls.length,1);const body=f.calls[0].body;assert.equal(body.contents[0].parts[0].text,'Zyrr arrived.');assert.equal(body.generationConfig.speechConfig.voiceConfig.voice,'Kore');assert.equal(body.contents[0].parts[0].speechMetadata.style,preview.recipe.effectiveStyle);assert.equal((body.contents[0].parts[0].speechMetadata.style.match(/Pronunciation dictionary/g)??[]).length,1);assert.doesNotMatch(JSON.stringify(body),/Private owner|entryId|sourceDigest/);assert.deepEqual(await f.project.readFile(result.asset),wav(1));
});
test('no-match native request/key/provenance is byte-compatible with pre-dictionary recipe, despite unused approvals',async t=>{
 const f=await fixture(t);await f.add('UnusedTerm','UN-used');const context=await lineSpeechContext(f.core,f.runtime,'ch001','l2'),base=resolveSpeechRecipe({projectId:f.project.root,cloudProject:'synthetic-cloud',model:MODEL,sourceText:'An ordinary morning.',voice:'Charon',projectDefaults:{},narrator:{instructions:'Measured narrator.'},lineDelivery:{mode:'inherit'}});assert.deepEqual(context.recipe,base);assert.equal(context.recipe.pronunciationSnapshot,undefined);assert.deepEqual(cloudBody(context.recipe),cloudBody(base));assert.equal(f.calls.length,0);
});
test('narrator approved context rules are used by Studio narration without conflating narrator and mentioned entity',async t=>{
 const f=await fixture(t);await f.add('Qyrrith','keer',{options:[{id:'option',state:'approved',readAs:'keer'},{id:'narrator',state:'approved',readAs:'kair'}],contextRules:[{id:'narrator-rule',state:'approved',optionId:'narrator',when:{speaker:{type:'narrator',id:'narrator'}}}]});const preview=await f.preview('l3');assert.equal(preview.recipe.voice,'Charon');assert.deepEqual(preview.pronunciation.directives,[{term:'Qyrrith',readAs:'kair'}]);assert.equal(f.calls.length,0);
});
test('unused entry, notes, dormant option and replacement IDs with identical guidance preserve effective line keys/revisions and frozen completed replay',async t=>{
 const f=await fixture(t),entry=await f.add(),initial=await f.preview(),params=f.params(initial),first=await generateLineSpeech(f.core,f.runtime,params),frozen=first.operation.recipe,afterSelection=await f.preview(),unaffected=await f.preview('l2');
 const check=async()=>{const preview=await f.preview();assert.equal(preview.recipe.recipeKey,afterSelection.recipe.recipeKey);assert.equal(preview.revision,afterSelection.revision);assert.equal((await f.preview('l2')).recipe.recipeKey,unaffected.recipe.recipeKey);const repeat=await generateLineSpeech(f.core,f.runtime,params);assert.equal(repeat.operation.operationId,first.operation.operationId);assert.deepEqual(repeat.operation.recipe,frozen);assert.equal(f.calls.length,1);};
 await f.add('UnusedTerm','UN-used');await check();let value=await f.current(entry);await f.edit(value,{options:value.options.map(option=>({...option,editorialNotes:'Changed only owner notes.'}))});await check();value=await f.current(entry);await f.edit(value,{options:[...value.options,{id:'dormant',state:'proposed',readAs:'Zair'}]});await check();value=await f.current(entry);await commandPronunciations(f.project,{action:'archive',id:value.id,expectedEditorialRevision:value.editorialRevision},owner);await f.add('Zyrr','Zeerr',{id:'replacement-entry',defaultOptionId:'replacement-option',options:[{id:'replacement-option',state:'approved',readAs:'Zeerr'}]});await check();assert.deepEqual(await f.project.readFile(first.asset),wav(1));
});
for(const admitted of [false,true])test(`frozen ${admitted?'admitted-wait':'prepared'} intent replays original audit payload after metadata edits with one cumulative POST`,async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await f.preview(),params=f.params(preview,'prepared-click'),intent={intentId:params.intentId,projectId:f.project.root,chapterId:'ch001',lineId:'l1',expectedRevision:params.expectedRevision,expectedRecipeKey:params.expectedRecipeKey,mode:params.mode};
 const prepared=f.journal.prepare(intent,preview.recipe),frozen=prepared.recipe;if(admitted)assert.equal(f.journal.admit(prepared.operationId,'synthetic-old-worker').admitted,true);
 let value=await f.current(entry);await f.edit(value,{options:value.options.map(option=>({...option,editorialNotes:'Metadata after prepare.'}))});let waited=0;if(admitted)f.sleep(async()=>{waited++;f.sleep(undefined);value=await f.current(entry);await f.edit(value,{options:value.options.map(option=>({...option,editorialNotes:'Metadata during admission wait.'}))});});
 const result=await generateLineSpeech(f.core,f.runtime,params);assert.equal(result.operation.state,'completed');assert.deepEqual(result.operation.recipe,frozen);assert.equal(f.calls.length,1);assert.equal(f.calls[0].body.contents[0].parts[0].speechMetadata.style,preview.recipe.effectiveStyle);if(admitted)assert.ok(waited);await generateLineSpeech(f.core,f.runtime,params);assert.equal(f.calls.length,1);
});
test('whole-chapter later active ambiguity causes zero authentication, preparation and transmission despite valid first line',async t=>{
 const f=await fixture(t);await f.add();await f.add('Qyrrith','keer');await f.add('Qyrrith','kair');const preflight=await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'});assert.equal(preflight.status,'blocked');assert.equal(preflight.providerCalls,0);assert.equal(preflight.lines.find(line=>line.lineId==='l1').status,'ready');assert.equal(preflight.lines.find(line=>line.lineId==='l3').status,'blocked');
 await assert.rejects(generateChapterSpeech(f.core,f.runtime,{chapter:'ch001',intentId:'blocked-chapter',lines:preflight.lines},{}),/reading choice/);assert.equal(f.authCalls(),0);assert.equal(f.calls.length,0);assert.equal(f.journal.status().logicalIntents,0);
});
for(const relevant of [false,true])test(`whole-chapter first admission revalidates later-line ${relevant?'relevant reading change before any POST':'metadata without cancelling valid work'}`,async t=>{
 const f=await fixture(t);await f.add();const later=await f.add('Qyrrith','keer'),preflight=await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'});let auth=0;f.auth(async()=>{if(++auth!==1)return;const entry=await f.current(later);await f.edit(entry,{options:entry.options.map(option=>({...option,...relevant?{readAs:'kair'}:{editorialNotes:'Later-line metadata only.'}}))});});
 const result=await generateChapterSpeech(f.core,f.runtime,{chapter:'ch001',intentId:'chapter-click',lines:preflight.lines},{});assert.equal(result.results[0].operation.state,relevant?'failed_before_send':'completed');assert.equal(f.calls.length,relevant?0:3);assert.equal(f.journal.status().transmissions,relevant?0:3);if(relevant)assert.ok((await f.project.audioScript('ch001')).lines.every(line=>!line.audio));
});
for(const relevant of [false,true])test(`actual native quota wait ${relevant?'cancels the changed matched line before POST':'allows metadata-only change without new recipe payload'}`,async t=>{
 const f=await fixture(t),entry=await f.add();await f.generate('l2','quota-primer');const preview=await f.preview(),params=f.params(preview,'queued-click');let waited=0;f.sleep(async()=>{waited++;f.sleep(undefined);const value=await f.current(entry);await f.edit(value,{options:value.options.map(option=>({...option,...relevant?{readAs:'Zair'}:{editorialNotes:'Metadata during quota wait.'}}))});});
 const result=await generateLineSpeech(f.core,f.runtime,params);assert.ok(waited);assert.equal(result.operation.state,relevant?'cancelled_before_send':'completed');assert.equal(f.calls.length,relevant?1:2);if(relevant)assert.equal((await f.project.audioScript('ch001')).lines[0].audio,undefined);else assert.equal(result.operation.recipe.recipeKey,preview.recipe.recipeKey);
});
test('whole-chapter queued first send rechecks a relevant later word after actual admission wait before any wire',async t=>{
 const f=await fixture(t);await f.add();const later=await f.add('Qyrrith','keer'),preflight=await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'}),blockPreview=await f.preview('l2');const blocker=f.journal.prepare({intentId:'synthetic-untransmitted-blocker',projectId:f.project.root,chapterId:'ch001',lineId:'l2',expectedRevision:blockPreview.revision,expectedRecipeKey:blockPreview.recipe.recipeKey,mode:'reuse-or-generate'},blockPreview.recipe);assert.equal(f.journal.admit(blocker.operationId,'synthetic-worker').admitted,true);
 let waited=0;f.sleep(async()=>{waited++;f.sleep(undefined);await f.reading(later,'kair');});const result=await generateChapterSpeech(f.core,f.runtime,{chapter:'ch001',intentId:'queued-chapter',lines:preflight.lines},{});assert.ok(waited);assert.equal(result.results[0].operation.state,'failed_before_send');assert.equal(result.results[0].operation.sendStartedAt,null);assert.equal(f.calls.length,0);assert.equal(f.journal.status().transmissions,0);assert.ok((await f.project.audioScript('ch001')).lines.every(line=>!line.audio));
});
test('whole-chapter stale later-line recipe and duplicate IDs reject all work before first credentials',async t=>{
 const f=await fixture(t);await f.add();const plan=await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'});for(const lines of [[...plan.lines.slice(0,-1),{...plan.lines.at(-1),expectedRecipeKey:'0'.repeat(64)}],[plan.lines[0],plan.lines[0]]])await assert.rejects(generateChapterSpeech(f.core,f.runtime,{chapter:'ch001',intentId:'invalid-batch',lines},{}),/preflight changed|duplicate/);assert.equal(f.authCalls(),0);assert.equal(f.calls.length,0);assert.equal(f.journal.status().logicalIntents,0);
});
test('first-ever take becoming stale after wire is retained as an immutable candidate and never automatically selected',async t=>{
 const f=await fixture(t),entry=await f.add(),preview=await f.preview(),before=await f.project.audioScript('ch001');f.response(()=>f.reading(entry,'Zair'));const result=await generateLineSpeech(f.core,f.runtime,f.params(preview,'first-late'));assert.equal(result.selected,false);assert.equal(result.candidate,true);assert.equal(result.operation.state,'completed');assert.deepEqual(await f.project.audioScript('ch001'),before);assert.equal((await f.project.audioScript('ch001')).lines[0].selectedTakeId,undefined);assert.deepEqual(await f.project.readFile(result.asset),wav(1));assert.equal(f.calls.length,1);await f.preview();assert.equal(f.calls.length,1);
});
test('post-wire relevant change retains old-recipe candidate bytes unselected and preserves the earlier selected take',async t=>{
 const f=await fixture(t),entry=await f.add(),first=await f.generate(),saved=await f.project.audioScript('ch001');f.advance();const preview=await f.preview(),params=f.params(preview,'new-take','l1','new-take');f.response(()=>f.reading(entry,'Zair'));const result=await generateLineSpeech(f.core,f.runtime,params);assert.equal(result.operation.state,'completed');assert.equal(result.selected,false);assert.equal(result.candidate,true);assert.equal(f.calls.length,2);const currentScript=await f.project.audioScript('ch001');assert.deepEqual(currentScript,saved);assert.deepEqual(await f.project.readFile(first.asset),wav(1));assert.deepEqual(await f.project.readFile(result.asset),wav(2));assert.deepEqual(await readFile(result.operation.artifact.rawAsset),wav(2));const history=await listLineTakes(f.core,f.runtime,{chapter:'ch001',line:'l1'});assert.equal(history.takes.length,2);assert.ok(history.takes.every(take=>take.compatible===false));assert.equal(history.selectedTakeId,first.operation.takeId);
});
test('pending proposal/approval/ignore/scan/query/delivery-save/preflight are non-generating and leave translation glossary intact',async t=>{
 const f=await fixture(t);await f.project.updateGlossary('French',()=>[{source:'Zyrr',target:'Zyrre'}]);await proposePronunciations(f.project,[{spelling:'Zyrr',reason:'Synthetic candidate'}],{kind:'agent',role:'analyst'});const pending=await f.preview();assert.equal(pending.status,'ready');assert.deepEqual(pending.pronunciation.directives,[]);assert.ok(pending.pronunciation.warnings.length);
 const candidate=(await readPronunciations(f.project)).entries.find(entry=>entry.spelling==='Zyrr');await f.edit(candidate,{state:'active',defaultOptionId:'approved',options:[{id:'approved',state:'approved',readAs:'Zeerr'}]});const approved=await f.preview();await saveLineDelivery(f.core,f.runtime,{chapter:'ch001',line:'l1',expectedRevision:approved.revision,delivery:{mode:'replace',value:{text:'Quietly.'}}});await scanPronunciations(f.project);const occurrences=await listPronunciationOccurrences(f.project,{entryId:candidate.id});assert.ok(occurrences.occurrences.some(item=>item.source.type==='script'));await preflightChapterSpeech(f.core,f.runtime,{chapter:'ch001'});const now=await f.current(candidate);await commandPronunciations(f.project,{action:'ignore',id:now.id,expectedEditorialRevision:now.editorialRevision},owner);assert.equal((await f.project.glossary('French'))[0].target,'Zyrre');assert.equal(f.calls.length,0);assert.equal(f.authCalls(),0);assert.equal(f.journal.status().logicalIntents,0);
});
test('only affected recipe changes; selected old native raw remains reversible at +2/0/-1 while strict export is free and blocked',async t=>{
 const f=await fixture(t),entry=await f.add();await f.generate('l1','matched');await f.generate('l2','unmatched');const canonical=await f.project.audioScript('ch001'),baseline=canonical.lines[0].audio,hash=sha256(await f.project.readFile(baseline)),before1=await f.preview(),before2=await f.preview('l2');await f.reading(entry,'Zair');assert.notEqual((await f.preview()).recipe.recipeKey,before1.recipe.recipeKey);assert.equal((await f.preview('l2')).recipe.recipeKey,before2.recipe.recipeKey);
 for(const semitones of [2,0,-1]){await f.project.saveCharacter({id:f.character.id,voiceProfile:{pitchSemitones:semitones}});const view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,undefined,view.lines[0].error);if(semitones===0)assert.equal(view.lines[0].audio,baseline);else{assert.match(view.lines[0].audio,/^assets\/audio\/pitch\//);assert.equal(parseWav(await f.project.readFile(view.lines[0].audio)).pcm.length,4800);}await assert.rejects(exportChapterAudio(f.runtime,'ch001',f.settings,f.core),/historical or changed selected recordings/);assert.equal(sha256(await f.project.readFile(baseline)),hash);}
 const local=await pitchPreview(f.core,f.runtime,{owner:{kind:'character',characterId:f.character.id},semitones:-1,chapter:'ch001',lineId:'l1'});assert.ok(local.asset);assert.deepEqual(await f.project.audioScript('ch001'),canonical);assert.equal(f.calls.length,2);
});
test('private Studio currency marks only affected recordings and never rewrites canonical audio or buys speech',async t=>{
 const f=await fixture(t),entry=await f.add();await f.generate('l1','matched');await f.generate('l2','ordinary');const canonical=await f.project.audioScript('ch001'),rawHash=sha256(await f.project.readFile(canonical.lines[0].audio));
 const annotate=async()=>annotatePronunciationCurrency(f.core,f.runtime,canonical,await audibleScript(f.core,f.runtime,canonical,undefined,{viewOnly:true}));
 let marked=await annotate();assert.equal(marked.lines[0].pronunciationCurrency,'current');assert.equal(marked.lines[1].pronunciationCurrency,undefined);assert.equal(marked.lines[2].pronunciationCurrency,undefined);
 const value=await f.current(entry);await f.edit(value,{options:value.options.map(option=>({...option,editorialNotes:'Annotation must not stale metadata.'}))});marked=await annotate();assert.equal(marked.lines[0].pronunciationCurrency,'current');await f.add('UnusedTerm','UN-used');marked=await annotate();assert.equal(marked.lines[0].pronunciationCurrency,'current');
 await f.reading(entry,'Zair');marked=await annotate();assert.equal(marked.lines[0].pronunciationCurrency,'historical');assert.deepEqual(marked.lines[0].pronunciationReview.terms,['Zyrr']);assert.equal(marked.lines[1].pronunciationCurrency,undefined);await f.add('Zyrr','Another-Zyrr');marked=await annotate();assert.equal(marked.lines[0].pronunciationCurrency,'review');assert.ok(marked.lines[0].pronunciationReview.blockers.length);assert.equal(marked.lines[1].pronunciationCurrency,undefined);assert.deepEqual(await f.project.audioScript('ch001'),canonical);assert.equal(sha256(await f.project.readFile(canonical.lines[0].audio)),rawHash);assert.equal(f.calls.length,2);assert.equal(f.authCalls(),2);
});
test('corrupt canonical dictionary blocks fresh production without hiding verified historical selected raw or local pitch',async t=>{
 const f=await fixture(t);await f.add();const selected=await f.generate();await f.project.write(f.project.path('bible','pronunciation.json'),'{broken');const preview=await f.preview();assert.equal(preview.status,'blocked');assert.equal(preview.recipe,undefined);assert.equal(preview.historicalAudio,true);await f.project.saveCharacter({id:f.character.id,voiceProfile:{pitchSemitones:2}});const view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,undefined,view.lines[0].error);assert.match(view.lines[0].audio,/^assets\/audio\/pitch\//);assert.deepEqual(await f.project.readFile(selected.asset),wav(1));await assert.rejects(exportChapterAudio(f.runtime,'ch001',f.settings,f.core),/historical or changed selected recordings/);assert.equal(f.calls.length,1);assert.equal(f.authCalls(),1);
});
test('historical native dictionary recordings reject counterfeit take links and changed published raw bytes without spending',async t=>{
 const f=await fixture(t),entry=await f.add(),selected=await f.generate(),saved=await f.project.audioScript('ch001');await f.reading(entry,'Zair');await f.project.saveCharacter({id:f.character.id,voiceProfile:{pitchSemitones:2}});await f.project.saveAudioScript({...saved,lines:saved.lines.map(line=>line.id==='l1'?{...line,selectedTakeId:'not-the-recorded-take'}:line)});let view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,'unavailable');assert.equal(view.lines[0].audio,undefined);
 await f.project.saveAudioScript(saved);await f.project.writeAsset(selected.asset.slice('assets/'.length),wav(7));view=await audibleScript(f.core,f.runtime,saved,undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,'unavailable');assert.equal(f.calls.length,1);assert.deepEqual(await readFile(selected.operation.artifact.rawAsset),wav(1));
});

test('legacy pronunciation recordings retain raw certificates and free historical pitch without dictionary-only repurchase',async t=>{
 const f=await fixture(t);await f.add();f.core.nativeSpeech=undefined;
 Object.assign(f.settings,{provider:'openai',model:'gpt-4o-mini-tts',narratorVoice:'alloy',retakes:0,narratorPitchSemitones:0});
 const text='Zyrr arrived.';await f.project.saveChapterText('ch001',text);
 await f.project.saveAudioScript({schema:1,chapterId:'ch001',textHash:hashText(text),lines:[{id:'l1',kind:'narration',text}],cues:[]});
 const requests=[];f.core.ttsProvider=async()=>({kind:'openai',async synthesize(request){requests.push(request);return parseWav(wav(1));}});
 const first=await synthesizeChapter(f.core,f.runtime,{chapter:'ch001',lines:['l1']},{});
 assert.equal(first.rendered,1);assert.equal(requests.length,1);assert.equal(requests[0].text,text);assert.match(requests[0].direction,/Zeerr/);
 const saved=await f.project.audioScript('ch001'),line=saved.lines[0],certificate=line.pronunciationRecording;
 assert.equal(certificate.rawSha256,sha256(await f.project.readFile(line.audio)));assert.equal(certificate.sourceText,text);assert.equal(certificate.owner.type,'narrator');
 const entry=(await readPronunciations(f.project)).entries.find(entry=>entry.spelling==='Zyrr'&&entry.state==='active');await f.reading(entry,'Zair');
 const again=await synthesizeChapter(f.core,f.runtime,{chapter:'ch001',lines:['l1']},{});assert.equal(again.rendered,0);assert.equal(requests.length,1);
 for(const pitch of [2,0,-1]){f.settings.narratorPitchSemitones=pitch;const view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,undefined,view.lines[0].error);if(pitch===0)assert.equal(view.lines[0].audio,line.audio);else assert.match(view.lines[0].audio,/^assets\/audio\/pitch\//);await assert.rejects(exportChapterAudio(f.runtime,'ch001',f.settings,f.core),/changed pronunciation recordings/);assert.equal(requests.length,1);}
 f.settings.narratorPitchSemitones=2;await f.project.saveAudioScript({...saved,lines:[{...line,pronunciationRecording:{...certificate,rawSha256:'0'.repeat(64)}}]});
 const forged=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(forged.lines[0].audible.status,'unavailable');assert.equal(forged.lines[0].audio,undefined);assert.equal(requests.length,1);
});

for(const change of ['base-style','voice','owner','source'])test(`historical pronunciation pitch rejects changed ${change} without speech`,async t=>{
 const f=await fixture(t),entry=await f.add(),selected=await f.generate();await f.reading(entry,'Zair');
 await f.project.saveCharacter({id:f.character.id,voiceProfile:{pitchSemitones:2}});
 if(change==='base-style')await f.project.saveCharacter({id:f.character.id,voiceProfile:{instructions:'Changed base delivery.'}});
 if(change==='voice')await f.project.saveCharacter({id:f.character.id,voiceProfile:{voice:'Puck'}});
 if(change==='owner'){
  const other=await f.project.saveCharacter({name:'Anotherfixture',voiceProfile:{provider:'gemini',voice:'Kore',instructions:'Quiet character.',pitchSemitones:2}});
  const saved=await f.project.audioScript('ch001');await f.project.saveAudioScript({...saved,lines:saved.lines.map(line=>line.id==='l1'?{...line,speaker:other.id,speakerName:other.name}:line)});
 }
 if(change==='source'){
  const saved=await f.project.audioScript('ch001');await f.project.saveAudioScript({...saved,lines:saved.lines.map(line=>line.id==='l1'?{...line,text:'Zyrr left.'}:line)});
 }
 const view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});
 assert.equal(view.lines[0].audible.status,'unavailable');assert.equal(view.lines[0].audio,undefined);assert.equal(f.calls.length,1);assert.deepEqual(await f.project.readFile(selected.asset),wav(1));
 await assert.rejects(exportChapterAudio(f.runtime,'ch001',f.settings,f.core),/historical or changed selected recordings/);
});
for(const tamper of ['source-digest','base-style','owner','raw-sha','scope'])test(`historical pronunciation certificate rejects ${tamper} tampering`,async t=>{
 const f=await fixture(t),entry=await f.add();await f.generate();await f.reading(entry,'Zair');await f.project.saveCharacter({id:f.character.id,voiceProfile:{pitchSemitones:2}});
 const original=f.journal.listTakes.bind(f.journal);f.journal.listTakes=filter=>original(filter).map(operation=>{
  const row=structuredClone(operation);
  if(tamper==='source-digest')row.recipe.pronunciationSnapshot.source.digest='0'.repeat(64);
  if(tamper==='base-style')row.recipe.pronunciationBaseStyle='Invented counterfeit baseline';
  if(tamper==='owner')row.recipe.pronunciationOwner={type:'character',id:'wrong-owner'};
  if(tamper==='raw-sha')row.artifact.rawSha256='0'.repeat(64);
  if(tamper==='scope')row.projectId='foreign-project';
  return row;
 });
 const view=await audibleScript(f.core,f.runtime,await f.project.audioScript('ch001'),undefined,{viewOnly:true});assert.equal(view.lines[0].audible.status,'unavailable');assert.equal(view.lines[0].audio,undefined);assert.equal(f.calls.length,1);
});
