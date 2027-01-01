// SPDX-License-Identifier: LGPL-3.0-or-later
import {resolveSpeechRecipe} from './recipe.mjs';
import {resolvePronunciationRecipe,requireReadyPronunciation} from '../pronunciation/speech.mjs';
import {readPronunciationSource} from '../pronunciation/sources.mjs';

/** Called only after the interactive owner/source fences pass. The base direction
 * is deliberately separate from the already-guided preview/request direction. */
export async function synthesizeInteractive(core,runtime,{intentId,sessionId,turnId,lineIndex,request,binding,baseDirection,source,context={},expectedNativeRecipeKey,revalidate,signal}) {
  if (runtime.project.sealed) throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book');
 const native=await core.ensureNativeSpeech(runtime);
 if(!native?.operations||typeof intentId!=='string'||!/^[A-Za-z0-9:_-]{1,128}$/u.test(intentId))throw new Error('speech: interactive generation requires an explicit owner intent and active native transport');
 source??={type:'play',id:sessionId,lineId:`${turnId}:${lineIndex}`};
 const compile=async()=>{
  const saved=await readPronunciationSource(runtime.project,source);
  if(saved.text!==request.text)throw new Error('speech: interactive source changed before native preparation');
  const settings=(await core.settingsOf(runtime)).tts;
  if(settings.provider!=='gemini')throw new Error('speech: interactive native provider changed before preparation');
  const baseRecipe=resolveSpeechRecipe({projectId:runtime.project.root,cloudProject:native.cloudProject,model:settings.nativeCloud?.model,voice:request.voice,sourceText:request.text,lineDelivery:{mode:'replace',value:{text:baseDirection??request.direction??''}}});
  return resolvePronunciationRecipe(runtime.project,baseRecipe,{source,context});
 };
 const current=await compile();requireReadyPronunciation(current.pronunciation);
 const recipe=current.recipe;
 if(expectedNativeRecipeKey!==undefined&&recipe.recipeKey!==expectedNativeRecipeKey)throw new Error('speech: interactive pronunciation changed; preview before generating');
 const intent={intentId,projectId:runtime.project.root,chapterId:`play:${sessionId}`,lineId:`${turnId}:${lineIndex}`,expectedRevision:binding,expectedRecipeKey:recipe.recipeKey,mode:'reuse-or-generate'};
 const result=await native.operations.generate(intent,recipe,{signal,revalidate:async(...args)=>{
  if(revalidate&&await revalidate(...args)!==true)return false;
  const fresh=await compile();return fresh.pronunciation.status==='ready'&&fresh.recipe?.recipeKey===recipe.recipeKey;
 }});
 if(result.operation.state!=='completed')throw new Error(`speech: interactive operation ${result.operation.operationId} ${result.operation.state}${result.blocked?' (generation fenced)':''}; no automatic retry`);
 return {bytes:await native.operations.verify(result.operation),operation:result.operation};
}
