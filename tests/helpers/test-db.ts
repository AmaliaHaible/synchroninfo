import BetterSqlite3 from 'better-sqlite3';
import type { Db } from '../../src/lib/db/db';
import { migrate } from '../../src/lib/db/schema';

/** In-Memory-SQLite mit migriertem Schema; gleiche Semantik wie tauri-plugin-sql. */
export async function createTestDb(): Promise<Db> {
  const sqlite = new BetterSqlite3(':memory:');
  const db: Db = {
    async execute(sql, params = []) {
      const result = sqlite.prepare(sql).run(...(params as never[]));
      return { lastInsertId: Number(result.lastInsertRowid), rowsAffected: result.changes };
    },
    async select<T>(sql: string, params: unknown[] = []) {
      return sqlite.prepare(sql).all(...(params as never[])) as T[];
    }
  };
  await migrate(db);
  return db;
}
