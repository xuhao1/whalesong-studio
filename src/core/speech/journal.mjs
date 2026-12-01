// SPDX-License-Identifier: LGPL-3.0-or-later
// Runtime: Node.js 24 LTS, tested with v24.22.3 / built-in node:sqlite.
// One app-private database must be shared by every dispatcher. No network I/O here.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, chmodSync, realpathSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
const unix = process.platform !== 'win32';
import { validateWav } from './cloud.mjs';
import { legacyBridgeFingerprint } from './recipe.mjs';

const SCHEMA = 1;
const STATES = ['prepared', 'admitted', 'send_started', 'response_validated', 'completed', 'failed_before_send', 'cancelled_before_send', 'outcome_uncertain'];
function canonical(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
const encode = value => JSON.stringify(canonical(value));
const digest = value => createHash('sha256').update(encode(value)).digest('hex');
function required(value, name) { if (typeof value !== 'string' || !value.length || value.length > 4096) throw new Error(`speech journal: invalid ${name}`); return value; }
function reason(error) { return typeof error?.code === 'string' && /^[A-Z0-9_/-]{1,80}$/i.test(error.code) ? error.code : 'LOCAL_FAILURE'; }

export class SpeechJournal {
  constructor({ path, initialize = false, now = Date.now, leaseMs = 120000, rpm = 8, windowMs = 60000 } = {}) {
    required(path, 'database path');
    if (path === ':memory:') throw new Error('speech journal: durable database required');
    this.path = resolve(path);
    this.now = now;
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || !Number.isInteger(rpm) || rpm < 1 || rpm > 8 || windowMs !== 60000) throw new Error('speech journal: policy must remain at most 8 RPM / concurrency 1');
    this.leaseMs = leaseMs;
    this.rpm = rpm;
    const existed = existsSync(this.path);
    if (!existed && !initialize) throw new Error('speech journal: database missing; explicit initialization required');
    const parent=dirname(this.path), parentInfo=lstatSync(parent);
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || realpathSync(parent)!==parent || unix && (parentInfo.mode & 0o777)!==0o700 || process.getuid && parentInfo.uid!==process.getuid()) throw new Error('speech journal: owned private mode-0700 directory required');
    if (existed) {
      const info=lstatSync(this.path);
      if (!info.isFile() || info.isSymbolicLink() || realpathSync(this.path)!==this.path || info.nlink!==1 || unix && (info.mode & 0o777)!==0o600 || process.getuid && info.uid!==process.getuid()) throw new Error('speech journal: owned private regular mode-0600 database required');
    }
    this.db = new DatabaseSync(this.path);
    try {
      if (!existed) chmodSync(this.path,0o600);
      this.fileIdentity=lstatSync(this.path);
      if (existed) this.verifyIntegrity();
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
      if (!existed) {
        chmodSync(this.path, 0o600);
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE journal_meta (id INTEGER PRIMARY KEY CHECK(id=1), schema_version INTEGER NOT NULL, clock INTEGER NOT NULL);
          INSERT INTO journal_meta VALUES(1,${SCHEMA},0);
          CREATE TABLE operations (
            operation_id TEXT PRIMARY KEY, take_id TEXT NOT NULL, intent_id TEXT UNIQUE NOT NULL,
            source_operation_id TEXT REFERENCES operations(operation_id), legacy_fingerprint TEXT,
            recipe_key TEXT NOT NULL, payload_hash TEXT NOT NULL, intent_json TEXT NOT NULL, recipe_json TEXT NOT NULL,
            state TEXT NOT NULL CHECK(state IN (${STATES.map(x => `'${x}'`).join(',')})),
            project_id TEXT, chapter_id TEXT, line_id TEXT,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            lease_owner TEXT, lease_until INTEGER, send_started_at INTEGER, artifact_json TEXT, reason_code TEXT
          );
          CREATE TABLE transmissions (operation_id TEXT PRIMARY KEY REFERENCES operations(operation_id), started_at INTEGER NOT NULL);
          CREATE TABLE legacy_fences (fence_id TEXT PRIMARY KEY, provenance_json TEXT NOT NULL, resolved_json TEXT);
          CREATE TABLE legacy_imports (manifest_digest TEXT PRIMARY KEY, manifest_json TEXT NOT NULL);
          CREATE TABLE legacy_requests (fingerprint TEXT PRIMARY KEY, status TEXT NOT NULL, audio BLOB, audio_sha256 TEXT, duration_seconds REAL, source_digest TEXT NOT NULL REFERENCES legacy_imports(manifest_digest));
          CREATE TABLE legacy_attempts (operation TEXT PRIMARY KEY, model TEXT NOT NULL, day TEXT NOT NULL, created_ms INTEGER NOT NULL, source_digest TEXT NOT NULL REFERENCES legacy_imports(manifest_digest));
          CREATE TABLE legacy_settled (operation TEXT PRIMARY KEY, source_digest TEXT NOT NULL REFERENCES legacy_imports(manifest_digest));
          CREATE TABLE legacy_bootstrap (model TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL, source_digest TEXT NOT NULL REFERENCES legacy_imports(manifest_digest), PRIMARY KEY(model,day));
          CREATE INDEX operation_recipe ON operations(recipe_key,state);
          COMMIT;`);
      }
      this.verifyIntegrity();
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  _verifyFileIdentity() {
    const info=lstatSync(this.path), parent=lstatSync(dirname(this.path));
    if (!info.isFile() || info.isSymbolicLink() || info.nlink!==1 || unix && (info.mode & 0o777)!==0o600 || info.ino!==this.fileIdentity.ino || info.dev!==this.fileIdentity.dev || realpathSync(this.path)!==this.path || !parent.isDirectory() || unix && (parent.mode & 0o777)!==0o700) throw new Error('speech journal: database file missing, replaced or unsafe');
  }
  verifyIntegrity() {
    this._verifyFileIdentity();
    const check = this.db.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || Object.values(check[0])[0] !== 'ok') throw new Error('speech journal: database integrity check failed');
    const meta = this.db.prepare('SELECT * FROM journal_meta').all();
    if (meta.length !== 1 || meta[0].id !== 1 || meta[0].schema_version !== SCHEMA) throw new Error('speech journal: unknown or damaged schema');
    for (const table of ['operations', 'transmissions', 'legacy_fences','legacy_imports','legacy_requests','legacy_attempts','legacy_settled','legacy_bootstrap']) this.db.prepare(`SELECT * FROM ${table} LIMIT 0`).all();
    this.db.prepare('SELECT operation_id,take_id,intent_id,source_operation_id,legacy_fingerprint,recipe_key,payload_hash,intent_json,recipe_json,state,project_id,chapter_id,line_id,created_at,updated_at,lease_owner,lease_until,send_started_at,artifact_json,reason_code FROM operations LIMIT 0').all();
    this.db.prepare('SELECT operation_id,started_at FROM transmissions LIMIT 0').all();
    for (const row of this.db.prepare('SELECT manifest_digest,manifest_json FROM legacy_imports').all()) {
      const manifest=JSON.parse(row.manifest_json);
      if (digest(manifest) !== row.manifest_digest) throw new Error('speech journal: legacy import integrity failed');
      for (const request of manifest.requests) {
        const record=this.db.prepare('SELECT * FROM legacy_requests WHERE fingerprint=?').get(request.fingerprint);
        if (!record || record.status!==request.status || record.audio_sha256!==(request.audioSha256 ?? null) || record.duration_seconds!==(request.durationSeconds ?? null)) throw new Error('speech journal: imported request missing or changed');
        if (request.status==='pending' && !this.db.prepare('SELECT 1 FROM legacy_fences WHERE fence_id=?').get(`request:${request.fingerprint}`)) throw new Error('speech journal: imported pending fence missing');
      }
      for (const attempt of manifest.attempts) {
        const record=this.db.prepare('SELECT * FROM legacy_attempts WHERE operation=?').get(attempt.operation);
        if (!record || record.model!==attempt.model || record.day!==attempt.day || record.created_ms!==Math.round(attempt.created*1000)) throw new Error('speech journal: imported quota history missing or changed');
        if (attempt.operation.startsWith('whalesong:') && !manifest.settled.some(item=>item.operation===attempt.operation) && !this.db.prepare('SELECT 1 FROM legacy_fences WHERE fence_id=?').get(`attempt:${attempt.operation}`)) throw new Error('speech journal: imported uncertainty fence missing');
      }
      for (const settled of manifest.settled) if (!this.db.prepare('SELECT 1 FROM legacy_settled WHERE operation=?').get(settled.operation)) throw new Error('speech journal: imported settlement missing');
      for (const bootstrap of manifest.bootstrap) {
        const record=this.db.prepare('SELECT used FROM legacy_bootstrap WHERE model=? AND day=?').get(bootstrap.model,bootstrap.day);
        if (record?.used!==bootstrap.used) throw new Error('speech journal: imported bootstrap changed');
      }
    }
    for (const row of this.db.prepare('SELECT * FROM legacy_requests').all()) if (!['done','pending'].includes(row.status) || row.status === 'done' && (!row.audio || createHash('sha256').update(row.audio).digest('hex') !== row.audio_sha256)) throw new Error('speech journal: legacy audio integrity failed');
    if (this.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('speech journal: invalid foreign keys');
    for (const row of this.db.prepare('SELECT * FROM operations').all()) {
      const op = this._decode(row);
      if (!STATES.includes(op.state) || digest({ intent: op.intent, recipe: op.recipe }) !== row.payload_hash || op.recipeKey !== (op.recipe.recipeKey ?? op.recipe.key)) throw new Error('speech journal: operation integrity check failed');
      if (['admitted','send_started'].includes(op.state) && (typeof op.leaseOwner!=='string' || !op.leaseOwner || !Number.isSafeInteger(op.leaseUntil))) throw new Error('speech journal: damaged dispatcher lease');
      const transmission=this.db.prepare('SELECT started_at FROM transmissions WHERE operation_id=?').get(op.operationId);
      if (transmission && (!['send_started','outcome_uncertain','response_validated','completed'].includes(op.state) || transmission.started_at!==op.sendStartedAt)) throw new Error('speech journal: invalid transmission state');
      if (['response_validated', 'completed'].includes(op.state)) this._validateArtifact(op.artifact);
      if (['send_started', 'outcome_uncertain', 'response_validated', 'completed'].includes(op.state) && !op.sourceOperationId && !op.legacyFingerprint && !this.db.prepare('SELECT 1 FROM transmissions WHERE operation_id=?').get(op.operationId)) throw new Error('speech journal: missing transmission record');
      if (op.legacyFingerprint) {
        const source=this.lookupLegacy(op.legacyFingerprint);
        const expected=legacyBridgeFingerprint({text:op.recipe.synthesisText,direction:op.recipe.effectiveStyle,voice:op.recipe.voice,model:op.recipe.model});
        if (op.state!=='completed' || source?.status!=='done' || expected!==op.legacyFingerprint || source.rawSha256!==op.artifact.rawSha256 || source.durationSeconds!==op.artifact.durationSeconds) throw new Error('speech journal: invalid legacy take provenance');
      }
      if (op.sourceOperationId) {
        const source = this._get(op.sourceOperationId);
        if (op.state !== 'completed' || source.sourceOperationId || source.state !== 'completed' || source.takeId !== op.takeId || source.recipeKey !== op.recipeKey || encode(source.artifact) !== encode(op.artifact)) throw new Error('speech journal: invalid reused take provenance');
      }
    }
    return true;
  }
  _tx(fn) {
    this._verifyFileIdentity();
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  _clock() {
    const value = this.now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('speech journal: invalid clock');
    const stamp = Math.max(value, this.db.prepare('SELECT clock FROM journal_meta WHERE id=1').get().clock);
    this.db.prepare('UPDATE journal_meta SET clock=? WHERE id=1').run(stamp);
    return stamp;
  }
  _decode(row) {
    if (!row) return undefined;
    return { operationId: row.operation_id, takeId: row.take_id, intentId: row.intent_id, recipeKey: row.recipe_key, sourceOperationId: row.source_operation_id ?? undefined, legacyFingerprint: row.legacy_fingerprint ?? undefined, legacy: !!row.legacy_fingerprint,
      intent: JSON.parse(row.intent_json), recipe: JSON.parse(row.recipe_json), state: row.state,
      projectId: row.project_id, chapterId: row.chapter_id, lineId: row.line_id,
      createdAt: row.created_at, updatedAt: row.updated_at, leaseOwner: row.lease_owner, leaseUntil: row.lease_until,
      sendStartedAt: row.send_started_at, artifact: row.artifact_json ? JSON.parse(row.artifact_json) : undefined,
      reasonCode: row.reason_code };
  }
  getOperation(id) { return this._decode(this.db.prepare('SELECT * FROM operations WHERE operation_id=?').get(required(id, 'operation id'))); }
  getByIntent(intentId) { return this._decode(this.db.prepare('SELECT * FROM operations WHERE intent_id=?').get(typeof intentId === 'object' ? intentId.intentId ?? intentId.id : required(intentId, 'intent id'))); }
  _get(id) { const op = this.getOperation(id); if (!op) throw new Error('speech journal: unknown operation'); return op; }
  prepare(intent, recipe) {
    const intentId = required(intent?.intentId ?? intent?.id, 'intent id');
    const recipeKey = required(recipe?.recipeKey ?? recipe?.key, 'recipe key');
    if (intent.expectedRecipeKey !== undefined && intent.expectedRecipeKey !== recipeKey) throw new Error('speech journal: recipe conflict');
    if (intent.projectId !== undefined && recipe.projectId !== undefined && intent.projectId !== recipe.projectId) throw new Error('speech journal: project conflict');
    const payloadHash = digest({ intent, recipe });
    return this._tx(() => {
      const old = this.db.prepare('SELECT * FROM operations WHERE intent_id=?').get(intentId);
      if (old) { if (old.payload_hash !== payloadHash) throw new Error('speech journal: intent payload conflict'); return this._decode(old); }
      const stamp = this._clock(), id = randomUUID();
      this.db.prepare(`INSERT INTO operations(operation_id,take_id,intent_id,recipe_key,payload_hash,intent_json,recipe_json,state,project_id,chapter_id,line_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'prepared',?,?,?,?,?)`).run(id, randomUUID(), intentId, recipeKey, payloadHash, encode(intent), encode(recipe), intent.projectId ?? intent.project ?? null, intent.chapterId ?? intent.chapter ?? null, intent.lineId ?? intent.line ?? null, stamp, stamp);
      return this._get(id);
    });
  }
  reusable(recipeKey) { return this.db.prepare("SELECT * FROM operations WHERE recipe_key=? AND state='completed' ORDER BY created_at DESC,operation_id").all(required(recipeKey, 'recipe key')).map(row => this._decode(row)); }
  listTakes(filters = {}) {
    const clauses = ["state='completed'"], values = [];
    for (const [column, key, alias] of [['project_id','projectId','project'],['chapter_id','chapterId','chapter'],['line_id','lineId','line']]) {
      const value = filters[key] ?? filters[alias]; if (value !== undefined) { clauses.push(`${column}=?`); values.push(required(value,key)); }
    }
    return this.db.prepare(`SELECT * FROM operations WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC,operation_id`).all(...values).map(row => this._decode(row));
  }
  reuse(id, sourceOperationId) {
    return this._tx(() => {
      const op = this._get(id), candidate = this._get(sourceOperationId);
      const source = candidate.sourceOperationId ? this._get(candidate.sourceOperationId) : candidate;
      if (op.state === 'completed' && op.sourceOperationId === source.operationId) return op;
      if (op.state !== 'prepared' || op.intent.mode !== 'reuse-or-generate' || candidate.state !== 'completed' || source.state !== 'completed' || source.recipeKey !== op.recipeKey || source.recipe.projectId !== op.recipe.projectId) throw new Error('speech journal: incompatible reusable take');
      this._validateArtifact(source.artifact);
      this.db.prepare("UPDATE operations SET state='completed',take_id=?,source_operation_id=?,legacy_fingerprint=?,artifact_json=?,updated_at=? WHERE operation_id=?").run(source.takeId,source.operationId,source.legacyFingerprint ?? null,encode(source.artifact),this._clock(),id);
      return this._get(id);
    });
  }
  completeLegacyReuse(id, metadata) {
    this._validateArtifact(metadata);
    return this._tx(() => {
      const op=this._get(id), fingerprint=legacyBridgeFingerprint({text:op.recipe.synthesisText,direction:op.recipe.effectiveStyle,voice:op.recipe.voice,model:op.recipe.model});
      const legacy=this.lookupLegacy(fingerprint);
      if (op.state==='completed' && op.legacyFingerprint===fingerprint && encode(op.artifact)===encode(metadata)) return op;
      if (op.state!=='prepared' || op.intent.mode!=='reuse-or-generate' || metadata.legacyFingerprint!==fingerprint || legacy?.status!=='done' || legacy.rawSha256!==metadata.rawSha256 || legacy.durationSeconds!==metadata.durationSeconds) throw new Error('speech journal: incompatible legacy reuse');
      this.db.prepare("UPDATE operations SET state='completed',legacy_fingerprint=?,artifact_json=?,updated_at=? WHERE operation_id=?").run(fingerprint,encode(metadata),this._clock(),id);
      return this._get(id);
    });
  }
  _expire(stamp) {
    this.db.prepare("UPDATE operations SET state='outcome_uncertain',reason_code='LEASE_EXPIRED_AFTER_SEND',updated_at=? WHERE state='send_started' AND lease_until<=?").run(stamp, stamp);
    this.db.prepare("UPDATE operations SET state='prepared',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE state='admitted' AND lease_until<=?").run(stamp, stamp);
  }
  _fenced() { return !!this.db.prepare("SELECT 1 FROM operations WHERE state='outcome_uncertain' LIMIT 1").get() || !!this.db.prepare('SELECT 1 FROM legacy_fences WHERE resolved_json IS NULL LIMIT 1').get(); }
  admit(id, owner) {
    required(owner, 'lease owner');
    return this._tx(() => {
      const stamp = this._clock(); this._expire(stamp);
      const op = this._get(id);
      if (this._fenced()) return { admitted: false, waitMs: null, reason: 'OUTCOME_UNCERTAIN', operation: op };
      if (op.state === 'admitted' && op.leaseOwner === owner) return { admitted: true, waitMs: 0, operation: op };
      if (op.state !== 'prepared') return { admitted: false, waitMs: null, reason: 'STATE_NOT_DISPATCHABLE', operation: op };
      const active = this.db.prepare("SELECT lease_until FROM operations WHERE state IN ('admitted','send_started') AND lease_until>? LIMIT 1").get(stamp);
      if (active) return { admitted: false, waitMs: active.lease_until - stamp, reason: 'CONCURRENCY', operation: op };
      const recent = this.db.prepare("SELECT started_at FROM transmissions WHERE started_at>? UNION ALL SELECT created_ms AS started_at FROM legacy_attempts WHERE model='gemini-3.8-flash-tts' AND created_ms>? ORDER BY started_at").all(stamp - 60000,stamp - 60000);
      const gapWait = recent.length ? recent.at(-1).started_at + Math.ceil(60000 / this.rpm) - stamp : 0;
      const windowWait = recent.length >= this.rpm ? recent[recent.length - this.rpm].started_at + 60000 - stamp : 0;
      const waitMs = Math.max(0, gapWait, windowWait);
      if (waitMs > 0) return { admitted: false, waitMs, reason: 'RATE_LIMIT', operation: op };
      this.db.prepare("UPDATE operations SET state='admitted',lease_owner=?,lease_until=?,updated_at=? WHERE operation_id=?").run(owner, stamp + this.leaseMs, stamp, id);
      return { admitted: true, waitMs: 0, operation: this._get(id) };
    });
  }
  renewLease(id, owner) {
    return this._tx(() => {
      const stamp = this._clock(), op = this._get(id);
      if (!['admitted','send_started'].includes(op.state) || op.leaseOwner !== owner || op.leaseUntil <= stamp) throw new Error('speech journal: lease is not owned/live');
      this.db.prepare('UPDATE operations SET lease_until=?,updated_at=? WHERE operation_id=?').run(stamp + this.leaseMs, stamp, id);
      return this._get(id);
    });
  }
  startSend(id, owner) {
    return this._tx(() => {
      const stamp = this._clock();
      const op = this._get(id);
      if (op.state !== 'admitted' || op.leaseOwner !== owner || op.leaseUntil <= stamp || this._fenced()) throw new Error('speech journal: dispatch forbidden');
      // COMMIT occurs before the caller may transmit; this operation can never start twice.
      this.db.prepare('INSERT INTO transmissions(operation_id,started_at) VALUES(?,?)').run(id,stamp);
      this.db.prepare("UPDATE operations SET state='send_started',send_started_at=?,updated_at=? WHERE operation_id=?").run(stamp,stamp,id);
      return this._get(id);
    });
  }
  _validateArtifact(metadata) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('speech journal: invalid artifact metadata');
    const { rawAsset, rawSha256, durationSeconds } = metadata;
    if (typeof rawAsset !== 'string' || !(rawAsset.startsWith('assets/') || isAbsolute(rawAsset)) || !isAbsolute(rawAsset) && rawAsset.includes('\\') || rawAsset.includes('\0') || rawAsset.split('/').some((x,i) => x === '..' || x === '.' || !x && i > 0) || !/^[a-f0-9]{64}$/.test(rawSha256 ?? '') || !Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('speech journal: invalid validated artifact');
  }
  validated(id, metadata) {
    this._validateArtifact(metadata);
    return this._tx(() => {
      const op = this._get(id);
      if (['response_validated','completed'].includes(op.state)) {
        if (encode(op.artifact) !== encode(metadata)) throw new Error('speech journal: immutable artifact conflict');
        return op;
      }
      if (op.state !== 'send_started') throw new Error('speech journal: response not eligible for validation');
      const stamp = this._clock();
      this.db.prepare("UPDATE operations SET state='response_validated',artifact_json=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE operation_id=?").run(encode(metadata),stamp,id);
      return this._get(id);
    });
  }
  complete(id) {
    return this._tx(() => {
      const op = this._get(id);
      if (op.state === 'completed') return op;
      if (op.state !== 'response_validated') throw new Error('speech journal: no validated artifact to complete');
      this._validateArtifact(op.artifact);
      this.db.prepare("UPDATE operations SET state='completed',updated_at=? WHERE operation_id=?").run(this._clock(),id);
      return this._get(id);
    });
  }
  _stop(id, state, error) {
    return this._tx(() => {
      const op = this._get(id);
      if (['response_validated','completed'].includes(op.state)) return op;
      if (['failed_before_send','cancelled_before_send','outcome_uncertain'].includes(op.state)) return op;
      const final = op.state === 'send_started' ? 'outcome_uncertain' : state;
      this.db.prepare('UPDATE operations SET state=?,reason_code=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE operation_id=?').run(final,reason(error),this._clock(),id);
      return this._get(id);
    });
  }
  failBeforeSend(id, error) { return this._stop(id,'failed_before_send',error); }
  cancel(id) { return this._stop(id,'cancelled_before_send',{code:'CANCELLED'}); }
  uncertain(id, error) {
    const op = this._get(id);
    if (!['send_started','outcome_uncertain'].includes(op.state)) throw new Error('speech journal: uncertainty requires a transmission');
    return this._stop(id,'outcome_uncertain',error);
  }
  recover(id, verifyArtifact) {
    this._tx(() => this._expire(this._clock()));
    const op = this._get(id);
    if (op.state !== 'response_validated') return op;
    if (typeof verifyArtifact !== 'function' || verifyArtifact(op.artifact,op) !== true) throw new Error('speech journal: recovery requires verified immutable artifact bytes');
    return this.complete(id);
  }
  importLegacySnapshot(manifest) {
    if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.requests) || !Array.isArray(manifest.attempts) || !Array.isArray(manifest.settled) || !Array.isArray(manifest.bootstrap)) throw new Error('speech journal: incompatible legacy manifest');
    const data = { ...manifest }; delete data.manifestDigest;
    const manifestDigest = digest(data);
    if (manifest.manifestDigest !== manifestDigest) throw new Error('speech journal: legacy manifest digest mismatch');
    return this._tx(() => {
      const old = this.db.prepare('SELECT 1 FROM legacy_imports WHERE manifest_digest=?').get(manifestDigest);
      if (old) return { manifestDigest, imported:false };
      this.db.prepare('INSERT INTO legacy_imports VALUES(?,?)').run(manifestDigest,encode(data));
      for (const request of manifest.requests) {
        if (!/^[a-f0-9]{64}$/.test(request.fingerprint) || !['done','pending'].includes(request.status)) throw new Error('speech journal: invalid legacy request');
        const bytes = request.status === 'done' ? Buffer.from(request.audioBase64,'base64') : null;
        if (bytes) { validateWav(bytes); if (createHash('sha256').update(bytes).digest('hex') !== request.audioSha256) throw new Error('speech journal: legacy audio hash mismatch'); }
        if (request.status === 'pending' && (request.audioBase64 != null || request.audioSha256 != null)) throw new Error('speech journal: ambiguous legacy pending audio');
        const prior = this.db.prepare('SELECT * FROM legacy_requests WHERE fingerprint=?').get(request.fingerprint);
        if (prior) {
          if (prior.status !== request.status || prior.audio_sha256 !== (request.audioSha256 ?? null)) throw new Error('speech journal: conflicting legacy request');
        } else this.db.prepare('INSERT INTO legacy_requests VALUES(?,?,?,?,?,?)').run(request.fingerprint,request.status,bytes,request.audioSha256 ?? null,request.durationSeconds ?? null,manifestDigest);
        if (request.status === 'pending') this.db.prepare('INSERT OR IGNORE INTO legacy_fences(fence_id,provenance_json) VALUES(?,?)').run(`request:${request.fingerprint}`,encode({manifestDigest,fingerprint:request.fingerprint}));
      }
      for (const attempt of manifest.attempts) {
        required(attempt.operation,'legacy operation'); required(attempt.model,'legacy model');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(attempt.day) || !Number.isFinite(attempt.created) || attempt.created < 0 || !Number.isSafeInteger(Math.round(attempt.created*1000))) throw new Error('speech journal: invalid legacy attempt');
        const ms = Math.round(attempt.created*1000), prior=this.db.prepare('SELECT * FROM legacy_attempts WHERE operation=?').get(attempt.operation);
        if (prior) { if (prior.model !== attempt.model || prior.day !== attempt.day || prior.created_ms !== ms) throw new Error('speech journal: conflicting legacy attempt'); }
        else this.db.prepare('INSERT INTO legacy_attempts VALUES(?,?,?,?,?)').run(attempt.operation,attempt.model,attempt.day,ms,manifestDigest);
        if (attempt.operation.startsWith('whalesong:') && !manifest.settled.some(row=>row.operation===attempt.operation)) this.db.prepare('INSERT OR IGNORE INTO legacy_fences(fence_id,provenance_json) VALUES(?,?)').run(`attempt:${attempt.operation}`,encode({manifestDigest,operation:attempt.operation}));
      }
      for (const settled of manifest.settled) this.db.prepare('INSERT OR IGNORE INTO legacy_settled VALUES(?,?)').run(required(settled.operation,'legacy settlement'),manifestDigest);
      for (const bootstrap of manifest.bootstrap) {
        if (typeof bootstrap.model !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(bootstrap.day) || !Number.isSafeInteger(bootstrap.used) || bootstrap.used < 0) throw new Error('speech journal: invalid legacy bootstrap');
        const prior=this.db.prepare('SELECT * FROM legacy_bootstrap WHERE model=? AND day=?').get(bootstrap.model,bootstrap.day);
        if (prior && prior.used !== bootstrap.used) throw new Error('speech journal: conflicting legacy bootstrap');
        if (!prior) this.db.prepare('INSERT INTO legacy_bootstrap VALUES(?,?,?,?)').run(bootstrap.model,bootstrap.day,bootstrap.used,manifestDigest);
      }
      return {manifestDigest,imported:true};
    });
  }
  getMigration(manifestDigest) {
    const row=this.db.prepare('SELECT manifest_json FROM legacy_imports WHERE manifest_digest=?').get(required(manifestDigest,'migration digest'));
    if (!row) return undefined;
    const manifest=JSON.parse(row.manifest_json);
    if (digest(manifest)!==manifestDigest) throw new Error('speech journal: migration receipt integrity failed');
    return {manifestDigest,...manifest};
  }
  lookupLegacy(fingerprint) {
    const row=this.db.prepare('SELECT * FROM legacy_requests WHERE fingerprint=?').get(required(fingerprint,'legacy fingerprint'));
    if (!row) return undefined;
    if (row.status !== 'done') return {fingerprint,status:row.status,sourceDigest:row.source_digest};
    const audio=Buffer.from(row.audio); validateWav(audio);
    if (createHash('sha256').update(audio).digest('hex') !== row.audio_sha256) throw new Error('speech journal: legacy recording changed');
    return {fingerprint,status:'done',audio,rawSha256:row.audio_sha256,durationSeconds:row.duration_seconds,sourceDigest:row.source_digest,legacy:true};
  }
  importLegacyFence(provenance) {
    const id = required(provenance?.fenceId ?? provenance?.id, 'legacy fence id');
    return this._tx(() => {
      const old = this.db.prepare('SELECT * FROM legacy_fences WHERE fence_id=?').get(id);
      if (old && old.provenance_json !== encode(provenance)) throw new Error('speech journal: legacy fence provenance conflict');
      if (!old) this.db.prepare('INSERT INTO legacy_fences(fence_id,provenance_json) VALUES(?,?)').run(id,encode(provenance));
      return { fenceId:id, unresolved: !old?.resolved_json };
    });
  }
  status() {
    return this._tx(() => { this._expire(this._clock()); return { fenced:this._fenced(), states:this.db.prepare('SELECT state,COUNT(*) AS count FROM operations GROUP BY state').all(), transmissions:this.db.prepare('SELECT COUNT(*) AS count FROM transmissions').get().count, logicalIntents:this.db.prepare('SELECT COUNT(*) AS count FROM operations').get().count, reuses:this.db.prepare('SELECT COUNT(*) AS count FROM operations WHERE source_operation_id IS NOT NULL OR legacy_fingerprint IS NOT NULL').get().count, completedRecordings:this.db.prepare("SELECT COUNT(*) AS count FROM operations o JOIN transmissions t ON t.operation_id=o.operation_id WHERE o.state='completed'").get().count, lastCompletedAt:this.db.prepare("SELECT MAX(o.updated_at) AS stamp FROM operations o JOIN transmissions t ON t.operation_id=o.operation_id WHERE o.state='completed'").get().stamp }; });
  }
}
export const openSpeechJournal = options => new SpeechJournal(options);
