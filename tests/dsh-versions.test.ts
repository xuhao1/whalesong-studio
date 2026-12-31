// SPDX-License-Identifier: LGPL-3.0-or-later
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { applyDelegatedPolicy, buildActivationSpec, buildChildMeta, restrictInheritedTools } from '../src/host/roles'
import { workspaceDirs, workspacePath } from '../src/host/service'

/** The `{{variable}}`s a prompt template of the bundle names. */
function variablesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') for (const match of value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) found.add(match[1]!)
  else if (Array.isArray(value)) for (const item of value) variablesIn(item, found)
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) variablesIn(item, found)
  return found
}

describe('the bundle across DSH 0.2.x, 0.3.x and 0.4.x', () => {
  it('names no prompt variable that DSH 0.2.1+ lacks', async () => {
    // DSH 0.2.1 took `{{cwd}}` away (a session's directory is its working-directory service's to say): a prompt that
    // still names it fails every turn before the request. `{{provider}}` and `{{model}}` are in both.
    const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as unknown
    expect([...variablesIn(patch)].filter(name => name !== 'provider' && name !== 'model')).toEqual([])
  })

  it('reads workspace directories from workspace.path (DSH 0.2–0.3) and workspaceRegistry.environments (DSH 0.4+)', () => {
    // DSH 0.2–0.3: directory lives directly on Workspace.path.
    expect(workspacePath(undefined, { id: 'w1', path: '/books/main' })).toBe('/books/main')
    expect(workspaceDirs(undefined, { id: 'w1', path: '/books/main' })).toEqual(['/books/main'])

    // DSH 0.4+: Workspace.path is removed; directories live on the default environment.
    const registry = {
      environments: {
        mainDirectory: (id: string) => {
          if (id === 'env-1') return '/books/main'
          throw new Error('unknown environment')
        },
        get: (id: string) => (id === 'env-1'
          ? { resources: [{ kind: 'dir', path: '/books/main' }, { kind: 'dir', path: '/books/extra' }, { kind: 'other', path: '/ignored' }] }
          : undefined),
      },
    }
    expect(workspacePath(registry, { id: 'w1', defaultEnvironmentId: 'env-1' })).toBe('/books/main')
    expect(workspaceDirs(registry, { id: 'w1', defaultEnvironmentId: 'env-1' })).toEqual(['/books/main', '/books/extra'])
    // Unknown or missing environment never throws and returns no path.
    expect(workspacePath(registry, { id: 'w2', defaultEnvironmentId: 'env-missing' })).toBeUndefined()
    expect(workspaceDirs(registry, { id: 'w2', defaultEnvironmentId: 'env-missing' })).toEqual([])
  })

  it('restricts inherited role tools under both DSH 0.2.x (schemas) and DSH 0.3+/0.4+ (getAll / getRegistration)', () => {
    const calls02: unknown[] = []
    const tools02 = {
      schemas: () => [{ name: 'bash' }, { name: 'web_search' }, { name: 'novel_write' }],
      restrict: (filter: unknown) => { calls02.push(filter) },
    }
    restrictInheritedTools(tools02, {}, { mode: 'none' })
    restrictInheritedTools(tools02, {}, { mode: 'named', names: ['web_search', 'missing'] })
    restrictInheritedTools(tools02, {}, { mode: 'all', except: name => name.startsWith('novel_') })
    expect(calls02).toEqual([
      { allow: [] },
      { allow: ['web_search'] },
      { deny: ['novel_write'] },
    ])

    const calls04: unknown[] = []
    const registered = new Set(['bash', 'web_search', 'novel_write'])
    const tools04 = {
      // Simulate PTC root returning reserved `run_code` beside native tools; `restrict` forbids naming `run_code`.
      getAll: () => [{ name: 'run_code' }, { name: 'bash' }, { name: 'novel_write' }],
      getRegistration: (name: string) => (registered.has(name) ? { name } : undefined),
      restrict: (filter: unknown) => { calls04.push(filter) },
    }
    restrictInheritedTools(tools04, {}, { mode: 'none' })
    restrictInheritedTools(tools04, {}, { mode: 'named', names: ['web_search', 'run_code', 'missing'] })
    restrictInheritedTools(tools04, {}, { mode: 'all', except: name => name === 'run_code' || name.startsWith('novel_') })
    expect(calls04).toEqual([
      { allow: [] },
      { allow: ['web_search'] },
      { deny: ['novel_write'] },
    ])

    // DSH 0.4 deferred AgentToolRegistry inclusions (web_search / web_fetch) are absent from
    // `getRegistration(name, child)` during `setup`, but present in `names(child).restrictable`.
    const calls04Deferred: unknown[] = []
    const tools04Deferred = {
      names: () => ({ restrictable: new Set(['skill', 'web_search', 'web_fetch', 'novel_write', 'run_code']) }),
      getAll: () => [{ name: 'skill' }, { name: 'novel_write' }],
      getRegistration: (name: string) => (name === 'skill' ? { name } : undefined),
      restrict: (filter: unknown) => { calls04Deferred.push(filter) },
    }
    restrictInheritedTools(tools04Deferred, {}, { mode: 'named', names: ['web_search', 'web_fetch', 'skill', 'run_code', 'missing'] })
    restrictInheritedTools(tools04Deferred, {}, { mode: 'all', except: name => name === 'run_code' || name.startsWith('novel_') })
    expect(calls04Deferred).toEqual([
      { allow: ['web_search', 'web_fetch', 'skill'] },
      { deny: ['novel_write'] },
    ])
  })

  it('adapts childSessionMeta, appendDelegatedPolicyOverrides and startActivation across DSH 0.2.x and 0.4.x', () => {
    const parent = { id: 'p1' } as never
    const scope = { id: 'scope' } as never
    const session = { id: 'sess' } as never
    const overrides = { permissionPreset: undefined, sandboxMode: undefined, approvalPolicy: 'never' }

    // childSessionMeta: 4 params in DSH 0.2.x (includes isSeeded), 3 params in DSH 0.2.3+/0.4.x (selectedPreset).
    const seen02Meta: unknown[] = []
    function meta02(a: unknown, b: unknown, c: unknown, _d: unknown) { seen02Meta.push([a, b, c]); return 'm02' }
    const seen04Meta: unknown[] = []
    function meta04(a: unknown, b: unknown, c: unknown) { seen04Meta.push([a, b, c]); return 'm04' }
    expect(buildChildMeta(meta02 as never, parent, 1)).toBe('m02')
    expect(seen02Meta).toEqual([[parent, 1, false]])
    expect(buildChildMeta(meta04 as never, parent, 1)).toBe('m04')
    expect(seen04Meta).toEqual([[parent, 1, undefined]])

    // appendDelegatedPolicyOverrides: 2 params in DSH 0.2.x, 3 params (with childCtx) in DSH 0.3+/0.4.x.
    const seen02Policy: unknown[] = []
    function policy02(a: unknown, b: unknown) { seen02Policy.push([a, b]) }
    const seen04Policy: unknown[] = []
    function policy04(a: unknown, b: unknown, c: unknown) { seen04Policy.push([a, b, c]) }
    applyDelegatedPolicy(policy02 as never, scope, session, overrides)
    applyDelegatedPolicy(policy04 as never, scope, session, overrides)
    expect(seen02Policy).toEqual([[session, overrides]])
    expect(seen04Policy).toEqual([[scope, session, overrides]])

    // startActivation: nested `request` when `listChildren` exists (0.2.1–0.2.2-rc.1), flat otherwise (0.2.2+/0.3+/0.4+).
    const signal = new AbortController().signal
    const baseInput = { provider: 'novel-crew', label: '策划', parent, prompt: [{ type: 'text', text: 'hi' }], agentOptions: { provider: 'p', model: 'm' }, signal, delivery: 'caller' as const }
    const nested = buildActivationSpec({ listChildren: () => [] }, baseInput)
    expect(nested).toEqual({ provider: 'novel-crew', label: '策划', request: { parent, prompt: baseInput.prompt, agentOptions: baseInput.agentOptions }, signal, delivery: 'caller' })
    const flat = buildActivationSpec({}, baseInput)
    expect(flat).toEqual({ provider: 'novel-crew', label: '策划', parent, prompt: baseInput.prompt, agentOptions: baseInput.agentOptions, signal, delivery: 'caller' })
  })

  it('declares broad Node.js (>=20) and DSH (0.2.x–0.4.x) compatibility', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      engines?: { node?: string }
      peerDependencies?: Record<string, string>
    }
    expect(pkg.engines?.node).toBe('>=20')
    expect(pkg.peerDependencies?.['@deepseek-ai/dsh']).toBe('>=0.2.0-rc.2 <0.5.0')
    expect(pkg.peerDependencies?.['@deepseek-ai/dsh-tools']).toBe('>=0.2.0-rc.2 <0.5.0')
    expect(pkg.peerDependencies?.['@deepseek-ai/dsh-subagent']).toBe('>=0.2.0-rc.2 <0.5.0')
  })
})
