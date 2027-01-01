// SPDX-License-Identifier: LGPL-3.0-or-later
import {afterEach, beforeEach, expect, it} from 'vitest'
import {mkdtemp, rm} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {tmpdir} from 'node:os'
import {Project} from '../src/core/project'
import {JobManager} from '../src/core/jobs'
import {SealedFiles} from '../src/core/util/vault'
import {bufferRolePronunciations} from '../src/core/pronunciation/agents.mjs'
import {commandPronunciations, readPronunciations} from '../src/core/pronunciation/store.mjs'

let root: string
const opened: Project[]=[]
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'pronunciation-atomic-'))})
afterEach(async()=>{for(const project of opened.splice(0))project.dispose();expect(dirname(root)).toBe(tmpdir());await rm(root,{recursive:true,force:true})})
async function book(label: string, sealed=false): Promise<Project> {
  const path=join(root,label)
  const project=sealed?Reflect.construct(Project,[path,new SealedFiles(path,Buffer.alloc(32,7))]) as Project:await Project.create(path,{title:'Synthetic',language:'en'})
  if(sealed){await project.writeDoc(project.path('novel.json'),{schema:1,id:'synthetic',title:'Synthetic',language:'en'});await project.writeDoc(project.path('outline.json'),{schema:1,volumes:[{id:'v1',title:'Volume',chapters:[]}],threads:[]})}
  opened.push(project)
  return project
}
const dictionary=(project: Project)=>project.path('bible','pronunciation.json')
const owner={kind:'owner'} as const

it.each([false,true])('cancellation during the final actual dictionary write rolls back original absence (sealed=%s)',async sealed=>{
  const project=await book('a',sealed),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  const write=project.writeDoc.bind(project);let jobId='',writes=0
  project.writeDoc=async(path,value,notify)=>{await write(path,value,notify);if(path===dictionary(project)){writes++;jobs.cancel(jobId)}}
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async job=>{
    jobId=job.id
    await bufferRolePronunciations(project,job,'director',[{spelling:'Zyrr',reason:'First exact role',options:[{id:'first',state:'proposed',readAs:'Zeerr'}]}])
    await bufferRolePronunciations(project,job,'analyst',[{spelling:'Qyrrith',reason:'Second exact role'}])
    await project.saveChapterText(chapter.id,'Zyrr met Qyrrith.')
  })
  await expect(run.done).rejects.toThrow()
  expect(writes).toBe(1)
  expect(jobs.get(run.id)?.status).toBe('cancelled')
  expect(await project.files.exists(dictionary(project))).toBe(false)
  expect((await readPronunciations(project)).entries).toEqual([])
})

it('failed post-write publication restores exact existing owner-approved and ignored bytes',async()=>{
  const project=await book('a'),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  await commandPronunciations(project,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Zyrr',state:'active',defaultOptionId:'o',options:[{id:'o',state:'approved',readAs:'Zeerr'}]}},owner)
  await commandPronunciations(project,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Qyrrith',state:'ignored'}},owner)
  const before=await project.files.readText(dictionary(project)),write=project.writeDoc.bind(project)
  project.writeDoc=async(path,value,notify)=>{await write(path,value,notify);if(path===dictionary(project))throw new Error('synthetic post-rename failure')}
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async job=>{
    await bufferRolePronunciations(project,job,'director',[{spelling:'Zyrr',reason:'New evidence'},{spelling:'Qyrrith',reason:'Cannot reopen Ignore'}])
    await project.saveChapterText(chapter.id,'Zyrr met Qyrrith.')
  })
  await expect(run.done).rejects.toThrow('post-rename')
  expect(await project.files.readText(dictionary(project))).toBe(before)
})

it.each(['before-write','after-write'])('second-project %s failure restores ALL project dictionaries',async failure=>{
  const first=await book('a'),second=await book('b',true),jobs=new JobManager()
  const a=await first.addChapter({title:'Arrival'}),b=await second.addChapter({title:'Arrival'})
  const write=second.writeDoc.bind(second)
  second.writeDoc=async(path,value,notify)=>{
    if(path===dictionary(second)&&failure==='before-write')throw new Error('synthetic second-project failure')
    await write(path,value,notify)
    if(path===dictionary(second)&&failure==='after-write')throw new Error('synthetic second-project failure')
  }
  const run=jobs.start({kind:'write',title:'synthetic',project:first.root,origin:'user'},async()=>{
    await first.saveChapterText(a.id,'Zyrr arrived.')
    await second.saveChapterText(b.id,'Qyrrith arrived.')
  })
  await expect(run.done).rejects.toThrow('second-project')
  expect(await first.files.readText(dictionary(first))).toBeUndefined()
  expect(await second.files.readText(dictionary(second))).toBeUndefined()
})

it('later-project prepare corruption causes zero commits in every project',async()=>{
  const first=await book('a'),second=await book('b'),jobs=new JobManager()
  const a=await first.addChapter({title:'Arrival'}),b=await second.addChapter({title:'Arrival'})
  await second.files.writeAtomic(dictionary(second),'{broken')
  let writes=0
  for(const project of [first,second]){const write=project.writeDoc.bind(project);project.writeDoc=async(path,value,notify)=>{if(path===dictionary(project))writes++;await write(path,value,notify)}}
  const run=jobs.start({kind:'write',title:'synthetic',project:first.root,origin:'user'},async()=>{await first.saveChapterText(a.id,'Zyrr arrived.');await second.saveChapterText(b.id,'Qyrrith arrived.')})
  await expect(run.done).rejects.toMatchObject({code:'pronunciation/corrupt'})
  expect(writes).toBe(0)
  expect(await first.files.readText(dictionary(first))).toBeUndefined()
  expect(await second.files.readText(dictionary(second))).toBe('{broken')
})

it('concurrent owner CAS waits through rollback and is never clobbered',async()=>{
  const project=await book('a'),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  const initial=await commandPronunciations(project,{action:'save',expectedEditorialRevision:0,entry:{spelling:'Zyrr',state:'active',defaultOptionId:'o',options:[{id:'o',state:'approved',readAs:'Zeerr'}]}},owner),entry=initial.document.entries[0]!
  const write=project.writeDoc.bind(project);let jobId='',triggered=false,ownerWrite: ReturnType<typeof commandPronunciations> | undefined
  project.writeDoc=async(path,value,notify)=>{
    await write(path,value,notify)
    if(path===dictionary(project)&&!triggered){triggered=true;ownerWrite=commandPronunciations(project,{action:'save',expectedEditorialRevision:entry.editorialRevision,entry:{...entry,options:[{id:'o',state:'approved',readAs:'Owner chosen reading'}]}},owner);jobs.cancel(jobId)}
  }
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async job=>{jobId=job.id;await bufferRolePronunciations(project,job,'director',[{spelling:'Zyrr',reason:'Must roll back'}]);await project.saveChapterText(chapter.id,'Zyrr arrived.')})
  await expect(run.done).rejects.toThrow()
  expect(ownerWrite).toBeDefined()
  await ownerWrite
  const current=(await readPronunciations(project)).entries.find(e=>e.id===entry.id)!
  expect(current.options[0]?.readAs).toBe('Owner chosen reading')
  expect(current.editorialRevision).toBe(entry.editorialRevision+1)
  expect(current.proposals).toEqual([])
})

it('cancellation during staged proposal validation performs zero canonical writes',async()=>{
  const project=await book('a'),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  const write=project.writeDoc.bind(project),read=project.chapterText.bind(project);let jobId='',reads=0,writes=0
  project.writeDoc=async(path,value,notify)=>{if(path===dictionary(project))writes++;await write(path,value,notify)}
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async job=>{
    jobId=job.id
    await bufferRolePronunciations(project,job,'director',[{spelling:'Zyrr',reason:'First role batch'}])
    await project.saveChapterText(chapter.id,'Zyrr arrived.')
    project.chapterText=async id=>{reads++;if(reads===3)jobs.cancel(jobId);return read(id)}
  })
  await expect(run.done).rejects.toThrow()
  expect(reads).toBeGreaterThanOrEqual(3)
  expect(writes).toBe(0)
  expect(await project.files.readText(dictionary(project))).toBeUndefined()
})

it('saved source changing during dictionary filesystem commit rolls the entire publication back',async()=>{
  const project=await book('a'),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  const write=project.writeDoc.bind(project);let changed=false
  project.writeDoc=async(path,value,notify)=>{
    await write(path,value,notify)
    if(path===dictionary(project)&&!changed){changed=true;await project.writeFile(`manuscript/${chapter.id}.md`,'Qyrrith left.\n')}
  }
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async()=>{await project.saveChapterText(chapter.id,'Zyrr arrived.')})
  await expect(run.done).rejects.toMatchObject({code:'pronunciation/source'})
  expect(await project.files.readText(dictionary(project))).toBeUndefined()
})

it('successful atomic batches retain each exact role and saved-source provenance',async()=>{
  const project=await book('a'),chapter=await project.addChapter({title:'Arrival'}),jobs=new JobManager()
  const run=jobs.start({kind:'write',title:'synthetic',project:project.root,origin:'user'},async job=>{
    for(const role of ['director','analyst'])await bufferRolePronunciations(project,job,role,[{spelling:'Zyrr',reason:role+' fixture evidence'}])
    await project.saveChapterText(chapter.id,'Zyrr arrived.')
  })
  await run.done
  const entry=(await readPronunciations(project)).entries[0]!
  expect(entry.proposals.map(e=>e.role)).toEqual(expect.arrayContaining(['director','analyst','local-scan']))
  for(const evidence of entry.proposals){expect(evidence.jobId).toBe(run.id);expect(evidence.sourceRefs?.[0]?.digest).toBeTruthy();expect(evidence.sourceRefs?.[0]?.surface).toBe('Zyrr')}
  expect(entry.state).toBe('candidate')
})
