import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createFeed, isoDurationToSeconds, isRunDue, latestSlotBefore } from './feed.mjs';

const at = (text) => new Date(text);

test('horário mais recente: hoje, ou o último de ontem de madrugada', () => {
  assert.equal(latestSlotBefore(at('2026-12-21T12:30:00')), at('2026-12-21T11:00:00').getTime());
  assert.equal(latestSlotBefore(at('2026-12-21T03:00:00')), at('2026-12-20T21:00:00').getTime());
  assert.equal(latestSlotBefore(at('2026-12-21T06:00:00')), at('2026-12-21T06:00:00').getTime());
});

test('busca devida só se a última foi antes do horário mais recente', () => {
  assert.equal(isRunDue(null, at('2026-12-21T12:30:00')), true);
  assert.equal(isRunDue(at('2026-12-21T10:59:00').getTime(), at('2026-12-21T12:30:00')), true);
  assert.equal(isRunDue(at('2026-12-21T11:05:00').getTime(), at('2026-12-21T12:30:00')), false);
});

test('duração ISO 8601', () => {
  assert.equal(isoDurationToSeconds('PT1H2M3S'), 3723);
  assert.equal(isoDurationToSeconds('PT45S'), 45);
  assert.equal(isoDurationToSeconds('P1DT1M'), 86460);
  assert.equal(isoDurationToSeconds('P0D'), 0);
});

function fakeYouTube(uploads, videos) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url.pathname);
    const json = (body) => ({ ok: true, json: async () => body });
    if (url.pathname.endsWith('/playlistItems')) {
      const ids = uploads[url.searchParams.get('playlistId')] ?? [];
      return json({ items: ids.map((videoId) => ({ contentDetails: { videoId } })) });
    }
    const ids = url.searchParams.get('id').split(',');
    return json({ items: ids.map((id) => videos[id]).filter(Boolean) });
  };
  return { calls, fetchImpl };
}

const video = (id, extra = {}) => ({
  contentDetails: { duration: 'PT10M' },
  id,
  snippet: {
    channelId: 'c1',
    liveBroadcastContent: 'none',
    publishedAt: '2026-12-20T10:00:00Z',
    thumbnails: { high: { url: `https://i.ytimg.com/${id}.jpg` } },
    title: `Vídeo ${id}`,
    ...extra,
  },
});

test('busca: guarda os novos, segura a live e não repete na busca seguinte', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'feed-'));
  const uploads = { UU1: ['a', 'b', 'live', 'privado'] };
  const videos = {
    a: video('a'),
    b: video('b'),
    live: video('live', { liveBroadcastContent: 'live' }),
  };
  const { calls, fetchImpl } = fakeYouTube(uploads, videos);
  const feed = createFeed({
    configDir,
    fetchImpl,
    getAccessToken: async () => ({ accessToken: 't' }),
    log: { log() {}, warn() {} },
  });

  assert.deepEqual(await feed.run(), {
    added: 0,
    errors: ['Nenhum canal ativo recebido do app ainda.'],
  });
  await feed.setChannels([{ channelId: 'c1', title: 'Canal', uploadsPlaylistId: 'UU1' }]);
  await feed.run();

  let result = await feed.videosSince(0);
  assert.deepEqual(
    result.videos.map((item) => item.videoId),
    ['a', 'b'],
  );
  assert.equal(result.videos[0].durationSeconds, 600);
  assert.equal(result.seq, 2);

  // A live acabou: agora vem com duração e entra; a e b não voltam.
  videos.live = video('live', { liveBroadcastContent: 'none' });
  calls.length = 0;
  assert.equal((await feed.run()).added, 1);
  assert.deepEqual(calls.filter((path) => path.endsWith('/videos')).length, 1);
  result = await feed.videosSince(2);
  assert.deepEqual(
    result.videos.map((item) => item.videoId),
    ['live'],
  );
});
