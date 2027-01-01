// SPDX-License-Identifier: LGPL-3.0-or-later
import {validateEntry,validateEntity,validateSpeaker,integer,id,string,optionDigest,fail,record,list,normalizedForm} from './schema.mjs';
import {matchPronunciations,selectNonoverlapping} from './match.mjs';
export {optionDigest} from './schema.mjs';
const sameEntity=(a,b)=>a.type===b.type&&a.id===b.id;
const clean=s=>s.normalize('NFC').trim().replace(/\s+/gu,' ');
const emitted=o=>({readAs:clean(o.readAs),...(o.articulation?.trim()?{articulation:clean(o.articulation)}:{})});
const readingKey=o=>JSON.stringify(emitted(o));
function validateBinding(b,text){record(b,'entity binding');integer(b.start,'binding.start');integer(b.end,'binding.end');if(b.end<=b.start||b.end>text.length)fail('invalid','entity binding span invalid');string(b.sourceDigest,'binding.sourceDigest',128);list(b.entities,'binding.entities',64).forEach(validateEntity);if(b.surface!==undefined&&b.surface!==text.slice(b.start,b.end))fail('invalid','entity binding surface differs');}
function ruleMatch(rule,context,entities){const w=rule.when;if(w.speaker&&(!context.speaker||!sameEntity(w.speaker,context.speaker)))return false;for(const key of ['chapterId','sceneId','language'])if(w[key]!==undefined&&w[key]!==context[key])return false;if(w.entities&&!w.entities.every(e=>entities.some(b=>sameEntity(e,b))))return false;return true;}
/** Resolve the exact current spoken utterance. Speaker identity never implies mention identity. */
export function resolvePronunciations({text,entries,context={},occurrenceChoices=[]}){
  record(context,'context');if(context.speaker!==undefined)validateSpeaker(context.speaker);
  const entryMap=new Map();for(const e of entries){const {links,pendingProposalCount,...canonical}=e;validateEntry(canonical);if(entryMap.has(e.id))fail('invalid','duplicate entry ID');entryMap.set(e.id,e);}
  const matches=matchPronunciations(text,entries);const warnings=[],blockers=[];
  const bindings=context.entityBindings??[];list(bindings,'entityBindings',10000);bindings.forEach(b=>validateBinding(b,text));
  const sourceMatches=s=>s&&context.source&&s.type===context.source.type&&s.id===context.source.id&&s.chapterId===context.source.chapterId&&s.lineId===context.source.lineId;
  const choices=[...occurrenceChoices,...entries.flatMap(e=>(e.occurrenceChoices??[]).filter(c=>sourceMatches(c.source)))];list(choices,'occurrenceChoices',10000);
  const explicit=[];
  for(const choice of choices){record(choice,'occurrence choice');integer(choice.start,'choice.start');integer(choice.end,'choice.end');id(choice.entryId);id(choice.optionId);string(choice.surface,'choice.surface',640);string(choice.sourceDigest,'choice.sourceDigest',128);string(choice.optionDigest,'choice.optionDigest',128);
    const e=entryMap.get(choice.entryId),o=e?.options.find(o=>o.id===choice.optionId&&o.state==='approved');const match=matches.find(m=>m.entryId===choice.entryId&&m.start===choice.start&&m.end===choice.end);
    const orphanedChoice=e?.links?.filter(l=>l.status==='orphaned')??[];const unsafeEntity=(e?.matching.scope==='entity-only'&&e.entities.some(ref=>orphanedChoice.some(o=>sameEntity(o,ref))))||(choice.entities??[]).some(ref=>orphanedChoice.some(o=>sameEntity(o,ref)));
    const valid=!unsafeEntity&&(!choice.source||sourceMatches(choice.source))&&context.source?.digest===choice.sourceDigest&&text.slice(choice.start,choice.end)===choice.surface&&match&&e.state==='active'&&o&&optionDigest(o)===choice.optionDigest;
    if(!valid){const issue={code:'stale-occurrence-choice',entryId:choice.entryId,start:choice.start,end:choice.end};warnings.push(issue);if((!choice.source||sourceMatches(choice.source))&&e?.state==='active'&&matches.some(m=>m.entryId===choice.entryId))blockers.push({...issue,reviewRequired:true});continue;}
    explicit.push({...match,entry:e,option:o,rank:1000,state:'approved',selection:'occurrence-choice'});
  }
  const candidates=[];
  for(const m of matches){const entry=entryMap.get(m.entryId);if(entry.state==='archived'||entry.state==='ignored')continue;
    if(entry.state!=='active'){candidates.push({...m,entry,state:'pending',rank:-100});continue;}
    const orphaned=entry.links?.filter(l=>l.status==='orphaned')??[];if(orphaned.length&&!warnings.some(w=>w.code==='orphaned-entity'&&w.entryId===entry.id))warnings.push({code:'orphaned-entity',entryId:entry.id,entities:orphaned.map(({type,id})=>({type,id}))});
    const entities=bindings.filter(b=>b.start===m.start&&b.end===m.end&&b.sourceDigest===context.source?.digest).flatMap(b=>b.entities).filter(ref=>!orphaned.some(o=>sameEntity(o,ref)));
    const bound=entry.entities.some(e=>entities.some(b=>sameEntity(e,b)));
    if(entry.matching.scope==='entity-only'&&!bound){candidates.push({...m,entry,state:'needs-context',rank:-50});continue;}
    let rules=entry.contextRules.filter(r=>r.state==='approved'&&![...(r.when.entities??[]),...(r.when.speaker?[r.when.speaker]:[])].some(ref=>orphaned.some(o=>sameEntity(o,ref)))&&ruleMatch(r,context,entities));let specificity=0;
    if(rules.length){const score=r=>Object.keys(r.when).length+(r.when.entities?.length??0);specificity=Math.max(...rules.map(score));rules=rules.filter(r=>score(r)===specificity);}
    const options=rules.length?rules.map(r=>entry.options.find(o=>o.id===r.optionId&&o.state==='approved')):[entry.options.find(o=>o.id===entry.defaultOptionId&&o.state==='approved')];
    for(const option of options)if(option)candidates.push({...m,entry,option,state:'approved',rank:(bound?100:0)+(rules.length?10+specificity:0),selection:rules.length?'context-rule':bound?'entity-default':'default'});
  }
  // First group equal spans and resolve equally authoritative readings, then overlap.
  const groups=new Map();for(const c of candidates){const key=`${c.start}:${c.end}`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(c);}
  const resolved=[];for(const group of groups.values()){const rank=Math.max(...group.map(c=>c.rank));const top=group.filter(c=>c.rank===rank).sort((a,b)=>a.entryId.localeCompare(b.entryId)||a.formId.localeCompare(b.formId));const readings=new Set(top.filter(c=>c.option).map(c=>readingKey(c.option)));resolved.push({...top[0],...(readings.size>1?{state:'conflict',alternatives:top.map(c=>({entryId:c.entryId,optionId:c.option?.id,readAs:c.option?.readAs}))}:{})});}
  // Incompatible explicit selections at the same span are never first-choice-wins.
  for(let i=0;i<explicit.length;i++)for(let j=i+1;j<explicit.length;j++)if(explicit[i].start<explicit[j].end&&explicit[j].start<explicit[i].end&&(explicit[i].start!==explicit[j].start||explicit[i].end!==explicit[j].end||readingKey(explicit[i].option)!==readingKey(explicit[j].option)))blockers.push({code:'conflicting-occurrence-choices',start:explicit[i].start,end:explicit[j].end});
  const effective=selectNonoverlapping(resolved.filter(c=>c.state==='approved'||c.state==='conflict'),explicit);
  const selected=selectNonoverlapping(resolved.filter(c=>c.state!=='approved'&&c.state!=='conflict'),effective);const occurrences=[];
  for(const c of selected){const {entry,option,rank,alternatives,...m}=c;const occurrence={...m,editorialRevision:entry.editorialRevision,...(option&&c.state==='approved'?{optionId:option.id,optionDigest:optionDigest(option),...emitted(option)}:{}),...(alternatives?{alternatives}:{})};occurrences.push(occurrence);if(c.state==='conflict')blockers.push({code:'ambiguous-active-reading',start:c.start,end:c.end,surface:c.surface,alternatives});else if(c.state==='pending')warnings.push({code:'needs-review',entryId:c.entryId,start:c.start,end:c.end});else if(c.state==='needs-context')warnings.push({code:'needs-context',entryId:c.entryId,start:c.start,end:c.end});}
  const guidance=new Map();const byTerm=new Map();for(const o of occurrences.filter(o=>o.state==='approved')){const term=clean(o.surface);const directive={term,readAs:o.readAs,...(o.articulation?{articulation:o.articulation}:{})};const key=JSON.stringify(directive);guidance.set(key,directive);const orthography=normalizedForm(term);if(!byTerm.has(orthography))byTerm.set(orthography,new Set());byTerm.get(orthography).add(JSON.stringify({readAs:o.readAs,...(o.articulation?{articulation:o.articulation}:{})}));}
  for(const [term,readings] of byTerm)if(readings.size>1)blockers.push({code:'provider-occurrence-scope-needed',term});
  const directives=[...guidance.values()].sort((a,b)=>a.term<b.term?-1:a.term>b.term?1:JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {status:blockers.length?'blocked':'ready',occurrences,directives,warnings,blockers,semanticProjection:directives,auditSnapshot:{...(context.source?{source:structuredClone(context.source)}:{}),occurrences:structuredClone(occurrences.filter(o=>o.state==='approved'))}};
}
/** Empty guidance returns baseStyle byte-for-byte, including whitespace and undefined. */
export function compilePronunciationStyle(baseStyle,resolution){if(resolution.status!=='ready')fail('blocked','pronunciation resolution blocks new speech');if(!resolution.directives.length)return baseStyle;const guidance='Pronunciation dictionary (takes precedence for these matched forms): '+resolution.directives.map(d=>`Pronounce ${JSON.stringify(d.term)} as ${JSON.stringify(d.readAs)}${d.articulation?`; articulation: ${JSON.stringify(d.articulation)}`:''}.`).join(' ')+' Keep the written words unchanged.';return baseStyle?`${baseStyle}\n\n${guidance}`:guidance;}
