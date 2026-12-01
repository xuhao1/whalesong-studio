// SPDX-License-Identifier: LGPL-3.0-or-later
// Pure, synchronous speech compilation. No credentials, network, storage or DSP.
import { createHash } from 'node:crypto';

export const MODEL = 'gemini-3.8-flash-tts';
export const LOCATION = 'global';
export const MAX_BODY_BYTES = 7500;
export const STOCK_VOICES = Object.freeze('Zephyr Puck Charon Kore Fenrir Leda Orus Aoede Callirrhoe Autonoe Enceladus Iapetus Umbriel Algieba Despina Erinome Algenib Rasalgethi Laomedeia Achernar Alnilam Schedar Gacrux Pulcherrima Achird Zubenelgenubi Vindemiatrix Sadachbia Sadaltager Sulafat'.split(' '));
const own = (object, key) => Object.hasOwn(object, key);
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const fail = () => { throw new TypeError('Invalid speech recipe'); };

function record(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail();
  return value;
}
export function validateUnicode(value) {
  if (typeof value !== 'string') fail();
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail();
    } else if (code >= 0xdc00 && code <= 0xdfff) fail();
  }
  return value;
}
export function canonical(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(validateUnicode(value));
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonical).join(',') + ']';
  record(value);
  return '{' + Object.keys(value).sort().map(key => canonical(key) + ':' + canonical(value[key])).join(',') + '}';
}
export function validateCloudProject(value) {
  validateUnicode(value);
  if (/\s/u.test(value) || !/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[1-9][0-9]{5,19})$/.test(value)) fail();
  return value;
}
function scopeId(value) {
  validateUnicode(value);
  if (!value.trim() || Buffer.byteLength(value) > 512 || /[\u0000-\u001f\u007f]/u.test(value)) fail();
  return value;
}
const fields = ['text', 'pace', 'emotion', 'intensity', 'accent', 'pronunciation'];
const scalars = ['pace', 'emotion', 'intensity', 'accent'];
export function validateDeliverySpec(value) {
  record(value);
  if (Object.keys(value).some(key => !fields.includes(key))) fail();
  const copy = {};
  for (const key of Object.keys(value)) {
    const text = validateUnicode(value[key]);
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) fail();
    if (key === 'pace' && !['slower', 'natural', 'faster'].includes(text)) fail();
    if (key === 'intensity' && !['restrained', 'moderate', 'strong'].includes(text)) fail();
    copy[key] = text;
  }
  return copy;
}
export function validateLineDelivery(value) {
  record(value);
  if (Object.keys(value).some(key => !['mode', 'value'].includes(key)) || !['inherit', 'append', 'replace'].includes(value.mode)) fail();
  const copy = { mode: value.mode };
  if (own(value, 'value')) copy.value = validateDeliverySpec(value.value);
  // An inherit operation must not silently discard authored directions.
  if (value.mode === 'inherit' && copy.value && Object.keys(copy.value).length) fail();
  return copy;
}

function validateRequest(recipe) {
  record(recipe);
  if (recipe.provider !== undefined && recipe.provider !== 'gemini-cloud') fail();
  if (recipe.model !== undefined && recipe.model !== MODEL) fail();
  if (recipe.location !== undefined && recipe.location !== LOCATION) fail();
  if (!STOCK_VOICES.includes(recipe.voice)) fail();
  validateUnicode(recipe.synthesisText);
  validateUnicode(recipe.effectiveStyle);
  if (!recipe.synthesisText.trim()) fail();
  if (Buffer.byteLength(recipe.synthesisText) > MAX_BODY_BYTES || Buffer.byteLength(recipe.effectiveStyle) > MAX_BODY_BYTES) fail();
}
export function cloudBody(recipe) {
  validateRequest(recipe);
  const body = {
    contents: [{ role: 'user', parts: [{ text: recipe.synthesisText, speechMetadata: { style: recipe.effectiveStyle } }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: recipe.voice } } },
  };
  if (Buffer.byteLength(encodeCloudBody(body)) > MAX_BODY_BYTES) fail();
  return body;
}
// Python's default JSON separators preserve the bridge's conservative byte limit.
// This is an encoder, not a validator; callers accept only cloudBody output.
export function encodeCloudBody(value) {
  if (Array.isArray(value)) return '[' + value.map(encodeCloudBody).join(', ') + ']';
  if (value && typeof value === 'object') {
    record(value);
    return '{' + Object.keys(value).map(key => JSON.stringify(validateUnicode(key)) + ': ' + encodeCloudBody(value[key])).join(', ') + '}';
  }
  return canonical(value);
}
export function recipeIdentity(recipe) {
  return digest(canonical({
    identitySchema: 1,
    projectId: scopeId(recipe.projectId),
    provider: 'gemini-cloud',
    cloudProject: validateCloudProject(recipe.cloudProject),
    location: LOCATION,
    model: MODEL,
    request: cloudBody(recipe),
  }));
}
export function legacyBridgeFingerprint(body) {
  record(body);
  const keys = Object.keys(body).sort();
  if (canonical(keys) !== canonical(['direction', 'model', 'text', 'voice'])) fail();
  // Exact four-string Python json.dumps(sort_keys=True, ensure_ascii=False).
  const json = '{' + keys.map(key => JSON.stringify(key) + ': ' + JSON.stringify(validateUnicode(body[key]))).join(', ') + '}';
  return digest(json);
}

/**
 * Defaults are {instructions?: string, delivery?: DeliverySpec}. profile is the
 * already effective character profile; narrator is used only without profile.
 * No annotation/tag support: synthesisText is always byte-for-byte sourceText.
 * Returned provenance is private preview data, never a public reader DTO.
 */
export function compileDelivery(input = {}) {
  record(input);
  const line = input.lineDelivery !== undefined ? validateLineDelivery(input.lineDelivery) : { mode: 'inherit' };
  const fragments = [];
  const helpers = {};
  const provenance = [];
  const warnings = [];
  const seen = new Set();
  function fragment(text, source, field) {
    validateUnicode(text);
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) fail();
    const compare = text.normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (!compare || seen.has(compare)) return;
    seen.add(compare);
    fragments.push({ text, source, field });
  }
  function layer(defaults, source) {
    record(defaults);
    if (defaults.instructions !== undefined) fragment(defaults.instructions, source, 'instructions');
    const spec = defaults.delivery !== undefined ? validateDeliverySpec(defaults.delivery) : {};
    if (own(spec, 'text')) fragment(spec.text, source, 'text');
    if (own(spec, 'pronunciation')) fragment(spec.pronunciation, source, 'pronunciation');
    for (const field of scalars) if (own(spec, field)) helpers[field] = { field, source, value: spec[field] };
  }
  // Validate inherited state even for replace: bad saved state must not hide.
  for (const defaults of [input.projectDefaults, input.profile, input.narrator]) {
    if (defaults !== undefined) {
      record(defaults);
      if (defaults.instructions !== undefined) validateUnicode(defaults.instructions);
      if (defaults.delivery !== undefined) validateDeliverySpec(defaults.delivery);
    }
  }
  if (line.mode !== 'replace') {
    if (input.projectDefaults !== undefined) layer(input.projectDefaults, 'project');
    if (input.profile !== undefined) layer(input.profile, 'character');
    else if (input.narrator !== undefined) layer(input.narrator, 'narrator');
  }
  if (line.mode !== 'inherit') layer({ delivery: line.value ?? {} }, 'line');
  const labels = { project: 'Project', character: 'Character', narrator: 'Narrator', line: 'Line' };
  const pieces = fragments.map(item => {
    provenance.push({ ...item, value: item.text });
    return fragments.length === 1 ? item.text : `${labels[item.source]}: ${item.text}`;
  });
  const pace = { slower: 'Slightly slower delivery.', natural: 'Natural delivery.', faster: 'Slightly faster delivery.' };
  for (const field of scalars) {
    const helper = helpers[field];
    if (!helper || !helper.value.trim()) continue;
    provenance.push({ ...helper });
    pieces.push(field === 'pace' ? pace[helper.value]
      : field === 'emotion' ? `Emotional tone: ${helper.value}.`
      : field === 'intensity' ? `Intensity: ${helper.value}.`
      : `Accent/dialect: ${helper.value}.`);
  }
  const effectiveStyle = pieces.join('\n');
  // Non-blocking heuristic only; never interpret or rewrite arbitrary prose.
  if (/\b(?:slower|slow)\b/iu.test(effectiveStyle) && /\b(?:faster|fast)\b/iu.test(effectiveStyle)) warnings.push('potential_conflicting_pace_prose');
  if (Buffer.byteLength(effectiveStyle) > MAX_BODY_BYTES) fail();
  return { effectiveStyle, provenance, warnings };
}

export function resolveSpeechRecipe(input) {
  record(input);
  const sourceText = validateUnicode(input.sourceText);
  if (!sourceText.trim() || Buffer.byteLength(sourceText) > MAX_BODY_BYTES) fail();
  if (own(input, 'synthesisText') && input.synthesisText !== sourceText) fail();
  const { effectiveStyle, provenance, warnings } = compileDelivery(input);
  const recipe = {
    schemaVersion: 1, compilerVersion: 1,
    projectId: scopeId(input.projectId), provider: 'gemini-cloud',
    model: input.model ?? MODEL, location: input.location ?? LOCATION,
    cloudProject: validateCloudProject(input.cloudProject), voice: input.voice,
    sourceText, synthesisText: sourceText, effectiveStyle, provenance, warnings,
  };
  if (input.provider !== undefined && input.provider !== recipe.provider) fail();
  recipe.recipeKey = recipeIdentity(recipe);
  return recipe;
}
