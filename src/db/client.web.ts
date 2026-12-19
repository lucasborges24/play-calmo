import { drizzle } from 'drizzle-orm/expo-sqlite';
import { openDatabaseAsync } from 'expo-sqlite';

import * as schema from './schema';

// No web o expo-sqlite roda num Worker que ainda está carregando o wasm quando os
// módulos são avaliados; uma abertura síncrona nesse momento estoura o timeout
// interno ("Sync operation timeout"). Por isso o banco é aberto de forma assíncrona
// em prepareDatabase() e `db` só passa a responder depois disso.

type Database = ReturnType<typeof drizzle<typeof schema>>;

let instance: Database | null = null;
let preparing: Promise<void> | null = null;

const LOCK_NAME = 'play-calmo-db';
const LOCK_TIMEOUT_MS = 15_000;
const MOVED_PAGE = '/outra-aba.html';

let lockAcquired: Promise<void> | null = null;

// O SQLite do navegador (OPFS) aceita um único dono, e o expo-sqlite só solta o arquivo
// quando a página morre. A aba mais nova assume: ela avisa as outras pelo BroadcastChannel,
// a dona troca para uma página de aviso (o que encerra o Worker e solta o arquivo) e a
// trava do navegador (Web Locks) passa para a aba nova. Recarregar cai no mesmo caminho.
function acquireTabLock(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return Promise.resolve();
  }

  lockAcquired ??= new Promise<void>((resolve, reject) => {
    const channel =
      typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(LOCK_NAME);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), LOCK_TIMEOUT_MS);

    navigator.locks
      .request(LOCK_NAME, { mode: 'exclusive', signal: abort.signal }, () => {
        clearTimeout(timer);
        if (channel) {
          channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
            if (event.data?.type === 'takeover') {
              window.location.replace(MOVED_PAGE);
            }
          };
        }
        resolve();
        return new Promise<never>(() => {}); // segura até a página sair
      })
      .catch(() => {
        clearTimeout(timer);
        channel?.close();
        lockAcquired = null;
        reject(
          new Error(
            'O Play Calmo está aberto em outra aba que não respondeu. Feche a outra aba e tente de novo.',
          ),
        );
      });

    channel?.postMessage({ type: 'takeover' });
  });

  return lockAcquired;
}

export function prepareDatabase(): Promise<void> {
  preparing ??= acquireTabLock()
    .then(() => openDatabaseAsync('ytcurator.db', { enableChangeListener: true }))
    .then((sqlite) => {
      instance = drizzle(sqlite, { schema });
    });
  preparing.catch(() => {
    preparing = null;
  });
  return preparing;
}

export const db = new Proxy({} as Database, {
  get(_target, property) {
    if (!instance) {
      throw new Error('Banco local ainda não preparado: aguarde prepareDatabase().');
    }
    const value = Reflect.get(instance, property, instance) as unknown;
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(instance)
      : value;
  },
});

export { schema };
