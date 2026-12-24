import type { Job } from 'bullmq';

/** Whether the queue gives up on this job if it fails now. */
export function isLastAttempt(job: Job): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}
