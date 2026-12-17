import type { Video } from '@/db/schema';

import { buildChooseCandidates, countCandidatesByChannel, fitsInBudget } from './choose';
import { getPcDailyTargetMinutes } from './plan-mode';

jest.mock('@/db/client', () => ({ db: {}, schema: {} }));
jest.mock('@/db/queries/settings');

function video(videoId: string, channelId: string, title: string, durationSeconds: number): Video {
  return {
    addedAt: 0,
    channelId,
    description: null,
    durationSeconds,
    excludedAt: null,
    publishedAt: 0,
    source: 'subscription',
    thumbnailUrl: null,
    title,
    videoId,
    watchedAt: null,
  };
}

const channels = [
  { channelId: 'futebol', isActive: true, title: 'Canal Futebol' },
  { channelId: 'xadrez', isActive: true, title: 'Xadrez Brasil' },
  { channelId: 'politica', isActive: false, title: 'Cortes Política' },
];

const videos = [
  video('a', 'futebol', 'As notas de cada time', 9 * 60),
  video('b', 'xadrez', 'Abertura siciliana comentada', 25 * 60),
  video('c', 'politica', 'Corte do dia', 8 * 60),
  video('d', 'futebol', 'Mapa do Brasileirão', 45 * 60),
];

const noFilters = { channelId: null, duration: 'all' as const, search: '' };

describe('buildChooseCandidates', () => {
  it('ignora canais desligados e vídeos já no Hoje', () => {
    const result = buildChooseCandidates({ channels, filters: noFilters, plannedVideoIds: new Set(['d']), videos });
    expect(result.map((v) => v.videoId)).toEqual(['a', 'b']);
    expect(result[0]?.channelTitle).toBe('Canal Futebol');
  });

  it('filtra por canal', () => {
    const result = buildChooseCandidates({
      channels,
      filters: { ...noFilters, channelId: 'futebol' },
      plannedVideoIds: new Set(),
      videos,
    });
    expect(result.map((v) => v.videoId)).toEqual(['a', 'd']);
  });

  it('filtra por faixa de duração', () => {
    const pick = (duration: 'short' | 'medium' | 'long') =>
      buildChooseCandidates({ channels, filters: { ...noFilters, duration }, plannedVideoIds: new Set(), videos }).map(
        (v) => v.videoId,
      );
    expect(pick('short')).toEqual(['a']);
    expect(pick('medium')).toEqual(['b']);
    expect(pick('long')).toEqual(['d']);
  });

  it('busca no título e no canal, sem acento e com vários termos', () => {
    const search = (text: string) =>
      buildChooseCandidates({ channels, filters: { ...noFilters, search: text }, plannedVideoIds: new Set(), videos }).map(
        (v) => v.videoId,
      );
    expect(search('brasileirao')).toEqual(['d']);
    expect(search('xadrez siciliana')).toEqual(['b']);
    expect(search('FUTEBOL notas')).toEqual(['a']);
  });
});

describe('fitsInBudget', () => {
  it('aceita até 5% acima da meta e recusa além disso', () => {
    expect(fitsInBudget({ plannedSeconds: 50 * 60, targetMinutes: 60, videoSeconds: 13 * 60 })).toBe(true);
    expect(fitsInBudget({ plannedSeconds: 50 * 60, targetMinutes: 60, videoSeconds: 14 * 60 })).toBe(false);
  });
});

describe('getPcDailyTargetMinutes', () => {
  it('60 min em dia útil e 90 no fim de semana', () => {
    expect(getPcDailyTargetMinutes(new Date(2026, 11, 17))).toBe(60); // quinta
    expect(getPcDailyTargetMinutes(new Date(2026, 11, 19))).toBe(90); // sábado
    expect(getPcDailyTargetMinutes(new Date(2026, 11, 20))).toBe(90); // domingo
  });
});

describe('countCandidatesByChannel', () => {
  it('conta por canal, com os de mais vídeos primeiro', () => {
    const candidates = buildChooseCandidates({ channels, filters: noFilters, plannedVideoIds: new Set(), videos });
    expect(countCandidatesByChannel(candidates)).toEqual([
      { channelId: 'futebol', count: 2, title: 'Canal Futebol' },
      { channelId: 'xadrez', count: 1, title: 'Xadrez Brasil' },
    ]);
  });
});
