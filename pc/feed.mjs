// Busca de vídeos novos feita pelo serviço local do PC, sem depender da aba aberta.
//
// O app manda a lista de canais ativos (POST /feed/channels). O serviço busca os envios mais
// recentes de cada canal nos horários de FEED_HOURS, e também ao subir se perdeu um horário
// com o PC desligado. Os vídeos ficam num arquivo, numerados em ordem (seq); o app importa só
// o que veio depois do último seq que já viu (GET /feed/videos?since=N).
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const FEED_HOURS = [6, 11, 16, 21];
const YT_BASE = 'https://www.googleapis.com/youtube/v3/';
const LATEST_PER_CHANNEL = 5;
const CONCURRENCY = 16;
const DETAILS_BATCH = 50;
const KEEP_DAYS = 14;
const MAX_KNOWN_IDS = 50_000;
const DESCRIPTION_MAX = 1_000;

function emptyState() {
  return { channels: [], knownIds: [], lastError: null, lastRunAt: null, seq: 0, videos: [] };
}

export function isoDurationToSeconds(iso) {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  if (!match) return 0;
  const [, days, hours, minutes, seconds] = match.map((part) => Number(part ?? 0));
  return days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
}

// Horário agendado mais recente até `now` (hoje ou ontem).
export function latestSlotBefore(now, hours = FEED_HOURS) {
  const candidates = [];
  for (const dayOffset of [0, -1]) {
    for (const hour of hours) {
      const slot = new Date(now);
      slot.setDate(slot.getDate() + dayOffset);
      slot.setHours(hour, 0, 0, 0);
      if (slot.getTime() <= now.getTime()) candidates.push(slot.getTime());
    }
  }
  return Math.max(...candidates);
}

export function isRunDue(lastRunAt, now = new Date()) {
  return !lastRunAt || lastRunAt < latestSlotBefore(now);
}

function pickThumbnail(thumbnails = {}) {
  return (
    thumbnails.maxres?.url ??
    thumbnails.standard?.url ??
    thumbnails.high?.url ??
    thumbnails.medium?.url ??
    thumbnails.default?.url ??
    null
  );
}

export function parseVideo(item) {
  const videoId = item?.id?.trim();
  const snippet = item?.snippet ?? {};
  const publishedAt = Date.parse(snippet.publishedAt ?? '');
  const channelId = snippet.channelId?.trim();
  const durationSeconds = isoDurationToSeconds(item?.contentDetails?.duration?.trim());
  if (!videoId || !channelId || Number.isNaN(publishedAt)) return null;
  // Live acontecendo agora (ou agendada) ainda não tem duração: fica para a próxima busca.
  if (snippet.liveBroadcastContent && snippet.liveBroadcastContent !== 'none') return null;
  return {
    channelId,
    description: snippet.description?.trim().slice(0, DESCRIPTION_MAX) || null,
    durationSeconds,
    publishedAt,
    thumbnailUrl: pickThumbnail(snippet.thumbnails),
    title: snippet.title?.trim() || 'Vídeo sem título',
    videoId,
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export function createFeed({ configDir, getAccessToken, fetchImpl = fetch, log = console }) {
  const stateFile = join(configDir, 'feed.json');
  let state = null;
  let running = null;

  async function load() {
    if (state) return state;
    try {
      state = { ...emptyState(), ...JSON.parse(await readFile(stateFile, 'utf8')) };
    } catch {
      state = emptyState();
    }
    return state;
  }

  async function save() {
    const tmp = `${stateFile}.tmp`;
    await writeFile(tmp, JSON.stringify(state));
    await rename(tmp, stateFile);
  }

  async function youtube(path, params, token) {
    const url = new URL(path, YT_BASE);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) {
      const error = new Error(`YouTube ${path} ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async function runNow() {
    await load();
    if (state.channels.length === 0) {
      return { added: 0, errors: ['Nenhum canal ativo recebido do app ainda.'] };
    }

    const { accessToken } = await getAccessToken();
    const errors = [];
    const known = new Set(state.knownIds);

    const latestIds = await mapLimit(state.channels, CONCURRENCY, async (channel) => {
      try {
        const data = await youtube(
          'playlistItems',
          {
            maxResults: String(LATEST_PER_CHANNEL),
            part: 'contentDetails',
            playlistId: channel.uploadsPlaylistId,
          },
          accessToken,
        );
        return (data.items ?? []).map((item) => item.contentDetails?.videoId).filter(Boolean);
      } catch (error) {
        errors.push(`[${channel.title ?? channel.channelId}] ${error.message}`);
        return [];
      }
    });

    const newIds = [...new Set(latestIds.flat())].filter((videoId) => !known.has(videoId));
    const batches = [];
    for (let index = 0; index < newIds.length; index += DETAILS_BATCH) {
      batches.push(newIds.slice(index, index + DETAILS_BATCH));
    }

    const details = await mapLimit(batches, CONCURRENCY, async (ids) => {
      try {
        const data = await youtube(
          'videos',
          { id: ids.join(','), maxResults: String(DETAILS_BATCH), part: 'snippet,contentDetails' },
          accessToken,
        );
        return data.items ?? [];
      } catch (error) {
        errors.push(`[detalhes] ${error.message}`);
        return null; // lote falhou: esses IDs ficam para a próxima busca
      }
    });

    const fetchedAt = Date.now();
    const added = [];
    details.forEach((items, batchIndex) => {
      if (items === null) return;
      const waiting = new Set(
        items
          .filter((item) => (item.snippet?.liveBroadcastContent ?? 'none') !== 'none')
          .map((item) => item.id),
      );
      // Vídeo privado ou apagado não volta na resposta: também conta como visto.
      for (const videoId of batches[batchIndex]) if (!waiting.has(videoId)) known.add(videoId);
      for (const video of items.map(parseVideo).filter(Boolean)) {
        state.seq += 1;
        added.push({ ...video, fetchedAt, seq: state.seq });
      }
    });

    const cutoff = fetchedAt - KEEP_DAYS * 86_400_000;
    state.videos = [...state.videos.filter((video) => video.fetchedAt >= cutoff), ...added];
    state.knownIds = [...known].slice(-MAX_KNOWN_IDS);
    state.lastRunAt = fetchedAt;
    state.lastError = errors.length > 0 ? errors.slice(0, 20).join(' | ') : null;
    await save();
    log.log(
      `[play-calmo] busca: ${state.channels.length} canais, ${added.length} vídeos novos, ${errors.length} erros`,
    );
    return { added: added.length, errors };
  }

  // Uma busca por vez: quem chama durante uma busca espera a mesma.
  function run() {
    running ??= runNow().finally(() => {
      running = null;
    });
    return running;
  }

  async function tick() {
    await load();
    if (running || state.channels.length === 0 || !isRunDue(state.lastRunAt)) return;
    try {
      await run();
    } catch (error) {
      state.lastError = error.message;
      log.warn(`[play-calmo] busca agendada falhou: ${error.message}`);
    }
  }

  return {
    async setChannels(channels) {
      await load();
      state.channels = channels
        .filter(
          (channel) =>
            typeof channel?.channelId === 'string' &&
            typeof channel?.uploadsPlaylistId === 'string',
        )
        .map(({ channelId, title, uploadsPlaylistId }) => ({
          channelId,
          title: String(title ?? ''),
          uploadsPlaylistId,
        }));
      await save();
      void tick();
      return { channels: state.channels.length };
    },
    async videosSince(since) {
      await load();
      return {
        lastError: state.lastError,
        lastRunAt: state.lastRunAt,
        running: Boolean(running),
        seq: state.seq,
        videos: state.videos.filter((video) => video.seq > since),
      };
    },
    run,
    start(intervalMs = 60_000) {
      void tick();
      const timer = setInterval(() => void tick(), intervalMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
