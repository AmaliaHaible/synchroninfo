import { describe, expect, it } from 'vitest';
import { commitAddGame } from '$lib/domain/games';
import { createCollection } from '$lib/domain/works';
import type { SourceAdapter, SourceCandidate } from '$lib/sources/types';
import { createTestDb } from '../helpers/test-db';

const GAME_URL = 'https://spielestimmen.de/spiele/professor-layton-und-die-neue-welt-des-dampfes/';

const candidate: SourceCandidate = {
  source: 'spielestimmen',
  url: GAME_URL,
  title: 'Professor Layton und die Neue Welt des Dampfes',
  year: 2025,
  kind: 'spiel',
  versionLabel: null
};

function fakeSpielestimmen() {
  const fetched: string[] = [];
  const adapter: SourceAdapter = {
    id: 'spielestimmen',
    kinds: ['spiel'],
    async search() {
      return [];
    },
    async fetchWork(url) {
      fetched.push(url);
      return {
        title: 'Professor Layton und die Neue Welt des Dampfes',
        year: 2025,
        versionLabel: null,
        credits: [
          {
            roleName: 'Hershel Layton',
            speakerName: 'Bernd Rumpf',
            speakerUrl: null,
            isMain: null,
            position: 0,
            imageUrl: null
          }
        ]
      };
    }
  };
  return { adapters: { spielestimmen: adapter }, fetched };
}

describe('commitAddGame', () => {
  it('commitAddGame creates spiel work and imports', async () => {
    const db = await createTestDb();
    const { adapters, fetched } = fakeSpielestimmen();
    const r = await commitAddGame(db, adapters, candidate, { collection: { newName: 'Layton' }, seen: true });
    expect(r.existing).toBe(false);
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ credits: 1, error: null });
    expect(fetched).toEqual([GAME_URL]);
    const [w] = await db.select<{ type: string; title: string; year: number; seen: number; collection_id: number }>(
      'SELECT type, title, year, seen, collection_id FROM work WHERE id = ?',
      [r.workId]
    );
    expect(w).toMatchObject({ type: 'spiel', title: candidate.title, year: 2025, seen: 1 });
    const cols = await db.select<{ id: number; name: string }>('SELECT id, name FROM collection');
    expect(cols).toEqual([{ id: w.collection_id, name: 'Layton' }]);
    const maps = await db.select<{ source: string; url: string }>(
      'SELECT source, url FROM source_mapping WHERE work_id = ?',
      [r.workId]
    );
    expect(maps).toEqual([{ source: 'spielestimmen', url: GAME_URL }]);
  });

  it('uses an existing collection', async () => {
    const db = await createTestDb();
    const cid = await createCollection(db, 'Layton');
    const { adapters } = fakeSpielestimmen();
    const r = await commitAddGame(db, adapters, candidate, { collection: { existingId: cid }, seen: false });
    const [w] = await db.select<{ collection_id: number }>('SELECT collection_id FROM work WHERE id = ?', [r.workId]);
    expect(w.collection_id).toBe(cid);
  });

  it('game duplicate returns existing work', async () => {
    const db = await createTestDb();
    const { adapters, fetched } = fakeSpielestimmen();
    const first = await commitAddGame(db, adapters, candidate, { collection: null, seen: false });
    const second = await commitAddGame(db, adapters, candidate, { collection: null, seen: false });
    expect(second).toEqual({ workId: first.workId, existing: true, results: [] });
    expect(fetched).toHaveLength(1);
    expect(await db.select('SELECT id FROM work')).toHaveLength(1);
  });

  it('blank newName throws before writing', async () => {
    const db = await createTestDb();
    const { adapters, fetched } = fakeSpielestimmen();
    await expect(
      commitAddGame(db, adapters, candidate, { collection: { newName: '   ' }, seen: false })
    ).rejects.toThrow('Kollektionsname fehlt');
    expect(await db.select('SELECT id FROM work')).toEqual([]);
    expect(await db.select('SELECT id FROM collection')).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
