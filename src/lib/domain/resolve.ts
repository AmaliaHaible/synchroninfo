import type { Db } from '$lib/db/db';
import type { SourceId } from '$lib/sources/types';
import { normName } from '$lib/text/normalize';
import type { Scope } from './types';

/** Scope eines Werks: seine Kollektion, sonst das Werk selbst. */
export function scopeOf(work: { id: number; collection_id: number | null }): Scope {
  return work.collection_id != null ? `c:${work.collection_id}` : `w:${work.id}`;
}

/**
 * Sprecher finden oder anlegen: 1) über die URL, 2) über den normalisierten Namen (kleinste id),
 * 3) neu. Bei 2/3 wird die URL (falls vorhanden) als speaker_ref ergänzt.
 */
export async function resolveSpeaker(db: Db, name: string, url: string | null, source: SourceId | 'manual'): Promise<number> {
  if (url != null) {
    const byUrl = await db.select<{ speaker_id: number }>('SELECT speaker_id FROM speaker_ref WHERE url = ?', [url]);
    if (byUrl.length > 0) return byUrl[0].speaker_id;
  }
  const norm = normName(name);
  // Kandidaten mit gleichem Namen, außer solchen, die dieselbe Quelle schon unter anderer URL führt
  // (dann sind es laut Quelle verschiedene Personen).
  const byName = await db.select<{ id: number }>(
    url == null
      ? 'SELECT id FROM speaker WHERE norm_name = ? ORDER BY id LIMIT 1'
      : `SELECT id FROM speaker s WHERE norm_name = ?
         AND NOT EXISTS (SELECT 1 FROM speaker_ref r WHERE r.speaker_id = s.id AND r.source = ? AND r.url <> ?)
         ORDER BY id LIMIT 1`,
    url == null ? [norm] : [norm, source, url]
  );
  const id =
    byName.length > 0
      ? byName[0].id
      : (await db.execute('INSERT INTO speaker (name, norm_name) VALUES (?, ?)', [name, norm])).lastInsertId;
  if (url != null) {
    await db.execute('INSERT INTO speaker_ref (speaker_id, source, url) VALUES (?, ?, ?)', [id, source, url]);
  }
  return id;
}

/** Rolle im Scope finden oder anlegen, nach Anwendung der Umbenennungsregel. */
export async function resolveCharacter(db: Db, scope: Scope, rawRole: string): Promise<number> {
  const rules = await db.select<{ to_name: string }>(
    'SELECT to_name FROM rename_rule WHERE scope = ? AND from_norm = ?',
    [scope, normName(rawRole)]
  );
  const target = rules[0]?.to_name ?? rawRole;
  const norm = normName(target);
  const existing = await db.select<{ id: number }>('SELECT id FROM character WHERE scope = ? AND norm_name = ?', [
    scope,
    norm
  ]);
  if (existing.length > 0) return existing[0].id;
  const r = await db.execute('INSERT INTO character (scope, name, norm_name) VALUES (?, ?, ?)', [scope, target, norm]);
  return r.lastInsertId;
}

/**
 * Hängt die Notiz zu (Werk, Rolle, Sprecher) auf eine andere Rolle bzw. einen anderen Sprecher um. Hat das Ziel
 * schon eine Notiz, bleibt sie vorn und die umgehängte wird mit „ / “ angefügt. Erst schreiben, dann löschen
 * (ein wiederholter Lauf fügt dieselbe Notiz nicht doppelt an).
 */
export async function moveRoleNote(
  db: Db,
  workId: number,
  from: { characterId: number; speakerId: number },
  to: { characterId: number; speakerId: number }
): Promise<void> {
  if (from.characterId === to.characterId && from.speakerId === to.speakerId) return;
  const key = (k: { characterId: number; speakerId: number }) => [workId, k.characterId, k.speakerId];
  const where = 'WHERE work_id = ? AND character_id = ? AND speaker_id = ?';
  const source = await db.select<{ note: string }>(`SELECT note FROM role_note ${where}`, key(from));
  if (source.length === 0) return;
  const moved = source[0].note;
  const target = await db.select<{ note: string }>(`SELECT note FROM role_note ${where}`, key(to));
  if (target.length === 0) {
    await db.execute('INSERT INTO role_note (work_id, character_id, speaker_id, note) VALUES (?, ?, ?, ?)', [
      ...key(to),
      moved
    ]);
  } else if (!` / ${target[0].note} / `.includes(` / ${moved} / `)) {
    await db.execute(`UPDATE role_note SET note = ? ${where}`, [`${target[0].note} / ${moved}`, ...key(to)]);
  }
  await db.execute(`DELETE FROM role_note ${where}`, key(from));
}

/** Rolle mit den meisten Stimmen (bei Gleichstand die kleinste id). */
function mostVoted(targets: number[]): number {
  const votes = new Map<number, number>();
  for (const t of targets) votes.set(t, (votes.get(t) ?? 0) + 1);
  let best = -1;
  let bestVotes = 0;
  for (const [id, n] of votes) {
    if (n > bestVotes || (n === bestVotes && id < best)) {
      best = id;
      bestVotes = n;
    }
  }
  return best;
}

/** Werke, deren Credits zum Scope gehören. */
async function worksInScope(db: Db, scope: Scope): Promise<number[]> {
  const id = Number(scope.slice(2));
  const rows = scope.startsWith('c:')
    ? await db.select<{ id: number }>('SELECT id FROM work WHERE collection_id = ?', [id])
    : await db.select<{ id: number }>('SELECT id FROM work WHERE id = ? AND collection_id IS NULL', [id]);
  return rows.map((r) => r.id);
}

/**
 * Credits der Werke im Scope neu ihren Rollen zuordnen (z. B. nach neuer Umbenennungsregel oder
 * Kollektionswechsel). Rollen, die dadurch alle Credits verloren haben, geben known_role und Bild
 * an die Rolle ab, die die meisten ihrer früheren Credits übernommen hat, und werden gelöscht.
 * Notizen folgen den Credits ihres (Werk, Sprecher), sonst der Zielrolle einer gelöschten Rolle.
 */
export async function reassignScope(db: Db, scope: Scope): Promise<void> {
  const works = await worksInScope(db, scope);
  const workMarks = works.map(() => '?').join(', ');
  const workFilter = works.length > 0 ? ` OR work_id IN (${workMarks})` : '';

  // Vorher-Zuordnung credit → alter Charakter, bevor umgehängt wird.
  const before = await db.select<{
    id: number;
    character_id: number;
    work_id: number;
    speaker_id: number;
    raw_role: string;
  }>(
    `SELECT id, character_id, work_id, speaker_id, raw_role FROM credit
     WHERE character_id IN (SELECT id FROM character WHERE scope = ?)${workFilter}`,
    [scope, ...works]
  );

  const workSet = new Set(works);
  const after = new Map<number, number>();
  for (const c of before) {
    if (!workSet.has(c.work_id)) {
      after.set(c.id, c.character_id);
      continue;
    }
    const characterId = await resolveCharacter(db, scope, c.raw_role);
    if (characterId !== c.character_id) {
      await db.execute('UPDATE credit SET character_id = ? WHERE id = ?', [characterId, c.id]);
    }
    after.set(c.id, characterId);
  }

  // Frühere Credits je alter Rolle; betrachtet werden Rollen des Scopes und alle, die Credits abgegeben haben
  // (z. B. w:-Rollen eines Werks, das in eine Kollektion verschoben wurde).
  const formerCredits = new Map<number, number[]>();
  for (const c of before) {
    const list = formerCredits.get(c.character_id) ?? [];
    list.push(c.id);
    formerCredits.set(c.character_id, list);
  }

  // Rollen ohne verbliebene Credits und ihre Zielrolle.
  const dropped = new Map<number, number>();
  for (const [oldId, creditIds] of formerCredits) {
    const remaining = await db.select<{ n: number }>('SELECT COUNT(*) AS n FROM credit WHERE character_id = ?', [oldId]);
    if (Number(remaining[0].n) > 0) continue;
    dropped.set(oldId, mostVoted(creditIds.map((id) => after.get(id)!)));
  }

  // Notizen, deren (Werk, Rolle, Sprecher) keine Credits mehr hat, ziehen dorthin, wohin diese Credits gingen.
  const formerIds = [...formerCredits.keys()];
  const notes =
    formerIds.length === 0
      ? []
      : await db.select<{ work_id: number; character_id: number; speaker_id: number }>(
          `SELECT work_id, character_id, speaker_id FROM role_note
           WHERE character_id IN (${formerIds.map(() => '?').join(', ')})`,
          formerIds
        );
  for (const n of notes) {
    const left = await db.select<{ n: number }>(
      'SELECT COUNT(*) AS n FROM credit WHERE work_id = ? AND character_id = ? AND speaker_id = ?',
      [n.work_id, n.character_id, n.speaker_id]
    );
    if (Number(left[0].n) > 0) continue;
    const moved = before.filter(
      (c) => c.character_id === n.character_id && c.work_id === n.work_id && c.speaker_id === n.speaker_id
    );
    const target = moved.length > 0 ? mostVoted(moved.map((c) => after.get(c.id)!)) : dropped.get(n.character_id);
    if (target == null || target === n.character_id) continue;
    await moveRoleNote(
      db,
      n.work_id,
      { characterId: n.character_id, speakerId: n.speaker_id },
      { characterId: target, speakerId: n.speaker_id }
    );
  }

  for (const [oldId, targetId] of dropped) {
    // Erst kopieren, dann löschen: ein Abbruch verliert nichts.
    await db.execute(
      'INSERT OR IGNORE INTO known_role (character_id, speaker_id) SELECT ?, speaker_id FROM known_role WHERE character_id = ?',
      [targetId, oldId]
    );
    await db.execute(
      `UPDATE character SET image_url = (SELECT image_url FROM character WHERE id = ?)
       WHERE id = ? AND image_url IS NULL`,
      [oldId, targetId]
    );
    await db.execute('DELETE FROM known_role WHERE character_id = ?', [oldId]);
    await db.execute('DELETE FROM character WHERE id = ?', [oldId]);
  }
}
