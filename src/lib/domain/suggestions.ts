import type { Db } from '$lib/db/db';
import type { SourceId } from '$lib/sources/types';
import { sourceLabel } from '$lib/sources/urls';
import { normName, normTitle } from '$lib/text/normalize';
import { createCollection, setWorkCollection } from './works';

/*
 * Vorschläge (Rollen zusammenführen, Sprecher-Dubletten, Kollektionen) werden bei jedem Aufruf
 * rein lesend aus den Daten berechnet; nur das Verwerfen wird gespeichert (dismissed_suggestion).
 * Übernehmen: Rollen über renameCharacter, Sprecher über mergeSpeakers, Kollektionen hier.
 */

export type RoleSuggestion = {
  kind: 'role';
  key: string;
  scope: string;
  workId: number | null;
  collectionId: number | null;
  from: { id: number; name: string };
  to: { id: number; name: string };
  speaker: { id: number; name: string };
  reason: string;
};
export type SpeakerInfo = { id: number; name: string; credits: number; sources: string[] };
export type SpeakerSuggestion = { kind: 'speaker'; key: string; keep: SpeakerInfo; merge: SpeakerInfo; reason: string };
export type CollectionSuggestion = {
  kind: 'collection';
  key: string;
  work: { id: number; title: string };
  target: { type: 'collection'; id: number; name: string } | { type: 'work'; id: number; title: string };
  suggestedName: string | null;
  sharedWord: string | null;
  sharedSpeakers: { id: number; name: string; main: boolean }[];
  reason: string;
};
export type Suggestion = RoleSuggestion | SpeakerSuggestion | CollectionSuggestion;

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

function pairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function label(source: string): string {
  return source === 'manual' ? 'manuell' : sourceLabel(source as SourceId);
}

// ---------- Rollen ----------

/** Füllwörter in Rollennamen (normalisiert), die allein keine Gemeinsamkeit begründen. */
const ROLE_FILLERS = new Set([
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'und',
  'von',
  'vom',
  'zum',
  'zur',
  'mit',
  'the',
  'and',
  'van',
  'herr',
  'frau',
  'mrs',
  'miss',
  'sir',
  'lady',
  'prof',
  'professor',
  'doktor',
  'captain',
  'kapitan',
  'konig',
  'king',
  'queen',
  'prinz',
  'prinzessin',
  'junge',
  'alte',
  'alter',
  'kleine',
  'kleiner',
  'old',
  'young',
  'little',
  'stimme',
  'voice',
  'erzahler',
  'narrator'
]);

function roleWords(norm: string): Set<string> {
  return new Set(norm.split(WORD_SPLIT).filter((w) => w.length >= 3 && !ROLE_FILLERS.has(w)));
}

function shareWord(a: Set<string>, b: Set<string>): boolean {
  for (const w of a) if (b.has(w)) return true;
  return false;
}

interface RoleCreditRow {
  work_id: number;
  title: string;
  collection_id: number | null;
  character_id: number;
  character_name: string;
  norm_name: string;
  scope: string;
  speaker_id: number;
  speaker_name: string;
  mapping_id: number | null;
  source: string | null;
}

interface CharInfo {
  id: number;
  name: string;
  words: Set<string>;
  credits: number;
}

function orient(a: CharInfo, b: CharInfo): [CharInfo, CharInfo] {
  if (a.name.length !== b.name.length) return a.name.length < b.name.length ? [a, b] : [b, a];
  if (a.credits !== b.credits) return a.credits < b.credits ? [a, b] : [b, a];
  return a.id > b.id ? [a, b] : [b, a];
}

/**
 * Rollenpaare desselben Sprechers, die vermutlich dieselbe Figur sind: im selben Werk aus verschiedenen
 * Quellen (gemeinsames Wort oder je Quelle genau eine Rolle) oder in derselben Kollektion (gemeinsames Wort).
 * Eine „Quelle“ ist hier eine Zuordnung (Fassung); manuelle Credits zählen als eigene Quelle.
 */
export async function roleSuggestions(db: Db): Promise<RoleSuggestion[]> {
  const rows = await db.select<RoleCreditRow>(
    `SELECT c.work_id, w.title, w.collection_id, c.character_id, ch.name AS character_name, ch.norm_name, ch.scope,
       c.speaker_id, s.name AS speaker_name, c.mapping_id, m.source
     FROM credit c
     JOIN work w ON w.id = c.work_id
     JOIN character ch ON ch.id = c.character_id
     JOIN speaker s ON s.id = c.speaker_id
     LEFT JOIN source_mapping m ON m.id = c.mapping_id
     WHERE c.hidden = 0
     ORDER BY c.work_id, c.speaker_id, c.character_id, c.id`
  );
  const collections = new Map(
    (await db.select<{ id: number; name: string }>('SELECT id, name FROM collection')).map((c) => [c.id, c.name])
  );

  const chars = new Map<number, CharInfo>();
  for (const r of rows) {
    const c = chars.get(r.character_id);
    if (c) c.credits++;
    else
      chars.set(r.character_id, {
        id: r.character_id,
        name: r.character_name,
        words: roleWords(r.norm_name),
        credits: 1
      });
  }

  const out: RoleSuggestion[] = [];
  const seen = new Set<string>();
  const push = (
    s: Omit<RoleSuggestion, 'kind' | 'key' | 'from' | 'to' | 'reason'>,
    a: CharInfo,
    b: CharInfo,
    reason: (f: CharInfo, t: CharInfo) => string
  ) => {
    const key = pairKey(a.id, b.id);
    if (seen.has(key)) return;
    seen.add(key);
    const [from, to] = orient(a, b);
    out.push({
      kind: 'role',
      key,
      ...s,
      from: { id: from.id, name: from.name },
      to: { id: to.id, name: to.name },
      reason: reason(from, to)
    });
  };

  // 1) Im selben Werk: je (Werk, Sprecher) die Rollen mit ihren Quellen (Zuordnungen).
  const byWorkSpeaker = new Map<string, RoleCreditRow[]>();
  for (const r of rows) {
    const k = `${r.work_id}:${r.speaker_id}`;
    const list = byWorkSpeaker.get(k);
    if (list) list.push(r);
    else byWorkSpeaker.set(k, [r]);
  }
  for (const group of byWorkSpeaker.values()) {
    const sourcesOf = new Map<number, Set<string>>();
    const sourceName = new Map<string, string>();
    const rolesPerSource = new Map<string, Set<number>>();
    for (const r of group) {
      const src = r.mapping_id == null ? 'manual' : String(r.mapping_id);
      sourceName.set(src, r.source ?? 'manual');
      (sourcesOf.get(r.character_id) ?? sourcesOf.set(r.character_id, new Set()).get(r.character_id)!).add(src);
      (rolesPerSource.get(src) ?? rolesPerSource.set(src, new Set()).get(src)!).add(r.character_id);
    }
    if (sourcesOf.size < 2) continue;
    const onePerSource = [...rolesPerSource.values()].every((s) => s.size === 1);
    const ids = [...sourcesOf.keys()];
    const first = group[0];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const sa = sourcesOf.get(ids[i])!;
        const sb = sourcesOf.get(ids[j])!;
        if ([...sa].some((x) => sb.has(x))) continue;
        const a = chars.get(ids[i])!;
        const b = chars.get(ids[j])!;
        if (!onePerSource && !shareWord(a.words, b.words)) continue;
        const srcLabel = (s: Set<string>) => [...new Set([...s].map((x) => label(sourceName.get(x)!)))].join(', ');
        push(
          {
            scope: first.scope,
            workId: first.work_id,
            collectionId: first.collection_id,
            speaker: { id: first.speaker_id, name: first.speaker_name }
          },
          a,
          b,
          (f, t) =>
            `${first.speaker_name} spricht in „${first.title}“ „${f.name}“ (${srcLabel(sourcesOf.get(f.id)!)}) und „${t.name}“ (${srcLabel(sourcesOf.get(t.id)!)})`
        );
      }
    }
  }

  // 2) In derselben Kollektion: je (Kollektions-Scope, Sprecher) die Rollen mit gemeinsamem Wort.
  const byScopeSpeaker = new Map<
    string,
    { scope: string; speakerId: number; speakerName: string; chars: Set<number> }
  >();
  for (const r of rows) {
    if (!r.scope.startsWith('c:')) continue;
    const k = `${r.scope}:${r.speaker_id}`;
    const g =
      byScopeSpeaker.get(k) ??
      byScopeSpeaker
        .set(k, { scope: r.scope, speakerId: r.speaker_id, speakerName: r.speaker_name, chars: new Set() })
        .get(k)!;
    g.chars.add(r.character_id);
  }
  for (const g of byScopeSpeaker.values()) {
    const ids = [...g.chars];
    const collectionId = Number(g.scope.slice(2));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = chars.get(ids[i])!;
        const b = chars.get(ids[j])!;
        if (!shareWord(a.words, b.words)) continue;
        push(
          { scope: g.scope, workId: null, collectionId, speaker: { id: g.speakerId, name: g.speakerName } },
          a,
          b,
          (f, t) =>
            `${g.speakerName} spricht in der Kollektion „${collections.get(collectionId) ?? ''}“ „${f.name}“ und „${t.name}“`
        );
      }
    }
  }
  return out;
}

// ---------- Sprecher ----------

/** Erlaubter Editierabstand nach Länge des kürzeren Namens. */
function maxDistance(len: number): number {
  return len >= 14 ? 2 : len >= 8 ? 1 : 0;
}

/** Alle Varianten mit bis zu k gelöschten Zeichen (inkl. des Namens selbst). */
function deletions(s: string, k: number): Set<string> {
  const out = new Set([s]);
  let frontier = [s];
  for (let d = 0; d < k; d++) {
    const next: string[] = [];
    for (const t of frontier) {
      for (let i = 0; i < t.length; i++) {
        const v = t.slice(0, i) + t.slice(i + 1);
        if (!out.has(v)) {
          out.add(v);
          next.push(v);
        }
      }
    }
    frontier = next;
  }
  return out;
}

/** Levenshtein-Abstand, abgebrochen sobald er max übersteigt (dann max + 1). */
function levenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Mögliche Sprecher-Dubletten: gleiche Namensteile in anderer Reihenfolge (oder exakt gleich, wenn die
 * Quelle sie als verschiedene Personen führt) bzw. kleiner Editierabstand. Paar-Vorauswahl über
 * Lösch-Varianten (symmetric delete), damit nicht alle Paare verglichen werden.
 */
export async function speakerSuggestions(db: Db): Promise<SpeakerSuggestion[]> {
  const speakers = await db.select<{ id: number; name: string; norm_name: string; credits: number }>(
    `SELECT s.id, s.name, s.norm_name, (SELECT COUNT(*) FROM credit c WHERE c.speaker_id = s.id) AS credits
     FROM speaker s ORDER BY s.id`
  );
  const refs = await db.select<{ speaker_id: number; source: string }>(
    'SELECT DISTINCT speaker_id, source FROM speaker_ref ORDER BY source'
  );
  const sources = new Map<number, string[]>();
  for (const r of refs) (sources.get(r.speaker_id) ?? sources.set(r.speaker_id, []).get(r.speaker_id)!).push(r.source);
  const info = new Map<number, SpeakerInfo>(
    speakers.map((s) => [
      s.id,
      { id: s.id, name: s.name, credits: Number(s.credits), sources: sources.get(s.id) ?? [] }
    ])
  );
  const norm = new Map(speakers.map((s) => [s.id, s.norm_name]));

  const pairs = new Map<string, { a: number; b: number; why: string }>();
  const addPair = (a: number, b: number, why: string) => {
    const key = pairKey(a, b);
    if (!pairs.has(key)) pairs.set(key, { a: Math.min(a, b), b: Math.max(a, b), why });
  };

  // Gleiche Namensteile (auch exakt gleich).
  const byTokens = new Map<string, number[]>();
  for (const s of speakers) {
    const k = s.norm_name.split(' ').sort().join(' ');
    (byTokens.get(k) ?? byTokens.set(k, []).get(k)!).push(s.id);
  }
  for (const ids of byTokens.values()) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const same = norm.get(ids[i]) === norm.get(ids[j]);
        addPair(ids[i], ids[j], same ? 'gleicher Name – laut Quelle verschiedene Personen' : 'Namensteile vertauscht');
      }
    }
  }

  // Editierabstand: Kandidaten teilen eine Lösch-Variante.
  const buckets = new Map<string, number[]>();
  for (const s of speakers) {
    const k = maxDistance(s.norm_name.length);
    if (k === 0) continue;
    for (const v of deletions(s.norm_name, k)) (buckets.get(v) ?? buckets.set(v, []).get(v)!).push(s.id);
  }
  for (const ids of buckets.values()) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        if (pairs.has(pairKey(ids[i], ids[j]))) continue;
        const na = norm.get(ids[i])!;
        const nb = norm.get(ids[j])!;
        const max = maxDistance(Math.min(na.length, nb.length));
        if (max === 0 || na === nb) continue;
        const d = levenshtein(na, nb, max);
        if (d <= max) addPair(ids[i], ids[j], `ähnlicher Name (Abstand ${d})`);
      }
    }
  }

  const describe = (s: SpeakerInfo) =>
    `${s.name}: ${s.credits} ${s.credits === 1 ? 'Rolle' : 'Rollen'} (${s.sources.length > 0 ? s.sources.map(label).join(', ') : 'manuell'})`;
  return [...pairs.entries()]
    .sort(([, x], [, y]) => x.a - y.a || x.b - y.b)
    .map(([key, p]) => {
      const a = info.get(p.a)!;
      const b = info.get(p.b)!;
      const [keep, merge] = b.credits > a.credits ? [b, a] : [a, b];
      return {
        kind: 'speaker' as const,
        key,
        keep,
        merge,
        reason: `${p.why} · ${describe(keep)} · ${describe(merge)}`
      };
    });
}

// ---------- Kollektionen ----------

/** Füllwörter in Titeln (normalisiert, ≥ 4 Buchstaben relevant). */
const TITLE_FILLERS = new Set([
  'staffel',
  'season',
  'film',
  'movie',
  'teil',
  'part',
  'kapitel',
  'chapter',
  'folge',
  'episode',
  'serie',
  'series',
  'show',
  'spiel',
  'game',
  'edition',
  'collection',
  'complete',
  'remastered',
  'definitive',
  'deluxe',
  'special',
  'ultimate',
  'reloaded',
  'returns',
  'origins',
  'eine',
  'einer',
  'eines',
  'einem',
  'einen',
  'uber',
  'unter',
  'nach',
  'gegen',
  'ohne',
  'with',
  'from',
  'into',
  'your',
  'this',
  'that',
  'what',
  'their',
  'dies',
  'diese',
  'dieser',
  'auch',
  'noch',
  'oder',
  'aber',
  'sind',
  'wird',
  'have'
]);

/** Titelwörter (normalisiert → Originalschreibweise) in Reihenfolge des Titels. */
function titleWords(title: string, into = new Map<string, string>()): Map<string, string> {
  for (const token of title.split(WORD_SPLIT)) {
    const n = normTitle(token);
    if (n.length < 4 || n.includes(' ') || TITLE_FILLERS.has(n) || into.has(n)) continue;
    into.set(n, token);
  }
  return into;
}

interface Entity {
  type: 'work' | 'collection';
  id: number;
  name: string;
  words: Map<string, string>;
  speakers: Map<number, boolean>;
}

/**
 * Werke ohne Kollektion, die zu einer bestehenden Kollektion oder einem anderen Werk ohne Kollektion
 * passen: ≥ 2 gemeinsame Sprecher oder gemeinsames Titelwort + ≥ 1 gemeinsamer Sprecher.
 */
export async function collectionSuggestions(db: Db): Promise<CollectionSuggestion[]> {
  const works = await db.select<{ id: number; title: string; collection_id: number | null }>(
    'SELECT id, title, collection_id FROM work ORDER BY id'
  );
  const collections = await db.select<{ id: number; name: string }>('SELECT id, name FROM collection ORDER BY id');
  const credits = await db.select<{ work_id: number; speaker_id: number; main: number }>(
    'SELECT work_id, speaker_id, MAX(is_main) AS main FROM credit WHERE hidden = 0 GROUP BY work_id, speaker_id'
  );
  const speakerNames = new Map(
    (
      await db.select<{ id: number; name: string }>(
        'SELECT id, name FROM speaker WHERE id IN (SELECT speaker_id FROM credit WHERE hidden = 0)'
      )
    ).map((s) => [s.id, s.name])
  );

  const entities = new Map<string, Entity>();
  for (const c of collections) {
    entities.set(`c${c.id}`, {
      type: 'collection',
      id: c.id,
      name: c.name,
      words: titleWords(c.name),
      speakers: new Map()
    });
  }
  const entityOfWork = new Map<number, Entity>();
  for (const w of works) {
    let e: Entity | undefined;
    if (w.collection_id == null) {
      e = { type: 'work', id: w.id, name: w.title, words: titleWords(w.title), speakers: new Map() };
      entities.set(`w${w.id}`, e);
    } else {
      e = entities.get(`c${w.collection_id}`);
      if (e) titleWords(w.title, e.words);
    }
    if (e) entityOfWork.set(w.id, e);
  }
  for (const c of credits) {
    const e = entityOfWork.get(c.work_id);
    if (!e) continue;
    e.speakers.set(c.speaker_id, (e.speakers.get(c.speaker_id) ?? false) || Number(c.main) === 1);
  }

  // Kandidatenpaare nur über gemeinsame Sprecher (jede Bedingung verlangt mindestens einen).
  const bySpeaker = new Map<number, Entity[]>();
  for (const e of entities.values()) {
    for (const sp of e.speakers.keys()) (bySpeaker.get(sp) ?? bySpeaker.set(sp, []).get(sp)!).push(e);
  }
  const candidates = new Map<string, { work: Entity; target: Entity }>();
  for (const list of bySpeaker.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        let [x, y] = [list[i], list[j]];
        if (x.type === 'collection' && y.type === 'collection') continue;
        if (x.type === 'collection' || (y.type === 'work' && y.id < x.id)) [x, y] = [y, x];
        const key = y.type === 'collection' ? `w${x.id}-c${y.id}` : `w${x.id}-w${y.id}`;
        if (!candidates.has(key)) candidates.set(key, { work: x, target: y });
      }
    }
  }

  const out: CollectionSuggestion[] = [];
  for (const [key, { work, target }] of candidates) {
    const shared: { id: number; name: string; main: boolean }[] = [];
    for (const [sp, main] of work.speakers) {
      if (!target.speakers.has(sp)) continue;
      shared.push({ id: sp, name: speakerNames.get(sp) ?? '', main: main && target.speakers.get(sp)! });
    }
    let sharedWord: string | null = null;
    for (const [n, original] of work.words) {
      if (target.words.has(n)) {
        sharedWord = original;
        break;
      }
    }
    if (shared.length < 2 && !(sharedWord != null && shared.length >= 1)) continue;
    shared.sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name, 'de'));
    const suggestedName =
      target.type === 'collection'
        ? null
        : (sharedWord ?? (target.name.length < work.name.length ? target.name : work.name));
    const parts: string[] = [];
    if (sharedWord != null) parts.push(`gemeinsames Wort ‚${sharedWord}‘`);
    parts.push(`gemeinsame Sprecher: ${shared.map((s) => (s.main ? `${s.name} (Hauptrolle)` : s.name)).join(', ')}`);
    out.push({
      kind: 'collection',
      key,
      work: { id: work.id, title: work.name },
      target:
        target.type === 'collection'
          ? { type: 'collection', id: target.id, name: target.name }
          : { type: 'work', id: target.id, title: target.name },
      suggestedName,
      sharedWord,
      sharedSpeakers: shared,
      reason: parts.join(' · ')
    });
  }
  return out.sort((a, b) => a.work.id - b.work.id || a.key.localeCompare(b.key));
}

/**
 * Übernimmt einen Kollektionsvorschlag: bestehende Kollektion → Werk zuordnen; sonst neue Kollektion
 * (Name: Parameter oder Vorschlag; leer → Fehler vor jedem Schreiben) und beide Werke zuordnen.
 */
export async function acceptCollectionSuggestion(db: Db, s: CollectionSuggestion, name?: string): Promise<number> {
  if (s.target.type === 'collection') {
    await setWorkCollection(db, s.work.id, s.target.id);
    return s.target.id;
  }
  const collectionName = (name ?? s.suggestedName ?? '').trim();
  if (collectionName === '') throw new Error('Kollektionsname fehlt');
  const id = await createCollection(db, collectionName);
  await setWorkCollection(db, s.work.id, id);
  await setWorkCollection(db, s.target.id, id);
  return id;
}

// ---------- Liste / Verwerfen ----------

/** Alle nicht verworfenen Vorschläge: erst Rollen, dann Sprecher, dann Kollektionen. */
export async function listSuggestions(db: Db): Promise<Suggestion[]> {
  const dismissed = new Set(
    (await db.select<{ kind: string; key: string }>('SELECT kind, key FROM dismissed_suggestion')).map(
      (d) => `${d.kind}|${d.key}`
    )
  );
  const all: Suggestion[] = [
    ...(await roleSuggestions(db)),
    ...(await speakerSuggestions(db)),
    ...(await collectionSuggestions(db))
  ];
  return all.filter((s) => !dismissed.has(`${s.kind}|${s.key}`));
}

export async function countSuggestions(db: Db): Promise<number> {
  return (await listSuggestions(db)).length;
}

export async function dismissSuggestion(db: Db, kind: Suggestion['kind'], key: string): Promise<void> {
  await db.execute('INSERT OR IGNORE INTO dismissed_suggestion (kind, key) VALUES (?, ?)', [kind, key]);
}
