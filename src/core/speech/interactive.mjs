// SPDX-License-Identifier: LGPL-3.0-or-later
import {resolveSpeechRecipe} from './recipe.mjs';

/** Called only after the existing interactive owner/source fences have passed. */
export async function synthesizeInteractive(core,runtime,{intentId,sessionId,turnId,lineIndex,request,binding,revalidate,signal}) {
 if(runtime.project.sealed)throw new Error('speech: native generation for sealed books is not supported; the speech journal is not encrypted with the book');
 const native=await core.ensureNativeSpeech(runtime);
 if(!native?.operations||typeof intentId!=='string'||!intentId||intentId.length>200)throw new Error('speech: interactive generation requires an explicit owner intent and active native transport');
 const settings=(await core.settingsOf(runtime)).tts;
 const recipe=resolveSpeechRecipe({projectId:runtime.project.root,cloudProject:native.cloudProject,model:settings.nativeCloud?.model,voice:request.voice,sourceText:request.text,lineDelivery:{mode:'replace',value:{text:request.direction??''}}});
 const intent={intentId,projectId:runtime.project.root,chapterId:`play:${sessionId}`,lineId:`${turnId}:${lineIndex}`,expectedRevision:binding,expectedRecipeKey:recipe.recipeKey,mode:'reuse-or-generate'};
 const result=await native.operations.generate(intent,recipe,{signal,revalidate});
 if(result.operation.state!=='completed')throw new Error(`speech: interactive operation ${result.operation.operationId} ${result.operation.state}${result.blocked?' (generation fenced)':''}; no automatic retry`);
 return {bytes:await native.operations.verify(result.operation),operation:result.operation};
}
