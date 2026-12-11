import type { Db } from '$lib/db/db';

export type SettingKey = 'tvdbApiKey';

export async function getSetting(db: Db, key: SettingKey): Promise<string | null> {
  const rows = await db.select<{ value: string }>('SELECT value FROM setting WHERE key = ?', [key]);
  return rows[0]?.value ?? null;
}

export async function setSetting(db: Db, key: SettingKey, value: string): Promise<void> {
  await db.execute(
    'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}
