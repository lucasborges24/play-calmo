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
const LOCK_TIMEOUT_MS = 8_000;

let lockAcquired: Promise<void> | null = null;

// O SQLite do navegador (OPFS) aceita um único dono por arquivo. Ao recarregar, a página
// nova pode chegar antes de a antiga soltar o arquivo, e uma segunda aba nunca consegue
// abrir. A trava do navegador (Web Locks) é solta quando a página dona morre, então
// esperamos por ela antes de abrir o banco e a seguramos enquanto a página existir.
function acquireTabLock(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return Promise.resolve();
  }

  lockAcquired ??= new Promise<void>((resolve, reject) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), LOCK_TIMEOUT_MS);

    navigator.locks
      .request(LOCK_NAME, { mode: 'exclusive', signal: abort.signal }, () => {
        clearTimeout(timer);
        resolve();
        return new Promise<never>(() => {}); // segura até a página fechar
      })
      .catch(() => {
        clearTimeout(timer);
        lockAcquired = null;
        reject(new Error('O Play Calmo já está aberto em outra aba. Feche a outra aba e tente de novo.'));
      });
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
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

export { schema };
