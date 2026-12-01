// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SpeechJournal } from '../src/core/speech/journal.mjs';

export function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'speech-journal-'));
  let clock = 100000;
  const path = join(dir, 'journal.db');
  const journal = new SpeechJournal({ path, initialize:true, now:() => clock, ...options });
  t.after(() => { try { journal.close(); } catch {} rmSync(dir,{recursive:true,force:true}); });
  return {dir,path,journal, tick: ms => {clock += ms;}, get clock(){return clock;} };
}
export const recipe = { recipeKey:'recipe-1', projectId:'project-1', voice:'Kore', model:'gemini-3.8-flash-tts', effectiveStyle:'Natural' };
export const intent = id => ({ intentId:id,projectId:'project-1',chapterId:'chapter-1',lineId:'line-1',expectedRecipeKey:recipe.recipeKey,expectedRevision:'r1',mode:'new-take' });
export const artifact = {rawAsset:'assets/audio/immutable.wav',rawSha256:'a'.repeat(64),durationSeconds:1};
export function finish(journal,id,owner='owner') { assert.equal(journal.admit(id,owner).admitted,true); journal.startSend(id,owner); journal.validated(id,artifact); return journal.complete(id); }

test('database loss is fail-closed, initialization explicit, unknown existing db rejected', t => {
  const f = fixture(t);
  assert.throws(() => new SpeechJournal({path:join(f.dir,'missing.db')}), /missing/);
  writeFileSync(join(f.dir,'empty.db'),'',{mode:0o600});
  assert.throws(() => new SpeechJournal({path:join(f.dir,'empty.db'),initialize:true}), /journal_meta/);
  writeFileSync(join(f.dir,'corrupt.db'),'not sqlite',{mode:0o600});
  assert.throws(() => new SpeechJournal({path:join(f.dir,'corrupt.db')}));
});
test('private filesystem permissions and database replacement fail closed while open',t=>{
  const f=fixture(t);chmodSync(f.path,0o644);
  assert.throws(()=>f.journal.verifyIntegrity(),/unsafe/);
  assert.throws(()=>f.journal.prepare(intent('no'),recipe),/unsafe/);
  chmodSync(f.path,0o600);
  // Both paths are literal children of this test's verified mkdtemp directory.
  assert.equal(f.path,join(f.dir,'journal.db'));renameSync(f.path,join(f.dir,'displaced.db'));
  assert.throws(()=>f.journal.verifyIntegrity());assert.throws(()=>f.journal.prepare(intent('no'),recipe));
});
test('same intent durably maps to same operation/take and changed payload conflicts', t => {
  const f=fixture(t), op=f.journal.prepare(intent('one'),recipe);
  assert.deepEqual(f.journal.prepare(intent('one'),recipe),op);
  const other=new SpeechJournal({path:f.path}); t.after(()=>other.close());
  assert.equal(other.getByIntent('one').operationId,op.operationId);
  assert.throws(()=>other.prepare({...intent('one'),expectedRevision:'r2'},recipe),/conflict/);
  assert.throws(()=>other.prepare(intent('one'),{...recipe,voice:'Puck'}),/conflict/);
  assert.notEqual(f.journal.prepare(intent('two'),recipe).takeId,op.takeId);
});
test('JSON key insertion order does not change idempotent payload',t=>{
  const {journal}=fixture(t);const i=intent('one');const op=journal.prepare(i,recipe);
  assert.equal(journal.prepare(Object.fromEntries(Object.entries(i).reverse()),Object.fromEntries(Object.entries(recipe).reverse())).operationId,op.operationId);
});
test('prepare rejects mismatched project or expected recipe',t=>{
  const {journal}=fixture(t);
  assert.throws(()=>journal.prepare({...intent('one'),expectedRecipeKey:'wrong'},recipe),/conflict/);
  assert.throws(()=>journal.prepare({...intent('one'),projectId:'other'},recipe),/conflict/);
});
test('send_started commits before observation and may never dispatch again',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('one'),recipe);
  assert.throws(()=>f.journal.startSend(op.operationId,'owner'),/forbidden/);
  f.journal.admit(op.operationId,'owner');f.journal.startSend(op.operationId,'owner');
  const other=new SpeechJournal({path:f.path});t.after(()=>other.close());
  assert.equal(other.getOperation(op.operationId).state,'send_started');
  assert.throws(()=>other.startSend(op.operationId,'owner'),/forbidden/);
  assert.equal(other.status().transmissions,1);
});
test('post-send cancel and even wrongly classified failure become global uncertainty',t=>{
  for(const method of ['cancel','failBeforeSend','uncertain']){
    const {journal}=fixture(t),op=journal.prepare(intent(method),recipe);
    journal.admit(op.operationId,'owner');journal.startSend(op.operationId,'owner');
    assert.equal(journal[method](op.operationId,new Error('do not persist secret text')).state,'outcome_uncertain');
    const next=journal.prepare(intent(method+'2'),recipe);
    assert.equal(journal.admit(next.operationId,'next').reason,'OUTCOME_UNCERTAIN');
    assert.equal(journal.getOperation(op.operationId).reasonCode.includes('secret'),false);
  }
});
test('pre-send cancellation/failure terminal and never count a transmission',t=>{
  const {journal}=fixture(t);
  for(const method of ['cancel','failBeforeSend']){
    const op=journal.prepare(intent(method),recipe);journal.admit(op.operationId,'owner');
    assert.equal(journal[method](op.operationId).state,method==='cancel'?'cancelled_before_send':'failed_before_send');
    assert.equal(journal.admit(op.operationId,'owner').admitted,false);
  }
  assert.equal(journal.status().transmissions,0);
});
test('validated metadata immutable and completed registry survives reopen',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('one'),recipe);finish(f.journal,op.operationId);
  assert.throws(()=>f.journal.validated(op.operationId,{...artifact,rawSha256:'b'.repeat(64)}),/immutable/);
  assert.equal(f.journal.validated(op.operationId,artifact).state,'completed');
  const other=new SpeechJournal({path:f.path});t.after(()=>other.close());
  assert.equal(other.reusable(recipe.recipeKey).length,1);
  assert.equal(other.listTakes({projectId:'project-1',chapterId:'chapter-1',lineId:'line-1'}).length,1);
  assert.equal(other.listTakes({project:'other'}).length,0);
  assert.equal(other.verifyIntegrity(),true);
});
test('invalid artifact metadata never produces reusable completion',t=>{
  const {journal}=fixture(t),op=journal.prepare(intent('one'),recipe);journal.admit(op.operationId,'o');journal.startSend(op.operationId,'o');
  for(const patch of [{rawAsset:'assets/../escape.wav'},{rawSha256:'oops'},{durationSeconds:0},{durationSeconds:NaN}])assert.throws(()=>journal.validated(op.operationId,{...artifact,...patch}),/artifact/);
  assert.throws(()=>journal.complete(op.operationId),/validated/);
  assert.equal(journal.reusable(recipe.recipeKey).length,0);
});
test('validated crash recovery requires verifying durable bytes, makes zero transmissions',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('one'),recipe);f.journal.admit(op.operationId,'o');f.journal.startSend(op.operationId,'o');f.journal.validated(op.operationId,artifact);
  const other=new SpeechJournal({path:f.path});t.after(()=>other.close());
  assert.throws(()=>other.recover(op.operationId),/verified/);
  assert.throws(()=>other.recover(op.operationId,()=>false),/verified/);
  assert.throws(()=>other.recover(op.operationId,async()=>true),/verified/);
  assert.equal(other.recover(op.operationId,(m)=>m.rawSha256===artifact.rawSha256).state,'completed');
  assert.equal(other.status().transmissions,1);
});
test('reuse completed raw takes without admission, normalize provenance, never new-take',t=>{
  const {journal}=fixture(t);const source=journal.prepare(intent('source'),recipe);finish(journal,source.operationId);
  const a=journal.prepare({...intent('a'),mode:'reuse-or-generate'},recipe), reused=journal.reuse(a.operationId,source.operationId);
  assert.equal(reused.takeId,source.takeId);assert.equal(reused.sourceOperationId,source.operationId);
  const b=journal.prepare({...intent('b'),mode:'reuse-or-generate'},recipe);assert.equal(journal.reuse(b.operationId,a.operationId).sourceOperationId,source.operationId);
  const fresh=journal.prepare(intent('fresh'),recipe);assert.throws(()=>journal.reuse(fresh.operationId,source.operationId),/incompatible/);
  assert.equal(journal.status().transmissions,1);assert.equal(journal.verifyIntegrity(),true);
});
test('legacy pending provenance is durable global fence, not a retryable request',t=>{
  const f=fixture(t);f.journal.importLegacyFence({fenceId:'bridge-pending-1',databaseHash:'b'.repeat(64)});
  f.journal.importLegacyFence({fenceId:'bridge-pending-1',databaseHash:'b'.repeat(64)});
  assert.throws(()=>f.journal.importLegacyFence({fenceId:'bridge-pending-1',databaseHash:'c'.repeat(64)}),/conflict/);
  const op=f.journal.prepare(intent('one'),recipe);
  assert.equal(f.journal.admit(op.operationId,'o').reason,'OUTCOME_UNCERTAIN');
  const other=new SpeechJournal({path:f.path});t.after(()=>other.close());assert.equal(other.status().fenced,true);
});
test('tampered recipe snapshot fails integrity verification',t=>{
  const f=fixture(t),op=f.journal.prepare(intent('one'),recipe);
  const db=new DatabaseSync(f.path);db.prepare('UPDATE operations SET recipe_json=? WHERE operation_id=?').run(JSON.stringify({...recipe,voice:'Puck'}),op.operationId);db.close();
  assert.throws(()=>f.journal.verifyIntegrity(),/integrity/);
  assert.throws(()=>new SpeechJournal({path:f.path}),/integrity/);
});
