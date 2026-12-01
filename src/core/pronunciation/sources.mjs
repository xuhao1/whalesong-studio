// SPDX-License-Identifier: LGPL-3.0-or-later
import {createHash} from 'node:crypto';
import {id,fail} from './schema.mjs';

export const sourceDigest=text=>createHash('sha256').update(text,'utf8').digest('hex');
const TYPES=new Set(['script','manuscript','character','world','plan','play']);
const names=card=>[card.name,...(card.aliases??[])].filter(x=>typeof x==='string').join('\n•\n');
const planText=plan=>[plan.title,plan.synopsis,plan.summary,plan.outline,plan.notes,...(Array.isArray(plan.beats)?plan.beats.map(x=>typeof x==='string'?x:x.text??x.summary??''):[])].filter(x=>typeof x==='string').join('\n•\n');
const ref=(source,text)=>({source:{...source,digest:sourceDigest(text)},text});

/** Typed project-owned sources only. No caller paths and no name fallback. */
export async function readPronunciationSource(project,source){
 if(!source||!TYPES.has(source.type))fail('source','unsupported pronunciation source');
 id(source.id,'source.id');
 if(source.type==='character'||source.type==='world'){
  const rows=source.type==='character'?await project.characters():await project.world();
  const card=rows.find(row=>row.id===source.id);if(!card)fail('source','linked source no longer exists');
  return ref({type:source.type,id:card.id},names(card));
 }
 if(source.type==='play'){
  id(source.lineId,'lineId');const span=/^(.+):(-1|0|[1-9]\d*)$/.exec(source.lineId);if(!span)fail('source','invalid interactive utterance identity');id(span[1],'turnId');const index=Number(span[2]);if(!Number.isSafeInteger(index))fail('source','invalid interactive line index');const session=await project.playSession(source.id);if(!session||session.id!==source.id||!Array.isArray(session.turns))fail('source','interactive session no longer exists');const turn=session.turns.find(row=>row.id===span[1]);const text=index===-1?turn?.narration:turn?.lines?.[index]?.text;if(typeof text!=='string')fail('source','interactive utterance no longer exists');return ref({type:'play',id:source.id,lineId:source.lineId},text);
 }
 const chapterId=source.chapterId??source.id;id(chapterId,'chapterId');
 if(source.id!==chapterId)fail('source','source and chapter IDs differ');
 const chapter=await project.findChapter(chapterId);if(!chapter||chapter.plan.id!==chapterId)fail('source','source chapter no longer exists');
 if(source.type==='manuscript')return ref({type:'manuscript',id:chapterId,chapterId},await project.chapterText(chapterId));
 if(source.type==='plan')return ref({type:'plan',id:chapterId,chapterId},planText(chapter.plan));
 id(source.lineId,'lineId');const script=await project.audioScript(chapterId);const line=script?.lines.find(row=>row.id===source.lineId);
 if(!line)fail('source','source script line no longer exists');
 return ref({type:'script',id:chapterId,chapterId,lineId:line.id},line.text);
}

export async function validatePronunciationAnchor(project,anchor){
 const current=await readPronunciationSource(project,anchor.source??anchor);
 const start=anchor.start??anchor.source?.start,end=anchor.end??anchor.source?.end,surface=anchor.surface??anchor.source?.surface;
 const digest=anchor.sourceDigest??anchor.source?.digest??anchor.digest;
 if(current.source.digest!==digest||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>current.text.length||current.text.slice(start,end)!==surface)fail('source','pronunciation occurrence changed; rescan before choosing');
 return {source:current.source,sourceDigest:current.source.digest,start,end,surface};
}

/** One representation per canonical source; names are not treated as speech. */
export async function pronunciationSources(project,{chapterId,signal,isSpoken=line=>line.skip!==true&&line.voiced!==false&&line.tag!==true}={}){
 const result=[];let total=0;
 const people=await project.characters(),world=await project.world();
 const label=item=>String(item??'').slice(0,200);
 const add=item=>{if(signal?.aborted)throw signal.reason??new Error('pronunciation scan cancelled');total+=item.text.length;if(total>10000000)fail('limit','source scan exceeds 10 million characters; scan a chapter');result.push(item);};
 for(const chapter of await project.chapters()){
  if(chapterId&&chapter.plan.id!==chapterId)continue;
  const key=chapter.plan.id;
  const manuscript=await project.chapterText(key);if(manuscript)add({...ref({type:'manuscript',id:key,chapterId:key},manuscript),sourceLabel:label(chapter.plan.title??key)});
  const planned=planText(chapter.plan);if(planned)add({...ref({type:'plan',id:key,chapterId:key},planned),sourceLabel:label(chapter.plan.title??key)});
  const script=await project.audioScript(key);
  for(const line of script?.lines??[])if(isSpoken(line)&&typeof line.text==='string'&&line.text.trim())add({...ref({type:'script',id:key,chapterId:key,lineId:line.id},line.text),sourceLabel:label(chapter.plan.title??key),speakerName:label(line.kind==='narration'?'Narrator':people.find(person=>person.id===line.speaker)?.name??line.speakerName??'Unnamed speaker')});
 }
 for(const [type,rows]of [['character',people],['world',world]])for(const card of rows){const text=names(card);if(text)add({...ref({type,id:card.id},text),sourceLabel:label(card.name)});}
 if(!chapterId&&typeof project.playSessions==='function')for(const session of await project.playSessions())for(const turn of session.turns??[]){if(typeof turn.narration==='string'&&turn.narration.trim())add({...ref({type:'play',id:session.id,lineId:`${turn.id}:-1`},turn.narration),sourceLabel:label(session.title??session.id),speakerName:'Narrator'});for(const [index,line]of (turn.lines??[]).entries())if(typeof line.text==='string'&&line.text.trim())add({...ref({type:'play',id:session.id,lineId:`${turn.id}:${index}`},line.text),sourceLabel:label(session.title??session.id),speakerName:label(people.find(person=>person.id===line.character)?.name??line.speaker??'Unnamed speaker')});}
 return result;
}

export async function pronunciationEntities(project){
 const people=(await project.characters()).map(row=>({type:'character',id:row.id,name:row.name,aliases:row.aliases??[],semanticKind:'person'}));
 const world=(await project.world()).map(row=>({type:'world',id:row.id,name:row.name,aliases:row.aliases??[],semanticKind:row.category==='faction'?'house':row.category==='item'?'thing':row.category==='location'?'place':'term'}));
 return [...people,...world];
}
