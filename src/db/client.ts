import { drizzle } from 'drizzle-orm/expo-sqlite';
import { openDatabaseSync } from 'expo-sqlite';

import * as schema from './schema';

const sqlite = openDatabaseSync('ytcurator.db', { enableChangeListener: true });

export const db = drizzle(sqlite, { schema });

// No nativo o banco já abre de forma síncrona; a versão web (client.web.ts) precisa esperar o Worker.
export async function prepareDatabase(): Promise<void> {}
export { schema };
