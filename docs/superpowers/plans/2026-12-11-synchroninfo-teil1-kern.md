# Synchroninfo Teil 1 (Kern + Synchronkartei) – Implementierungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lauffähige Tauri-Desktop-App, in der man Filme/Serien über TVDB sucht, die Besetzung von Synchronkartei importiert, Kollektionen/Rollen pflegt, gesehen/„kenne ich“ markiert und Sprecher-Seiten mit drei Abschnitten sieht.

**Architecture:** Die gesamte Logik läuft in TypeScript im Webview. Datenzugriff über ein schmales `Db`-Interface (Tauri: `tauri-plugin-sql`; Tests: `better-sqlite3` in-memory). Quellen sind Adapter hinter einem `SourceAdapter`-Interface, HTML wird per `DOMParser` geparst (Tests: jsdom). Die UI (SvelteKit, statischer Adapter) ruft nur Service-Funktionen auf, kein SQL in Komponenten.

**Tech Stack:** Tauri 2, SvelteKit + Svelte 5, TypeScript, `@tauri-apps/plugin-sql` (sqlite), `@tauri-apps/plugin-http`, Vitest + jsdom, better-sqlite3 (nur Dev).

**Spec:** `docs/superpowers/specs/2026-12-11-synchroninfo-design.md`

**Nicht in Teil 1 (folgt in Teil 2):** aniSearch, Spielestimmen, IGDB/Spiele-Suche, Zusammenführen über mehrere Quellen pro Werk, Vorschläge-Seite (ähnliche Kollektionen/Sprecher-Dubletten). Teil 1 legt die Interfaces so an, dass Teil 2 nur Adapter und Vorschlagslogik ergänzt.

## Global Constraints

- Plattform: Windows primär; ein Nutzer, eine lokale SQLite-Datei.
- Höflichkeit: höchstens 1 Anfrage pro Sekunde pro Host, sequentiell; User-Agent `Synchroninfo/0.1 (private desktop app)`.
- Keine Secrets im Repo; TVDB-API-Key wird in der Tabelle `setting` gespeichert.
- SQL-Parameter ausschließlich positional mit `?` (funktioniert in sqlx und better-sqlite3).
- Keine DB-Transaktionen und keine Abhängigkeit von `ON DELETE CASCADE`/`PRAGMA foreign_keys` (tauri-plugin-sql nutzt einen Connection-Pool). Löschen abhängiger Zeilen passiert explizit im Code; Schreibfolgen sind so geordnet, dass ein Abbruch nichts Nutzerrelevantes verliert.
- Manuelle Nutzerdaten (manuelle Credits, Umbenennungsregeln, Overrides, `known_role`, `seen`, `my_version_mapping_id`, Kollektionszuordnung) werden von Import/Aktualisieren nie gelöscht oder überschrieben.
- UI-Optik: schlicht, angelehnt an synchronkartei.de (textlastig, kompakte Tabellen). UI-Tasks werden von Gemini 4 Neon umgesetzt oder mindestens geprüft (siehe Tasks 12–14).
- Episoden werden ignoriert.

## Review Focus

1. **Doppelte Zeilen bei Serien:** Synchronkartei-Serienseiten können dieselbe Rolle + denselben Sprecher mehrfach führen (Staffel/Episode-Spalten). Erwartung: eine Besetzung pro (Rolle, Sprecher). → Test in Task 4 (`dedupes repeated series rows`).
2. **Aktualisieren nach Nutzeränderungen:** Umbenennung, Ausblenden, Hauptrolle setzen, „kenne ich“ → nach Refresh alles noch da. → Test in Task 8 (`refresh keeps user data`).
3. **Werk wechselt Kollektion, nachdem Rollen schon markiert/umbenannt wurden:** „kenne ich“ und Umbenennungen gehen nicht verloren. → Test in Task 9 (`moving work into collection keeps known roles and rules`).
4. **Titel mit nachgestelltem Artikel / Sonderzeichen** („unbesiegbare Iron Man, Der“, „Katrin Fröhlich“, `&#39;`). Erwartung: Matching und Anzeige korrekt. → Tests in Task 3 und Task 4.
5. **Netzwerkfehler / geänderte Seitenstruktur:** Parser findet keine Tabelle → klarer Fehler „Seitenstruktur nicht erkannt“, bestehende Credits bleiben unangetastet. → Test in Task 8 (`failed fetch leaves existing credits`).

---

## Dateistruktur

```
src-tauri/                      Tauri-Shell (Plugins sql + http, Capabilities)
src/lib/db/db.ts                Db-Interface
src/lib/db/tauri-db.ts          Adapter tauri-plugin-sql
src/lib/db/schema.ts            Migrationen (SQL-Strings) + migrate()
src/lib/text/normalize.ts       normName, normTitle, parseYearRange, decodeEntities-frei
src/lib/net/fetcher.ts          Fetcher-Interface, RateLimitedFetcher, tauriFetch
src/lib/sources/types.ts        SourceAdapter, SourceCandidate, SourceWorkPage, SourceCredit
src/lib/sources/synchronkartei.ts
src/lib/meta/tvdb.ts            TVDB-Client
src/lib/domain/types.ts         Domänentypen (Work, Collection, …, SpeakerView)
src/lib/domain/settings.ts
src/lib/domain/resolve.ts       Sprecher-/Rollenauflösung, Scope, reassignScope
src/lib/domain/importer.ts      importMapping, refreshWork, Overrides, Aufräumen
src/lib/domain/matching.ts      Kandidatensuche + Auto-Auswahl
src/lib/domain/works.ts         Werke/Kollektionen/Rollen/Sprecher bearbeiten
src/lib/domain/queries.ts       getSpeakerView, getWorkView, getCollectionView, searchAll
src/lib/services.ts             Singleton: db, fetcher, adapters, tvdb (App-Verdrahtung)
src/routes/…                    Seiten (Tasks 12–14)
tests/helpers/test-db.ts        better-sqlite3-Adapter + frische migrierte DB
tests/fixtures/synchronkartei/  gespeicherte HTML-Seiten
tests/fixtures/tvdb/            JSON-Antworten
```

---

### Task 1: Projektgerüst

**Files:**
- Create: Tauri-2-App mit SvelteKit-Template (TypeScript) im Repo-Root, `vitest.config.ts`, `tests/smoke.test.ts`
- Modify: `README.md` (Kurzbeschreibung + `npm run tauri dev`, `npm test`)

**Interfaces:**
- Produces: `npm test` (Vitest, Environment `jsdom`), `npm run check` (svelte-check), `npm run tauri dev`.

- [ ] **Step 1:** `npm create tauri-app@latest` mit Template SvelteKit/TypeScript, Paketmanager npm, App-Name `synchroninfo`, Identifier `de.synchroninfo.app`; Dateien ins Repo-Root übernehmen (README behalten). SvelteKit `adapter-static` mit `fallback: 'index.html'`, `ssr = false` in `src/routes/+layout.ts`.
- [ ] **Step 2:** Plugins hinzufügen: `npm run tauri add sql` (Feature `sqlite`) und `npm run tauri add http`. In `src-tauri/capabilities/default.json` `sql:default`, `sql:allow-execute`, `sql:allow-select`, `sql:allow-load` sowie `http:default` mit Allow-Liste `https://www.synchronkartei.de/*`, `https://api4.thetvdb.com/*` freigeben.
- [ ] **Step 3:** Dev-Abhängigkeiten `vitest jsdom better-sqlite3 @types/better-sqlite3`; `vitest.config.ts` mit `environment: 'jsdom'`, `include: ['tests/**/*.test.ts']`, Alias `$lib` → `src/lib`. Skript `"test": "vitest run"`.
- [ ] **Step 4:** `tests/smoke.test.ts`: `expect(new DOMParser().parseFromString('<p>x</p>','text/html').querySelector('p')?.textContent).toBe('x')`.
- [ ] **Step 5:** `npm test` → PASS; `npm run check` → 0 errors; `npm run tauri dev` öffnet ein Fenster (manuell prüfen, dann schließen).
- [ ] **Step 6:** `.gitignore` enthält `node_modules`, `src-tauri/target`, `build`, `.svelte-kit`. Commit `chore: scaffold Tauri + SvelteKit app`.

---

### Task 2: Datenbank-Schicht und Schema

**Files:**
- Create: `src/lib/db/db.ts`, `src/lib/db/tauri-db.ts`, `src/lib/db/schema.ts`, `tests/helpers/test-db.ts`, `tests/db/schema.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Db {
    execute(sql: string, params?: unknown[]): Promise<{ lastInsertId: number; rowsAffected: number }>;
    select<T>(sql: string, params?: unknown[]): Promise<T[]>;
  }
  export async function migrate(db: Db): Promise<void>;          // schema.ts, idempotent
  export async function openTauriDb(): Promise<Db>;               // tauri-db.ts, Datei 'sqlite:synchroninfo.db'
  export async function createTestDb(): Promise<Db>;              // tests/helpers, ':memory:' + migrate
  ```
- Schema v1 (in `schema.ts` als Migration 1; Versionsstand in `PRAGMA user_version`):
  ```sql
  CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE collection (id INTEGER PRIMARY KEY, name TEXT NOT NULL, search_text TEXT NOT NULL DEFAULT '');
  CREATE TABLE collection_ref (id INTEGER PRIMARY KEY, collection_id INTEGER NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('tvdb','igdb')), external_id TEXT NOT NULL,
    name TEXT NOT NULL, UNIQUE (provider, external_id));
  CREATE TABLE work (id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('film','serie','spiel')),
    title TEXT NOT NULL, original_title TEXT, year INTEGER, image_url TEXT,
    tvdb_id TEXT, tvdb_kind TEXT CHECK (tvdb_kind IN ('movie','series')), igdb_id TEXT,
    seen INTEGER NOT NULL DEFAULT 0, collection_id INTEGER, my_version_mapping_id INTEGER,
    manual INTEGER NOT NULL DEFAULT 0, search_text TEXT NOT NULL DEFAULT '');
  CREATE TABLE source_mapping (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, source TEXT NOT NULL,
    url TEXT NOT NULL, version_label TEXT, last_fetched_at TEXT, last_error TEXT, UNIQUE (work_id, url));
  CREATE TABLE speaker (id INTEGER PRIMARY KEY, name TEXT NOT NULL, norm_name TEXT NOT NULL);
  CREATE INDEX speaker_norm ON speaker (norm_name);
  CREATE TABLE speaker_ref (id INTEGER PRIMARY KEY, speaker_id INTEGER NOT NULL, source TEXT NOT NULL, url TEXT NOT NULL UNIQUE);
  -- scope = 'c:<collection_id>' oder 'w:<work_id>'
  CREATE TABLE character (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL,
    norm_name TEXT NOT NULL, image_url TEXT, UNIQUE (scope, norm_name));
  CREATE TABLE rename_rule (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, from_norm TEXT NOT NULL,
    to_name TEXT NOT NULL, UNIQUE (scope, from_norm));
  CREATE TABLE credit (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, mapping_id INTEGER, -- NULL = manuell
    import_gen INTEGER NOT NULL DEFAULT 0, character_id INTEGER NOT NULL, speaker_id INTEGER NOT NULL,
    raw_role TEXT NOT NULL, raw_speaker TEXT NOT NULL, raw_speaker_url TEXT,
    is_main_source INTEGER, is_main INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE credit_override (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, source TEXT NOT NULL,
    role_norm TEXT NOT NULL, speaker_norm TEXT NOT NULL, hidden INTEGER, speaker_id INTEGER, is_main INTEGER,
    UNIQUE (work_id, source, role_norm, speaker_norm));
  CREATE TABLE known_role (character_id INTEGER NOT NULL, speaker_id INTEGER NOT NULL, PRIMARY KEY (character_id, speaker_id));
  ```

- [ ] **Step 1: Failing tests** in `tests/db/schema.test.ts`:
  - `migrate creates all tables`: nach `createTestDb()` liefert `select name from sqlite_master where type='table'` alle 12 Tabellennamen oben.
  - `migrate is idempotent`: zweimal `migrate(db)` wirft nicht, `PRAGMA user_version` = 1.
  - `execute returns lastInsertId`: Insert in `collection` liefert `lastInsertId` 1, `select` liefert die Zeile.
- [ ] **Step 2:** `npx vitest run tests/db` → FAIL (Module fehlen).
- [ ] **Step 3:** Implementieren. `tauri-db.ts` wrappt `Database.load('sqlite:synchroninfo.db')` (Datei im App-Config-Verzeichnis, Standardverhalten des Plugins); `select` und `execute` reichen nur durch. `migrate` führt Migrationen mit Index > `user_version` aus und setzt danach `PRAGMA user_version`.
- [ ] **Step 4:** Tests → PASS.
- [ ] **Step 5:** Commit `feat: db layer and schema v1`.

---

### Task 3: Text-Normalisierung

**Files:** Create `src/lib/text/normalize.ts`, `tests/text/normalize.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function normName(s: string): string;          // für Namen/Rollen: NFKD, Diakritika weg, lower, ß→ss, Whitespace zusammenfassen, trim
  export function normTitle(s: string): string;         // normName + nachgestellten Artikel nach vorn ("X, Der" → "der x") + Satzzeichen außer Ziffern/Buchstaben → Leerzeichen
  export function parseYearRange(s: string): { from: number | null; to: number | null };  // "(2009-2012)", "(2025-)", "(1951)"
  export function searchText(...parts: (string | null | undefined)[]): string;  // normName der Teile, mit ' ' verbunden
  ```

- [ ] **Step 1: Failing tests:**
  - `normName('  Katrin  Fröhlich ')` → `'katrin frohlich'`; `normName('Groß')` → `'gross'`.
  - `normTitle('unbesiegbare Iron Man, Der')` → `'der unbesiegbare iron man'`; `normTitle('Iron Man: Rise of Technovore')` → `'iron man rise of technovore'`; `normTitle('Invincible Iron Man, The')` → `'the invincible iron man'`.
  - `parseYearRange('(2009-2012)')` → `{from:2009,to:2012}`; `'(2025-)'` → `{from:2025,to:null}`; `'(1951)'` → `{from:1951,to:1951}`; `''` → `{from:null,to:null}`.
  - `searchText('Iron Man', null, 'Tony Stark')` → `'iron man tony stark'`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementieren (Artikel-Liste: der, die, das, the, a, an, le, la, les, il). **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: text normalization`.

---

### Task 4: Synchronkartei-Adapter (Parser)

**Files:**
- Create: `src/lib/sources/types.ts`, `src/lib/sources/synchronkartei.ts`, `tests/sources/synchronkartei.test.ts`, `tests/fixtures/synchronkartei/{search-iron-man,film-12006,film-26135,serie-23541}.html`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type SourceId = 'synchronkartei' | 'anisearch' | 'spielestimmen';
  export type WorkKind = 'film' | 'serie' | 'spiel';
  export interface SourceCandidate { source: SourceId; url: string; title: string; year: number | null; kind: WorkKind; versionLabel: string | null; }
  export interface SourceCredit { roleName: string; speakerName: string; speakerUrl: string | null; isMain: boolean | null; position: number; imageUrl: string | null; }
  export interface SourceWorkPage { title: string; year: number | null; versionLabel: string | null; credits: SourceCredit[]; }
  export interface SourceAdapter { id: SourceId; kinds: WorkKind[]; search(query: string): Promise<SourceCandidate[]>; fetchWork(url: string): Promise<SourceWorkPage>; }
  export class PageStructureError extends Error {}
  ```
- Produces (`synchronkartei.ts`): `parseSearch(html: string): SourceCandidate[]`, `parseWorkPage(html: string): SourceWorkPage`, `createSynchronkartei(fetcher: Fetcher): SourceAdapter` (Fetcher aus Task 5; Suche: `GET https://www.synchronkartei.de/suche?q=<encoded>`).
- Fakten zur Seite (recherchiert 2026-12-11):
  - Suche: `<h2 id="filme">` und `<h2 id="serien">`, jeweils gefolgt von `<ul>` mit `<li><a href="/film/12006">Iron Man  (2008)</a> (24)</li>`; Fassung als Suffix `[Synchro (1977)]`. Nur diese zwei Listen auswerten, nicht „Filmrollen“/„Serienrollen“/„Episoden“.
  - Werkseite: `<h1>Iron Man <small>(2008)</small> …</h1>`; Fassung: `<p><strong>Version: </strong>Synchro (1977)</p>`; Besetzung: erste `table.table`, Zeilen in `tbody tr`, Spalte 2 = `<a href="/person/<id>/sprecher">Name</a>`, Spalte 3 = Rollenname (Text). Serien haben zusätzlich Staffel/Episode-Spalten.
  - URLs immer absolut speichern (`https://www.synchronkartei.de/film/12006`).

- [ ] **Step 1:** Fixtures laden (einmalig, Ergebnis committen):
  ```bash
  UA="Synchroninfo/0.1 (private desktop app)"; F=tests/fixtures/synchronkartei; mkdir -p $F
  curl -s -A "$UA" "https://www.synchronkartei.de/suche?q=Iron+Man" -o $F/search-iron-man.html; sleep 1
  curl -s -A "$UA" https://www.synchronkartei.de/film/12006 -o $F/film-12006.html; sleep 1
  curl -s -A "$UA" https://www.synchronkartei.de/film/26135 -o $F/film-26135.html; sleep 1
  curl -s -A "$UA" https://www.synchronkartei.de/serie/23541 -o $F/serie-23541.html
  ```
- [ ] **Step 2: Failing tests:**
  - `parseSearch finds films and series only`: 8 Kandidaten `kind:'film'`, 5 `kind:'serie'`; enthält `{url:'https://www.synchronkartei.de/film/12006', title:'Iron Man', year:2008, kind:'film', versionLabel:null}`; enthält `{url:'…/film/26135', title:'Roboter der Sterne', year:1974, versionLabel:'Synchro (1977)'}`; enthält `{url:'…/serie/17063', title:'Iron Man - Die Zukunft beginnt', year:2009}`. Keine URL `…/film/43904` (stammt aus „Filmrollen“).
  - `parseWorkPage film`: `title 'Iron Man'`, `year 2008`, `versionLabel null`; erster Credit `{roleName:'Tony Stark / Iron Man', speakerName:'Tobias Meister', speakerUrl:'https://www.synchronkartei.de/person/6_nwyFOBb/sprecher', isMain:null, position:0}`; zweiter Credit `roleName "Virginia 'Pepper' Potts"`, `speakerName 'Katrin Fröhlich'`.
  - `parseWorkPage version label`: film-26135 → `versionLabel 'Synchro (1977)'`.
  - `parseWorkPage series`: serie-23541 → erster Credit `roleName 'Tony Stark / Iron Man'`, `speakerName 'Peter Lontzek'`.
  - `dedupes repeated series rows`: synthetisches HTML mit zwei identischen Zeilen (gleiche Rolle, gleicher Sprecher, andere Episode) → 1 Credit.
  - `throws PageStructureError without cast table`: `parseWorkPage('<html><h1>X</h1></html>')` wirft `PageStructureError`. Eine Seite mit Tabelle, aber 0 Zeilen, liefert `credits: []`.
  - `rows without speaker link are skipped`: Zeile ohne `/sprecher`-Link (z. B. „unbekannt“) erzeugt keinen Credit.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implementieren mit `DOMParser`; Titel aus `h1` ohne `small`/Links, Text getrimmt. **Step 5:** Run → PASS.
- [ ] **Step 6:** Commit `feat: synchronkartei parser`.

---

### Task 5: Fetcher mit Rate-Limit

**Files:** Create `src/lib/net/fetcher.ts`, `tests/net/fetcher.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FetchInit { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; }
  export interface Fetcher { text(url: string, init?: FetchInit): Promise<string>; json<T>(url: string, init?: FetchInit): Promise<T>; }
  export class HttpError extends Error { constructor(public status: number, public url: string) }
  export function createRateLimitedFetcher(raw: (url: string, init: FetchInit) => Promise<{ status: number; text: string }>,
    opts?: { minIntervalMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> }): Fetcher;  // default 1000 ms pro Host
  export function tauriRawFetch(url: string, init: FetchInit): Promise<{ status: number; text: string }>;  // @tauri-apps/plugin-http, setzt User-Agent
  ```

- [ ] **Step 1: Failing tests** (Fake-Uhr über `now`/`sleep`):
  - `waits between requests to same host`: zwei Aufrufe an `https://a.de/1` und `/2` → `sleep` wurde mit ~1000 aufgerufen.
  - `does not wait across hosts`: `a.de` dann `b.de` → kein `sleep`.
  - `requests are sequential per host`: drei parallele Aufrufe an denselben Host → `raw` wird nacheinander aufgerufen (nie zwei gleichzeitig offen).
  - `non-2xx throws HttpError`: Status 404 → `HttpError` mit `status 404`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren (Promise-Kette pro Host). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: rate limited fetcher`.

---

### Task 6: Einstellungen und TVDB-Client

**Files:** Create `src/lib/domain/settings.ts`, `src/lib/meta/tvdb.ts`, `tests/meta/tvdb.test.ts`, `tests/fixtures/tvdb/{login,search-movie,movie-extended,list-extended}.json`

**Interfaces:**
- Produces:
  ```ts
  // settings.ts
  export async function getSetting(db: Db, key: 'tvdbApiKey'): Promise<string | null>;
  export async function setSetting(db: Db, key: 'tvdbApiKey', value: string): Promise<void>;
  // tvdb.ts
  export interface MetaHit { provider: 'tvdb'; externalId: string; kind: 'movie' | 'series'; title: string; originalTitle: string | null; year: number | null; imageUrl: string | null; }
  export interface MetaList { provider: 'tvdb'; externalId: string; name: string; official: boolean; }
  export interface TvdbClient { search(query: string, kind: 'movie' | 'series'): Promise<MetaHit[]>; lists(externalId: string, kind: 'movie' | 'series'): Promise<MetaList[]>; listMembers(listId: string): Promise<MetaHit[]>; }
  export class MissingApiKeyError extends Error {}
  export function createTvdbClient(fetcher: Fetcher, getApiKey: () => Promise<string | null>): TvdbClient;
  ```
- API: Basis `https://api4.thetvdb.com/v4`; `POST /login {apikey}` → `data.token` (im Speicher cachen; bei 401 einmal neu einloggen); `GET /search?query=…&type=movie|series&limit=20`; Listen über `GET /movies/{id}/extended` bzw. `/series/{id}/extended` → `data.lists`; Mitglieder einer Liste über `GET /lists/{id}/extended` → `data.entities` (je Eintrag `movieId` oder `seriesId`; Titel/Jahr bei Bedarf per `/movies/{id}` bzw. `/series/{id}` nachladen). **Vor dem Schreiben der Fixtures die Feldnamen gegen die offizielle Swagger-Doku prüfen** (https://thetvdb.github.io/v4-api/) und Fixtures in genau dieser Form anlegen. Titel: deutscher Titel aus `translations.deu`, sonst `name`; `originalTitle` = `name`, falls abweichend.
- Nur `official: true`-Listen werden später als Kollektionsvorschlag angeboten.

- [ ] **Step 1: Failing tests** (Fake-Fetcher, der Fixtures zurückgibt und Aufrufe protokolliert):
  - `search maps german title`: Hit mit `translations.deu = 'Der unglaubliche Hulk'`, `name='The Incredible Hulk'` → `title 'Der unglaubliche Hulk'`, `originalTitle 'The Incredible Hulk'`.
  - `logs in once and reuses token`: zwei Suchen → genau ein `POST /login`; Suche trägt `Authorization: Bearer <token>`.
  - `relogin on 401`: erste Suche liefert 401 → neuer Login, Wiederholung erfolgreich.
  - `missing key throws MissingApiKeyError`.
  - `lists returns official flag`.
  - `listMembers returns movies and series of a list` (Fixture `list-extended.json`).
  - `settings roundtrip`: `setSetting` dann `getSetting` liefert den Wert; Überschreiben funktioniert.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: settings and tvdb client`.

---

### Task 7: Auflösung von Sprechern und Rollen

**Files:** Create `src/lib/domain/types.ts`, `src/lib/domain/resolve.ts`, `tests/domain/resolve.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function scopeOf(work: { id: number; collection_id: number | null }): string;   // 'c:12' | 'w:5'
  export async function resolveSpeaker(db: Db, name: string, url: string | null, source: SourceId): Promise<number>;
  export async function resolveCharacter(db: Db, scope: string, rawRole: string): Promise<number>;
  export async function reassignScope(db: Db, scope: string): Promise<void>;
  ```
- Regeln:
  - `resolveSpeaker`: 1) `speaker_ref.url = url` → dessen Sprecher; 2) sonst Sprecher mit `norm_name = normName(name)` (bei mehreren: kleinste id); 3) sonst neu anlegen. Bei 2/3 wird `url` (falls vorhanden) als `speaker_ref` ergänzt.
  - `resolveCharacter`: `target = rename_rule(scope, normName(raw)).to_name ?? raw`; Charakter mit `(scope, normName(target))` holen oder mit `name = target` anlegen.
  - `reassignScope`: für alle Credits der Werke im Scope `character_id` neu per `resolveCharacter(scope, raw_role)` setzen. Danach jeder Charakter dieses Scopes ohne Credits: seine `known_role`-Zeilen und `image_url` gehen an den Charakter, der die meisten seiner früheren Credits übernommen hat (`known_role` per `INSERT OR IGNORE`), dann wird er gelöscht. Die Vorher-Zuordnung (credit → alter Charakter) wird dafür vor dem Umhängen eingelesen.

- [ ] **Step 1: Failing tests** (Werke/Credits per kleinem Insert-Helper im Test anlegen):
  - `same url resolves same speaker even with different name spelling`.
  - `same normalized name merges across sources`: `'Tobias Meister'` (Synchronkartei-URL) und `'tobias  meister'` (anderer Quelle, andere URL) → gleiche id, zwei `speaker_ref`.
  - `split speakers stay split`: zwei Sprecher mit gleichem Namen und je eigener `speaker_ref` → URL-Match gewinnt, keine Zusammenführung.
  - `rename rule maps raw role`: Regel `('c:1','hershel layton' → 'Professor Layton')` → `resolveCharacter('c:1','Hershel Layton')` = Charakter `Professor Layton`; zweiter Aufruf mit `'Professor Layton'` → gleiche id.
  - `same name in different scopes are different characters`.
  - `reassignScope moves known_role to surviving character`: Charaktere A „Hershel Layton“ (known mit Sprecher S) und B „Professor Layton“; Regel hershel → Professor Layton; nach `reassignScope` existiert nur B, `known_role(B,S)` vorhanden.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: speaker and character resolution`.

---

### Task 8: Import und Aktualisieren

**Files:** Create `src/lib/domain/importer.ts`, `tests/domain/importer.test.ts`

**Interfaces:**
- Consumes: `SourceAdapter` (Task 4), `resolveSpeaker`/`resolveCharacter`/`scopeOf` (Task 7).
- Produces:
  ```ts
  export interface ImportResult { mappingId: number; credits: number; error: string | null; }
  export async function importMapping(db: Db, adapters: Record<SourceId, SourceAdapter>, mappingId: number): Promise<ImportResult>;
  export async function refreshWork(db: Db, adapters: Record<SourceId, SourceAdapter>, workId: number): Promise<ImportResult[]>;
  export async function applyOverride(db: Db, creditId: number): Promise<void>;
  export async function cleanupOrphans(db: Db): Promise<void>;
  ```
- Ablauf `importMapping`: Seite holen und parsen; bei Fehler `source_mapping.last_error` setzen, Ergebnis mit `error` zurückgeben, **nichts löschen**. Bei Erfolg: `version_label` aktualisieren; `gen = max(import_gen)+1`; Credits mit neuem `gen` einfügen (`is_main_source` aus der Quelle, `is_main = is_main_source ?? 0`), auf jeden neuen Credit `applyOverride`; danach alte Credits dieses Mappings (`import_gen <> gen`) löschen; `last_fetched_at` setzen, `last_error = NULL`; `cleanupOrphans`.
- `applyOverride`: passende `credit_override`-Zeile über `(work_id, source, normName(raw_role), normName(raw_speaker))`; gesetzte Felder (`hidden`, `speaker_id`, `is_main`) übernehmen. Gilt nicht für manuelle Credits (`mapping_id IS NULL`).
- `cleanupOrphans`: löscht Charaktere ohne Credits und ohne `known_role`, Sprecher ohne Credits und ohne `known_role` (samt ihrer `speaker_ref`).

- [ ] **Step 1: Failing tests** (Fake-Adapter mit festen `SourceWorkPage`s):
  - `import creates credits speakers characters`: 3 Credits → 3 `credit`-Zeilen, `version_label` gesetzt.
  - `refresh replaces scraped credits but keeps manual credits`.
  - `refresh keeps user data`: vor Refresh Umbenennungsregel, Override `hidden=1` für eine Zeile, Override `is_main=1` für eine andere, `known_role`, `seen=1` → nach Refresh (gleiche Quelldaten) alle Effekte noch sichtbar (versteckter Credit `hidden=1`, Hauptrolle `is_main=1`, Charaktername umbenannt, `known_role` da, `seen=1`).
  - `override speaker correction applied`: Override `speaker_id = S2` → Credit zeigt S2 nach Import.
  - `failed fetch leaves existing credits`: Adapter wirft `PageStructureError` beim zweiten Import → alte Credits unverändert, `last_error` gefüllt, Ergebnis `error` nicht null.
  - `orphans cleaned but known kept`: Rolle verschwindet aus der Quelle → Charakter ohne `known_role` gelöscht; Charakter mit `known_role` bleibt.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: import and refresh with overrides`.

---

### Task 9: Werke, Kollektionen, Rollen, Sprecher bearbeiten

**Files:** Create `src/lib/domain/works.ts`, `tests/domain/works.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface NewWork { type: WorkKind; title: string; originalTitle?: string | null; year?: number | null; imageUrl?: string | null; tvdbId?: string | null; tvdbKind?: 'movie' | 'series' | null; manual?: boolean; }
  export async function createWork(db: Db, w: NewWork): Promise<number>;            // pflegt search_text
  export async function deleteWork(db: Db, workId: number): Promise<void>;          // löscht Mappings, Credits, Overrides, w:-Scope-Daten, dann cleanupOrphans
  export async function setSeen(db: Db, workId: number, seen: boolean): Promise<void>;
  export async function addMapping(db: Db, workId: number, source: SourceId, url: string, versionLabel?: string | null): Promise<number>;
  export async function removeMapping(db: Db, mappingId: number): Promise<void>;   // löscht dessen Credits; setzt my_version_mapping_id ggf. auf NULL
  export async function setMyVersion(db: Db, workId: number, mappingId: number | null): Promise<void>;
  export async function createCollection(db: Db, name: string, ref?: { provider: 'tvdb'; externalId: string; name: string }): Promise<number>;
  export async function findCollectionByRef(db: Db, provider: 'tvdb', externalId: string): Promise<number | null>;
  export async function renameCollection(db: Db, id: number, name: string): Promise<void>;
  export async function setWorkCollection(db: Db, workId: number, collectionId: number | null): Promise<void>;
  export async function renameCharacter(db: Db, characterId: number, newName: string): Promise<void>;  // Umbenennen + Zusammenführen
  export async function setKnown(db: Db, characterId: number, speakerId: number, known: boolean): Promise<void>;
  export async function addManualCredit(db: Db, workId: number, roleName: string, speakerName: string, isMain: boolean): Promise<number>;
  export async function deleteManualCredit(db: Db, creditId: number): Promise<void>;
  export async function setCreditOverride(db: Db, creditId: number, o: { hidden?: boolean | null; speakerId?: number | null; isMain?: boolean | null }): Promise<void>; // Upsert + applyOverride; bei manuellen Credits direkt Spalten setzen
  export async function mergeSpeakers(db: Db, keepId: number, mergeId: number): Promise<void>;
  export async function splitSpeakerRef(db: Db, speakerRefId: number): Promise<number>;     // neuer Sprecher mit dieser Ref + Credits mit raw_speaker_url = ref.url
  ```
- `setWorkCollection`: alte Scope `s1`, neue `s2`. Umbenennungsregeln aus `s1` nach `s2` kopieren (`INSERT OR IGNORE`, nur wenn `s1` ein `w:`-Scope war), Charaktere aus `s1` mit Credits dieses Werks behalten ihre `known_role` (wird über `reassignScope` auf `s2` übertragen: vor dem Umhängen Paare (normName(Charaktername), speaker_id) merken und danach im neuen Scope wieder setzen), dann `reassignScope(s1)` und `reassignScope(s2)`.
- `renameCharacter`: für jeden unterschiedlichen `raw_role` der Credits dieses Charakters Regel `(scope, normName(raw) → newName)` upserten; dann `reassignScope(scope)`. Existiert im Scope bereits ein Charakter mit `newName`, entsteht dadurch automatisch die Zusammenführung.
- `mergeSpeakers`: Refs, Credits, `known_role` (`INSERT OR IGNORE`), `credit_override.speaker_id` von `mergeId` auf `keepId`, dann `mergeId` löschen.

- [ ] **Step 1: Failing tests:**
  - `moving work into collection keeps known roles and rules`: Werk W (ohne Kollektion) mit Regel „hershel layton → Professor Layton“ und `known_role(Professor Layton, S)`; `setWorkCollection(W, C)` → im Scope `c:C` existiert „Professor Layton“ mit `known_role(…, S)`, Regel liegt in `c:C`.
  - `same role name across works in collection becomes one character`: zwei Werke in C, beide „Tony Stark / Iron Man“ von S → ein Charakter mit 2 Credits.
  - `renameCharacter merges into existing`: „Hershel Layton“ → „Professor Layton“ (existiert) → ein Charakter; nach erneutem Import (Task-8-Fake) bleibt es einer.
  - `addManualCredit survives refresh` (mit `refreshWork`).
  - `hide scraped credit via override survives refresh`.
  - `mergeSpeakers moves refs credits and known`; `splitSpeakerRef creates separate speaker and re-import keeps them separate`.
  - `removeMapping clears my_version`.
  - `deleteWork removes credits and orphans`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: editing works, collections, characters, speakers`.

---

### Task 10: Quellen-Zuordnung und Werk-Hinzufügen-Ablauf

**Files:** Create `src/lib/domain/matching.ts`, `tests/domain/matching.test.ts`

**Interfaces:**
- Consumes: `TvdbClient`, `SourceAdapter`, `createWork`, `addMapping`, `importMapping`, `createCollection`, `findCollectionByRef`, `setWorkCollection`.
- Produces:
  ```ts
  export interface MatchResult { source: SourceId; candidates: SourceCandidate[]; autoPicked: SourceCandidate[]; }
  export async function findSourceCandidates(adapter: SourceAdapter, work: { title: string; originalTitle: string | null; year: number | null; kind: WorkKind }): Promise<MatchResult>;
  export interface AddPlan { hit: MetaHit; matches: MatchResult[]; collectionOptions: MetaList[]; existingCollectionId: number | null; }
  export async function prepareAdd(db: Db, tvdb: TvdbClient, adapters: SourceAdapter[], hit: MetaHit): Promise<AddPlan>;
  export interface AddChoice { mappings: { source: SourceId; url: string; versionLabel: string | null }[]; collection: { existingId: number } | { tvdbList: MetaList } | null; }
  export async function commitAdd(db: Db, adapters: Record<SourceId, SourceAdapter>, hit: MetaHit, choice: AddChoice): Promise<{ workId: number; results: ImportResult[] }>;
  export async function missingFromCollection(db: Db, tvdb: TvdbClient, collectionId: number): Promise<MetaHit[]>;  // Mitglieder aller TVDB-Refs der Kollektion, deren tvdb_id noch kein lokales Werk hat
  ```
- Regeln:
  - Suche mit deutschem Titel, zusätzlich mit Originaltitel, falls abweichend; Kandidaten nach URL deduplizieren; nur Kandidaten mit passender `kind` (`movie`→`film`, `series`→`serie`).
  - Auto-Auswahl: Kandidaten mit `normTitle` gleich dem deutschen oder Originaltitel **und** gleichem Jahr (`year`, bei Serien Startjahr). Genau ein Treffer → `autoPicked = [der]`. Mehrere Treffer, die sich nur in `versionLabel` unterscheiden → alle in `autoPicked` (alle Fassungen werden importiert, Spec „Synchronfassungen“). Sonst `autoPicked = []`, der Nutzer wählt.
  - `prepareAdd`: `collectionOptions` = offizielle TVDB-Listen; `existingCollectionId` = erste Liste, die per `findCollectionByRef` schon lokal existiert.
  - `commitAdd`: Werk anlegen; Kollektion setzen (bestehende oder neu aus TVDB-Liste mit Ref); Mappings anlegen; jedes importieren. Ein Werk mit gleicher `tvdb_id` existiert schon → Fehler `WorkExistsError` mit dessen id.

- [ ] **Step 1: Failing tests** (Fake-Adapter mit `parseSearch`-Ergebnis aus der Iron-Man-Fixture):
  - `autopicks exact title and year`: Werk „Iron Man“ 2008 film → `autoPicked` = nur `/film/12006` (nicht die Serie 2010, nicht „Iron Man 2“).
  - `matches trailing article titles`: Werk „Der unbesiegbare Iron Man“ 1966, kind serie → `/serie/43450`.
  - `multiple versions all autopicked`: Fake mit zwei Kandidaten gleicher Titel/Jahr, Versionen „Synchro (1977)“ und „Synchro (2005)“ → beide.
  - `no exact match leaves choice to user`.
  - `prepareAdd prefers existing local collection`.
  - `commitAdd rejects duplicate tvdb id`.
  - `missingFromCollection lists only not-yet-imported members`: Liste mit 3 Filmen, einer lokal vorhanden → 2 Treffer.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: source matching and add-work flow`.

---

### Task 11: Abfragen für die Seiten

**Files:** Create `src/lib/domain/queries.ts`, `tests/domain/queries.test.ts`; Typen in `src/lib/domain/types.ts` ergänzen

**Interfaces:**
- Produces:
  ```ts
  export interface WorkRef { id: number; title: string; year: number | null; type: WorkKind; }
  export interface RoleEntry { characterId: number; characterName: string; collectionId: number | null; collectionName: string | null; isMain: boolean; works: WorkRef[]; versionLabels: string[]; }
  export interface TypeGroups { film: RoleEntry[]; serie: RoleEntry[]; spiel: RoleEntry[]; }
  export interface SpeakerView { id: number; name: string; refs: { id: number; source: SourceId; url: string }[]; known: RoleEntry[]; seen: TypeGroups; other: TypeGroups; }
  export async function getSpeakerView(db: Db, speakerId: number): Promise<SpeakerView | null>;
  export interface WorkRow { id: number; type: WorkKind; title: string; original_title: string | null; year: number | null; image_url: string | null; tvdb_id: string | null; tvdb_kind: 'movie' | 'series' | null; seen: number; collection_id: number | null; my_version_mapping_id: number | null; manual: number; }
  export interface WorkView { work: WorkRow; collection: { id: number; name: string } | null; mappings: { id: number; source: SourceId; url: string; versionLabel: string | null; lastFetchedAt: string | null; lastError: string | null }[];
    credits: { id: number; characterId: number; characterName: string; speakerId: number; speakerName: string; isMain: boolean; hidden: boolean; manual: boolean; versionLabel: string | null; known: boolean }[]; }
  export async function getWorkView(db: Db, workId: number): Promise<WorkView | null>;
  export interface CollectionView { id: number; name: string; refs: { provider: string; externalId: string; name: string }[]; works: (WorkRef & { seen: boolean; mappingCount: number; lastError: string | null })[];
    characters: { id: number; name: string; speakers: { id: number; name: string; known: boolean }[]; works: WorkRef[] }[]; }
  export async function getCollectionView(db: Db, collectionId: number): Promise<CollectionView | null>;
  export interface SearchHit { kind: 'speaker' | 'character' | 'work' | 'collection'; id: number; label: string; sub: string | null; }
  export async function searchAll(db: Db, query: string, limit?: number): Promise<SearchHit[]>;  // default 50
  ```
- Regeln für `getSpeakerView` (nur Credits mit `hidden = 0`):
  - Ein Credit zählt als **gesehen**, wenn `work.seen = 1` und nicht gilt: `work.my_version_mapping_id` gesetzt, Credit hat `mapping_id`, dessen `source` gleich der Quelle des gewählten Mappings ist und `mapping_id ≠ my_version_mapping_id`.
  - `known`: alle Charaktere mit `known_role(character, speaker)`; Einträge in `known` erscheinen nicht noch einmal in `seen`/`other`.
  - `seen`/`other`: Gruppierung nach `work.type`, darin ein `RoleEntry` pro Charakter (Rolle einer Kollektion also einmal mit allen ihren Werken dieses Typs). `isMain` = irgendein Credit des Eintrags `is_main = 1`. Sortierung: Hauptrollen zuerst, dann nach jüngstem Jahr absteigend.
  - Ein Charakter mit gesehenen und ungesehenen Werken: Eintrag in `seen` mit den gesehenen Werken, Eintrag in `other` mit den übrigen.
- `searchAll`: `normName(query)`-Teile müssen alle per `LIKE '%teil%'` im jeweiligen `search_text`/`norm_name` vorkommen; Reihenfolge: Sprecher, Rollen, Werke, Kollektionen. `sub` = z. B. Kollektionsname bei Rollen, Jahr bei Werken.

- [ ] **Step 1: Failing tests** (Szenario aus der Spec: Sprecher „Tobias Meister“ spricht „Tony Stark / Iron Man“ in drei Filmen der Kollektion „Marvel“ (zwei gesehen) und „Detective Y“ in „Nebenfilm X“ (ungesehen)):
  - `known roles section`: `known_role(Iron Man, Meister)` → `known` = ein Eintrag „Tony Stark / Iron Man“, Kollektion „Marvel“, 3 Werke; `seen.film` und `other.film` enthalten Iron Man nicht.
  - `seen and other split`: ohne `known_role` → `seen.film` = Iron Man mit 2 Werken, `other.film` = Iron Man (1 Werk) und „Detective Y“.
  - `my version excludes other dub from seen`: Werk mit zwei Synchronkartei-Mappings (Fassungen), `seen=1`, `my_version` = Fassung A → Sprecher, der nur in Fassung B vorkommt, landet in `other`; ohne `my_version` in `seen`.
  - `hidden credits excluded`.
  - `searchAll finds partial and accent-insensitive`: `'frohl'` findet „Katrin Fröhlich“; `'iron'` findet Werk und Rolle.
  - `getCollectionView lists works without mappings`: Werk ohne Mapping hat `mappingCount 0`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: page queries`.

---

### Task 12: App-Verdrahtung, Layout, Suche, Einstellungen — **UI, Executor: Gemini 4 Neon**

**Files:**
- Create: `src/lib/services.ts`, `src/routes/+layout.svelte`, `src/routes/+page.svelte` (Suche), `src/routes/einstellungen/+page.svelte`, `src/app.css`
**Interfaces:**
- Produces `services.ts`: `export async function getServices(): Promise<{ db: Db; fetcher: Fetcher; adapters: Record<SourceId, SourceAdapter>; adapterList: SourceAdapter[]; tvdb: TvdbClient }>` — einmalig: `openTauriDb()`, `migrate`, `createRateLimitedFetcher(tauriRawFetch)`, `createSynchronkartei`, `createTvdbClient(fetcher, () => getSetting(db,'tvdbApiKey'))`. Teil 2 ergänzt nur `adapters`.
- Routen (für alle UI-Tasks verbindlich): `/` Suche, `/hinzufuegen`, `/werk/[id]`, `/kollektion/[id]`, `/sprecher/[id]`, `/einstellungen`.

- [ ] **Step 1:** Layout: Kopfzeile mit App-Name, Suchfeld (führt zu `/?q=`), Links „Hinzufügen“, „Einstellungen“. Optik schlicht wie synchronkartei.de: heller Hintergrund, eine Akzentfarbe, Systemschrift, kompakte Tabellen mit dünnen Linien; Dark Mode über `prefers-color-scheme`.
- [ ] **Step 2:** Suche: Eingabe mit 200 ms Debounce → `searchAll`; Treffer gruppiert nach Art, Link auf die jeweilige Seite. Leere DB: Hinweis mit Link zu „Hinzufügen“.
- [ ] **Step 3:** Einstellungen: TVDB-API-Key-Feld (Passwortfeld, Speichern-Knopf, Bestätigung); Hinweis auf Speicherort der DB.
- [ ] **Step 4:** `npm run check` → 0 Fehler; `npm test` → PASS; `npm run tauri dev`: Key speichern, App neu starten, Key ist noch da; Suche zeigt Hinweis bei leerer DB.
- [ ] **Step 5:** Commit `feat(ui): layout, search, settings`.

---

### Task 13: Werk hinzufügen und Werk-Seite — **UI, Executor: Gemini 4 Neon**

**Files:** Create `src/routes/hinzufuegen/+page.svelte`, `src/routes/werk/[id]/+page.svelte`, ggf. Komponenten unter `src/lib/components/`

**Interfaces:** Consumes `prepareAdd`, `commitAdd`, `createWork`, `getWorkView`, `setSeen`, `addMapping`, `removeMapping`, `setMyVersion`, `refreshWork`, `importMapping`, `setWorkCollection`, `createCollection`, `addManualCredit`, `deleteManualCredit`, `setCreditOverride`, `setKnown`, `renameCharacter`, `deleteWork`.

- [ ] **Step 1:** Hinzufügen: Umschalter Film/Serie, Suchfeld → TVDB-Treffer (Titel, Originaltitel, Jahr, kleines Bild). Auswahl → `prepareAdd` → Dialog: pro Quelle Kandidaten mit Checkboxen (auto-gewählte vorausgewählt, Fassung sichtbar), Feld „URL direkt einfügen“; Kollektion: bestehende vorausgewählt, sonst Auswahl aus offiziellen TVDB-Listen oder „keine“. „Hinzufügen“ → `commitAdd` → weiter zur Werk-Seite. Fehlt der API-Key: Hinweis mit Link zu Einstellungen. `WorkExistsError` → Link zum vorhandenen Werk. Zusätzlich Knopf „Manuell anlegen“ (Typ, Titel, Jahr).
- [ ] **Step 2:** Werk-Seite: Kopf (Titel, Originaltitel, Jahr, Bild, Kollektion mit Link und „ändern“), Schalter „gesehen“, Quellen-Liste (Fassung, letzter Abruf, Fehler, entfernen, „URL hinzufügen“, „meine Fassung“-Auswahl), Knopf „Aktualisieren“ mit Ladezustand und Ergebnis. Besetzungstabelle: Rolle | Sprecher (Link) | Fassung | Aktionen; Hauptrollen oben und fett; „kenne ich“-Schalter pro Zeile; Hauptrolle umschalten; Zeile ausblenden; Rolle umbenennen (Inline). Ausgeblendete Zeilen unter „Ausgeblendet (n)“ einklappbar mit „wiederherstellen“. Formular „Besetzung hinzufügen“ (Rolle, Sprecher, Hauptrolle). „Werk löschen“ mit Bestätigung.
- [ ] **Step 3:** `npm run check` + `npm test` → grün. Manuell in `tauri dev`: „Iron Man“ (2008) hinzufügen → Tobias Meister als Tony Stark sichtbar; Zeile ausblenden, Aktualisieren → bleibt ausgeblendet.
- [ ] **Step 4:** Commit `feat(ui): add work and work page`.

---

### Task 14: Kollektions-Seite und Sprecher-Seite — **UI, Executor: Gemini 4 Neon**

**Files:** Create `src/routes/kollektion/[id]/+page.svelte`, `src/routes/sprecher/[id]/+page.svelte`

**Interfaces:** Consumes `getCollectionView`, `missingFromCollection`, `getSpeakerView`, `setSeen`, `setWorkCollection`, `renameCollection`, `renameCharacter`, `setKnown`, `mergeSpeakers`, `splitSpeakerRef`, `searchAll`.

- [ ] **Step 1:** Kollektion: Name (umbenennbar), externe Referenzen; Werkliste mit gesehen-Schaltern, „entfernen“, Hinweis „keine Quelle zugeordnet“ (`mappingCount 0`) bzw. letzter Fehler; „Werk hinzufügen“ (Suche über lokale Werke → `setWorkCollection`). Abschnitt „Noch nicht importiert“: `missingFromCollection` (lädt beim Öffnen der Seite, mit Ladezustand), je Eintrag „hinzufügen“ → Hinzufügen-Ablauf mit vorausgewählter Kollektion. Rollenliste: Name (umbenennen; Umbenennen auf einen vorhandenen Namen fasst zusammen, vorher Hinweis), Sprecher mit „kenne ich“-Schalter, zugehörige Werke.
- [ ] **Step 2:** Sprecher: Name, Links zu Quellseiten; drei Abschnitte „Bekannte Rollen“, „Gesehen/gespielt“, „Alle anderen“, die beiden letzten mit Unterabschnitten Filme/Serien/Spiele (leere ausblenden). Eintrag: Rolle (fett bei Hauptrolle), Kollektion, Werke mit Jahr als Links, Fassungsbeschriftung. Aktionen: „Mit anderem Sprecher zusammenführen“ (Suche → `mergeSpeakers`), pro Quell-Ref „abtrennen“ (`splitSpeakerRef`).
- [ ] **Step 3:** `npm run check` + `npm test` → grün. Manuell: „Iron Man 2“ hinzufügen, beide in eine Kollektion „Marvel“ → Tony Stark erscheint auf der Kollektions-Seite einmal; „kenne ich“ setzen → Sprecher-Seite zeigt ihn unter „Bekannte Rollen“.
- [ ] **Step 4:** Commit `feat(ui): collection and speaker pages`.

---

### Task 15: Abschluss-Review der UI durch Gemini 4 Neon und Build

**Files:** keine neuen, Korrekturen nach Review

- [ ] **Step 1:** Falls Tasks 12–14 nicht von Neon umgesetzt wurden: Neon prüft die UI (Lesbarkeit, Konsistenz, synchronkartei-ähnliche Schlichtheit, Dark Mode); Befunde umsetzen.
- [ ] **Step 2:** `npm run tauri build` → Installer unter `src-tauri/target/release/bundle/` erzeugt; Installer starten, DB-Datei wird angelegt, ein Werk lässt sich hinzufügen.
- [ ] **Step 3:** Commit `chore: release build`.
