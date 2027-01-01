// SPDX-License-Identifier: LGPL-3.0-or-later
import { identityHash, sha256, readAuthorizedAudio } from '../pitch/audible.mjs';
import { withoutPitch } from '../pitch/proof.mjs';
import { recipeIdentity } from '../speech/recipe.mjs';
import { compilePronunciationStyle } from './resolve.mjs';
import { sourceDigest } from './sources.mjs';
import { basePronunciationChoice, pronunciationChoiceResolution } from './providers.mjs';

const same = (a, b) => a === undefined || b === undefined ? a === b : identityHash(a) === identityHash(b);
const speakerOf = (line, characters) => {
  if (line.kind === 'narration' || !line.speaker && !line.speakerName) return {type:'narrator',id:'narrator'};
  // Typed IDs only: caller resolves legacy alias-based speakers before capture.
  const card = characters.find(card => card.id === line.speaker);
  return card ? {type:'character',id:card.id} : undefined;
};
function legacyIdentity(settings, choice, line, characters) {
  const owner = speakerOf(line, characters);
  const card = owner?.type === 'character' ? characters.find(card => card.id === owner.id) : undefined;
  return identityHash(withoutPitch({settings, owner, card, choice, text:line.text, kind:line.kind}));
}
/** Captured from the exact source/cast/request that made this immutable raw. */
export async function capturePronunciationRecording(project, settings, choice, line, characters, asset, bytes, renderKey, baseRenderKey) {
  const base = basePronunciationChoice(choice);
  return {
    schema:1, rawAsset:asset, rawSha256:sha256(bytes), renderKey, baseRenderKey,
    baseIdentity:legacyIdentity(settings,base,line,characters),
    sourceText:line.text, owner:speakerOf(line,characters),
    pronunciationSnapshot:structuredClone(pronunciationChoiceResolution(choice)?.auditSnapshot ?? {})
  };
}
/** Caller additionally checks current emitted guidance for strict publication. */
export async function verifiedLegacyPronunciationBaseline(project, settings, choice, line, characters) {
  const recorded = line.pronunciationRecording;
  if (!recorded || recorded.schema !== 1 || recorded.rawAsset !== line.audio || recorded.renderKey !== line.renderKey || recorded.sourceText !== line.text || !/^[a-f0-9]{64}$/.test(recorded.rawSha256 ?? '')) return false;
  if (!same(recorded.owner,speakerOf(line,characters)) || recorded.baseIdentity !== legacyIdentity(settings,choice,line,characters)) return false;
  return sha256(await readAuthorizedAudio(project,line.audio,{baseline:true})) === recorded.rawSha256;
}
/** Historical native playback only: current unguided source/cast/style must still
 * match a scoped completed original request, and both journal and project raw
 * bytes must verify. Dictionary semantics may change; source or performer may not. */
export async function verifiedHistoricalPronunciationBaseline(core,runtime,script,line,context,owner) {
  const native=context.nativeSpeech;
  if (!native?.journal || !native.operations || !line.selectedTakeId || !line.speechRecipeKey || line.audio !== `assets/audio/takes/${line.selectedTakeId}.wav`) return false;
  const operation=native.journal.listTakes({projectId:runtime.project.root,chapterId:script.chapterId,lineId:line.id}).find(row => row.takeId===line.selectedTakeId && row.state==='completed' && row.recipeKey===line.speechRecipeKey && row.projectId===runtime.project.root && row.chapterId===script.chapterId && row.lineId===line.id);
  if (!operation?.artifact?.rawSha256) return false;
  const {lineSpeechContext}=await import('../speech/studio.mjs');
  const current=await lineSpeechContext(core,runtime,script.chapterId,line.id);
  let recorded=operation;
  const seen=new Set();
  while(recorded.sourceOperationId){
    if(seen.has(recorded.operationId)||seen.size>=32)return false;
    seen.add(recorded.operationId);
    const original=native.journal.getOperation(recorded.sourceOperationId);
    if(!original||original.state!=='completed'||original.recipeKey!==operation.recipeKey||original.projectId!==runtime.project.root)return false;
    recorded=original;
  }
  const recipe=recorded.recipe,base=current.baseRecipe;
  const expectedOwner=owner?.kind==='narrator'?{type:'narrator',id:'narrator'}:owner?.kind==='character'?{type:'character',id:owner.characterId}:undefined;
  if(recipe.recipeKey!==line.speechRecipeKey||!recordedPronunciationBaseCompatible(recipe,base,expectedOwner,{type:'script',id:script.chapterId,chapterId:script.chapterId,lineId:line.id}))return false;
  const bytes=await native.operations.verify(operation);
  return sha256(bytes)===operation.artifact.rawSha256 && sha256(await readAuthorizedAudio(runtime.project,line.audio,{baseline:true}))===operation.artifact.rawSha256;
}

/** Semantic certificate only. The caller MUST independently verify completed
 * operation scope, selection, immutable journal bytes and project raw hash.
 * This is only for explicit historical playback/local pitch, never publication. */
export function recordedPronunciationBaseCompatible(recipe,base,expectedOwner,expectedSource) {
  // No historical fallback for old/unproven certificates. No-match behavior is
  // left to PR 1's strict native proof, not guessed from a missing snapshot.
  if (!recipe.pronunciationSnapshot || typeof recipe.pronunciationBaseStyle!=='string' || !recipe.pronunciationOwner || !same(recipe.pronunciationOwner,expectedOwner)) return false;
  const source=recipe.pronunciationSnapshot.source;
  if (!source || ['type','id','chapterId','lineId'].some(key=>source[key]!==expectedSource[key]) || source.digest!==sourceDigest(recipe.synthesisText)) return false;
  const occurrences=recipe.pronunciationSnapshot.occurrences;
  if (!Array.isArray(occurrences) || !occurrences.length || occurrences.length>10000) return false;
  const clean=value=>value.normalize('NFC').trim().replace(/\s+/gu,' '),directives=new Map();
  for (const occurrence of occurrences) {
    if (occurrence.state!=='approved' || !Number.isSafeInteger(occurrence.start) || !Number.isSafeInteger(occurrence.end) || occurrence.start<0 || occurrence.end<=occurrence.start || occurrence.end>recipe.synthesisText.length || typeof occurrence.surface!=='string' || typeof occurrence.readAs!=='string' || recipe.synthesisText.slice(occurrence.start,occurrence.end)!==occurrence.surface) return false;
    const directive={term:clean(occurrence.surface),readAs:clean(occurrence.readAs),...(occurrence.articulation?.trim()?{articulation:clean(occurrence.articulation)}:{})};
    directives.set(JSON.stringify(directive),directive);
  }
  const ordered=[...directives.values()].sort((a,b)=>a.term<b.term?-1:a.term>b.term?1:JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (compilePronunciationStyle(recipe.pronunciationBaseStyle,{status:'ready',directives:ordered})!==recipe.effectiveStyle) return false;
  for (const key of ['projectId','provider','model','location','cloudProject','voice','sourceText','synthesisText']) if (recipe[key]!==base[key]) return false;
  if (recipe.pronunciationBaseStyle!==base.effectiveStyle || recipeIdentity(recipe)!==recipe.recipeKey) return false;
  return true;
}
