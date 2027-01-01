// SPDX-License-Identifier: LGPL-3.0-or-later
// Each installation opts in using its own SettingsStore. Never discover another
// application's databases, activation receipts or credentials.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CloudTransport } from './cloud.mjs';
import { MODEL, validateCloudProject } from './recipe.mjs';

/** Authentication only: this SDK never receives synthesis bodies. ADC supports
 * GOOGLE_APPLICATION_CREDENTIALS, workload identity and gcloud user ADC. */
export function adcHeaderSource(loadAuth = () => import('google-auth-library')) {
  let auth;
  return async () => {
    const { GoogleAuth } = await loadAuth();
    auth ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const token = await (await auth.getClient()).getAccessToken();
    if (typeof token?.token !== 'string' || !token.token) throw new Error('speech: credentials unavailable');
    return { authorization: `Bearer ${token.token}` };
  };
}
export function validateNativeCloud(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) || typeof config.enabled !== 'boolean' || Object.keys(config).some(key => !['enabled', 'projectId', 'location', 'model', 'rpm'].includes(key))) throw new TypeError('speech: invalid native Cloud configuration');
  if (config.enabled) validateCloudProject(config.projectId);
  if (config.location !== undefined && config.location !== 'global') throw new TypeError('speech: only verified global schema is supported');
  if (config.model !== undefined && config.model !== MODEL) throw new TypeError('speech: unverified native model schema');
  if (config.rpm !== undefined && (!Number.isInteger(config.rpm) || config.rpm < 1 || config.rpm > 8)) throw new TypeError('speech: RPM must be 1 to 8');
  return config;
}
export async function createNativeSpeech({ config, stateDirectory, getAuthorizationHeaders = adcHeaderSource(), request } = {}) {
  validateNativeCloud(config);
  if (!config.enabled) return undefined;
  const [{ SpeechJournal }, { SpeechOperations }] = await Promise.all([import('./journal.mjs'), import('./operations.mjs')]);
  const root = resolve(stateDirectory);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const marker = join(root, 'initialized');
  const journal = new SpeechJournal({ path: join(root, 'journal.sqlite'), initialize: !existsSync(marker), rpm: config.rpm ?? 8 });
  try {
    if (!existsSync(marker)) writeFileSync(marker, 'Native speech journal initialized\n', { mode: 0o600, flag: 'wx' });
    const state = { journal, cloudProject: config.projectId, config, cutoverRequested: true, credentialsAvailable: false, credentialsChecked: false, close: () => journal.close() };
    const headers = async args => {
      try { const value = await getAuthorizationHeaders(args); state.credentialsAvailable = true; state.credentialsChecked = true; return value; }
      catch { state.credentialsAvailable = false; state.credentialsChecked = true; throw new Error('speech: credentials unavailable'); }
    };
    state.transport = new CloudTransport({ cloudProject: config.projectId, getAuthorizationHeaders: headers, ...(request ? { request } : {}) });
    state.operations = new SpeechOperations({ journal, transport: state.transport, artifactDirectory: join(root, 'recordings') });
    state.checkCredentials = async () => { try { await headers(); } catch {} return state.credentialsAvailable; };
    return state;
  } catch (error) { journal.close(); throw error; }
}
export async function speechStatus(core, runtime, { checkCredentials = false } = {}) {
  const native = await core.ensureNativeSpeech(runtime);
  if (!native) return { enabled: false, providerCalls: 0 };
  if (checkCredentials) await native.checkCredentials();
  return { enabled: true, model: MODEL, location: 'global', projectId: native.cloudProject, rpm: native.config.rpm ?? 8, concurrency: 1, credentialsChecked: native.credentialsChecked, credentialsAvailable: native.credentialsAvailable, ...native.journal.status(), providerCalls: 0 };
}
