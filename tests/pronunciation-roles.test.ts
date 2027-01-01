// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTestBed, type TestBed } from './support/harness'
import { assign } from '../src/core/crew'
import { readPronunciations } from '../src/core/pronunciation/store.mjs'

let bed: TestBed
beforeEach(async () => { bed = await createTestBed({language: 'en'}); bed.roles.enabled = true })
afterEach(async () => { await bed.cleanup() })

it('an actual crew hand-in buffers suggestions until the enclosing job has saved its source', async () => {
  const chapter = await bed.runtime.project.addChapter({title: 'Arrival'})
  bed.roles.script = async (task, call) => {
    expect(task.rules).toContain('never approve')
    expect(task.rules).toContain('at most 160 characters')
    const known = JSON.parse(await call('pronunciation_dictionary', {action: 'query', query: 'Zyrr'}))
    expect(known.sourceRefs).toEqual([])
    await call('submit_synthetic', {result: {text: 'Zyrr arrived.', pronunciationProposals: [{spelling: 'Zyrr', reason: 'Invented spelling needs review', options: [{id: 'proposed', state: 'proposed', readAs: 'Zeerr'}]}]}})
    return ''
  }
  const run = bed.core.jobs.start({kind: 'write', title: 'synthetic', project: bed.runtime.project.root, origin: 'user'}, async job => {
    const result = await assign<{text: string}>(bed.core, bed.runtime, {origin: 'user', job, signal: job.signal}, {role: 'director', label: 'Synthetic hand-in', tool: 'submit_synthetic', what: 'Saved synthetic words', prompt: 'Write only synthetic fixture text.', validate(raw) { expect(raw).not.toHaveProperty('pronunciationProposals'); return raw as {text: string} }})
    expect((await readPronunciations(bed.runtime.project)).entries).toHaveLength(0)
    await bed.runtime.project.saveChapterText(chapter.id, result.value.text)
    expect((await readPronunciations(bed.runtime.project)).entries).toHaveLength(0)
  })
  await run.done
  const entries = (await readPronunciations(bed.runtime.project)).entries
  expect(entries).toHaveLength(1)
  expect(entries[0]?.state).toBe('candidate')
  expect(entries[0]?.options[0]?.state).toBe('proposed')
  expect(entries[0]?.sourceRefs[0]?.digest).toBeTruthy()
  expect(bed.llm.requests).toHaveLength(0)
})

it('an actual crew tool rejects owner actions and long full-prompt source queries', async () => {
  bed.roles.script = async (_task, call) => {
    await expect(call('pronunciation_dictionary', {action: 'approve', query: 'Zyrr'})).resolves.toContain('query/suggest only')
    const answer = await call('pronunciation_dictionary', {action: 'query', query: 'x'.repeat(161)})
    expect(answer).toContain('bounded text')
    await call('submit_synthetic', {result: {text: 'Plain fixture words.'}})
    return ''
  }
  await assign(bed.core, bed.runtime, {origin: 'user'}, {role: 'analyst', label: 'Synthetic review', tool: 'submit_synthetic', what: 'Synthetic result', prompt: 'Review a fixture.'})
  expect((await readPronunciations(bed.runtime.project)).entries).toHaveLength(0)
})
