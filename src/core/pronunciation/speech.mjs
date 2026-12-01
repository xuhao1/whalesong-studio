// SPDX-License-Identifier: LGPL-3.0-or-later
import {readPronunciations} from './store.mjs';
import {resolvePronunciations,compilePronunciationStyle} from './resolve.mjs';
import {matchPronunciations} from './match.mjs';
import {optionDigest,validateOption,fail} from './schema.mjs';
import {sourceDigest} from './sources.mjs';
import {recipeIdentity,cloudBody} from '../speech/recipe.mjs';

/** Private audit metadata is separate from emitted provider semantics. */
export async function pronunciationForUtterance(project,{text,source,context={},dictionary,selection}={}){
 if(typeof text!=='string')fail('invalid','spoken text is required');
 const document=dictionary??await readPronunciations(project);
 const location={type:'utterance',id:sourceDigest(text),...source,digest:sourceDigest(text)};
 let entries=document.entries,choices=[];
 if(selection){
  const selected=entries.find(e=>e.id===selection.entryId);if(!selected)fail('missing','pronunciation entry no longer exists');
  const stored=selected.options.find(o=>o.id===selection.optionId);
  const option=selection.draft?validateOption({...selection.draft,id:selection.optionId??'draft',state:'approved'}):stored;
  if(!option||!option.readAs?.trim())fail('invalid','choose one readable pronunciation option');
  const temporary={...selected,state:'active',options:[{...option,state:'approved'}],defaultOptionId:option.id};
  entries=entries.map(e=>e.id===selected.id?temporary:e);
  for(const match of matchPronunciations(text,[temporary]))choices.push({source:location,sourceDigest:location.digest,start:match.start,end:match.end,surface:match.surface,entryId:temporary.id,optionId:option.id,optionDigest:optionDigest(option)});
  if(!choices.length)fail('invalid','sample text must contain the chosen term or an explicit registered form');
 }
 return resolvePronunciations({text,entries,context:{...context,source:location,sourceDigest:location.digest},occurrenceChoices:choices});
}

export async function previewPronunciationResolution(project,options){
 try{return await pronunciationForUtterance(project,options);}
 catch(error){if(!error?.code?.startsWith('pronunciation/'))throw error;return {status:'blocked',occurrences:[],directives:[],semanticProjection:[],auditSnapshot:{},warnings:[],blockers:[{code:error.code,message:error.message}]};}
}

/** Bounded, advisory-only recognition of explicit quoted legacy hints. It never
 * edits the base style, emitted directives, semantic projection or audit data. */
export function withLegacyPronunciationWarnings(baseStyle,resolution){
 if(typeof baseStyle!=='string'||!baseStyle||!Array.isArray(resolution?.directives)||!resolution.directives.length)return resolution;
 const clean=text=>text.normalize('NFC').trim().replace(/\s+/gu,' '),byTerm=new Map();
 for(const directive of resolution.directives){if(typeof directive.term!=='string'||typeof directive.readAs!=='string')continue;const key=clean(directive.term).toLowerCase();if(!byTerm.has(key))byTerm.set(key,[]);byTerm.get(key).push(directive);}
 const code='legacy-pronunciation-conflict',existing=resolution.warnings??[],seen=new Set(existing.filter(w=>w.code===code).map(w=>JSON.stringify([w.term,w.legacyReadAs,w.readAs]))),warnings=[];
 const text=baseStyle.slice(0,8000),pattern=/\b(?:pronounce|say|read)\s+(?:"([^"\r\n]{1,160})"|“([^”\r\n]{1,160})”|'([^'\r\n]{1,160})'|‘([^’\r\n]{1,160})’)\s+(?:as|like)\s+(?:"([^"\r\n]{1,160})"|“([^”\r\n]{1,160})”|'([^'\r\n]{1,160})'|‘([^’\r\n]{1,160})’)/giu;
 let match;while(seen.size<16&&(match=pattern.exec(text))){const prefix=text.slice(Math.max(0,match.index-80),match.index);if(/\b(?:do\s+not|don['’]t|never|avoid)\s+(?:(?:ever|again|explicitly)\s+){0,2}$/iu.test(prefix))continue;const term=match.slice(1,5).find(value=>value!==undefined),legacyReadAs=clean(match.slice(5,9).find(value=>value!==undefined));const targets=byTerm.get(clean(term).toLowerCase());if(!targets?.length||targets.some(d=>clean(d.readAs)===legacyReadAs))continue;const directive=targets[0],readAs=clean(directive.readAs),key=JSON.stringify([directive.term,legacyReadAs,readAs]);if(seen.has(key))continue;seen.add(key);warnings.push({code,term:directive.term,legacyReadAs,readAs,potential:true,message:'Potential conflict in quoted legacy pronunciation prose. Approved dictionary guidance takes precedence; review the exact request style.'});}
 return warnings.length?{...resolution,warnings:[...existing,...warnings]}:resolution;
}

export function requireReadyPronunciation(resolution){
 if(resolution.status!=='ready'){
  const error=new Error('Pronunciation needs an explicit reading choice before new speech can be generated');
  error.code='pronunciation/blocked';error.blockers=resolution.blockers;throw error;
 }
 return resolution;
}

/** No match is EXACTLY the pre-feature recipe object, including provenance. */
export function applyPronunciationRecipe(recipe,resolution){
 requireReadyPronunciation(resolution);
 if(!resolution.directives.length)return recipe;
 const result={...recipe,effectiveStyle:compilePronunciationStyle(recipe.effectiveStyle,resolution),pronunciationBaseStyle:recipe.effectiveStyle,pronunciationSnapshot:structuredClone(resolution.auditSnapshot)};
 result.recipeKey=recipeIdentity(result);cloudBody(result);return result;
}

export async function resolvePronunciationRecipe(project,recipe,options={}){
 let pronunciation;
 try{
  pronunciation=withLegacyPronunciationWarnings(recipe.effectiveStyle,await pronunciationForUtterance(project,{text:recipe.synthesisText,...options}));
  if(pronunciation.status!=='ready')return {pronunciation,recipe:undefined};
  const compiled=applyPronunciationRecipe(recipe,pronunciation);
  if(compiled!==recipe&&options.context?.speaker)compiled.pronunciationOwner=structuredClone(options.context.speaker);
  return {pronunciation,recipe:compiled};
 }catch(error){
  if(error?.code?.startsWith('pronunciation/')||error instanceof TypeError&&pronunciation?.status==='ready'){
   return {recipe:undefined,pronunciation:{status:'blocked',occurrences:[],directives:[],semanticProjection:[],auditSnapshot:{},warnings:[],blockers:[{code:error.code??'pronunciation/request-limit',message:error?.code?.startsWith('pronunciation/')?error.message:'Combined pronunciation and delivery exceed a supported request limit; simplify explicitly, never split automatically.'}]}};
  }
  throw error;
 }
}
