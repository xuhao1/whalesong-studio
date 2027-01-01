// SPDX-License-Identifier: LGPL-3.0-or-later
// Read-only compatibility proof. Never use this projection for paid synthesis.
import { encodeWav, parseWav } from '../media/wav.js';
import { legacyBridgeFingerprint } from '../speech/recipe.mjs';
import { readAuthorizedAudio, sha256 } from './audible.mjs';
import { readWavInfo } from './renderer.mjs';

export const LEGACY_PUBLICATION_VERSION = 'legacy-trim220-pad006-level20-knee075-ceiling089-v1';
const catalogs = new WeakMap(), publicationHashes = new Map();
function membership(journal,sourceDigest,fingerprint,rawSha256) {
  // Imports contain original audioBase64 for every recording. Revalidating that
  // entire immutable snapshot per LINE can parse gigabytes and stall playback.
  // Cache only its small membership index, invalidated by either connection's
  // writes; overridden/test journal readers deliberately remain uncached.
  // Do not statically import the optional SQLite journal into legacy audio.
  const prototype = Object.getPrototypeOf(journal);
  const cacheable=journal.db?.prepare && prototype?.constructor?.name === 'SpeechJournal' && !Object.hasOwn(journal, 'getMigration') && journal.getMigration === prototype.getMigration;
  let index;
  if(cacheable){
    const revision=String(journal.db.prepare('PRAGMA data_version').get().data_version)+':'+String(journal.db.prepare('SELECT total_changes() AS count').get().count);
    let cache=catalogs.get(journal);
    if(!cache||cache.revision!==revision){cache={revision,imports:new Map()};catalogs.set(journal,cache);}
    if(!cache.imports.has(sourceDigest)){
      const migration=journal.getMigration(sourceDigest);
      cache.imports.set(sourceDigest,migration?new Map((migration.requests??[]).map(row=>[row.fingerprint,{status:row.status,sha256:row.audioSha256}])):undefined);
    }
    index=cache.imports.get(sourceDigest);
  }else{
    const migration=journal.getMigration?.(sourceDigest);
    index=migration?new Map((migration.requests??[]).map(row=>[row.fingerprint,{status:row.status,sha256:row.audioSha256}])):undefined;
  }
  const row=index?.get(fingerprint);return row?.status==='done'&&row.sha256===rawSha256;
}
function publicationHash(raw,rawSha256){
 let result=publicationHashes.get(rawSha256);
 if(!result){result=sha256(historicalLegacyPublication(raw));publicationHashes.set(rawSha256,result);if(publicationHashes.size>512)publicationHashes.delete(publicationHashes.keys().next().value);}
 return result;
}
function pcm24(bytes) {
  const info = readWavInfo(bytes);
  if (info.sampleRate !== 24000 || info.channels !== 1 || info.pcmBits !== 16) throw new Error('pitch: imported legacy audio requires mono PCM16 WAV at 24 kHz');
  return info;
}
// Pinned original speakChecked publication pipeline: trim, measure, level, encode.
// Crucially this is applied ONLY to verified imported bytes, never selected bytes.
export function historicalLegacyPublication(bytes) {
  pcm24(bytes);
  const {pcm: source, sampleRate} = parseWav(bytes);
  let start = 0, end = source.length;
  while (start < end && Math.abs(source[start]) < 220) start++;
  while (end > start && Math.abs(source[end - 1]) < 220) end--;
  const pad = Math.floor(.06 * sampleRate);
  const pcm = source.slice(Math.max(0, start - pad), Math.min(source.length, end + pad));
  const frame = Math.floor(sampleRate * .04), hop = Math.floor(sampleRate * .01);
  let speechFrames = 0, energy = 0;
  for (let at = 0; at + frame <= pcm.length; at += hop) {
    let sum = 0;
    for (let i = 0; i < frame; i++) { const value = pcm[at + i] / 32768; sum += value * value; }
    if (Math.sqrt(sum / frame) < .01) continue;
    speechFrames++; energy += sum / frame;
  }
  const level = speechFrames > 0 ? 20 * Math.log10(Math.sqrt(energy / speechFrames) + 1e-9) : -120;
  if (level < -50 || speechFrames * .01 < .05) return Buffer.from(encodeWav({pcm, sampleRate}));
  const gain = Math.min(10, 10 ** ((-20 - level) / 20));
  if (Math.abs(gain - 1) < .06) return Buffer.from(encodeWav({pcm, sampleRate}));
  const output = new Int16Array(pcm.length);
  for (let i = 0; i < output.length; i++) {
    const value = pcm[i] / 32768 * gain, size = Math.abs(value);
    const shaped = size <= .75 ? size : .75 + (.89 - .75) * Math.tanh((size - .75) / (.89 - .75));
    output[i] = Math.round(Math.sign(value) * shaped * 32767);
  }
  return Buffer.from(encodeWav({pcm: output, sampleRate}));
}

export async function importedLegacyPublicationProof(project, journal, line, body) {
  if (!journal?.lookupLegacy || !line.audio || !line.renderKey || ['speechRecipeKey', 'selectedTakeId'].some(key => Object.hasOwn(line, key))) return undefined;
  const fingerprint = legacyBridgeFingerprint(body);
  const imported = journal.lookupLegacy(fingerprint);
  if (imported?.status !== 'done' || imported.fingerprint !== fingerprint || !imported.legacy || !imported.sourceDigest || !imported.audio || !imported.rawSha256) return undefined;
  if (!membership(journal,imported.sourceDigest,fingerprint,imported.rawSha256)) return undefined;
  const raw = Buffer.from(imported.audio);
  if (sha256(raw) !== imported.rawSha256) throw new Error('pitch: imported legacy raw identity changed');
  pcm24(raw);
  const selected = await readAuthorizedAudio(project, line.audio, {baseline: true});
  pcm24(selected);
  const selectedSha256 = sha256(selected);
  let publication = 'raw-v1';
  if (selectedSha256 !== imported.rawSha256) {
    if (selectedSha256 !== publicationHash(raw,imported.rawSha256)) return undefined;
    publication = LEGACY_PUBLICATION_VERSION;
  }
  return {fingerprint, sourceDigest: imported.sourceDigest, rawSha256: imported.rawSha256, asset: line.audio, selectedSha256, publication};
}
