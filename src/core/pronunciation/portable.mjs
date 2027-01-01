// SPDX-License-Identifier: LGPL-3.0-or-later
import {validateDocument,validateEntity,record,fail} from './schema.mjs';
import {readPronunciations} from './store.mjs';
import {validatePronunciationAnchor} from './sources.mjs';
function canonical(read){return {schema:read.schema,revision:read.revision,entries:read.entries.map(({links,pendingProposalCount,...entry})=>entry)};}
function parse(input){if(typeof input==='string'){if(input.length>32*1024*1024)fail('limit','import too large');try{input=JSON.parse(input);}catch{fail('invalid','import is not valid JSON');}}return validateDocument(input);}
/** Explicit owner export. No source text, audio payloads, or private global state is added. */
export async function exportPronunciations(project){return canonical(await readPronunciations(project));}
/** Preview never writes. entityRemaps keys are `character:ID` / `world:ID`, values typed target refs or null. */
export async function previewPronunciationImport(project,input,options={}){
  record(options,'import options');const imported=parse(input);const current=canonical(await readPronunciations(project));
  const [characters,world]=await Promise.all([project.characters(),project.world()]);const known=new Set([...characters.map(x=>`character:${x.id}`),...world.map(x=>`world:${x.id}`)]);
  const entityRemaps=options.entityRemaps??{};record(entityRemaps,'entityRemaps');for(const [key,value] of Object.entries(entityRemaps)){if(!/^(character|world):.+/u.test(key))fail('invalid','invalid entity remap key');if(value!==null)validateEntity(value);}
  if(options.onConflict!==undefined&&!['keep','replace'].includes(options.onConflict))fail('invalid','invalid collision policy');
  const unresolved=[],conflicts=[],created=[],merged=[];const document=structuredClone(current);
  for(const source of imported.entries){const entry=structuredClone(source);const prior=document.entries.find(e=>e.id===entry.id);if(prior&&options.onConflict==='keep'){if(JSON.stringify(prior)!==JSON.stringify(entry))conflicts.push({entryId:entry.id,reason:'same-id-different-content',resolution:'keep'});continue;}const remap=ref=>{if(ref.type==='narrator')return structuredClone(ref);const key=`${ref.type}:${ref.id}`;const explicit=Object.hasOwn(entityRemaps,key);const mapped=explicit?entityRemaps[key]:ref;if(!mapped||(!explicit&&options.requireEntityRemaps)||!known.has(`${mapped.type}:${mapped.id}`)){unresolved.push({entryId:entry.id,entity:ref,...(mapped?{target:mapped}:{})});return ref;}return structuredClone(mapped);};
    entry.entities=entry.entities.map(remap).filter((ref,index,all)=>all.findIndex(r=>r.type===ref.type&&r.id===ref.id)===index);for(const rule of entry.contextRules){if(rule.when.speaker)rule.when.speaker=remap(rule.when.speaker);if(rule.when.entities)rule.when.entities=rule.when.entities.map(remap);}
    if(entry.occurrenceChoices)for(const choice of entry.occurrenceChoices){if(choice.entities)choice.entities=choice.entities.map(remap);try{await validatePronunciationAnchor(project,choice);}catch{unresolved.push({entryId:entry.id,source:choice.source,reason:'occurrence-source-needs-review'});}}
    const existing=document.entries.find(e=>e.id===entry.id);if(!existing){document.entries.push(entry);created.push(entry.id);continue;}
    if(JSON.stringify(existing)===JSON.stringify(entry))continue;
    conflicts.push({entryId:entry.id,reason:'same-id-different-content',resolution:options.onConflict??'unresolved'});
    if(options.onConflict==='replace'){
      // Approval/evidence history is never silently discarded by a portable replacement.
      entry.proposals=[...existing.proposals,...entry.proposals.filter(x=>!existing.proposals.some(y=>JSON.stringify(x)===JSON.stringify(y)))];entry.reviewedProposalKeys=[...new Set([...(existing.reviewedProposalKeys??[]),...(entry.reviewedProposalKeys??[])])];entry.sourceRefs=[...existing.sourceRefs,...entry.sourceRefs.filter(x=>!existing.sourceRefs.some(y=>JSON.stringify(x)===JSON.stringify(y)))];entry.history=[...(existing.history??[]),...(entry.history??[])];entry.editorialRevision=existing.editorialRevision+1;document.entries=document.entries.map(e=>e.id===entry.id?entry:e);merged.push(entry.id);
    }
  }
  if(created.length||merged.length)document.revision=current.revision+1;validateDocument(document);return {document,created,merged,conflicts,unresolved,expectedRevision:current.revision,ready:unresolved.length===0&&conflicts.every(c=>c.resolution!=='unresolved')};
}
export async function importPronunciations(project,input,options,authority){if(authority?.kind!=='owner')fail('authority','owner authority required');record(options,'import options');return project.mutex.run(project.path('bible','pronunciation.json'),async()=>{const preview=await previewPronunciationImport(project,input,options);if(options.expectedRevision!==preview.expectedRevision)fail('conflict','dictionary changed; preview import again');if(!preview.ready)fail('import','import has unresolved links or collisions');if(preview.created.length||preview.merged.length)await project.writeDoc(project.path('bible','pronunciation.json'),preview.document);return preview;});}
// Explicit aliases for endpoint integrations.
export const dryRunPronunciationImport=previewPronunciationImport;
