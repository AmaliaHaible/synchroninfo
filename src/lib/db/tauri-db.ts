import Database from '@tauri-apps/plugin-sql';
import type { Db } from './db';
import { migrate } from './schema';

/** Öffnet die App-Datenbank (Datei im App-Config-Verzeichnis) und migriert sie. */
export async function openTauriDb(): Promise<Db> {
  const database = await Database.load('sqlite:synchroninfo.db');
  const db: Db = {
    async execute(sql, params = []) {
      const result = await database.execute(sql, params);
      return { lastInsertId: result.lastInsertId ?? 0, rowsAffected: result.rowsAffected };
    },
    select<T>(sql: string, params: unknown[] = []) {
      return database.select<T[]>(sql, params);
    }
  };
  await migrate(db);
  return db;
}
