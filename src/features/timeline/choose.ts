import { and, desc, eq, isNull, max } from 'drizzle-orm';

import { db, schema } from '@/db/client';
import type { Video } from '@/db/schema';

import { getOrCreateTodayPlan } from './planner';

export type DurationFilter = 'all' | 'short' | 'medium' | 'long';

export const DURATION_FILTERS: readonly { label: string; value: DurationFilter }[] = [
  { label: 'Todas', value: 'all' },
  { label: 'Até 10 min', value: 'short' },
  { label: '10–30 min', value: 'medium' },
  { label: '+30 min', value: 'long' },
];

// Só o que a tela usa: a descrição de 2,4 mil vídeos passava de 3 MB por consulta.
export type ChooseVideo = Pick<
  Video,
  'channelId' | 'durationSeconds' | 'publishedAt' | 'thumbnailUrl' | 'title' | 'videoId'
>;

export type ChooseCandidate = ChooseVideo & { channelTitle: string };

export type ChooseFilters = {
  channelId: string | null;
  duration: DurationFilter;
  search: string;
};

// Consultas separadas por tabela: o useLiveQuery do drizzle só reage a mudanças na
// tabela principal da consulta, então juntar tudo num JOIN deixaria a tela desatualizada.

export function getChooseVideosQuery() {
  return db
    .select({
      channelId: schema.videos.channelId,
      durationSeconds: schema.videos.durationSeconds,
      publishedAt: schema.videos.publishedAt,
      thumbnailUrl: schema.videos.thumbnailUrl,
      title: schema.videos.title,
      videoId: schema.videos.videoId,
    })
    .from(schema.videos)
    .where(and(isNull(schema.videos.watchedAt), isNull(schema.videos.excludedAt)))
    .orderBy(desc(schema.videos.publishedAt));
}

export function getChooseChannelsQuery() {
  return db
    .select({
      channelId: schema.subscriptions.channelId,
      isActive: schema.subscriptions.isActive,
      title: schema.subscriptions.title,
    })
    .from(schema.subscriptions);
}

function matchesDuration(seconds: number, filter: DurationFilter) {
  switch (filter) {
    case 'short':
      return seconds <= 10 * 60;
    case 'medium':
      return seconds > 10 * 60 && seconds <= 30 * 60;
    case 'long':
      return seconds > 30 * 60;
    default:
      return true;
  }
}

function normalize(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function buildChooseCandidates(params: {
  channels: readonly { channelId: string; isActive: boolean; title: string }[];
  filters: ChooseFilters;
  plannedVideoIds: ReadonlySet<string>;
  videos: readonly ChooseVideo[];
}): ChooseCandidate[] {
  const activeChannels = new Map(
    params.channels
      .filter((channel) => channel.isActive)
      .map((channel) => [channel.channelId, channel.title]),
  );
  const terms = normalize(params.filters.search).split(/\s+/).filter(Boolean);

  return params.videos.flatMap((video) => {
    const channelTitle = activeChannels.get(video.channelId);

    if (channelTitle === undefined || params.plannedVideoIds.has(video.videoId)) {
      return [];
    }
    if (params.filters.channelId && video.channelId !== params.filters.channelId) {
      return [];
    }
    if (!matchesDuration(video.durationSeconds, params.filters.duration)) {
      return [];
    }
    if (terms.length > 0) {
      const haystack = normalize(`${video.title} ${channelTitle}`);
      if (!terms.every((term) => haystack.includes(term))) {
        return [];
      }
    }

    return [{ ...video, channelTitle }];
  });
}

export type ChannelCount = { channelId: string; count: number; title: string };

// Canais que têm vídeo na lista, os com mais vídeos primeiro (empate: ordem alfabética).
export function countCandidatesByChannel(candidates: readonly ChooseCandidate[]): ChannelCount[] {
  const counts = new Map<string, ChannelCount>();
  for (const candidate of candidates) {
    const current = counts.get(candidate.channelId);
    if (current) {
      current.count += 1;
    } else {
      counts.set(candidate.channelId, {
        channelId: candidate.channelId,
        count: 1,
        title: candidate.channelTitle,
      });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

export function fitsInBudget(params: {
  plannedSeconds: number;
  targetMinutes: number;
  videoSeconds: number;
}) {
  // mesma folga de 5% do planejador automático
  return params.plannedSeconds + params.videoSeconds <= Math.ceil(params.targetMinutes * 60 * 1.05);
}

export async function addToToday(videoId: string): Promise<void> {
  const { planId } = await getOrCreateTodayPlan();
  const existing = await db
    .select({ id: schema.dailyPlanVideos.id })
    .from(schema.dailyPlanVideos)
    .where(
      and(eq(schema.dailyPlanVideos.planId, planId), eq(schema.dailyPlanVideos.videoId, videoId)),
    )
    .limit(1);

  if (existing[0]) {
    await db
      .update(schema.dailyPlanVideos)
      .set({ removedAt: null })
      .where(eq(schema.dailyPlanVideos.id, existing[0].id));
    return;
  }

  const [last] = await db
    .select({ position: max(schema.dailyPlanVideos.position) })
    .from(schema.dailyPlanVideos)
    .where(eq(schema.dailyPlanVideos.planId, planId));

  await db.insert(schema.dailyPlanVideos).values({
    planId,
    position: (last?.position ?? -1) + 1,
    videoId,
  });
}
