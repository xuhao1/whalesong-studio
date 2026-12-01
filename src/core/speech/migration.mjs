// SPDX-License-Identifier: LGPL-3.0-or-later
// Offline development migration only. Caller must provide quiesced, authorized
// WAL-consistent snapshots. This module never activates native dispatch or writes sources.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, lstatSync, realpathSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { legacyBridgeFingerprint } from './recipe.mjs';
import { validateWav } from './cloud.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function canonical(value) { return value && typeof value === 'object' ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])) : value; }
const digest = value => hash(JSON.stringify(canonical(value)));
function fileEvidence(path) {
  const absolute=resolve(path);
  if (!existsSync(absolute) || !lstatSync(absolute).isFile() || lstatSync(absolute).isSymbolicLink() || realpathSync(absolute)!==absolute) throw new Error('speech migration: missing or unsafe snapshot file');
  if (existsSync(absolute+'-wal') && (!lstatSync(absolute+'-wal').isFile() || lstatSync(absolute+'-wal').isSymbolicLink())) throw new Error('speech migration: unsafe WAL snapshot');
  return {path:absolute,sha256:hash(readFileSync(absolute)),walSha256:existsSync(absolute+'-wal')?hash(readFileSync(absolute+'-wal')):null};
}
function checkSchema(db, expected) {
  const checks=db.prepare('PRAGMA quick_check').all();
  if(checks.length!==1 || Object.values(checks[0])[0]!=='ok')throw new Error('speech migration: corrupt SQLite snapshot');
  for(const [table,columns] of Object.entries(expected)) {
    const actual=db.prepare(`PRAGMA table_info(${table})`).all();
    if (actual.map(row=>row.name).join('|') !== columns.join('|') || actual[0]?.pk!==1) throw new Error('speech migration: incompatible legacy schema');
    const kind=db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table);
    if(kind?.type!=='table')throw new Error('speech migration: incompatible legacy schema');
  }
}
function wavDuration(bytes) {
  // validateWav enforces PCM16, mono, 24k; support legal extra RIFF chunks.
  for(let offset=12;offset+8<=bytes.length;) {
    const length=bytes.readUInt32LE(offset+4);
    if(bytes.toString('ascii',offset,offset+4)==='data')return length/48000;
    offset+=8+length+(length%2);
  }
  throw new Error('speech migration: WAV has no data');
}
function assertUnique(rows,key) { const keys=rows.map(row=>row[key]);if(keys.length!==new Set(keys).size)throw new Error('speech migration: duplicate legacy records'); }
export function validateLegacyManifest(manifest) {
  if(manifest?.schemaVersion!==1 || !manifest.sources?.bridge || !manifest.sources?.quota || !Array.isArray(manifest.requests) || !Array.isArray(manifest.attempts) || !Array.isArray(manifest.settled) || !Array.isArray(manifest.bootstrap))throw new Error('speech migration: invalid manifest');
  const data={...manifest};delete data.manifestDigest;
  if(manifest.manifestDigest!==digest(data))throw new Error('speech migration: manifest digest mismatch');
  assertUnique(manifest.requests,'fingerprint');assertUnique(manifest.attempts,'operation');assertUnique(manifest.settled,'operation');
  for(const request of manifest.requests) {
    if(!/^[a-f0-9]{64}$/.test(request.fingerprint) || !['done','pending'].includes(request.status))throw new Error('speech migration: invalid request record');
    if(request.status==='done') {
      if(typeof request.audioBase64!=='string')throw new Error('speech migration: missing completed audio');
      const bytes=Buffer.from(request.audioBase64,'base64');
      if(bytes.toString('base64')!==request.audioBase64)throw new Error('speech migration: invalid audio encoding');
      validateWav(bytes);
      if(hash(bytes)!==request.audioSha256 || wavDuration(bytes)!==request.durationSeconds)throw new Error('speech migration: audio integrity mismatch');
    } else if(request.audioBase64!=null || request.audioSha256!=null || request.durationSeconds!=null)throw new Error('speech migration: pending audio cannot be inferred completed');
  }
  for(const row of manifest.attempts)if(typeof row.operation!=='string' || !row.operation || typeof row.model!=='string' || !row.model || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isFinite(row.created) || row.created<0 || !Number.isSafeInteger(Math.round(row.created*1000)))throw new Error('speech migration: invalid quota attempt');
  for(const row of manifest.settled)if(typeof row.operation!=='string' || !row.operation)throw new Error('speech migration: invalid quota settlement');
  for(const row of manifest.bootstrap)if(typeof row.model!=='string' || !row.model || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isSafeInteger(row.used) || row.used<0)throw new Error('speech migration: invalid quota bootstrap');
  return manifest;
}
export function dryRunLegacy({bridgePath,quotaPath}={}) {
  if(typeof bridgePath!=='string' || typeof quotaPath!=='string')throw new Error('speech migration: both existing snapshot paths required');
  const bridge=fileEvidence(bridgePath),quota=fileEvidence(quotaPath);
  if(bridge.path===quota.path)throw new Error('speech migration: separate bridge and quota snapshots required');
  // SQLite may create/update SHM while reading WAL. Open private byte copies so
  // even those bookkeeping writes cannot modify the supplied source snapshots.
  const scratch=mkdtempSync(join(tmpdir(),'whalesong-legacy-read-'));
  let cache,ledger;
  try {
    for(const [name,evidence] of [['bridge.db',bridge],['quota.db',quota]]) {
      const bytes=readFileSync(evidence.path);
      if(hash(bytes)!==evidence.sha256)throw new Error('speech migration: snapshot changed while copying');
      writeFileSync(join(scratch,name),bytes,{mode:0o600});
      if(evidence.walSha256!==null) {
        const wal=readFileSync(evidence.path+'-wal');
        if(hash(wal)!==evidence.walSha256)throw new Error('speech migration: WAL changed while copying');
        writeFileSync(join(scratch,name+'-wal'),wal,{mode:0o600});
      }
    }
    cache=new DatabaseSync(join(scratch,'bridge.db'),{readOnly:true});ledger=new DatabaseSync(join(scratch,'quota.db'),{readOnly:true});
    cache.exec('PRAGMA query_only=ON; BEGIN;');ledger.exec('PRAGMA query_only=ON; BEGIN;');
    checkSchema(cache,{requests:['fingerprint','status','audio']});
    checkSchema(ledger,{tts_attempts:['operation','model','day','created'],tts_settled:['operation'],tts_bootstrap:['model','day','used']});
    const requests=cache.prepare('SELECT fingerprint,status,audio FROM requests ORDER BY fingerprint').all().map(row=>{
      if(row.status==='pending') {
        if(row.audio!==null)throw new Error('speech migration: ambiguous pending audio');
        return {fingerprint:row.fingerprint,status:'pending'};
      }
      if(row.status!=='done' || !row.audio)throw new Error('speech migration: unsupported legacy status');
      const audio=Buffer.from(row.audio);validateWav(audio);
      return {fingerprint:row.fingerprint,status:'done',audioBase64:audio.toString('base64'),audioSha256:hash(audio),durationSeconds:wavDuration(audio)};
    });
    const attempts=ledger.prepare('SELECT operation,model,day,created FROM tts_attempts ORDER BY operation').all().map(row=>({...row}));
    const settled=ledger.prepare('SELECT operation FROM tts_settled ORDER BY operation').all().map(row=>({...row}));
    const bootstrap=ledger.prepare('SELECT model,day,used FROM tts_bootstrap ORDER BY model').all().map(row=>({...row}));
    cache.exec('COMMIT;');ledger.exec('COMMIT;');
    if(digest(bridge)!==digest(fileEvidence(bridge.path)) || digest(quota)!==digest(fileEvidence(quota.path)))throw new Error('speech migration: snapshot changed while reading');
    const data={schemaVersion:1,sources:{bridge,quota},requests,attempts,settled,bootstrap};
    return validateLegacyManifest({...data,manifestDigest:digest(data)});
  } finally {
    cache?.close();ledger?.close();
    // scratch is the exact private mkdtemp result, never a caller-computed path.
    if (resolve(scratch) !== scratch || dirname(scratch) !== resolve(tmpdir()) || !basename(scratch).startsWith('whalesong-legacy-read-')) throw new Error('speech migration: unsafe temporary-directory cleanup');
    rmSync(scratch,{recursive:true,force:true});
  }
}
export function importLegacy(journal,manifestOrPaths) {
  const manifest=manifestOrPaths?.schemaVersion!==undefined?validateLegacyManifest(manifestOrPaths):dryRunLegacy(manifestOrPaths);
  return journal.importLegacySnapshot(manifest);
}
export function lookupLegacy(source,body) {
  const fingerprint=legacyBridgeFingerprint(body);
  if(typeof source?.lookupLegacy==='function')return source.lookupLegacy(fingerprint);
  const manifest=source?.schemaVersion!==undefined?validateLegacyManifest(source):dryRunLegacy(source);
  const row=manifest.requests.find(request=>request.fingerprint===fingerprint);
  if(!row)return undefined;
  if(row.status!=='done')return {fingerprint,status:row.status,sourceDigest:manifest.manifestDigest};
  return {fingerprint,status:'done',audio:Buffer.from(row.audioBase64,'base64'),rawSha256:row.audioSha256,durationSeconds:row.durationSeconds,sourceDigest:manifest.manifestDigest,legacy:true};
}
