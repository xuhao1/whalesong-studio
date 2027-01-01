// SPDX-License-Identifier: LGPL-3.0-or-later
import {commonEnglishWords} from './data/english-common-words.mjs';

// Suppression only: never used to alter spellings, matching, approvals or speech.
// Corpus/license/provenance travel with this separately licensed data file.
const normalize=text=>text.normalize('NFC').toLowerCase().replace(/[’ʼ]/gu,"'");
const familiar=new Set(commonEnglishWords.trim().split('\n').map(normalize));
for(const word of `audiobook audiobooks attribution editorial checklist canon portrayal scoped overrides pure whitespace phonetic pronunciation pronunciations spellings syllable metadata manuscript manuscripts storyboard storyboards tabletop bellflower bellflowers tinsel mixup clack peppermint peppermints nutcracker nutcrackers gingerbread snowflake snowflakes rainforests pretending pretendplay bow bows bowed rooftop rooftops roofed handdrawn colour colours coloured colorful colourful bonk droop drooped jumble jumbles fluttery`.split(/\s+/u))familiar.add(word);
const tokens=text=>[...text.matchAll(/[\p{L}\p{M}]+(?:['’ʼ‐‑-][\p{L}\p{M}]+)*/gu)];
function familiarWord(text){
 const word=normalize(text);if(word.length<3)return true;
 if(new Set(["can't","won't","shan't","ain't","let's","y'all","o'clock"]).has(word))return true;
 const plain=word.normalize('NFD').replace(/\p{M}/gu,'');
 if(familiar.has(word)||familiar.has(plain))return true;
 const bases=[word.replace(/'s$/u,''),word.replace(/n't$/u,''),word.replace(/'(?:re|ve|ll|d|m)$/u,'')];
 if(word.endsWith('ly'))bases.push(word.slice(0,-2),word.slice(0,-1)+'e');
 if(word.endsWith('y'))bases.push(word.slice(0,-1));
 if(word.endsWith('ies'))bases.push(word.slice(0,-3)+'y');
 if(word.endsWith('s'))bases.push(word.slice(0,-1));
 if(word.endsWith('es'))bases.push(word.slice(0,-2));
 if(word.endsWith('ed'))bases.push(word.slice(0,-2),word.slice(0,-1),word.slice(0,-3));
 if(word.endsWith('ing'))bases.push(word.slice(0,-3),word.slice(0,-3)+'e',word.slice(0,-4));
 if(bases.some(base=>base!==word&&base.length>0&&familiar.has(base)))return true;
 for(const prefix of ['un','re','pre','mis','multi'])if(word.startsWith(prefix)&&familiar.has(word.slice(prefix.length)))return true;
 for(const prefix of ['off','work','lamp','drum','pine','under','over','wagon','snow','rain','sun','moon','star','story','book','hand','foot','home','play','table','back','fire','water','night','day'])if(word.startsWith(prefix)&&word.length>=prefix.length+3&&familiar.has(word.slice(prefix.length)))return true;
 return false;
}
function commonToken(text){return text.split(/[‐‑-]/u).every(familiarWord);}
/** True means positive commonness evidence, not merely failure to find a word. */
export function commonTermText(text){
 if(typeof text!=='string'||!text.trim())return false;
 const parts=tokens(text);return parts.length>0&&parts.every(part=>commonToken(part[0]));
}
/** Exact original UTF-16 spans. English conservative discovery only; punctuation
 * and capitalization are not evidence of rarity. No invented respellings. */
export function uncommonPronunciationParts(text){
 if(typeof text!=='string')return [];
 const result=[];
 for(const match of tokens(text)){
  const raw=match[0],start=match.index,end=start+raw.length;
  if(/[\p{N}_/\\-]$/u.test(text.slice(Math.max(0,start-2),start))||/^[\p{N}_/\\‐‑-]/u.test(text.slice(end,end+2))||/^\.[\p{L}\p{N}]/u.test(text.slice(end,end+2))||/[\p{L}\p{N}]\.$/u.test(text.slice(Math.max(0,start-2),start)))continue;
  const spelling=raw.replace(/['’ʼ]s$/u,'');
  // Unassessed scripts and tiny fragments are deliberately not a mass-review signal.
  if(spelling.length<3||spelling.length>160||!/^\p{Script=Latin}[\p{Script=Latin}\p{M}'’ʼ‐‑-]*$/u.test(spelling)||commonToken(spelling))continue;
  result.push({spelling,start,end:start+spelling.length,surface:text.slice(start,start+spelling.length)});
 }
 return result;
}
export const isUncommonPronunciationTerm=text=>uncommonPronunciationParts(text).length>0;
export async function pronunciationDiscoveryLanguage(project){
 if(typeof project.manifest!=='function')return 'en';
 try{return (await project.manifest()).language??'en';}
 catch(error){if(error?.code==='novel/no-project')return 'en';throw error;}
}
