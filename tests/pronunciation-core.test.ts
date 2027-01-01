// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Project } from '../src/core/project'
import { JobManager } from '../src/core/jobs'
import { commandPronunciations, readPronunciations, proposePronunciations } from '../src/core/pronunciation/store.mjs'
import { queryPronunciations, bufferRolePronunciations } from '../src/core/pronunciation/agents.mjs'
import { resolvePronunciations } from '../src/core/pronunciation/resolve.mjs'
import { sourceDigest } from '../src/core/pronunciation/sources.mjs'
import { resolvePronunciationRecipe } from '../src/core/pronunciation/speech.mjs'
import { resolveSpeechRecipe, cloudBody } from '../src/core/speech/recipe.mjs'
import { scanPronunciations, listPronunciationOccurrences } from '../src/core/pronunciation/scan.mjs'
import { preparePronunciationChoice, guardPronunciationProvider } from '../src/core/pronunciation/providers.mjs'
import { previewPronunciationImport, importPronunciations, exportPronunciations } from '../src/core/pronunciation/portable.mjs'
import { commonTermText, uncommonPronunciationParts } from '../src/core/pronunciation/discovery-policy.mjs'
import type { PronunciationEntry } from '../src/core/pronunciation/dto'
import type { TtsProvider } from '../src/core/media/tts'

let root: string, project: Project
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'pronunciation-source-')); project = await Project.create(join(root, 'book'), {title: 'Synthetic', language: 'en'}) })
afterEach(async () => { project.dispose(); expect(dirname(root)).toBe(tmpdir()); await rm(root, {recursive: true, force: true}) })
const owner = {kind: 'owner'} as const
const agent = {kind: 'agent', role: 'analyst'} as const
async function active(extra: Partial<PronunciationEntry> = {}) {
  const result = await commandPronunciations(project, {action: 'save', expectedEditorialRevision: 0, entry: {spelling: 'Zyrr', state: 'active', options: [{id: 'reading', state: 'approved', readAs: 'Zeerr'}], defaultOptionId: 'reading', ...extra}}, owner)
  return result.document.entries.find(e => e.id === result.changedEntryIds[0]!)!
}

describe('canonical authority and source lifecycle', () => {
  it('missing dictionary does not create a file; corrupt data fails closed', async () => {
    expect((await readPronunciations(project)).revision).toBe(0)
    expect(await project.files.readText(project.path('bible', 'pronunciation.json'))).toBeUndefined()
    await project.files.writeAtomic(project.path('bible', 'pronunciation.json'), '{broken')
    await expect(readPronunciations(project)).rejects.toMatchObject({code: 'pronunciation/corrupt'})
  })
  it('owner CAS has one winner and agents cannot approve', async () => {
    const entry = await active()
    const results = await Promise.allSettled(['A', 'B'].map(readAs => commandPronunciations(project, {action: 'save', expectedEditorialRevision: 1, entry: {...entry, options: [{id: 'reading', state: 'approved', readAs}]}}, owner)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    await expect(commandPronunciations(project, {action: 'ignore', id: entry.id, expectedEditorialRevision: 2}, agent)).rejects.toMatchObject({code: 'pronunciation/authority'})
    await expect(proposePronunciations(project, [{spelling: 'Zyrr', reason: 'review', options: [{id: 'x', state: 'approved', readAs: 'A'}]}], agent)).rejects.toMatchObject({code: 'pronunciation/authority'})
  })
  it('proposal evidence cannot overwrite owner default or undo Ignore', async () => {
    const entry = await active()
    await proposePronunciations(project, [{spelling: 'Zyrr', reason: 'new evidence', options: [{id: 'alternative', state: 'proposed', readAs: 'Zair'}]}], agent)
    const result = await commandPronunciations(project, {action: 'save', expectedEditorialRevision: 1, entry}, owner)
    expect(result.document.entries[0]!.options).toHaveLength(2)
    expect(result.document.entries[0]!.defaultOptionId).toBe('reading')
    await commandPronunciations(project, {action: 'ignore', id: entry.id, expectedEditorialRevision: 2}, owner)
    const ignored = await proposePronunciations(project, [{spelling: 'Zyrr', reason: 'again'}], agent)
    expect(ignored.ignored).toBe(1)
    expect(ignored.document.entries[0]!.state).toBe('ignored')
  })
  it('saved manuscript is unchanged and discovery creates only candidates with exact spans', async () => {
    const chapter = await project.addChapter({title: 'Arrival'})
    await project.saveChapterText(chapter.id, 'Zyrr entered the living-room.')
    const source = await project.chapterText(chapter.id)
    const entries = (await readPronunciations(project)).entries
    expect(entries.map(e => e.spelling)).toEqual(['Zyrr'])
    expect(entries[0]!.state).toBe('candidate')
    const ref = entries[0]!.sourceRefs[0]!
    expect(source.slice(ref.start, ref.end)).toBe('Zyrr')
    expect(ref.digest).toBe(sourceDigest(source))
    await scanPronunciations(project)
    expect(await project.chapterText(chapter.id)).toBe(source)
  })
  it('rename discovers new spelling without approving it; deletion leaves typed orphans', async () => {
    const person = await project.saveCharacter({name: 'Zyrr'})
    const entry = await active({entities: [{type: 'character', id: person.id}]})
    await project.saveCharacter({id: person.id, name: 'Qyrrith'})
    const next = await readPronunciations(project)
    expect(next.entries.find(e => e.spelling === 'Qyrrith')?.state).toBe('candidate')
    expect(next.entries.find(e => e.id === entry.id)?.forms.map(f => f.text)).toEqual(['Zyrr'])
    await project.deleteCharacter(person.id)
    expect((await readPronunciations(project)).entries.find(e => e.id === entry.id)?.links).toContainEqual({type: 'character', id: person.id, status: 'orphaned'})
  })
  it('world merge repoints exact typed links without changing the reading', async () => {
    const first = await project.saveWorld({name: 'Zyrrith', category: 'location'})
    const second = await project.saveWorld({name: 'Qyrrith', category: 'location'})
    const entry = await active({entities: [{type: 'world', id: second.id}]})
    await project.mergeWorld(first.id, [second.id])
    const current = (await readPronunciations(project)).entries.find(e => e.id === entry.id)!
    expect(current.entities).toEqual([{type: 'world', id: first.id}])
    expect(current.options[0]!.readAs).toBe('Zeerr')
  })
  it('job sources and hand-ins publish only after the complete successful job', async () => {
    const chapter = await project.addChapter({title: 'Arrival'}), jobs = new JobManager()
    const run = jobs.start({kind: 'write', title: 'synthetic', project: project.root, origin: 'user'}, async job => {
      await bufferRolePronunciations(project, job, 'director', [{spelling: 'Zyrr', reason: 'obscure', options: [{id: 'proposal', state: 'proposed', readAs: 'Zeerr'}]}])
      await project.saveChapterText(chapter.id, 'Zyrr arrived.')
      expect((await readPronunciations(project)).entries).toHaveLength(0)
    })
    await run.done
    expect(jobs.get(run.id)?.status).toBe('done')
    const entry = (await readPronunciations(project)).entries[0]!
    expect(entry.state).toBe('candidate')
    expect(entry.options[0]!.state).toBe('proposed')
    expect(entry.sourceRefs[0]!.digest).toBeTruthy()
  })
  it.each(['failure', 'cancellation'])('discard pronunciation proposals on whole-job %s', async mode => {
    const chapter = await project.addChapter({title: 'Arrival'}), jobs = new JobManager()
    const run = jobs.start({kind: 'write', title: 'synthetic', project: project.root, origin: 'user'}, async job => {
      await project.saveChapterText(chapter.id, 'Zyrr arrived.')
      await bufferRolePronunciations(project, job, 'director', [{spelling: 'Zyrr', reason: 'obscure'}])
      if (mode === 'cancellation') jobs.cancel(job.id)
      else throw new Error('synthetic failure after save')
    })
    await expect(run.done).rejects.toThrow()
    expect((await readPronunciations(project)).entries).toHaveLength(0)
  })
  it('literal role query is bounded to twelve exact saved-source anchors', async () => {
    const chapter = await project.addChapter({title: 'Arrival'})
    await project.saveChapterText(chapter.id, Array(20).fill('Zyrr').join(' '))
    const result = await queryPronunciations(project, 'Zyrr')
    expect(result.sourceRefs).toHaveLength(12)
    await expect(queryPronunciations(project, 'x'.repeat(161))).rejects.toMatchObject({code: 'pronunciation/invalid'})
  })
  it('occurrences count manuscript and script separately, never speaker labels', async () => {
    const chapter = await project.addChapter({title: 'Arrival'})
    await project.saveChapterText(chapter.id, 'Zyrr arrived.')
    await project.saveAudioScript({schema: 1, chapterId: chapter.id, textHash: 'synthetic', cues: [], lines: [{id: 'one', kind: 'narration', text: 'Zyrr arrived.'}, {id: 'two', kind: 'dialogue', speakerName: 'Zyrr', text: 'Ordinary speech.'}], updatedAt: new Date().toISOString()})
    const result = await listPronunciationOccurrences(project)
    expect(result.counts.script).toBe(1)
    expect(result.counts.manuscript).toBe(1)
  })
})

describe('actual-word matching and source-preserving speech', () => {
  it('links identify mentions, not the voice owner', async () => {
    const person = await project.saveCharacter({name: 'Zyrr'})
    const entry = await active({entities: [{type: 'character', id: person.id}]})
    for (const speaker of [{type: 'narrator', id: 'narrator'} as const, {type: 'character', id: 'another'} as const]) {
      const resolved = resolvePronunciations({text: 'Zyrr arrived.', entries: [entry], context: {speaker}})
      expect(resolved.directives).toEqual([{term: 'Zyrr', readAs: 'Zeerr'}])
      expect(resolvePronunciations({text: 'I arrived.', entries: [entry], context: {speaker}}).directives).toEqual([])
    }
    expect(resolvePronunciations({text: 'Zyrr', entries: [{...entry, matching: {scope: 'entity-only'}}], context: {speaker: {type: 'character', id: person.id}}}).directives).toEqual([])
  })
  it('no-match is the identical recipe; matched style is metadata and source text is untouched', async () => {
    await active()
    const recipe = resolveSpeechRecipe({projectId: project.root, cloudProject: 'synthetic-cloud', voice: 'Kore', sourceText: 'Plain words.'})
    expect((await resolvePronunciationRecipe(project, recipe)).recipe).toBe(recipe)
    const base = resolveSpeechRecipe({projectId: project.root, cloudProject: 'synthetic-cloud', voice: 'Kore', sourceText: 'Zyrr arrived.'})
    const result = await resolvePronunciationRecipe(project, base)
    expect(result.recipe?.sourceText).toBe('Zyrr arrived.')
    expect(result.recipe?.synthesisText).toBe('Zyrr arrived.')
    expect(JSON.stringify(cloudBody(result.recipe!))).toContain('speechMetadata')
    expect(result.recipe?.effectiveStyle).toContain('"Zyrr" as "Zeerr"')
    expect(result.recipe?.recipeKey).not.toBe(base.recipeKey)
  })
  it('editorial metadata does not change request identity', async () => {
    const entry = await active(), base = resolveSpeechRecipe({projectId: project.root, cloudProject: 'synthetic-cloud', voice: 'Kore', sourceText: 'Zyrr'})
    const first = await resolvePronunciationRecipe(project, base)
    await commandPronunciations(project, {action: 'save', expectedEditorialRevision: 1, entry: {...entry, options: [{...entry.options[0]!, editorialNotes: 'Only a note.'}]}}, owner)
    const second = await resolvePronunciationRecipe(project, base)
    expect(second.recipe?.recipeKey).toBe(first.recipe?.recipeKey)
  })
  it.each(['qwen-realtime', 'qwen-audiogen', 'dashscope'] as const)('matched unsupported %s fails before provider call', async providerKind => {
    await active(); let calls = 0
    const provider: TtsProvider = {kind: providerKind, async synthesize() { calls++; throw new Error('must not call') }}
    const guarded = guardPronunciationProvider(project, {provider: providerKind, model: 'unsupported'}, provider)
    await expect(guarded.synthesize({text: 'Zyrr', voice: 'synthetic'})).rejects.toMatchObject({code: 'pronunciation/provider-unsupported'})
    expect(calls).toBe(0)
  })
  it('supported legacy direction keeps the exact text and is prepared before reference work', async () => {
    await active()
    const choice = await preparePronunciationChoice(project, {provider: 'openai', model: 'gpt-4o-mini-tts'}, {voice: 'alloy', direction: 'Quiet.'}, 'Zyrr arrived.')
    expect(choice.direction).toContain('Quiet.')
    expect(choice.direction).toContain('"Zyrr" as "Zeerr"')
  })
  it('portable import preview writes nothing and import requires dictionary CAS', async () => {
    await active()
    const document = await exportPronunciations(project), path = project.path('bible', 'pronunciation.json'), before = await readFile(path)
    const preview = await previewPronunciationImport(project, document, {onConflict: 'keep'})
    expect(preview.ready).toBe(true)
    expect(await readFile(path)).toEqual(before)
    await expect(importPronunciations(project, document, {onConflict: 'keep', expectedRevision: 999}, owner)).rejects.toMatchObject({code: 'pronunciation/conflict'})
  })
  it.each(['living-room', "couldn't", 'peppermint-striped', 'Final editorial check'])('ordinary vocabulary %s is not a discovery candidate', term => {
    expect(commonTermText(term)).toBe(true)
    expect(uncommonPronunciationParts(term)).toEqual([])
  })
  it('invented spelling retains its exact Unicode offsets', () => {
    const text = '🜁 Zyrr arrived.', parts = uncommonPronunciationParts(text)
    expect(parts[0]!.spelling).toBe('Zyrr')
    expect(text.slice(parts[0]!.start, parts[0]!.end)).toBe('Zyrr')
  })
})
