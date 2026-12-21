import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useMemo } from 'react';

import { db, schema } from '@/db/client';
import { warn as logWarn } from '@/shared/lib/logger';

import { importServerFeed, pushActiveChannels } from './server-feed';

const IMPORT_EVERY_MS = 5 * 60 * 1000;

function importQuietly() {
  importServerFeed().catch((error: unknown) => logWarn('Feed import failed', { error }));
}

// Mantém o serviço local sabendo quais canais buscar e traz para o banco o que ele já buscou.
export function FeedSync() {
  const { data: channels } = useLiveQuery(
    db
      .select({
        channelId: schema.subscriptions.channelId,
        title: schema.subscriptions.title,
        uploadsPlaylistId: schema.subscriptions.uploadsPlaylistId,
      })
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.isActive, true)),
  );
  const key = useMemo(
    () =>
      JSON.stringify([...(channels ?? [])].sort((a, b) => a.channelId.localeCompare(b.channelId))),
    [channels],
  );

  useEffect(() => {
    const list = JSON.parse(key) as {
      channelId: string;
      title: string;
      uploadsPlaylistId: string;
    }[];
    if (list.length === 0) return;
    pushActiveChannels(list)
      .then(importQuietly)
      .catch((error: unknown) => logWarn('Feed channel push failed', { error }));
  }, [key]);

  useEffect(() => {
    importQuietly();
    const timer = setInterval(importQuietly, IMPORT_EVERY_MS);
    const onFocus = () => importQuietly();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return null;
}
