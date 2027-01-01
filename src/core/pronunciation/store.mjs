// SPDX-License-Identifier: LGPL-3.0-or-later
import {randomUUID} from 'node:crypto';
import {emptyDocument,validateDocument,validateEntry,validateEntity,validateForm,validateOption,validateSource,record,string,list,id,integer,fail,normalizedForm,optionDigest,proposalDigest} from './schema.mjs';
import {matchPronunciations} from './match.mjs';
import {commonTermText,uncommonPronunciationParts,pronunciationDiscoveryLanguage} from './discovery-policy.mjs';
export {optionDigest,proposalDigest} from './schema.mjs';
const pathOf=p=>p.path('bible','pronunciation.json');
const fresh=prefix=>`${prefix}_${randomUUID()}`;
function authority(a,owner=false){if(!a||!['owner','agent'].includes(a.kind)||(owner&&a.kind!=='owner'))fail('authority','owner authority required');if(a.role!==undefined)string(a.role,'role',128);if(a.jobId!==undefined)string(a.jobId,'jobId',128);}
async function canonical(project){
  const text=await project.files.readText(pathOf(project));
  if(text===undefined)return emptyDocument();
  if(text.length>32*1024*1024)fail('corrupt','pronunciation document exceeds byte limit');
  let parsed;try{parsed=JSON.parse(text);}catch{fail('corrupt','canonical pronunciation document is not valid JSON');}
  try{return validateDocument(parsed);}catch(error){fail('corrupt',`canonical pronunciation validation failed: ${error.message}`);}
}
async function inventory(project){const [characters,world]=await Promise.all([project.characters(),project.world()]);return new Set([...characters.map(e=>`character:${e.id}`),...world.map(e=>`world:${e.id}`)]);}
async function metadata(project,document){const known=await inventory(project);const orphans=[];for(const e of document.entries){const reviewed=new Set(e.reviewedProposalKeys??[]);e.pendingProposalCount=e.proposals.filter(proposal=>!reviewed.has(proposalDigest(proposal))).length;const refs=[...e.entities,...e.contextRules.flatMap(r=>[...(r.when.entities??[]),...(r.when.speaker?[r.when.speaker]:[])]),...(e.occurrenceChoices??[]).flatMap(c=>c.entities??[])];e.links=refs.filter(ref=>ref.type!=='narrator').filter((ref,index,all)=>all.findIndex(r=>r.type===ref.type&&r.id===ref.id)===index).map(ref=>({...ref,status:known.has(`${ref.type}:${ref.id}`)?'linked':'orphaned'}));for(const link of e.links)if(link.status==='orphaned')orphans.push({entryId:e.id,...link});}let reviewWarnings=[];try{const text=await project.files.readText(project.statePath('pronunciation-review.json'));if(text!==undefined){const parsed=JSON.parse(text);if(Array.isArray(parsed.warnings))reviewWarnings=parsed.warnings.slice(-64).map(w=>({operation:typeof w.operation==='string'?w.operation.slice(0,64):'maintenance',code:typeof w.code==='string'?w.code.slice(0,64):'review-required',at:typeof w.at==='string'?w.at.slice(0,64):''}));}}catch{reviewWarnings=[{operation:'maintenance',code:'review-ledger-damaged'}];}return {...document,orphans,reviewWarnings};}
/** Reads through Project.files, never its permissive blank-JSON helper or a raw fs path. */
export async function readPronunciations(project){return metadata(project,await canonical(project));}
async function validateLinks(project,refs,previous=[]){const known=await inventory(project);for(const ref of refs){validateEntity(ref);if(!known.has(`${ref.type}:${ref.id}`)&&!previous.some(p=>p.type===ref.type&&p.id===ref.id))fail('entity','entity ID does not exist in this project');}}
function mergeEvidence(a=[],b=[]){const result=[...a];for(const x of b){if(!result.some(y=>JSON.stringify(y)===JSON.stringify(x)))result.push(structuredClone(x));}if(result.length>256)fail('limit','evidence limit reached');return result;}
function complete(input,old){const x=structuredClone(input);delete x.links;delete x.pendingProposalCount;if(x.options)x.options=x.options.map(({contentDigest,...o})=>o);const spelling=x.spelling??old?.spelling;const forms=x.forms??old?.forms??[{id:fresh('form'),text:spelling,case:'exact',apostrophes:'literal',possessives:true,whitespace:'flexible'}];return {...(old??{}),...x,id:x.id??old?.id??fresh('pron'),editorialRevision:old?.editorialRevision??0,state:x.state??old?.state??'candidate',spelling,semanticKind:x.semanticKind??old?.semanticKind??'term',forms,entities:x.entities??old?.entities??[],matching:x.matching??old?.matching??{scope:'all-exact-matches'},options:x.options??old?.options??[],contextRules:x.contextRules??old?.contextRules??[],sourceRefs:mergeEvidence(old?.sourceRefs,x.sourceRefs),proposals:old?.proposals??[],reviewedProposalKeys:old?.reviewedProposalKeys??[],occurrenceChoices:old?.occurrenceChoices??[],history:old?.history??[]};}
/** Owner CAS affects editorial fields only. Agent evidence never advances editorialRevision. */
export async function commandPronunciations(project,command,auth){authority(auth,true);record(command,'command');if(!['save','ignore','archive','chooseOccurrence','clearOccurrenceChoice'].includes(command.action))fail('command','unsupported pronunciation command');return project.mutex.run(pathOf(project),async()=>{
  const doc=await canonical(project);
  if(command.expectedRevision!==undefined&&command.expectedRevision!==doc.revision)fail('conflict','dictionary changed; reload');
  if(command.action==='save'){record(command.entry,'entry');if(command.entry.options!==undefined)list(command.entry.options,'options',16);}
  const target=command.action==='save'?command.entry.id:['chooseOccurrence','clearOccurrenceChoice'].includes(command.action)?command.entryId:command.id;if(target!==undefined)id(target);
  const old=doc.entries.find(e=>e.id===target);
  if(command.action!=='save'&&!old)fail('missing','pronunciation entry not found');
  integer(command.expectedEditorialRevision,'expectedEditorialRevision');if(command.expectedEditorialRevision!==(old?.editorialRevision??0))fail('conflict','entry changed; reload');
  if(command.action==='save')for(const option of command.entry.options??[]){if(option.contentDigest!==undefined){const previous=old?.options.find(o=>o.id===option.id);if(!previous||option.contentDigest!==optionDigest(previous))fail('conflict','option content changed; reload before approving');}}
  let next=command.action==='save'?complete(command.entry,old):['chooseOccurrence','clearOccurrenceChoice'].includes(command.action)?structuredClone(old):{...old,state:command.action==='ignore'?'ignored':'archived'};
  if(command.action==='chooseOccurrence'){
    if(old.state!=='active')fail('invalid','only active entries support occurrence choices');
    const option=old.options.find(o=>o.id===command.optionId&&o.state==='approved');if(!option||optionDigest(option)!==command.optionDigest)fail('conflict','approved option changed; reload');
    const {validatePronunciationAnchor}=await import('./sources.mjs');const anchor=await validatePronunciationAnchor(project,{source:command.source,start:command.start,end:command.end,surface:command.surface});
    if(!matchPronunciations((await (await import('./sources.mjs')).readPronunciationSource(project,command.source)).text,[old]).some(m=>m.start===anchor.start&&m.end===anchor.end))fail('invalid','choice span does not match an approved form');
    if(command.entities!==undefined)await validateLinks(project,list(command.entities,'choice.entities',64));
    const choice={source:anchor.source,sourceDigest:anchor.source.digest,start:anchor.start,end:anchor.end,surface:anchor.surface,entryId:old.id,optionId:option.id,optionDigest:optionDigest(option),...(command.entities?{entities:structuredClone(command.entities)}:{})};
    next.occurrenceChoices=[...(old.occurrenceChoices??[]).filter(c=>!(c.source.type===choice.source.type&&c.source.id===choice.source.id&&c.source.lineId===choice.source.lineId&&c.start===choice.start&&c.end===choice.end)),choice];
  }
  if(command.action==='clearOccurrenceChoice'){validateSource(command.source);integer(command.start,'choice.start');integer(command.end,'choice.end');const choices=old.occurrenceChoices??[];next.occurrenceChoices=choices.filter(c=>!(c.source.type===command.source.type&&c.source.id===command.source.id&&c.source.chapterId===command.source.chapterId&&c.source.lineId===command.source.lineId&&c.start===command.start&&c.end===command.end));if(next.occurrenceChoices.length===choices.length)fail('missing','occurrence choice not found');}
  // A renderer draft predating an agent proposal cannot erase that proposal or its evidence.
  if(old&&command.action==='save')next.options=[...next.options,...old.options.filter(o=>o.state==='proposed'&&!next.options.some(n=>n.id===o.id))];
  if(command.action==='save'&&next.state==='active'&&command.entry.proposals!==undefined){const echoed=list(command.entry.proposals,'echoed proposals',256).map(proposalDigest);const canonicalKeys=new Set((old?.proposals??[]).map(proposalDigest));next.reviewedProposalKeys=[...new Set([...(old?.reviewedProposalKeys??[]),...echoed.filter(key=>canonicalKeys.has(key))])];}
  const now=new Date().toISOString();next={...next,editorialRevision:(old?.editorialRevision??0)+1,createdAt:old?.createdAt??now,updatedAt:now,history:[...(old?.history??[]),{action:command.action,at:now,editorialRevision:(old?.editorialRevision??0)+1,authority:'owner'}]};
  validateEntry(next);const references=e=>[...(e?.entities??[]),...(e?.contextRules??[]).flatMap(r=>[...(r.when.entities??[]),...(r.when.speaker&&r.when.speaker.type!=='narrator'?[r.when.speaker]:[])])];await validateLinks(project,references(next),references(old));
  doc.entries=old?doc.entries.map(e=>e.id===next.id?next:e):[...doc.entries,next];doc.revision++;validateDocument(doc);await project.writeDoc(pathOf(project),doc);
  return {document:await metadata(project,doc),changedEntryIds:[next.id]};
});}
/** Validated proposal DTO, intentionally excludes state/default/approval claims. */
export function validateProposal(input){record(input,'proposal');const allowed=['spelling','forms','entities','matching','reason','options','sourceRefs','sense','semanticKind','confidence'];for(const k of Object.keys(input))if(!allowed.includes(k))fail('authority','unsupported proposal field');string(input.spelling,'spelling');string(input.reason,'reason',2000);if(input.sense!==undefined)string(input.sense,'sense');if(input.semanticKind!==undefined&&!['person','place','house','thing','term'].includes(input.semanticKind))fail('invalid','invalid semanticKind');if(input.confidence!==undefined&&(typeof input.confidence!=='number'||input.confidence<0||input.confidence>1))fail('invalid','invalid confidence');const refs=input.entities??[];list(refs,'entities',64).forEach(validateEntity);if(input.forms!==undefined)list(input.forms,'forms',32).forEach(validateForm);if(input.matching!==undefined){record(input.matching);if(Object.keys(input.matching).some(k=>k!=='scope')||!['all-exact-matches','entity-only'].includes(input.matching.scope))fail('invalid','invalid proposal scope');}if(input.sourceRefs!==undefined)list(input.sourceRefs,'sourceRefs',256).forEach(validateSource);if(input.options!==undefined)list(input.options,'options',16).forEach(o=>{validateOption(o);if(o.state!=='proposed')fail('authority','agent options must be proposed');});return structuredClone(input);}
export function proposalKey(p){return JSON.stringify([normalizedForm(p.spelling),[...(p.entities??[])].map(e=>`${e.type}:${e.id}`).sort(),p.matching?.scope??'all-exact-matches',normalizedForm(p.sense??'')]);}
export async function proposePronunciations(project,batch,auth){authority(auth);list(batch,'proposals',100);const proposals=batch.map(validateProposal);return project.mutex.run(pathOf(project),async()=>{
  const doc=await canonical(project);let created=0,merged=0,ignored=0,changed=false;
  for(const p of proposals){await validateLinks(project,p.entities??[]);const key=proposalKey(p);let e=doc.entries.find(e=>proposalKey(e)===key||((e.forms??[]).some(f=>normalizedForm(f.text)===normalizedForm(p.spelling))&&proposalKey({...e,spelling:p.spelling})===key));
    if(e&&(e.state==='ignored'||e.state==='archived')){ignored++;continue;}
    const now=new Date().toISOString();const evidence={role:auth.role??auth.kind,...(auth.jobId?{jobId:auth.jobId}:{}),reason:p.reason,sourceRefs:p.sourceRefs??[],...(p.options?{options:p.options}:{}),...(p.confidence!==undefined?{confidence:p.confidence}:{})};
    // role/job provenance retained once per materially distinct evidence; no timestamp in dedup key.
    const evidenceExists=e?.proposals.some(x=>JSON.stringify((({createdAt,...rest})=>rest)(x))===JSON.stringify(evidence));
    if(!e){e=complete({...p,id:fresh('pron'),state:'candidate',options:p.options??[]});delete e.reason;delete e.confidence;e.createdAt=now;e.updatedAt=now;doc.entries.push(e);created++;}
    else merged++;
    if(evidenceExists)continue;
    e.proposals=mergeEvidence(e.proposals,[{...evidence,createdAt:now}]);e.sourceRefs=mergeEvidence(e.sourceRefs,p.sourceRefs);
    for(const option of p.options??[]){const same=e.options.find(o=>optionDigest(o)===optionDigest(option)&&o.ipa===option.ipa);if(!same)e.options.push({...option,id:e.options.some(o=>o.id===option.id)?fresh('option'):option.id,state:'proposed'});}
    e.updatedAt=now;validateEntry(e);changed=true;
  }
  if(changed){doc.revision++;validateDocument(doc);if(typeof auth.assertCurrent==='function')await auth.assertCurrent();await project.writeDoc(pathOf(project),doc);}return {created,merged,ignored,revision:doc.revision,document:await metadata(project,doc)};
});}

/** Remove only untouched local-scan noise. Owner and role decisions are never
 * inferred from the current heuristic, and unknown single words are retained. */
export async function pruneObviousScanCandidates(project,{protectedEntryIds=[]}={}){
 const protectedIds=new Set(protectedEntryIds);
 const language=await pronunciationDiscoveryLanguage(project);
 if(language&&!/^(?:en(?:[-_]|$)|english$)/iu.test(language))return {removed:0,removedEntryIds:[],revision:(await canonical(project)).revision};
 return project.mutex.run(pathOf(project),async()=>{
  const document=await canonical(project),removedEntryIds=[];
  const standalone=new Set(document.entries.filter(entry=>!/[\s;‐‑-]/u.test(entry.spelling)).map(entry=>normalizedForm(entry.spelling)));
  const untouched=entry=>entry.state==='candidate'&&entry.editorialRevision===0&&!entry.defaultOptionId&&!entry.sense&&!entry.options.length&&!entry.contextRules.length&&!(entry.occurrenceChoices??[]).length&&!(entry.reviewedProposalKeys??[]).length&&!(entry.history??[]).length&&entry.proposals.length>0&&entry.proposals.every(proposal=>proposal.role==='local-scan'&&!(proposal.options??[]).length)&&entry.forms.length===1&&entry.forms[0].text===entry.spelling&&entry.forms[0].case==='exact'&&entry.forms[0].apostrophes==='literal'&&entry.forms[0].possessives===true&&entry.forms[0].whitespace==='flexible';
  document.entries=document.entries.filter(entry=>{
   if(protectedIds.has(entry.id)||!untouched(entry))return true;
   const parts=uncommonPronunciationParts(entry.spelling);
   const ordinary=commonTermText(entry.spelling);
   const redundantPhrase=/\s/u.test(entry.spelling)&&parts.length>0&&parts.every(part=>standalone.has(normalizedForm(part.spelling)));
   if(!ordinary&&!redundantPhrase)return true;
   removedEntryIds.push(entry.id);return false;
  });
  if(removedEntryIds.length){document.revision++;validateDocument(document);await project.writeDoc(pathOf(project),document);}
  return {removed:removedEntryIds.length,removedEntryIds,revision:document.revision};
 });
}

/** Internal entity-service maintenance, not an owner/agent proposal command. Never selects readings. */
export async function reconcilePronunciationEntity(project,{action,type,fromIds,intoId}){
  if(!['merge','delete'].includes(action)||!['character','world'].includes(type))fail('invalid','invalid entity maintenance');list(fromIds,'fromIds',10000).forEach(value=>id(value));if(action==='merge')id(intoId);
  return project.mutex.run(pathOf(project),async()=>{const document=await canonical(project);const changedEntryIds=[];const gone=new Set(fromIds);const matches=ref=>ref.type===type&&gone.has(ref.id);if(action==='merge'&&!(await inventory(project)).has(`${type}:${intoId}`))fail('entity','merge keeper no longer exists');const repoint=ref=>matches(ref)?{type,id:intoId}:ref;const unique=refs=>refs.filter((ref,index)=>refs.findIndex(r=>r.type===ref.type&&r.id===ref.id)===index);
    for(const entry of document.entries){const refs=[...entry.entities,...entry.contextRules.flatMap(r=>[...(r.when.entities??[]),...(r.when.speaker?[r.when.speaker]:[])]),...(entry.occurrenceChoices??[]).flatMap(c=>c.entities??[])];if(!refs.some(matches))continue;changedEntryIds.push(entry.id);if(action==='delete')continue;entry.entities=unique(entry.entities.map(repoint));for(const rule of entry.contextRules){if(rule.when.speaker)rule.when.speaker=repoint(rule.when.speaker);if(rule.when.entities)rule.when.entities=unique(rule.when.entities.map(repoint));}for(const choice of entry.occurrenceChoices??[])if(choice.entities)choice.entities=unique(choice.entities.map(repoint));entry.editorialRevision++;const now=new Date().toISOString();entry.updatedAt=now;entry.history=[...(entry.history??[]),{action:'entity-merge',at:now,editorialRevision:entry.editorialRevision,authority:'agent'}];}
    if(action==='merge'&&changedEntryIds.length){document.revision++;validateDocument(document);await project.writeDoc(pathOf(project),document);}return {document:await metadata(project,document),changedEntryIds};});
}
