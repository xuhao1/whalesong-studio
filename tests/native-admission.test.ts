// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SpeechJournal } from '../src/core/speech/journal.mjs';
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'speech-admission-'));let clock=100000;
  const path=join(dir,'journal.db'),journal=new SpeechJournal({path,initialize:true,now:()=>clock,leaseMs:1000});
  t.after(()=>{journal.close();rmSync(dir,{recursive:true,force:true});});
  return {journal,path,tick:ms=>clock+=ms,get clock(){return clock;}};
}
const recipe={recipeKey:'r',projectId:'p'};
const intent=id=>({intentId:id,projectId:'p',chapterId:'c',lineId:id,expectedRecipeKey:'r',mode:'new-take'});
const artifact={rawAsset:'/fixture/raw.wav',rawSha256:'a'.repeat(64),durationSeconds:1};
function complete(j,id){j.admit(id,'owner');j.startSend(id,'owner');j.validated(id,artifact);j.complete(id);}

test('concurrency one across separate SQLite connections and owners',t=>{
  const f=fixture(t),a=f.journal.prepare(intent('a'),recipe),b=f.journal.prepare(intent('b'),recipe);
  const second=new SpeechJournal({path:f.path,now:()=>f.clock,leaseMs:1000});t.after(()=>second.close());
  assert.equal(f.journal.admit(a.operationId,'a').admitted,true);
  assert.equal(second.admit(b.operationId,'b').reason,'CONCURRENCY');
  assert.equal(second.admit(a.operationId,'other').admitted,false);
  assert.throws(()=>second.startSend(a.operationId,'other'),/forbidden/);
  f.journal.cancel(a.operationId);
  assert.equal(second.admit(b.operationId,'b').admitted,true);
});
test('expired definitely-unsent lease may be reacquired but old owner may not send',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('a'),recipe);f.journal.admit(op.operationId,'old');f.tick(1000);
  assert.equal(f.journal.admit(op.operationId,'new').admitted,true);
  assert.throws(()=>f.journal.startSend(op.operationId,'old'),/forbidden/);
  assert.equal(f.journal.startSend(op.operationId,'new').state,'send_started');
});
test('expired send lease becomes uncertainty and never permits this or another send',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('a'),recipe);f.journal.admit(op.operationId,'old');f.journal.startSend(op.operationId,'old');
  // Recovering while another live sender is running must not mark it uncertain.
  assert.equal(f.journal.recover(op.operationId).state,'send_started');
  f.tick(1000);assert.equal(f.journal.recover(op.operationId).state,'outcome_uncertain');
  assert.equal(f.journal.admit(op.operationId,'new').admitted,false);
  const next=f.journal.prepare(intent('b'),recipe);assert.equal(f.journal.admit(next.operationId,'new').reason,'OUTCOME_UNCERTAIN');
});
test('8 RPM survives reopen and minute boundary; reservation is not a transmission',t=>{
  const f=fixture(t);
  for(let i=0;i<8;i++){if(i)f.tick(7500);const op=f.journal.prepare(intent(String(i)),recipe);complete(f.journal,op.operationId);}
  const ninth=f.journal.prepare(intent('9'),recipe);
  const other=new SpeechJournal({path:f.path,now:()=>f.clock,leaseMs:1000});t.after(()=>other.close());
  assert.deepEqual({admitted:other.admit(ninth.operationId,'o').admitted,waitMs:other.admit(ninth.operationId,'o').waitMs},{admitted:false,waitMs:7500});
  f.tick(7499);assert.equal(other.admit(ninth.operationId,'o').waitMs,1);
  f.tick(1);assert.equal(other.admit(ninth.operationId,'o').admitted,true);
  assert.equal(other.status().transmissions,8);
});
test('pacing is computed after the competing lease clears, not using stale request time',t=>{
  const f=fixture(t);
  for(let i=0;i<7;i++){if(i)f.tick(7500);const op=f.journal.prepare(intent(String(i)),recipe);complete(f.journal,op.operationId);}
  f.tick(7500);
  const eighth=f.journal.prepare(intent('8'),recipe),ninth=f.journal.prepare(intent('9'),recipe);
  f.journal.admit(eighth.operationId,'a');assert.equal(f.journal.admit(ninth.operationId,'b').reason,'CONCURRENCY');
  f.tick(500);f.journal.startSend(eighth.operationId,'a');f.journal.validated(eighth.operationId,artifact);f.journal.complete(eighth.operationId);
  assert.equal(f.journal.admit(ninth.operationId,'b').waitMs,7500);
});
test('durable clock prevents wall-clock rollback bypassing quota or lease',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('a'),recipe);f.journal.admit(op.operationId,'owner');f.tick(-10000);
  assert.equal(f.journal.admit(f.journal.prepare(intent('b'),recipe).operationId,'other').waitMs,1000);
});
test('subprocess dispatcher shares lease and send_started state',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('a'),recipe);f.journal.admit(op.operationId,'parent');
  const moduleUrl=new URL('../src/core/speech/journal.mjs',import.meta.url).href;
  const result=spawnSync(process.execPath,['--input-type=module','-e',`import {SpeechJournal} from ${JSON.stringify(moduleUrl)}; const j=new SpeechJournal({path:process.argv[1],now:()=>100000,leaseMs:1000}); const op=j.prepare({intentId:'child',projectId:'p',chapterId:'c',lineId:'child',expectedRecipeKey:'r',mode:'new-take'},{recipeKey:'r',projectId:'p'}); console.log(JSON.stringify(j.admit(op.operationId,'child')));j.close();`,f.path],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).reason,'CONCURRENCY');
  f.journal.startSend(op.operationId,'parent');f.journal.uncertain(op.operationId);
  const reopened=new SpeechJournal({path:f.path,now:()=>f.clock});t.after(()=>reopened.close());assert.equal(reopened.status().fenced,true);
});
test('policy cannot silently loosen RPM or window',t=>{
  const f=fixture(t);assert.throws(()=>new SpeechJournal({path:f.path,rpm:9}),/policy/);assert.throws(()=>new SpeechJournal({path:f.path,windowMs:1}),/policy/);
});
