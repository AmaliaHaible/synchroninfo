import type { Db } from '$lib/db/db';
import { errorMessage } from '$lib/errors';
import type { AnisearchAdapter } from '$lib/sources/anisearch';
import type { SourceAdapter, SourceId, WorkKind } from '$lib/sources/types';
import { parseSourceUrl, sourceLabel, workKindLabel } from '$lib/sources/urls';
import { normName, searchText } from '$lib/text/normalize';
import { applyOverride, cleanupOrphans, overrideKey } from './importer';
import { moveRoleNote, reassignScope, resolveCharacter, resolveSpeaker, scopeOf } from './resolve';
import type { Scope } from './types';

export interface NewWork {
  type: WorkKind;
  title: string;
  originalTitle?: string | null;
  year?: number | null;
  imageUrl?: string | null;
  tvdbId?: string | null;
  tvdbKind?: 'movie' | 'series' | null;
  manual?: boolean;
  /** ISO-Datum (YYYY-MM-DD). */
  releaseDate?: string | null;
  seen?: boolean;
}

interface WorkRow {
  id: number;
  collection_id: number | null;
}

async function getWork(db: Db, workId: number): Promise<WorkRow> {
  const rows = await db.select<WorkRow>('SELECT id, collection_id FROM work WHERE id = ?', [workId]);
  if (rows.length === 0) throw new Error(`Werk ${workId} nicht gefunden`);
  return rows[0];
}

function flag(b: boolean | null): number | null {
  return b == null ? null : b ? 1 : 0;
}

// ---------- Werke ----------

export async function createWork(db: Db, w: NewWork): Promise<number> {
  const r = await db.execute(
    `INSERT INTO work (type, title, original_title, year, image_url, tvdb_id, tvdb_kind, manual, release_date, seen, search_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      w.type,
      w.title,
      w.originalTitle ?? null,
      w.year ?? null,
      w.imageUrl ?? null,
      w.tvdbId ?? null,
      w.tvdbKind ?? null,
      w.manual ? 1 : 0,
      w.releaseDate ?? null,
      w.seen ? 1 : 0,
      searchText(w.title, w.originalTitle)
    ]
  );
  return r.lastInsertId;
}

/** Löscht ein Werk samt Zuordnungen, Credits, Overrides, Notizen und den Daten seines w:-Scopes. */
export async function deleteWork(db: Db, workId: number): Promise<void> {
  const scope = `w:${workId}`;
  await db.execute('DELETE FROM credit_override WHERE work_id = ?', [workId]);
  await db.execute('DELETE FROM role_note WHERE work_id = ?', [workId]);
  await db.execute('DELETE FROM credit WHERE work_id = ?', [workId]);
  await db.execute('DELETE FROM source_mapping WHERE work_id = ?', [workId]);
  await db.execute('DELETE FROM work WHERE id = ?', [workId]);
  await db.execute('DELETE FROM known_role WHERE character_id IN (SELECT id FROM character WHERE scope = ?)', [scope]);
  await db.execute('DELETE FROM character WHERE scope = ?', [scope]);
  await db.execute('DELETE FROM rename_rule WHERE scope = ?', [scope]);
  await cleanupOrphans(db);
}

export async function setSeen(db: Db, workId: number, seen: boolean): Promise<void> {
  await db.execute('UPDATE work SET seen = ? WHERE id = ?', [seen ? 1 : 0, workId]);
}

/** Manuelle Eingabe des Erscheinungsdatums (ISO); überschreibt, weil es der eigene Wert des Nutzers ist. */
export async function setReleaseDate(db: Db, workId: number, date: string | null): Promise<void> {
  await db.execute('UPDATE work SET release_date = ? WHERE id = ?', [date, workId]);
}

// ---------- Quell-Zuordnungen / Fassungen ----------

export async function addMapping(
  db: Db,
  workId: number,
  source: SourceId,
  url: string,
  versionLabel: string | null = null
): Promise<number> {
  const r = await db.execute('INSERT INTO source_mapping (work_id, source, url, version_label) VALUES (?, ?, ?, ?)', [
    workId,
    source,
    url,
    versionLabel
  ]);
  return r.lastInsertId;
}

type CheckAdapters = Partial<Record<SourceId, SourceAdapter>> & { anisearch?: AnisearchAdapter };

/**
 * Prüft eine vom Nutzer eingegebene Quell-URL gegen das Werk (Quelle unterstützt die Art, aniSearch-Art passt,
 * URL noch nicht zugeordnet). Schreibt nichts; ruft für aniSearch die Werkseite ab, gehört also nicht in serialize().
 */
export async function checkSourceUrl(
  db: Db,
  adapters: CheckAdapters,
  workId: number,
  input: string
): Promise<{ source: SourceId; url: string } | { error: string }> {
  const parsed = parseSourceUrl(input);
  if (!parsed.ok) return { error: parsed.error };
  const rows = await db.select<{ type: WorkKind }>('SELECT type FROM work WHERE id = ?', [workId]);
  if (rows.length === 0) return { error: `Werk ${workId} nicht gefunden` };
  const workType = rows[0].type;

  const adapter = adapters[parsed.source];
  if (!adapter) return { error: `Keine Quelle „${sourceLabel(parsed.source)}“ verfügbar` };
  const mismatch = (kind: WorkKind) =>
    `Art passt nicht: ${sourceLabel(parsed.source)}-Eintrag „${workKindLabel(kind)}“, Werk „${workKindLabel(workType)}“.`;
  if (!adapter.kinds.includes(workType)) {
    return { error: `${sourceLabel(parsed.source)} passt nicht zur Art „${workKindLabel(workType)}“.` };
  }
  if (parsed.kind != null && parsed.kind !== workType) return { error: mismatch(parsed.kind) };

  const dup = await db.select('SELECT id FROM source_mapping WHERE work_id = ? AND url = ?', [workId, parsed.url]);
  if (dup.length > 0) return { error: 'Diese URL ist dem Werk bereits zugeordnet.' };

  if (parsed.source === 'anisearch') {
    const anisearch = adapters.anisearch;
    if (!anisearch) return { error: 'Keine Quelle „aniSearch“ verfügbar' };
    try {
      const info = await anisearch.fetchWorkInfo(parsed.url);
      if (info.kind !== workType) return { error: mismatch(info.kind) };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }

  return { source: parsed.source, url: parsed.url };
}

/** checkSourceUrl und danach die Zuordnung anlegen. Importieren bleibt Sache des Aufrufers. */
export async function addMappingChecked(
  db: Db,
  adapters: CheckAdapters,
  workId: number,
  input: string
): Promise<{ mappingId: number } | { error: string }> {
  const checked = await checkSourceUrl(db, adapters, workId, input);
  if ('error' in checked) return checked;
  return { mappingId: await addMapping(db, workId, checked.source, checked.url) };
}

/** Entfernt eine Zuordnung samt ihrer gescrapten Credits; „meine Fassung“ wird ggf. zurückgesetzt. */
export async function removeMapping(db: Db, mappingId: number): Promise<void> {
  await db.execute('UPDATE work SET my_version_mapping_id = NULL WHERE my_version_mapping_id = ?', [mappingId]);
  await db.execute('DELETE FROM credit WHERE mapping_id = ?', [mappingId]);
  await db.execute('DELETE FROM source_mapping WHERE id = ?', [mappingId]);
  await cleanupOrphans(db);
}

export async function setMyVersion(db: Db, workId: number, mappingId: number | null): Promise<void> {
  if (mappingId != null) {
    const rows = await db.select<{ source: SourceId }>(
      'SELECT source FROM source_mapping WHERE id = ? AND work_id = ?',
      [mappingId, workId]
    );
    if (rows.length === 0) throw new Error(`Zuordnung ${mappingId} gehört nicht zu Werk ${workId}`);
    if (rows[0].source !== 'synchronkartei') throw new Error('Nur Synchronkartei-Fassungen sind wählbar');
  }
  await db.execute('UPDATE work SET my_version_mapping_id = ? WHERE id = ?', [mappingId, workId]);
}

// ---------- Kollektionen ----------

export async function createCollection(
  db: Db,
  name: string,
  ref?: { provider: 'tvdb'; externalId: string; name: string }
): Promise<number> {
  const id = (await db.execute('INSERT INTO collection (name, search_text) VALUES (?, ?)', [name, searchText(name)]))
    .lastInsertId;
  if (ref) {
    await db.execute('INSERT INTO collection_ref (collection_id, provider, external_id, name) VALUES (?, ?, ?, ?)', [
      id,
      ref.provider,
      ref.externalId,
      ref.name
    ]);
  }
  return id;
}

export async function findCollectionByRef(db: Db, provider: 'tvdb', externalId: string): Promise<number | null> {
  const rows = await db.select<{ collection_id: number }>(
    'SELECT collection_id FROM collection_ref WHERE provider = ? AND external_id = ?',
    [provider, externalId]
  );
  return rows[0]?.collection_id ?? null;
}

export async function renameCollection(db: Db, id: number, name: string): Promise<void> {
  await db.execute('UPDATE collection SET name = ?, search_text = ? WHERE id = ?', [name, searchText(name), id]);
}

/**
 * Hängt ein Werk in eine andere Kollektion (oder keine). Umbenennungsregeln eines w:-Scopes ziehen mit,
 * die Rollen werden in beiden Scopes neu zugeordnet; „kenne ich“ der Rollen dieses Werks wandert mit.
 */
export async function setWorkCollection(db: Db, workId: number, collectionId: number | null): Promise<void> {
  const work = await getWork(db, workId);
  const s1 = scopeOf(work);
  const s2 = scopeOf({ id: workId, collection_id: collectionId });
  if (s1 === s2) return;

  // Umbenennungen dürfen nie verloren gehen; vorhandene Regeln des Ziel-Scopes haben Vorrang.
  if (s1.startsWith('w:')) {
    await db.execute(
      'INSERT OR IGNORE INTO rename_rule (scope, from_norm, to_name) SELECT ?, from_norm, to_name FROM rename_rule WHERE scope = ?',
      [s2, s1]
    );
  } else {
    // Aus einer Kollektion nur die Regeln mitnehmen, die Quellnamen dieses Werks betreffen.
    const raws = await db.select<{ raw_role: string }>('SELECT DISTINCT raw_role FROM credit WHERE work_id = ?', [
      workId
    ]);
    const norms = new Set(raws.map((r) => normName(r.raw_role)));
    const rules = await db.select<{ from_norm: string; to_name: string }>(
      'SELECT from_norm, to_name FROM rename_rule WHERE scope = ?',
      [s1]
    );
    for (const rule of rules) {
      if (!norms.has(rule.from_norm)) continue;
      await db.execute('INSERT OR IGNORE INTO rename_rule (scope, from_norm, to_name) VALUES (?, ?, ?)', [
        s2,
        rule.from_norm,
        rule.to_name
      ]);
    }
  }

  // „kenne ich“ je Rolle der Credits dieses Werks merken (die alte Rolle bleibt ggf. für andere Werke bestehen).
  const before = await db.select<{ id: number; character_id: number }>(
    'SELECT id, character_id FROM credit WHERE work_id = ?',
    [workId]
  );
  const known = await db.select<{ character_id: number; speaker_id: number }>(
    'SELECT character_id, speaker_id FROM known_role WHERE character_id IN (SELECT character_id FROM credit WHERE work_id = ?)',
    [workId]
  );

  await db.execute('UPDATE work SET collection_id = ? WHERE id = ?', [collectionId, workId]);
  await reassignScope(db, s1);
  await reassignScope(db, s2);

  const after = new Map(
    (
      await db.select<{ id: number; character_id: number }>('SELECT id, character_id FROM credit WHERE work_id = ?', [
        workId
      ])
    ).map((c) => [c.id, c.character_id])
  );
  for (const c of before) {
    const target = after.get(c.id);
    if (target == null || target === c.character_id) continue;
    for (const k of known) {
      if (k.character_id !== c.character_id) continue;
      await db.execute('INSERT OR IGNORE INTO known_role (character_id, speaker_id) VALUES (?, ?)', [
        target,
        k.speaker_id
      ]);
    }
  }
}

// ---------- Rollen ----------

/**
 * Benennt eine Rolle um, indem für ihre Quellnamen Umbenennungsregeln im Scope gesetzt werden.
 * Gibt es dort schon eine Rolle mit dem neuen Namen, werden beide zusammengeführt (die id kann sich ändern).
 */
export async function renameCharacter(db: Db, characterId: number, newName: string): Promise<void> {
  const rows = await db.select<{ scope: Scope; norm_name: string }>(
    'SELECT scope, norm_name FROM character WHERE id = ?',
    [characterId]
  );
  if (rows.length === 0) throw new Error(`Rolle ${characterId} nicht gefunden`);
  const { scope, norm_name: oldNorm } = rows[0];
  const newNorm = normName(newName);

  const raws = await db.select<{ raw_role: string }>('SELECT DISTINCT raw_role FROM credit WHERE character_id = ?', [
    characterId
  ]);

  if (newNorm === oldNorm) {
    // Nur Schreibweise: Rolle bleibt, Regeln halten die neue Schreibweise auch über Scope-Wechsel fest.
    await db.execute('UPDATE character SET name = ? WHERE id = ?', [newName, characterId]);
    for (const r of raws) await upsertRule(db, scope, normName(r.raw_role), newName);
    await repointRules(db, scope, oldNorm, newName);
    return;
  }

  if (raws.length === 0) {
    await repointRules(db, scope, oldNorm, newName);
    const existing = await db.select<{ id: number }>('SELECT id FROM character WHERE scope = ? AND norm_name = ?', [
      scope,
      newNorm
    ]);
    if (existing.length === 0) {
      await db.execute('UPDATE character SET name = ?, norm_name = ? WHERE id = ?', [newName, newNorm, characterId]);
      return;
    }
    const targetId = existing[0].id;
    await db.execute(
      'INSERT OR IGNORE INTO known_role (character_id, speaker_id) SELECT ?, speaker_id FROM known_role WHERE character_id = ?',
      [targetId, characterId]
    );
    const notes = await db.select<{ work_id: number; speaker_id: number }>(
      'SELECT work_id, speaker_id FROM role_note WHERE character_id = ?',
      [characterId]
    );
    for (const n of notes) {
      await moveRoleNote(
        db,
        n.work_id,
        { characterId, speakerId: n.speaker_id },
        { characterId: targetId, speakerId: n.speaker_id }
      );
    }
    await db.execute(
      'UPDATE character SET image_url = (SELECT image_url FROM character WHERE id = ?) WHERE id = ? AND image_url IS NULL',
      [characterId, targetId]
    );
    await db.execute('DELETE FROM known_role WHERE character_id = ?', [characterId]);
    await db.execute('DELETE FROM character WHERE id = ?', [characterId]);
    return;
  }

  for (const r of raws) await upsertRule(db, scope, normName(r.raw_role), newName);
  await repointRules(db, scope, oldNorm, newName);
  await reassignScope(db, scope);
}

/**
 * Hebt eine Zusammenführung auf: löscht die Umbenennungsregel und ordnet die Credits des Scopes neu zu.
 * Credits mit dem Quellnamen der Regel bekommen wieder eine eigene Rolle (benannt nach dem Rohwert);
 * „kenne ich“ und Notizen bleiben bei der Rolle, die den Namen behält (Notizen folgen ihrem Sprecher).
 */
export async function removeRenameRule(db: Db, ruleId: number): Promise<void> {
  const rows = await db.select<{ scope: Scope }>('SELECT scope FROM rename_rule WHERE id = ?', [ruleId]);
  if (rows.length === 0) throw new Error(`Umbenennungsregel ${ruleId} nicht gefunden`);
  await db.execute('DELETE FROM rename_rule WHERE id = ?', [ruleId]);
  await reassignScope(db, rows[0].scope);
}

async function upsertRule(db: Db, scope: Scope, fromNorm: string, toName: string): Promise<void> {
  await db.execute(
    `INSERT INTO rename_rule (scope, from_norm, to_name) VALUES (?, ?, ?)
     ON CONFLICT (scope, from_norm) DO UPDATE SET to_name = excluded.to_name`,
    [scope, fromNorm, toName]
  );
}

/** Regeln, die bisher auf den alten Namen zeigten (z. B. für gerade nicht vorhandene Credits), ziehen mit. */
async function repointRules(db: Db, scope: Scope, oldNorm: string, newName: string): Promise<void> {
  const rules = await db.select<{ id: number; to_name: string }>(
    'SELECT id, to_name FROM rename_rule WHERE scope = ?',
    [scope]
  );
  for (const rule of rules) {
    if (normName(rule.to_name) === oldNorm) {
      await db.execute('UPDATE rename_rule SET to_name = ? WHERE id = ?', [newName, rule.id]);
    }
  }
}

/** Zeitraum-Notiz zu (Werk, Rolle, Sprecher) setzen; getrimmt, leer oder null löscht sie. */
export async function setRoleNote(
  db: Db,
  workId: number,
  characterId: number,
  speakerId: number,
  note: string | null
): Promise<void> {
  const text = note?.trim() ?? '';
  if (text === '') {
    await db.execute('DELETE FROM role_note WHERE work_id = ? AND character_id = ? AND speaker_id = ?', [
      workId,
      characterId,
      speakerId
    ]);
    return;
  }
  await db.execute(
    `INSERT INTO role_note (work_id, character_id, speaker_id, note) VALUES (?, ?, ?, ?)
     ON CONFLICT (work_id, character_id, speaker_id) DO UPDATE SET note = excluded.note`,
    [workId, characterId, speakerId, text]
  );
}

export async function setKnown(db: Db, characterId: number, speakerId: number, known: boolean): Promise<void> {
  await db.execute(
    known
      ? 'INSERT OR IGNORE INTO known_role (character_id, speaker_id) VALUES (?, ?)'
      : 'DELETE FROM known_role WHERE character_id = ? AND speaker_id = ?',
    [characterId, speakerId]
  );
}

// ---------- Credits ----------

export async function addManualCredit(
  db: Db,
  workId: number,
  roleName: string,
  speakerName: string,
  isMain: boolean
): Promise<number> {
  const work = await getWork(db, workId);
  const characterId = await resolveCharacter(db, scopeOf(work), roleName);
  const speakerId = await resolveSpeaker(db, speakerName, null, 'manual');
  const [pos] = await db.select<{ p: number }>(
    'SELECT COALESCE(MAX(position), 0) + 1 AS p FROM credit WHERE work_id = ?',
    [workId]
  );
  const r = await db.execute(
    `INSERT INTO credit (work_id, mapping_id, character_id, speaker_id, raw_role, raw_speaker, is_main, hidden, position)
     VALUES (?, NULL, ?, ?, ?, ?, ?, 0, ?)`,
    [workId, characterId, speakerId, roleName, speakerName, isMain ? 1 : 0, Number(pos.p)]
  );
  return r.lastInsertId;
}

export async function deleteManualCredit(db: Db, creditId: number): Promise<void> {
  await db.execute('DELETE FROM credit WHERE id = ? AND mapping_id IS NULL', [creditId]);
  await cleanupOrphans(db);
}

/**
 * Korrigiert einen Credit. Gescrapte Credits: Override am Rohtupel upserten (undefined = unverändert,
 * null = zurück zum Quellwert) und auf alle Credits mit diesem Rohtupel anwenden. Manuelle Credits:
 * Spalten direkt setzen.
 */
export async function setCreditOverride(
  db: Db,
  creditId: number,
  o: {
    hidden?: boolean | null;
    speakerId?: number | null;
    isMain?: boolean | null;
  }
): Promise<void> {
  const rows = await db.select<{
    work_id: number;
    mapping_id: number | null;
    raw_role: string;
    raw_speaker: string;
  }>('SELECT work_id, mapping_id, raw_role, raw_speaker FROM credit WHERE id = ?', [creditId]);
  if (rows.length === 0) throw new Error(`Credit ${creditId} nicht gefunden`);
  const c = rows[0];

  if (c.mapping_id == null) {
    if (o.hidden !== undefined)
      await db.execute('UPDATE credit SET hidden = ? WHERE id = ?', [o.hidden ? 1 : 0, creditId]);
    if (o.isMain !== undefined)
      await db.execute('UPDATE credit SET is_main = ? WHERE id = ?', [o.isMain ? 1 : 0, creditId]);
    if (o.speakerId != null) {
      await db.execute('UPDATE credit SET speaker_id = ? WHERE id = ?', [o.speakerId, creditId]);
      await cleanupOrphans(db);
    }
    return;
  }

  const mappings = await db.select<{ source: SourceId }>('SELECT source FROM source_mapping WHERE id = ?', [
    c.mapping_id
  ]);
  if (mappings.length === 0) throw new Error(`Zuordnung ${c.mapping_id} von Credit ${creditId} nicht gefunden`);
  const source = mappings[0].source;
  const key = overrideKey(c.raw_role, c.raw_speaker);
  const keyParams = [c.work_id, source, key.roleNorm, key.speakerNorm];
  const existing = await db.select<{
    hidden: number | null;
    speaker_id: number | null;
    is_main: number | null;
  }>(
    'SELECT hidden, speaker_id, is_main FROM credit_override WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?',
    keyParams
  );
  const prev = existing[0] ?? { hidden: null, speaker_id: null, is_main: null };
  const hidden = o.hidden === undefined ? prev.hidden : flag(o.hidden);
  const speakerId = o.speakerId === undefined ? prev.speaker_id : o.speakerId;
  const isMain = o.isMain === undefined ? prev.is_main : flag(o.isMain);

  if (hidden == null && speakerId == null && isMain == null) {
    await db.execute(
      'DELETE FROM credit_override WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?',
      keyParams
    );
  } else {
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, hidden, speaker_id, is_main)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (work_id, source, role_norm, speaker_norm)
       DO UPDATE SET hidden = excluded.hidden, speaker_id = excluded.speaker_id, is_main = excluded.is_main`,
      [...keyParams, hidden, speakerId, isMain]
    );
  }

  // Alle gescrapten Credits mit diesem Rohtupel (z. B. in mehreren Fassungen derselben Quelle).
  const matching = await db.select<{
    id: number;
    raw_role: string;
    raw_speaker: string;
    raw_speaker_url: string | null;
  }>(
    `SELECT c.id, c.raw_role, c.raw_speaker, c.raw_speaker_url
     FROM credit c JOIN source_mapping m ON m.id = c.mapping_id WHERE c.work_id = ? AND m.source = ?`,
    [c.work_id, source]
  );
  for (const m of matching) {
    const k = overrideKey(m.raw_role, m.raw_speaker);
    if (k.roleNorm !== key.roleNorm || k.speakerNorm !== key.speakerNorm) continue;
    if (speakerId == null) {
      // Ohne Sprecher-Override gilt wieder der Sprecher der Quelle.
      const sourceSpeaker = await resolveSpeaker(db, m.raw_speaker, m.raw_speaker_url, source);
      await db.execute('UPDATE credit SET speaker_id = ? WHERE id = ?', [sourceSpeaker, m.id]);
    }
    await applyOverride(db, m.id);
  }
  await cleanupOrphans(db);
}

/** Blendet eine zusammengeführte Besetzungszeile (alle ihre Credits) aus bzw. ein; null hebt den Override auf. */
export async function setRowHidden(db: Db, creditIds: number[], hidden: boolean | null): Promise<void> {
  await setRowOverride(db, creditIds, { hidden });
}

/** Setzt/entfernt die Hauptrolle für alle Credits einer Besetzungszeile; null hebt den Override auf. */
export async function setRowMain(db: Db, creditIds: number[], isMain: boolean | null): Promise<void> {
  await setRowOverride(db, creditIds, { isMain });
}

/**
 * Korrigiert den Sprecher einer Besetzungszeile: {id} = vorhandener Sprecher, {name} = Sprecher per Name
 * finden oder anlegen (leer → Fehler vor jedem Schreiben); null stellt den Sprecher der Quelle wieder her.
 */
export async function setRowSpeaker(
  db: Db,
  creditIds: number[],
  speaker: { id: number } | { name: string } | null
): Promise<void> {
  let speakerId: number | null = null;
  if (speaker != null && 'id' in speaker) {
    const found = await db.select<{ id: number }>('SELECT id FROM speaker WHERE id = ?', [speaker.id]);
    if (found.length === 0) throw new Error(`Sprecher ${speaker.id} nicht gefunden`);
    speakerId = speaker.id;
  } else if (speaker != null) {
    const name = speaker.name.trim();
    if (name === '') throw new Error('Sprechername darf nicht leer sein');
    speakerId = await resolveSpeaker(db, name, null, 'manual');
  }
  await setRowOverride(db, creditIds, { speakerId });
}

/**
 * Wendet einen Override auf jeden Credit einer Zeile an – je Rohtupel (Werk, Quelle, Rolle, Sprecher) genau
 * einmal, da setCreditOverride ohnehin alle Credits dieses Tupels erfasst. Manuelle Credits einzeln.
 */
async function setRowOverride(
  db: Db,
  creditIds: number[],
  o: { hidden?: boolean | null; isMain?: boolean | null; speakerId?: number | null }
): Promise<void> {
  const seen = new Set<string>();
  for (const id of creditIds) {
    const rows = await db.select<{
      work_id: number;
      source: SourceId | null;
      raw_role: string;
      raw_speaker: string;
    }>(
      `SELECT c.work_id, m.source, c.raw_role, c.raw_speaker
       FROM credit c LEFT JOIN source_mapping m ON m.id = c.mapping_id WHERE c.id = ?`,
      [id]
    );
    if (rows.length === 0) throw new Error(`Credit ${id} nicht gefunden`);
    const c = rows[0];
    if (c.source != null) {
      const k = overrideKey(c.raw_role, c.raw_speaker);
      const tuple = JSON.stringify([c.work_id, c.source, k.roleNorm, k.speakerNorm]);
      if (seen.has(tuple)) continue;
      seen.add(tuple);
    }
    await setCreditOverride(db, id, o);
  }
}

// ---------- Sprecher ----------

/**
 * Führt mergeId in keepId zusammen: Refs, Credits, „kenne ich“, Notizen und Overrides wandern, dann wird mergeId
 * gelöscht. Hat keepId schon eine Notiz zu derselben Rolle im selben Werk, wird die andere angefügt.
 */
export async function mergeSpeakers(db: Db, keepId: number, mergeId: number): Promise<void> {
  if (keepId === mergeId) return;
  await db.execute('UPDATE speaker_ref SET speaker_id = ? WHERE speaker_id = ?', [keepId, mergeId]);
  await db.execute('UPDATE credit SET speaker_id = ? WHERE speaker_id = ?', [keepId, mergeId]);
  await db.execute('UPDATE credit_override SET speaker_id = ? WHERE speaker_id = ?', [keepId, mergeId]);
  await db.execute(
    'INSERT OR IGNORE INTO known_role (character_id, speaker_id) SELECT character_id, ? FROM known_role WHERE speaker_id = ?',
    [keepId, mergeId]
  );
  await db.execute('DELETE FROM known_role WHERE speaker_id = ?', [mergeId]);
  const notes = await db.select<{ work_id: number; character_id: number }>(
    'SELECT work_id, character_id FROM role_note WHERE speaker_id = ?',
    [mergeId]
  );
  for (const n of notes) {
    await moveRoleNote(
      db,
      n.work_id,
      { characterId: n.character_id, speakerId: mergeId },
      { characterId: n.character_id, speakerId: keepId }
    );
  }
  await db.execute('DELETE FROM speaker WHERE id = ?', [mergeId]);
}

/**
 * Trennt einen Quell-Verweis als eigenen Sprecher ab (gleicher Name). Gescrapte Credits mit dieser URL
 * wandern mit, sofern kein Sprecher-Override sie festlegt; „kenne ich“ bleibt beim bisherigen Sprecher.
 */
export async function splitSpeakerRef(db: Db, speakerRefId: number): Promise<number> {
  const refs = await db.select<{ speaker_id: number; url: string }>(
    'SELECT speaker_id, url FROM speaker_ref WHERE id = ?',
    [speakerRefId]
  );
  if (refs.length === 0) throw new Error(`Sprecher-Verweis ${speakerRefId} nicht gefunden`);
  const ref = refs[0];
  const [old] = await db.select<{ name: string; norm_name: string }>(
    'SELECT name, norm_name FROM speaker WHERE id = ?',
    [ref.speaker_id]
  );
  const newId = (await db.execute('INSERT INTO speaker (name, norm_name) VALUES (?, ?)', [old.name, old.norm_name]))
    .lastInsertId;
  await db.execute('UPDATE speaker_ref SET speaker_id = ? WHERE id = ?', [newId, speakerRefId]);

  const moved = await db.select<{ id: number }>('SELECT id FROM credit WHERE speaker_id = ? AND raw_speaker_url = ?', [
    ref.speaker_id,
    ref.url
  ]);
  for (const c of moved) {
    await db.execute('UPDATE credit SET speaker_id = ? WHERE id = ?', [newId, c.id]);
    await applyOverride(db, c.id);
  }
  // Das getrennte Paar nicht gleich wieder als Sprecher-Dublette vorschlagen (Schlüssel wie in suggestions.ts).
  const [lo, hi] = ref.speaker_id < newId ? [ref.speaker_id, newId] : [newId, ref.speaker_id];
  await db.execute('INSERT OR IGNORE INTO dismissed_suggestion (kind, key) VALUES (?, ?)', ['speaker', `${lo}-${hi}`]);
  return newId;
}
