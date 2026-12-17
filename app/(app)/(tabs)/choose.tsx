import { Ionicons } from '@expo/vector-icons';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useDeferredValue, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View } from 'react-native';

import { useTodayPlan } from '@/db/queries/daily-plan';
import { useRunJob } from '@/features/jobs/hooks';
import { excludeVideo } from '@/features/timeline/actions';
import {
  addToToday,
  buildChooseCandidates,
  countCandidatesByChannel,
  DURATION_FILTERS,
  fitsInBudget,
  getChooseChannelsQuery,
  getChooseVideosQuery,
  type ChooseCandidate,
  type DurationFilter,
} from '@/features/timeline/choose';
import { getPcDailyTargetMinutes } from '@/features/timeline/plan-mode';
import { getTodayDateString } from '@/features/timeline/planner';
import { secondsToLabel } from '@/shared/lib/duration';
import { useAppTheme } from '@/shared/theme/provider';
import { EmptyState } from '@/shared/ui/empty-state';
import { AppScrollScreen, Panel, ScreenHeader, Tag } from '@/shared/ui/layout';
import { SegmentedControl } from '@/shared/ui/segmented-control';

const MAX_RENDERED = 150;
const CHANNELS_COLLAPSED = 12;

function formatPublished(publishedAt: number) {
  const hours = Math.max(0, Math.round((Date.now() - publishedAt) / 3_600_000));
  if (hours < 1) return 'agora';
  if (hours < 24) return `há ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'ontem' : `há ${days} dias`;
}

function CandidateRow({
  budgetLeftSeconds,
  canAdd,
  onAdd,
  onExclude,
  video,
}: {
  budgetLeftSeconds: number;
  canAdd: boolean;
  onAdd: () => Promise<void>;
  onExclude: () => Promise<void>;
  video: ChooseCandidate;
}) {
  const { theme } = useAppTheme();
  const [pending, setPending] = useState<'add' | 'exclude' | null>(null);

  const run = async (kind: 'add' | 'exclude', action: () => Promise<void>) => {
    if (pending) return;
    setPending(kind);
    try {
      await action();
    } catch {
      Alert.alert('Não deu certo.', 'Tente de novo em instantes.');
    } finally {
      setPending(null);
    }
  };

  return (
    <Panel style={{ borderRadius: 18, elevation: 2, flexDirection: 'row', gap: 14, padding: 12 }}>
      <View style={{ borderRadius: 12, height: 72, overflow: 'hidden', width: 128 }}>
        {video.thumbnailUrl ? (
          <Image contentFit="cover" source={{ uri: video.thumbnailUrl }} style={{ height: '100%', width: '100%' }} />
        ) : (
          <View style={{ backgroundColor: theme.surfaceAlt, flex: 1 }} />
        )}
        <View
          style={{
            backgroundColor: 'rgba(0,0,0,0.72)',
            borderRadius: 6,
            bottom: 4,
            paddingHorizontal: 5,
            paddingVertical: 1,
            position: 'absolute',
            right: 4,
          }}
        >
          <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{secondsToLabel(video.durationSeconds)}</Text>
        </View>
      </View>

      <View style={{ flex: 1, gap: 4, justifyContent: 'center' }}>
        <Text numberOfLines={2} style={{ color: theme.text, fontSize: 15, fontWeight: '700', lineHeight: 20 }}>
          {video.title}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.textSoft, fontSize: 13 }}>
          {video.channelTitle} · {formatPublished(video.publishedAt)}
        </Text>
        {!canAdd ? (
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>
            Não cabe no saldo de hoje (sobram {secondsToLabel(Math.max(0, budgetLeftSeconds))}).
          </Text>
        ) : null}
      </View>

      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8 }}>
        <Pressable
          accessibilityLabel="Excluir da lista"
          disabled={pending !== null}
          onPress={() => void run('exclude', onExclude)}
          style={({ pressed }) => ({
            alignItems: 'center',
            backgroundColor: pressed ? theme.surfaceMuted : theme.surfaceAlt,
            borderRadius: 999,
            height: 40,
            justifyContent: 'center',
            width: 40,
          })}
        >
          {pending === 'exclude' ? (
            <ActivityIndicator color={theme.textSoft} size="small" />
          ) : (
            <Ionicons color={theme.textSoft} name="eye-off-outline" size={18} />
          )}
        </Pressable>
        <Pressable
          accessibilityLabel="Adicionar ao Hoje"
          disabled={!canAdd || pending !== null}
          onPress={() => void run('add', onAdd)}
          style={({ pressed }) => ({
            alignItems: 'center',
            backgroundColor: !canAdd ? theme.surfaceAlt : pressed ? theme.primarySoft : theme.primary,
            borderRadius: 999,
            flexDirection: 'row',
            gap: 6,
            height: 40,
            justifyContent: 'center',
            opacity: canAdd ? 1 : 0.6,
            paddingHorizontal: 14,
          })}
        >
          {pending === 'add' ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Ionicons color={canAdd ? '#fff' : theme.textMuted} name="add" size={18} />
          )}
          <Text style={{ color: canAdd ? '#fff' : theme.textMuted, fontSize: 13, fontWeight: '700' }}>Hoje</Text>
        </Pressable>
      </View>
    </Panel>
  );
}

export default function ChooseScreen() {
  const { theme } = useAppTheme();
  const router = useRouter();
  const runJob = useRunJob();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [duration, setDuration] = useState<DurationFilter>('all');
  const [channelId, setChannelId] = useState<string | null>(null);
  const [showAllChannels, setShowAllChannels] = useState(false);

  const { data: videos } = useLiveQuery(getChooseVideosQuery());
  const { data: channels } = useLiveQuery(getChooseChannelsQuery());
  const { data: today } = useTodayPlan(getTodayDateString());

  const plannedVideos = useMemo(() => today?.videos ?? [], [today]);
  const plannedSeconds = plannedVideos.reduce((sum, video) => sum + video.durationSeconds, 0);
  const targetMinutes = today?.plan.targetMinutes ?? getPcDailyTargetMinutes();
  const budgetLeftSeconds = targetMinutes * 60 - plannedSeconds;

  const plannedIds = useMemo(() => new Set(plannedVideos.map((video) => video.videoId)), [plannedVideos]);
  // Os chips de canal seguem a busca e a duração, mas não o próprio filtro de canal.
  const candidatesAnyChannel = useMemo(
    () =>
      buildChooseCandidates({
        channels: channels ?? [],
        filters: { channelId: null, duration, search: deferredSearch },
        plannedVideoIds: plannedIds,
        videos: videos ?? [],
      }),
    [channels, deferredSearch, duration, plannedIds, videos],
  );
  const candidates = useMemo(
    () =>
      channelId ? candidatesAnyChannel.filter((video) => video.channelId === channelId) : candidatesAnyChannel,
    [candidatesAnyChannel, channelId],
  );
  const channelCounts = useMemo(() => countCandidatesByChannel(candidatesAnyChannel), [candidatesAnyChannel]);
  const visibleChannels = showAllChannels
    ? channelCounts
    : channelCounts.filter((channel, index) => index < CHANNELS_COLLAPSED || channel.channelId === channelId);

  const handleFetch = async () => {
    if (runJob.isPending) return;
    try {
      await runJob.mutateAsync('manual');
    } catch {
      Alert.alert('Não foi possível buscar vídeos novos.', 'Confira o login e tente de novo.');
    }
  };

  return (
    <AppScrollScreen contentContainerStyle={{ alignSelf: 'center', maxWidth: 960, width: '100%' }}>
      <Panel style={{ gap: 16 }}>
        <ScreenHeader
          eyebrow="Escolher"
          subtitle="Vídeos novos dos canais que você acompanha. Você decide o que entra no Hoje."
          title="O que vale o seu tempo?"
          trailing={
            <Pressable
              accessibilityLabel="Buscar vídeos novos"
              disabled={runJob.isPending}
              onPress={() => void handleFetch()}
              style={({ pressed }) => ({
                alignItems: 'center',
                backgroundColor: pressed ? theme.surfaceMuted : theme.surfaceAlt,
                borderRadius: 999,
                height: 48,
                justifyContent: 'center',
                width: 48,
              })}
            >
              {runJob.isPending ? (
                <ActivityIndicator color={theme.text} size="small" />
              ) : (
                <Ionicons color={theme.text} name="refresh" size={20} />
              )}
            </Pressable>
          }
        />
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: theme.textSoft, fontSize: 13, fontWeight: '600' }}>
              Hoje: {secondsToLabel(plannedSeconds)} de {targetMinutes} min
            </Text>
            <Pressable onPress={() => router.navigate('/')}>
              <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '700' }}>
                Ver Hoje ({plannedVideos.length})
              </Text>
            </Pressable>
          </View>
          <View style={{ backgroundColor: theme.surfaceAlt, borderRadius: 999, height: 8, overflow: 'hidden' }}>
            <View
              style={{
                backgroundColor: theme.primary,
                height: '100%',
                width: `${Math.min(100, (plannedSeconds / (targetMinutes * 60)) * 100)}%`,
              }}
            />
          </View>
        </View>
      </Panel>

      <Panel style={{ gap: 14, marginTop: 16 }}>
        <View
          style={{
            alignItems: 'center',
            backgroundColor: theme.surfaceAlt,
            borderRadius: 999,
            flexDirection: 'row',
            gap: 10,
            paddingHorizontal: 16,
          }}
        >
          <Ionicons color={theme.textMuted} name="search" size={18} />
          <TextInput
            accessibilityLabel="Buscar por título ou canal"
            onChangeText={setSearch}
            placeholder="Buscar por título ou canal"
            placeholderTextColor={theme.textMuted}
            style={{ color: theme.text, flex: 1, fontSize: 15, paddingVertical: 12 }}
            value={search}
          />
        </View>
        <SegmentedControl onChange={setDuration} options={DURATION_FILTERS} tone="neutral" value={duration} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Tag active={channelId === null} label="Todos os canais" onPress={() => setChannelId(null)} tone="primary" />
          {visibleChannels.map((channel) => (
            <Tag
              active={channelId === channel.channelId}
              detail={String(channel.count)}
              key={channel.channelId}
              label={channel.title}
              onPress={() => setChannelId(channelId === channel.channelId ? null : channel.channelId)}
              tone="primary"
            />
          ))}
          {channelCounts.length > CHANNELS_COLLAPSED ? (
            <Tag
              label={showAllChannels ? 'Mostrar menos' : `Ver todos (${channelCounts.length})`}
              onPress={() => setShowAllChannels((current) => !current)}
            />
          ) : null}
        </View>
        <Text style={{ color: theme.textMuted, fontSize: 12 }}>
          {candidates.length === 0
            ? 'Nenhum vídeo com esses filtros.'
            : `${candidates.length} vídeo${candidates.length === 1 ? '' : 's'}${
                candidates.length > MAX_RENDERED ? ` (mostrando os ${MAX_RENDERED} mais recentes)` : ''
              }`}
        </Text>
      </Panel>

      <View style={{ gap: 10, marginTop: 16 }}>
        {videos !== undefined && candidates.length === 0 ? (
          <EmptyState
            ctaLabel="Buscar vídeos novos"
            description="Quando os seus canais publicarem algo, aparece aqui para você escolher."
            icon="sparkles-outline"
            onCta={() => void handleFetch()}
            title="Nada novo por aqui"
          />
        ) : (
          candidates.slice(0, MAX_RENDERED).map((video) => (
            <CandidateRow
              budgetLeftSeconds={budgetLeftSeconds}
              canAdd={fitsInBudget({ plannedSeconds, targetMinutes, videoSeconds: video.durationSeconds })}
              key={video.videoId}
              onAdd={() => addToToday(video.videoId)}
              onExclude={() => excludeVideo(video.videoId)}
              video={video}
            />
          ))
        )}
      </View>
    </AppScrollScreen>
  );
}
