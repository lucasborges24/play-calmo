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

export function prepareDatabase(): Promise<void> {
  preparing ??= openDatabaseAsync('ytcurator.db', { enableChangeListener: true }).then(
    (sqlite) => {
      instance = drizzle(sqlite, { schema });
    },
  );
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
