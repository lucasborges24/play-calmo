import { toVideoRows, type FeedVideo } from './server-feed';

jest.mock('@/db/client', () => ({ db: {}, schema: {} }));
jest.mock('@/db/queries/job-runs', () => ({}));
jest.mock('@/db/queries/settings', () => ({}));

function feedVideo(videoId: string, channelId: string, durationSeconds: number): FeedVideo {
  return {
    channelId,
    description: null,
    durationSeconds,
    fetchedAt: 1,
    publishedAt: 2,
    seq: 1,
    thumbnailUrl: null,
    title: videoId,
    videoId,
  };
}

describe('toVideoRows', () => {
  it('mantém só canais ativos e vídeos acima da duração mínima', () => {
    const rows = toVideoRows(
      [
        feedVideo('a', 'ativo', 600),
        feedVideo('curto', 'ativo', 60),
        feedVideo('b', 'inativo', 600),
      ],
      { activeChannelIds: new Set(['ativo']), addedAt: 99, minDurationSeconds: 181 },
    );
    expect(rows).toEqual([
      expect.objectContaining({
        addedAt: 99,
        channelId: 'ativo',
        source: 'subscription',
        videoId: 'a',
        watchedAt: null,
      }),
    ]);
  });
});
