// @ts-nocheck
// SPDX-License-Identifier: LGPL-3.0-or-later
import { test as runTest, onTestFinished } from 'vitest';
const test = (name, fn) => runTest(name, () => fn({ after: onTestFinished }));
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SpeechJournal } from '../src/core/speech/journal.mjs';
import { dryRunLegacy, importLegacy, lookupLegacy } from '../src/core/speech/migration.mjs';
import { legacyBridgeFingerprint, MODEL } from '../src/core/speech/recipe.mjs';
const body={text:'Offline fixture only.',direction:'Natural',voice:'Kore',model:MODEL};
const fp=legacyBridgeFingerprint(body);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function wav(){const b=Buffer.alloc(48);b.write('RIFF');b.writeUInt32LE(40,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4,40);b.writeInt16LE(100,44);b.writeInt16LE(-100,46);return b;}
function fixture(t,{pending=false,unsettled=false,wal=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'speech-migration-')),bridgePath=join(dir,'bridge.db'),quotaPath=join(dir,'quota.db');
  const bridge=new DatabaseSync(bridgePath),quota=new DatabaseSync(quotaPath);
  if(wal){bridge.exec('PRAGMA journal_mode=WAL');quota.exec('PRAGMA journal_mode=WAL');}
  bridge.exec('CREATE TABLE requests(fingerprint TEXT PRIMARY KEY,status TEXT NOT NULL,audio BLOB)');
  quota.exec('CREATE TABLE tts_attempts(operation TEXT PRIMARY KEY,model TEXT,day TEXT,created REAL); CREATE TABLE tts_settled(operation TEXT PRIMARY KEY); CREATE TABLE tts_bootstrap(model TEXT PRIMARY KEY,day TEXT,used INTEGER);');
  bridge.prepare('INSERT INTO requests VALUES(?,?,?)').run(fp,'done',wav());
  if(pending)bridge.prepare('INSERT INTO requests VALUES(?,?,NULL)').run('b'.repeat(64),'pending');
  const operation=`whalesong:${fp}:0`;
  quota.prepare('INSERT INTO tts_attempts VALUES(?,?,?,?)').run(operation,MODEL,'2026-11-29',100);
  if(!unsettled)quota.prepare('INSERT INTO tts_settled VALUES(?)').run(operation);
  quota.prepare('INSERT INTO tts_bootstrap VALUES(?,?,?)').run(MODEL,'2026-11-29',7);
  const journal=new SpeechJournal({path:join(dir,'native.db'),initialize:true,now:()=>100000});
  t.after(()=>{bridge.close();quota.close();journal.close();if(dir.startsWith(join(tmpdir(),'speech-migration-')))rmSync(dir,{recursive:true,force:true});});
  return {dir,bridge,quota,journal,bridgePath,quotaPath};
}
const intent={intentId:'i',projectId:'p',chapterId:'c',lineId:'l',mode:'new-take',expectedRecipeKey:'r'};
const recipe={projectId:'p',recipeKey:'r'};

test('dry run and exact legacy lookup preserve WAV bytes and source files',t=>{
  const f=fixture(t),before=[readFileSync(f.bridgePath),readFileSync(f.quotaPath)],files=readdirSync(f.dir).sort();
  const manifest=dryRunLegacy(f);
  assert.equal(manifest.schemaVersion,1);assert.equal(manifest.requests.length,1);
  assert.equal(manifest.requests[0].audioSha256,sha(wav()));assert.equal(manifest.bootstrap[0].used,7);
  assert.deepEqual(lookupLegacy(manifest,body).audio,wav());
  assert.equal(lookupLegacy(manifest,{...body,direction:'Different'}),undefined);
  assert.deepEqual(readFileSync(f.bridgePath),before[0]);assert.deepEqual(readFileSync(f.quotaPath),before[1]);assert.deepEqual(readdirSync(f.dir).sort(),files);
  assert.equal(f.journal.status().transmissions,0);
});
test('WAL-aware read uses private copies and leaves original DB/WAL bytes exact',t=>{
  const f=fixture(t,{wal:true});const before={};
  for(const p of [f.bridgePath,f.bridgePath+'-wal',f.quotaPath,f.quotaPath+'-wal'])before[p]=readFileSync(p);
  const manifest=dryRunLegacy(f);assert.equal(manifest.requests.length,1);assert.ok(manifest.sources.bridge.walSha256);
  for(const [p,bytes]of Object.entries(before))assert.deepEqual(readFileSync(p),bytes);
});
test('import is idempotent with provenance and preserves recordings across reopen',t=>{
  const f=fixture(t),manifest=dryRunLegacy(f);
  assert.equal(importLegacy(f.journal,manifest).imported,true);assert.equal(importLegacy(f.journal,manifest).imported,false);
  assert.deepEqual(lookupLegacy(f.journal,body).audio,wav());assert.equal(lookupLegacy(f.journal,body).rawSha256,sha(wav()));
  assert.equal(f.journal.verifyIntegrity(),true);
  const other=new SpeechJournal({path:f.journal.path,now:()=>100000});t.after(()=>other.close());assert.deepEqual(lookupLegacy(other,body).audio,wav());
  assert.equal(other.status().transmissions,0);
});
test('imported recent quota preserves 7.5-second admission gap without new transmission',t=>{
  const f=fixture(t);importLegacy(f.journal,f);const op=f.journal.prepare(intent,recipe);
  const admission=f.journal.admit(op.operationId,'owner');assert.equal(admission.admitted,false);assert.equal(admission.reason,'RATE_LIMIT');assert.equal(admission.waitMs,7500);
});
test('pending cache fences all new uncached native work but known audio stays readable',t=>{
  const f=fixture(t,{pending:true});importLegacy(f.journal,f);
  assert.equal(f.journal.status().fenced,true);const op=f.journal.prepare(intent,recipe);assert.equal(f.journal.admit(op.operationId,'o').reason,'OUTCOME_UNCERTAIN');
  assert.deepEqual(lookupLegacy(f.journal,body).audio,wav());
});
test('unsettled legacy Whalesong attempt is preserved as uncertainty, not retry',t=>{
  const f=fixture(t,{unsettled:true});importLegacy(f.journal,f);assert.equal(f.journal.status().fenced,true);
});
test('missing, empty, corrupt or incompatible source schemas fail closed',t=>{
  const f=fixture(t);
  assert.throws(()=>dryRunLegacy({...f,bridgePath:join(f.dir,'missing.db')}),/missing/);
  const bad=join(f.dir,'bad.db');writeFileSync(bad,'not a database');assert.throws(()=>dryRunLegacy({...f,bridgePath:bad}));
  const wrong=join(f.dir,'wrong.db'),db=new DatabaseSync(wrong);db.exec('CREATE TABLE requests(fingerprint TEXT PRIMARY KEY,status TEXT,audio BLOB,extra TEXT)');db.close();
  assert.throws(()=>dryRunLegacy({...f,bridgePath:wrong}),/schema/);
  assert.equal(f.journal.status().fenced,false);assert.equal(f.journal.status().transmissions,0);
});
test('malformed complete WAV, ambiguous pending bytes and unknown status rejected',t=>{
  const f=fixture(t);f.bridge.prepare('UPDATE requests SET audio=?').run(Buffer.from('bad'));
  assert.throws(()=>dryRunLegacy(f));
  f.bridge.prepare('UPDATE requests SET status=?,audio=?').run('pending',wav());assert.throws(()=>dryRunLegacy(f),/pending/);
  f.bridge.prepare('UPDATE requests SET status=?,audio=NULL').run('mystery');assert.throws(()=>dryRunLegacy(f),/status/);
});
test('tampered manifest rejected before any journal mutation',t=>{
  const f=fixture(t),manifest=dryRunLegacy(f);manifest.requests[0].audioSha256='c'.repeat(64);
  assert.throws(()=>importLegacy(f.journal,manifest),/digest/);assert.equal(lookupLegacy(f.journal,body),undefined);
});
test('conflicting later request refuses import and cannot clear prior pending fence',t=>{
  const f=fixture(t,{pending:true});importLegacy(f.journal,f);
  f.bridge.prepare('UPDATE requests SET status=?,audio=? WHERE fingerprint=?').run('done',wav(),'b'.repeat(64));
  const later=dryRunLegacy(f);assert.throws(()=>importLegacy(f.journal,later),/conflicting/);assert.equal(f.journal.status().fenced,true);
});
test('legacy completed recording can satisfy a durable compatible reuse intent for zero transmissions',t=>{
  const f=fixture(t);const manifest=dryRunLegacy(f);importLegacy(f.journal,manifest);
  const resolved={...recipe,synthesisText:body.text,effectiveStyle:body.direction,voice:body.voice,model:body.model};
  const op=f.journal.prepare({...intent,mode:'reuse-or-generate'},resolved);
  const metadata={rawAsset:'/fixture/preserved.wav',rawSha256:sha(wav()),durationSeconds:4/48000,legacyFingerprint:fp};
  const completed=f.journal.completeLegacyReuse(op.operationId,metadata);
  assert.equal(completed.state,'completed');assert.equal(completed.legacy,true);assert.equal(completed.legacyFingerprint,fp);
  assert.equal(f.journal.status().transmissions,0);assert.equal(f.journal.reusable('r').length,1);assert.equal(f.journal.verifyIntegrity(),true);
  assert.equal(f.journal.getMigration(manifest.manifestDigest).schemaVersion,1);
  const fresh=f.journal.prepare({...intent,intentId:'fresh'},resolved);
  assert.throws(()=>f.journal.completeLegacyReuse(fresh.operationId,metadata),/incompatible/);
});
test('deleted imported quota or pending fences fail journal integrity on reopen',t=>{
  const f=fixture(t,{pending:true});importLegacy(f.journal,f);
  const db=new DatabaseSync(f.journal.path);db.exec('DELETE FROM legacy_fences');db.close();
  assert.throws(()=>f.journal.verifyIntegrity(),/fence missing/);
});
test('import retains all-model quota data and applies pacing only to Whalesong model',t=>{
  const f=fixture(t);f.quota.prepare('UPDATE tts_attempts SET model=?').run('other-model');importLegacy(f.journal,f);
  const op=f.journal.prepare(intent,recipe);assert.equal(f.journal.admit(op.operationId,'owner').admitted,true);
});
