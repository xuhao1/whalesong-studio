// SPDX-License-Identifier: LGPL-3.0-or-later
// Explicit offline CLI. No discovery, activation, synthesis or credential reads.
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SpeechJournal } from './journal.mjs';
import { dryRunLegacy, importLegacy } from './migration.mjs';

export function migrateSnapshots(args) {
  const options = {};
  for (let at = 0; at < args.length; at++) {
    const key = args[at];
    if (key === '--confirm-quiesced') { options.quiesced = true; continue; }
    if (!['--bridge', '--quota', '--state'].includes(key) || !args[at + 1] || args[at + 1].startsWith('--')) throw new Error('Use --bridge SNAPSHOT --quota SNAPSHOT --state PRIVATE_DIRECTORY --confirm-quiesced');
    if (options[key]) throw new Error('Duplicate migration option');
    options[key] = resolve(args[++at]);
  }
  if (!options.quiesced || !options['--bridge'] || !options['--quota'] || !options['--state']) throw new Error('Explicit paths and stopped legacy dispatchers are required');
  const manifest = dryRunLegacy({ bridgePath: options['--bridge'], quotaPath: options['--quota'] });
  mkdirSync(options['--state'], { recursive: true, mode: 0o700 });
  const journal = new SpeechJournal({ path: join(options['--state'], 'journal.sqlite'), initialize: true });
  try { return { ...importLegacy(journal, manifest), fenced: journal.status().fenced }; }
  finally { journal.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(migrateSnapshots(process.argv.slice(2)))); }
  catch { console.error('Offline speech migration failed. Check explicit snapshots, permissions and stopped dispatchers; native synthesis remains unchanged.'); process.exitCode = 1; }
}
