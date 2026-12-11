import { describe, it, expect } from 'vitest';
import type { Db } from '$lib/db/db';
import type { MetaHit, TvdbClient } from '$lib/meta/tvdb';
import { EMPTY_IMPORT_ERROR, importMapping, overrideKey, refreshWork } from '$lib/domain/importer';
import { PageStructureError } from '$lib/sources/types';
import type { SourceAdapter, SourceCredit, SourceWorkPage } from '$lib/sources/types';
import { createTestDb } from '../helpers/test-db';

const URL = 'https://www.synchronkartei.de/film/1';

function credit(roleName: string, speakerName: string, n: number, isMain: boolean | null = null): SourceCredit {
  return {
    roleName,
    speakerName,
    speakerUrl: `https://www.synchronkartei.de/sprecher/${n}`,
    isMain,
    position: n,
    imageUrl: null
  };
}

function page(credits: SourceCredit[], versionLabel: string | null = 'Kinofassung'): SourceWorkPage {
  return { title: 'Werk', year: 2000, versionLabel, credits };
}

/** Fake-Adapter, der der Reihe nach die übergebenen Seiten (oder Fehler) liefert. */
function fakeAdapter(...pages: (SourceWorkPage | Error)[]): SourceAdapter {
  let i = 0;
  return {
    id: 'synchronkartei',
    kinds: ['film', 'serie'],
    search: async () => [],
    fetchWork: async () => {
      const next = pages[Math.min(i++, pages.length - 1)];
      if (next instanceof Error) throw next;
      return next;
    }
  };
}

const THREE = [
  credit('Harry Potter', 'Max Felder', 1, true),
  credit('Ron Weasley', 'Patrick Keller', 2),
  credit('Hermine Granger', 'Gabrielle Pietermann', 3)
];

async function setup(db: Db): Promise<{ workId: number; mappingId: number }> {
  const w = await db.execute("INSERT INTO work (type, title) VALUES ('film', 'Werk')");
  const m = await db.execute("INSERT INTO source_mapping (work_id, source, url) VALUES (?, 'synchronkartei', ?)", [
    w.lastInsertId,
    URL
  ]);
  return { workId: w.lastInsertId, mappingId: m.lastInsertId };
}

interface CreditView {
  id: number;
  mapping_id: number | null;
  role: string;
  speaker: string;
  speaker_id: number;
  character_id: number;
  is_main: number;
  hidden: number;
}

async function credits(db: Db, workId: number): Promise<CreditView[]> {
  return db.select<CreditView>(
    `SELECT c.id, c.mapping_id, ch.name AS role, s.name AS speaker, c.speaker_id, c.character_id, c.is_main, c.hidden
     FROM credit c JOIN character ch ON ch.id = c.character_id JOIN speaker s ON s.id = c.speaker_id
     WHERE c.work_id = ? ORDER BY c.mapping_id IS NULL, c.mapping_id, c.position`,
    [workId]
  );
}

async function lastError(db: Db, mappingId: number): Promise<string | null> {
  const rows = await db.select<{ last_error: string | null }>('SELECT last_error FROM source_mapping WHERE id = ?', [
    mappingId
  ]);
  return rows[0].last_error;
}

describe('overrideKey', () => {
  it('normalizes role and speaker', () => {
    expect(overrideKey('  Hermine  Granger ', 'Gabriélle Pietermann')).toEqual({
      roleNorm: 'hermine granger',
      speakerNorm: 'gabrielle pietermann'
    });
  });
});

describe('importMapping', () => {
  it('import creates credits speakers characters', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const result = await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);

    expect(result).toEqual({ mappingId, credits: 3, error: null });
    const rows = await credits(db, workId);
    expect(rows.map((r) => [r.role, r.speaker, r.is_main, r.hidden])).toEqual([
      ['Harry Potter', 'Max Felder', 1, 0],
      ['Ron Weasley', 'Patrick Keller', 0, 0],
      ['Hermine Granger', 'Gabrielle Pietermann', 0, 0]
    ]);
    expect(await db.select('SELECT id FROM speaker')).toHaveLength(3);
    expect(await db.select('SELECT id FROM character')).toHaveLength(3);
    const [mapping] = await db.select<{ version_label: string; last_fetched_at: string; last_error: string | null }>(
      'SELECT version_label, last_fetched_at, last_error FROM source_mapping WHERE id = ?',
      [mappingId]
    );
    expect(mapping.version_label).toBe('Kinofassung');
    expect(mapping.last_fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(mapping.last_error).toBeNull();
  });

  it('refresh replaces scraped credits but keeps manual credits', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const adapter = fakeAdapter(
      page(THREE),
      page([credit('Harry Potter', 'Max Felder', 1, true), credit('Albus Dumbledore', 'Klaus Sonnenschein', 4)])
    );
    await importMapping(db, { synchronkartei: adapter }, mappingId);

    const ch = await db.execute("INSERT INTO character (scope, name, norm_name) VALUES (?, 'Hagrid', 'hagrid')", [
      `w:${workId}`
    ]);
    const sp = await db.execute(
      "INSERT INTO speaker (name, norm_name) VALUES ('Manueller Sprecher', 'manueller sprecher')"
    );
    await db.execute(
      `INSERT INTO credit (work_id, mapping_id, character_id, speaker_id, raw_role, raw_speaker, position)
       VALUES (?, NULL, ?, ?, 'Hagrid', 'Manueller Sprecher', 99)`,
      [workId, ch.lastInsertId, sp.lastInsertId]
    );

    const results = await refreshWork(db, { synchronkartei: adapter }, workId);
    expect(results).toEqual([{ mappingId, credits: 2, error: null }]);
    const rows = await credits(db, workId);
    expect(rows.map((r) => [r.mapping_id, r.role, r.speaker])).toEqual([
      [mappingId, 'Harry Potter', 'Max Felder'],
      [mappingId, 'Albus Dumbledore', 'Klaus Sonnenschein'],
      [null, 'Hagrid', 'Manueller Sprecher']
    ]);
    // gleiche Quelldaten → gleiche Sprecher/Rollen wiederverwendet, verwaiste aufgeräumt
    const speakers = await db.select<{ name: string }>('SELECT name FROM speaker ORDER BY id');
    expect(speakers.map((s) => s.name)).toEqual(['Max Felder', 'Manueller Sprecher', 'Klaus Sonnenschein']);
    const refs = await db.select<{ url: string }>('SELECT url FROM speaker_ref ORDER BY id');
    expect(refs.map((r) => r.url)).toEqual([
      'https://www.synchronkartei.de/sprecher/1',
      'https://www.synchronkartei.de/sprecher/4'
    ]);
  });

  it('refresh keeps user data', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const adapter = fakeAdapter(page(THREE));
    await importMapping(db, { synchronkartei: adapter }, mappingId);
    const scope = `w:${workId}`;

    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES (?, 'hermine granger', 'Hermine')", [
      scope
    ]);
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, hidden)
       VALUES (?, 'synchronkartei', 'ron weasley', 'patrick keller', 1)`,
      [workId]
    );
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, is_main)
       VALUES (?, 'synchronkartei', 'hermine granger', 'gabrielle pietermann', 1)`,
      [workId]
    );
    const [harry] = (await credits(db, workId)).filter((r) => r.role === 'Harry Potter');
    await db.execute('INSERT INTO known_role (character_id, speaker_id) VALUES (?, ?)', [
      harry.character_id,
      harry.speaker_id
    ]);
    await db.execute('UPDATE work SET seen = 1 WHERE id = ?', [workId]);

    await refreshWork(db, { synchronkartei: adapter }, workId);

    const rows = await credits(db, workId);
    expect(rows.map((r) => [r.role, r.speaker, r.is_main, r.hidden])).toEqual([
      ['Harry Potter', 'Max Felder', 1, 0],
      ['Ron Weasley', 'Patrick Keller', 0, 1],
      ['Hermine', 'Gabrielle Pietermann', 1, 0]
    ]);
    const known = await db.select('SELECT 1 FROM known_role WHERE character_id = ? AND speaker_id = ?', [
      harry.character_id,
      harry.speaker_id
    ]);
    expect(known).toHaveLength(1);
    expect(rows[0].character_id).toBe(harry.character_id);
    expect(await db.select('SELECT seen FROM work WHERE id = ?', [workId])).toEqual([{ seen: 1 }]);
    expect(await db.select('SELECT id FROM rename_rule')).toHaveLength(1);
    expect(await db.select('SELECT id FROM credit_override')).toHaveLength(2);
  });

  it('override is_main=0 suppresses a source main role', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, is_main)
       VALUES (?, 'synchronkartei', 'harry potter', 'max felder', 0)`,
      [workId]
    );

    await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);

    const harry = (await credits(db, workId)).find((r) => r.role === 'Harry Potter')!;
    expect(harry.is_main).toBe(0);
    const [raw] = await db.select<{ is_main_source: number }>('SELECT is_main_source FROM credit WHERE id = ?', [
      harry.id
    ]);
    expect(raw.is_main_source).toBe(1);
  });

  it('override speaker correction applied', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const s2 = (
      await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('Richtiger Sprecher', 'richtiger sprecher')")
    ).lastInsertId;
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, speaker_id)
       VALUES (?, 'synchronkartei', 'ron weasley', 'patrick keller', ?)`,
      [workId, s2]
    );

    await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);
    let ron = (await credits(db, workId)).find((r) => r.role === 'Ron Weasley')!;
    expect(ron.speaker_id).toBe(s2);
    expect(ron.speaker).toBe('Richtiger Sprecher');

    // Auch nach erneutem Import bleibt die Korrektur, und der korrigierte Sprecher wird nicht aufgeräumt.
    await refreshWork(db, { synchronkartei: fakeAdapter(page(THREE)) }, workId);
    ron = (await credits(db, workId)).find((r) => r.role === 'Ron Weasley')!;
    expect(ron.speaker_id).toBe(s2);
  });

  it('failed fetch leaves existing credits', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const adapter = fakeAdapter(page(THREE), new PageStructureError('Besetzungstabelle fehlt'));
    await importMapping(db, { synchronkartei: adapter }, mappingId);
    const before = await credits(db, workId);

    const result = await importMapping(db, { synchronkartei: adapter }, mappingId);

    expect(result.mappingId).toBe(mappingId);
    expect(result.credits).toBe(0);
    expect(result.error).toContain('Besetzungstabelle fehlt');
    expect(await credits(db, workId)).toEqual(before);
    expect(await lastError(db, mappingId)).toContain('Besetzungstabelle fehlt');
    const [mapping] = await db.select<{ version_label: string }>(
      'SELECT version_label FROM source_mapping WHERE id = ?',
      [mappingId]
    );
    expect(mapping.version_label).toBe('Kinofassung');
  });

  it('empty page does not wipe existing credits', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const adapter = fakeAdapter(page(THREE), page([]));
    await importMapping(db, { synchronkartei: adapter }, mappingId);
    const before = await credits(db, workId);

    const result = await importMapping(db, { synchronkartei: adapter }, mappingId);

    expect(result).toEqual({ mappingId, credits: 0, error: EMPTY_IMPORT_ERROR });
    expect(await credits(db, workId)).toEqual(before);
    expect(await lastError(db, mappingId)).toBe(EMPTY_IMPORT_ERROR);
  });

  it('first import with empty page is a success', async () => {
    const db = await createTestDb();
    const { mappingId } = await setup(db);

    const result = await importMapping(db, { synchronkartei: fakeAdapter(page([])) }, mappingId);

    expect(result).toEqual({ mappingId, credits: 0, error: null });
    expect(await lastError(db, mappingId)).toBeNull();
  });

  it('missing adapter reports error and keeps credits', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);

    const result = await importMapping(db, {}, mappingId);

    expect(result.error).not.toBeNull();
    expect(await credits(db, workId)).toHaveLength(3);
  });

  it('error after fetch is recorded and refresh continues with other mappings', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const second = (
      await db.execute("INSERT INTO source_mapping (work_id, source, url) VALUES (?, 'synchronkartei', ?)", [
        workId,
        'https://www.synchronkartei.de/film/2'
      ])
    ).lastInsertId;
    await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);
    const before = await credits(db, workId);

    // Erster Credit gültig, zweiter lässt die Verarbeitung nach dem Holen scheitern.
    const broken = page([
      credit('Harry Potter', 'Max Felder', 1, true),
      credit(undefined as unknown as string, 'X', 2)
    ]);
    const adapter = fakeAdapter(broken, page([credit('Albus Dumbledore', 'Klaus Sonnenschein', 4)]));
    const results = await refreshWork(db, { synchronkartei: adapter }, workId);

    expect(results[0].mappingId).toBe(mappingId);
    expect(results[0].error).not.toBeNull();
    expect(results[1]).toEqual({ mappingId: second, credits: 1, error: null });
    expect(await lastError(db, mappingId)).toBe(results[0].error);
    const rows = await credits(db, workId);
    expect(rows.filter((r) => r.mapping_id === mappingId)).toEqual(before);
    expect(rows.filter((r) => r.mapping_id === second).map((r) => r.role)).toEqual(['Albus Dumbledore']);
  });

  it('orphans cleaned but known kept', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    const adapter = fakeAdapter(page(THREE), page([credit('Harry Potter', 'Max Felder', 1, true)]));
    await importMapping(db, { synchronkartei: adapter }, mappingId);
    const [, ron, hermine] = await credits(db, workId);
    await db.execute('INSERT INTO known_role (character_id, speaker_id) VALUES (?, ?)', [
      hermine.character_id,
      hermine.speaker_id
    ]);

    await refreshWork(db, { synchronkartei: adapter }, workId);

    const characters = await db.select<{ name: string }>('SELECT name FROM character ORDER BY id');
    expect(characters.map((c) => c.name)).toEqual(['Harry Potter', 'Hermine Granger']);
    const speakers = await db.select<{ id: number }>('SELECT id FROM speaker ORDER BY id');
    expect(speakers.map((s) => s.id)).not.toContain(ron.speaker_id);
    expect(speakers.map((s) => s.id)).toContain(hermine.speaker_id);
    expect(await db.select('SELECT 1 FROM speaker_ref WHERE speaker_id = ?', [ron.speaker_id])).toHaveLength(0);
    expect(await db.select('SELECT 1 FROM speaker_ref WHERE speaker_id = ?', [hermine.speaker_id])).toHaveLength(1);
  });
});

describe('importMapping title and game metadata', () => {
  const GAME_PAGE: SourceWorkPage = {
    title: 'XEL',
    year: 2012,
    originalTitle: 'XEL Original',
    releaseDate: '2012-10-26',
    versionLabel: null,
    credits: THREE
  };

  async function setupGame(
    db: Db,
    fields: { year?: number | null; release_date?: string | null; original_title?: string | null } = {}
  ): Promise<{ workId: number; mappingId: number }> {
    const w = await db.execute(
      "INSERT INTO work (type, title, year, release_date, original_title) VALUES ('spiel', 'XEL', ?, ?, ?)",
      [fields.year ?? null, fields.release_date ?? null, fields.original_title ?? null]
    );
    const m = await db.execute("INSERT INTO source_mapping (work_id, source, url) VALUES (?, 'spielestimmen', ?)", [
      w.lastInsertId,
      'https://spielestimmen.de/spiele/xel/'
    ]);
    return { workId: w.lastInsertId, mappingId: m.lastInsertId };
  }

  function gameAdapter(p: SourceWorkPage): SourceAdapter {
    return { ...fakeAdapter(p), id: 'spielestimmen', kinds: ['spiel'] };
  }

  async function workFields(db: Db, workId: number) {
    const [w] = await db.select<{ year: number | null; release_date: string | null; original_title: string | null }>(
      'SELECT year, release_date, original_title FROM work WHERE id = ?',
      [workId]
    );
    return w;
  }

  it('import stores mapping title', async () => {
    const db = await createTestDb();
    const { mappingId } = await setup(db);
    await importMapping(db, { synchronkartei: fakeAdapter(page(THREE)) }, mappingId);
    const [m] = await db.select<{ title: string | null }>('SELECT title FROM source_mapping WHERE id = ?', [mappingId]);
    expect(m.title).toBe('Werk');
  });

  it('game import fills empty work fields', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setupGame(db);
    const r = await importMapping(db, { spielestimmen: gameAdapter(GAME_PAGE) }, mappingId);
    expect(r.error).toBeNull();
    expect(await workFields(db, workId)).toEqual({
      year: 2012,
      release_date: '2012-10-26',
      original_title: 'XEL Original'
    });
  });

  it('a failure while filling game fields does not mark the import failed', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setupGame(db);
    const failing: Db = {
      select: (sql, params) => db.select(sql, params),
      execute: async (sql, params) => {
        if (sql.startsWith('UPDATE work SET year')) throw new Error('disk full');
        return db.execute(sql, params);
      }
    };
    const r = await importMapping(failing, { spielestimmen: gameAdapter(GAME_PAGE) }, mappingId);
    expect(r).toMatchObject({ credits: 3, error: null });
    expect(await lastError(db, mappingId)).toBeNull();
    expect(await credits(db, workId)).toHaveLength(3);
  });

  it('game import never overwrites work fields', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setupGame(db, {
      year: 2011,
      release_date: '2011-01-01',
      original_title: 'Mein Titel'
    });
    await importMapping(db, { spielestimmen: gameAdapter(GAME_PAGE) }, mappingId);
    expect(await workFields(db, workId)).toEqual({
      year: 2011,
      release_date: '2011-01-01',
      original_title: 'Mein Titel'
    });
  });

  it('non-game import leaves work fields alone', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await setup(db);
    await importMapping(db, { synchronkartei: fakeAdapter({ ...GAME_PAGE, versionLabel: 'Kinofassung' }) }, mappingId);
    expect(await workFields(db, workId)).toEqual({ year: null, release_date: null, original_title: null });
  });
});

describe('refreshWork release date backfill', () => {
  function tvdbWith(details: TvdbClient['details']): TvdbClient & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      search: async () => [],
      searchBoth: async () => ({ hits: [], errors: [] }),
      lists: async () => [],
      listMembers: async () => [],
      details: async (kind, id) => {
        calls.push(`${kind}:${id}`);
        return details(kind, id);
      }
    };
  }

  function detailsHit(releaseDate: string | null): MetaHit {
    return {
      provider: 'tvdb',
      externalId: '42',
      kind: 'movie',
      title: 'Anderer Titel',
      originalTitle: 'Other',
      year: 1999,
      imageUrl: 'https://img/x.jpg',
      releaseDate
    };
  }

  async function tvdbWork(db: Db, releaseDate: string | null): Promise<{ workId: number; mappingId: number }> {
    const ids = await setup(db);
    await db.execute("UPDATE work SET tvdb_id = '42', tvdb_kind = 'movie', release_date = ? WHERE id = ?", [
      releaseDate,
      ids.workId
    ]);
    return ids;
  }

  async function workRow(db: Db, workId: number) {
    const [w] = await db.select<{
      title: string;
      year: number | null;
      image_url: string | null;
      release_date: string | null;
    }>('SELECT title, year, image_url, release_date FROM work WHERE id = ?', [workId]);
    return w;
  }

  it('refreshWork fills release_date via tvdb.details', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await tvdbWork(db, null);
    const tvdb = tvdbWith(async () => detailsHit('1999-03-31'));
    const results = await refreshWork(db, { synchronkartei: fakeAdapter(page(THREE)) }, workId, tvdb);
    expect(results).toEqual([{ mappingId, credits: 3, error: null }]);
    expect(tvdb.calls).toEqual(['movie:42']);
    expect(await workRow(db, workId)).toEqual({
      title: 'Werk',
      year: null,
      image_url: null,
      release_date: '1999-03-31'
    });
  });

  it('refreshWork ignores tvdb errors', async () => {
    const db = await createTestDb();
    const { workId, mappingId } = await tvdbWork(db, null);
    const tvdb = tvdbWith(async () => {
      throw new Error('TVDB-API-Key fehlt');
    });
    const results = await refreshWork(db, { synchronkartei: fakeAdapter(page(THREE)) }, workId, tvdb);
    expect(results).toEqual([{ mappingId, credits: 3, error: null }]);
    expect((await workRow(db, workId)).release_date).toBeNull();
  });

  it('refreshWork never overwrites release_date', async () => {
    const db = await createTestDb();
    const { workId } = await tvdbWork(db, '2000-01-01');
    const tvdb = tvdbWith(async () => detailsHit('1999-03-31'));
    await refreshWork(db, { synchronkartei: fakeAdapter(page(THREE)) }, workId, tvdb);
    expect(tvdb.calls).toEqual([]);
    expect((await workRow(db, workId)).release_date).toBe('2000-01-01');
  });
});
