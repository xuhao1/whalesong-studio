// SPDX-License-Identifier: LGPL-3.0-or-later
import {queryPronunciations,proposeSavedPronunciations} from './agents.mjs';
import {scanPronunciations} from './scan.mjs';
import {isSkipped} from '../pipelines/audio.js';

/** The existing showrunner tool gets proposals, never owner-only commands. */
export async function runPronunciationBibleAction({runtime,core,signal,action,fields={}}){
 const {project}=runtime;
 if(action==='pronunciation_read'){
  const data=await queryPronunciations(project,typeof fields.query==='string'?fields.query:'',{signal});
  return {text:JSON.stringify(data),data,record:false};
 }
 if(action==='pronunciation_propose'){
  const result=await proposeSavedPronunciations(project,fields.proposals,{kind:'agent',role:'showrunner',signal});
  const data={created:result.created,merged:result.merged,ignored:result.ignored,revision:result.revision};
  return {text:`Pronunciation review updated: ${data.created} new, ${data.merged} evidence updates, ${data.ignored} ignored decisions retained. Owner approval is still required.`,data,record:false};
 }
 if(action==='pronunciation_scan'){
  const tts=(await core.settingsOf(runtime)).tts;
  const result=await scanPronunciations(project,{chapterId:fields.chapterId,signal,isSpoken:line=>!isSkipped(line,tts)});
  const data={created:result.created,merged:result.merged,ignored:result.ignored,counts:result.counts,sourceRevision:result.index.sourceRevision};
  return {text:`Local pronunciation scan complete. ${data.created} candidate(s); no speech generated.`,data,record:false};
 }
 throw Object.assign(new Error('Pronunciation agents can query, propose or scan only; owner approval is required.'),{code:'pronunciation/authority'});
}
