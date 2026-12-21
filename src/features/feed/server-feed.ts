import { eq } from 'drizzle-orm';

import { db, schema } from '@/db/client';
import { finishJobRun, startJobRun } from '@/db/queries/job-runs';
import { getSettings } from '@/db/queries/settings';
import type { JobRunTrigger, NewVideo } from '@/db/schema';

// No PC quem busca vídeos novos é o serviço local (pc/feed.mjs), nos horários dele ou quando
// o botão pede. O app só importa o que chegou desde o último `seq` visto.

export type FeedVideo = {
  channelId: string;
  description: string | null;
  durationSeconds: number;
  fetchedAt: number;
  publishedAt: number;
  seq: number;
  thumbnailUrl: string | null;
  title: string;
  videoId: string;
};

type FeedResponse = {
  lastError: string | null;
  lastRunAt: number | null;
  running: boolean;
  seq: number;
  videos: FeedVideo[];
};

const CURSOR_KEY = 'play-calmo-feed-seq';
const INSERT_CHUNK = 200;

export function toVideoRows(
  videos: readonly FeedVideo[],
  params: { activeChannelIds: ReadonlySet<string>; addedAt: number; minDurationSeconds: number },
): NewVideo[] {
  return videos
    .filter(
      (video) =>
        params.activeChannelIds.has(video.channelId) &&
        video.durationSeconds >= params.minDurationSeconds,
    )
    .map((video) => ({
      addedAt: params.addedAt,
      channelId: video.channelId,
      description: video.description,
      durationSeconds: video.durationSeconds,
      excludedAt: null,
      publishedAt: video.publishedAt,
      source: 'subscription',
      thumbnailUrl: video.thumbnailUrl,
      title: video.title,
      videoId: video.videoId,
      watchedAt: null,
    }));
}

function readCursor() {
  const value = Number(globalThis.localStorage?.getItem(CURSOR_KEY) ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function writeCursor(value: number) {
  globalThis.localStorage?.setItem(CURSOR_KEY, String(value));
}

async function postJson(path: string, body?: unknown) {
  const response = await fetch(path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`Serviço local respondeu ${response.status} em ${path}`);
  }
  return response.json() as Promise<unknown>;
}

export async function pushActiveChannels(
  channels: readonly { channelId: string; title: string; uploadsPlaylistId: string }[],
) {
  await postJson('/feed/channels', { channels });
}

let importing: Promise<number> | null = null;

// Importa os vídeos novos do serviço. Devolve quantos entraram no banco.
export function importServerFeed(): Promise<number> {
  importing ??= (async () => {
    let since = readCursor();
    let response = await fetch(`/feed/videos?since=${since}`);
    if (!response.ok) throw new Error(`Serviço local respondeu ${response.status} em /feed/videos`);
    let feed = (await response.json()) as FeedResponse;

    if (feed.seq < since) {
      // O arquivo do serviço recomeçou: importa tudo o que ele tem.
      since = 0;
      response = await fetch('/feed/videos?since=0');
      feed = (await response.json()) as FeedResponse;
    }

    const [settings, activeRows] = await Promise.all([
      getSettings(),
      db
        .select({ channelId: schema.subscriptions.channelId })
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.isActive, true)),
    ]);
    const rows = toVideoRows(feed.videos, {
      activeChannelIds: new Set(activeRows.map((row) => row.channelId)),
      addedAt: Date.now(),
      minDurationSeconds: settings.minDurationSeconds,
    });

    const before = await db.$count(schema.videos);
    db.transaction((tx) => {
      for (let index = 0; index < rows.length; index += INSERT_CHUNK) {
        tx.insert(schema.videos)
          .values(rows.slice(index, index + INSERT_CHUNK))
          .onConflictDoNothing({ target: schema.videos.videoId })
          .run();
      }
      if (feed.lastRunAt) {
        tx.update(schema.settings)
          .set({ lastJobRunAt: feed.lastRunAt })
          .where(eq(schema.settings.id, 1))
          .run();
      }
    });
    const after = await db.$count(schema.videos);

    writeCursor(feed.seq);
    return after - before;
  })().finally(() => {
    importing = null;
  });
  return importing;
}

// O botão "Buscar vídeos novos": pede a busca ao serviço e importa o resultado.
export async function refreshFromServer(trigger: JobRunTrigger) {
  const runId = await startJobRun(trigger);
  try {
    const result = (await postJson('/feed/refresh')) as { added: number; errors: string[] };
    const videosAdded = await importServerFeed();
    await finishJobRun(runId, {
      errorMessage:
        result.errors.length > 0 ? result.errors.join(' | ').slice(0, 2_000) : undefined,
      subsProcessed: 0,
      videosAdded,
    });
    return { errors: result.errors, videosAdded };
  } catch (error) {
    await finishJobRun(runId, {
      errorMessage: error instanceof Error ? error.message : String(error),
      subsProcessed: 0,
      videosAdded: 0,
    });
    throw error;
  }
}
