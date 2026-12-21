import { refreshFromServer } from '@/features/feed/server-feed';

import type { JobResult, JobTrigger } from './fetch-videos-job';

// No PC a busca roda no serviço local (rápida e agendada); aqui só pedimos e importamos.
export async function runJob(
  trigger: JobTrigger,
  onProgress?: (progress: { current: number; total: number; videosAdded: number }) => void,
): Promise<JobResult> {
  onProgress?.({ current: 0, total: 1, videosAdded: 0 });
  const { errors, videosAdded } = await refreshFromServer(trigger);
  onProgress?.({ current: 1, total: 1, videosAdded });
  return { cancelled: false, errors, subsProcessed: 0, videosAdded };
}
