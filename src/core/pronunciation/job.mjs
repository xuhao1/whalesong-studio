// SPDX-License-Identifier: LGPL-3.0-or-later
import { AsyncLocalStorage } from 'node:async_hooks';
import { flushPronunciationJob, discardPronunciationJob } from './agents.mjs';
const jobs = new AsyncLocalStorage();
/** The outermost actual job owns publication, not a role's partial hand-in. */
export const currentPronunciationJob = () => jobs.getStore();
export async function runPronunciationJob(task, work) {
  const prior = jobs.getStore();
  const jobId = value => value?.job?.id ?? value?.id;
  if (prior && jobId(prior) === jobId(task)) return work();
  return jobs.run(task, async () => {
    try {
      const value = await work();
      if (task.signal?.aborted || task.job?.signal?.aborted) throw task.signal?.reason ?? new Error('pronunciation job cancelled');
      await flushPronunciationJob(task.job ?? task);
      return value;
    } catch (error) {
      discardPronunciationJob(task.job ?? task);
      throw error;
    }
  });
}
