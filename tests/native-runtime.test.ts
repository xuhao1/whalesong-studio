// SPDX-License-Identifier: LGPL-3.0-or-later
import { test, expect } from 'vitest'
import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { createNativeSpeech, adcHeaderSource, validateNativeCloud } from '../src/core/speech/runtime.mjs'
import { SettingsStore, DEFAULT_SETTINGS } from '../src/core/settings'
import { NovelCore } from '../src/core/core'

async function temporary(work: (folder: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'whalesong-native-runtime-'))
  try { await work(folder) } finally {
    expect(dirname(folder)).toBe(tmpdir())
    expect(basename(folder)).toMatch(/^whalesong-native-runtime-/)
    await rm(folder, { recursive: true, force: true })
  }
}
test('fresh native opt-in initializes without legacy receipt, authentication or network', async () => {
  await temporary(async folder => {
    let credentials = 0
    const native = (await createNativeSpeech({ config: { enabled: true, projectId: 'synthetic-project' }, stateDirectory: join(folder, 'state'), getAuthorizationHeaders: async () => { credentials++; throw new Error('offline') }, request: () => { throw new Error('No network allowed') } }))!
    expect(native.journal.status().transmissions).toBe(0)
    expect(native.journal.status().fenced).toBe(false)
    expect(credentials).toBe(0)
    expect(native.credentialsChecked).toBe(false)
    expect(await native.checkCredentials()).toBe(false)
    expect(credentials).toBe(1)
    native.close()
    const reopened = (await createNativeSpeech({ config: { enabled: true, projectId: 'synthetic-project' }, stateDirectory: join(folder, 'state') }))!
    expect(reopened.journal.status().transmissions).toBe(0)
    reopened.close()
    await unlink(join(folder, 'state', 'journal.sqlite'))
    await expect(createNativeSpeech({ config: { enabled: true, projectId: 'synthetic-project' }, stateDirectory: join(folder, 'state') })).rejects.toThrow(/missing/)
  })
})
test('ADC SDK is lazy, scoped to authentication, and credentials are never returned by status', async () => {
  let loads = 0, clients = 0
  const headers = adcHeaderSource(async () => {
    loads++
    return { GoogleAuth: class { constructor(options: any) { expect(options.scopes).toEqual(['https://www.googleapis.com/auth/cloud-platform']) } async getClient() { clients++; return { getAccessToken: async () => ({ token: 'offline-placeholder' }) } } } }
  })
  expect(loads).toBe(0)
  expect(await headers()).toEqual({ authorization: 'Bearer offline-placeholder' })
  expect(clients).toBe(1)
})
test('native settings changes are validated and apply without migration or restart', async () => {
  await temporary(async folder => {
    const settings = new SettingsStore(DEFAULT_SETTINGS, join(folder, 'settings.json'))
    const core = new NovelCore({ settings, credentials: { named: async () => undefined, forEndpoint: async () => undefined }, llm: {} as any })
    try {
      expect(await core.ensureNativeSpeech()).toBeUndefined()
      await settings.update({ tts: { provider: 'gemini', nativeCloud: { enabled: true, projectId: 'synthetic-project' } } })
      expect((await core.ensureNativeSpeech())?.cloudProject).toBe('synthetic-project')
      await expect(core.ttsProvider()).rejects.toThrow(/explicit/)
      await settings.update({ tts: { nativeCloud: { enabled: false } } })
      expect(await core.ensureNativeSpeech()).toBeUndefined()
      await expect(settings.update({ tts: { nativeCloud: { enabled: true, rpm: 9 } } })).rejects.toThrow(/RPM/)
      expect(() => validateNativeCloud({ enabled: true, projectId: 'synthetic-project', model: 'unverified' as any })).toThrow(/schema/)
    } finally { core.dispose() }
  })
})
