# Synchroninfo Feedback-Runde 1 (Paket A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collection "missing works" loads fast and is cached, release dates are stored, and the add flow, start page, work page and collection page get the user's usability fixes.

**Architecture:** Domain changes first (schema migration 3, TVDB client with parallel fetcher, list-member cache, queries), then three UI tasks done by Gemini Neon on top of the new domain API. Existing layering stays: SQL only in `src/lib/domain`, UI writes through `serialize`.

**Tech Stack:** Tauri 2, SvelteKit (Svelte 5 runes, TypeScript), tauri-plugin-sql (sqlite), Vitest + better-sqlite3.

**Spec:** `docs/superpowers/specs/2026-12-11-synchroninfo-feedback-1-design.md` (extends `docs/superpowers/specs/2026-12-11-synchroninfo-design.md`).

## Global Constraints

- Gescrapte Seiten (Synchronkartei): höchstens 1 Anfrage pro Sekunde pro Host, sequentiell; User-Agent `Synchroninfo/0.1 (private desktop app)`.
- TVDB-API: eigener Fetcher, höchstens 5 gleichzeitige Anfragen, keine Pause; HTTP 429 → bis zu 3 Wiederholungen, Wartezeit aus `Retry-After` (Sekunden) oder 2 s.
- SQL-Parameter ausschließlich positional mit `?`. Keine Transaktionen, keine Cascades.
- Manuelle Nutzerdaten werden von Import/Aktualisieren/Listen-Abruf nie gelöscht oder überschrieben; ein vorhandenes `work.release_date` wird nie überschrieben.
- Alle schreibenden UI-Aufrufe über `serialize(fn)` aus `src/lib/services.ts`, nie verschachtelt. Netzwerk-Abrufe, die nichts schreiben, laufen außerhalb von `serialize`.
- Keine Secrets im Repo; Fixtures mit Fake-Token.
- UI-Sprache Deutsch; Stil schlicht wie Teil 1. Jedes Icon hat `title` und `aria-label`; Zustände (kenne ich, Hauptrolle, ausgeblendet) sind ohne Hovern erkennbar.
- Datum-Format `release_date`: ISO `YYYY-MM-DD` oder NULL.

## Review Focus

1. Ein Listen-Mitglied liefert mitten im Abruf einen Fehler (nicht 404) → gespeicherter alter Stand bleibt vollständig, Fehler wird angezeigt (Task 3 test `fetch failure keeps old cache`).
2. Nutzer verlässt die Kollektions-Seite oder wechselt die Kollektion während des Abrufs → keine Fortschritts-Updates landen in der falschen Kollektion, nichts Halbes wird gespeichert (Task 7, manuelle Prüfung + Sequenzzähler).
3. Werk hat schon ein `release_date` (z. B. von Hand eingetragen) → weder Listen-Abruf noch Aktualisieren überschreiben es (Task 3 tests `backfill never overwrites`).
4. Eine der beiden TVDB-Suchen (Film/Serie) schlägt fehl → Treffer der anderen erscheinen, Fehler sichtbar (Task 2 test `searchBoth keeps partial results`).
5. Viele parallele Anfragen ohne Token → genau ein Login (Task 2 test `single login under concurrency`).

---

### Task 1: Migration 3, release date and add-choice plumbing

**Files:**
- Modify: `src/lib/db/schema.ts` (append migration 3)
- Modify: `src/lib/meta/tvdb.ts` (`MetaHit.releaseDate`, parse in `search`, new `details`)
- Modify: `src/lib/domain/works.ts` (`NewWork.releaseDate`, `NewWork.seen`, new `setReleaseDate`)
- Modify: `src/lib/domain/matching.ts` (`AddChoice.seen`, collection variant `{ newName }`)
- Modify: `src/lib/domain/types.ts` (`WorkRow.release_date`, `WorkRef.releaseDate`), `src/lib/domain/queries.ts` (select the column wherever `WorkRow`/`WorkRef` are built)
- Test: `tests/db/schema.test.ts`, `tests/meta/tvdb.test.ts`, `tests/domain/works.test.ts`, `tests/domain/matching.test.ts`; fixtures `tests/fixtures/tvdb/*.json` gain `first_air_time` (search), `first_release` (movie extended), `firstAired` (series extended)

**Interfaces:**
- Produces:
  - Migration 3 statements:
    ```sql
    ALTER TABLE work ADD COLUMN release_date TEXT;
    CREATE TABLE IF NOT EXISTS tvdb_list (list_id TEXT PRIMARY KEY, fetched_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tvdb_list_member (
      list_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('movie','series')),
      external_id TEXT NOT NULL, title TEXT NOT NULL, original_title TEXT, year INTEGER,
      image_url TEXT, release_date TEXT, position INTEGER NOT NULL,
      PRIMARY KEY (list_id, kind, external_id));
    ```
  - `MetaHit.releaseDate: string | null` (ISO date; from search `first_air_time`, movie extended `first_release.date`, series extended `firstAired`; anything not matching `/^\d{4}-\d{2}-\d{2}/` → null, keep only the first 10 chars).
  - `TvdbClient.details(kind: 'movie' | 'series', externalId: string): Promise<MetaHit | null>` — one `/{movies|series}/{id}/extended?meta=translations&short=true` call; 404 → null. Same title/German logic as today's listMembers.
  - `NewWork.releaseDate?: string | null`, `NewWork.seen?: boolean` (default false).
  - `setReleaseDate(db: Db, workId: number, date: string | null): Promise<void>` (for manual edits; overwrites, it's the user's own value).
  - `AddChoice = { mappings: …; collection: { existingId: number } | { tvdbList: MetaList } | { newName: string } | null; seen: boolean }`. `commitAdd` creates the work with `releaseDate: hit.releaseDate, seen: choice.seen`; `{ newName }` → `createCollection(db, newName.trim())` (blank after trim → throw `Error('Kollektionsname fehlt')` before anything is written).
  - `WorkRef.releaseDate: string | null`; `WorkRow.release_date: string | null`.

- [ ] **Step 1: Write failing tests**
  - schema: `migrate creates all tables` expects 14 tables; new test `migration 3 adds work.release_date` (`PRAGMA table_info(work)` contains `release_date`); `migrate is idempotent` still passes; user_version 3.
  - tvdb: `search parses releaseDate` (fixture `first_air_time: "2009-12-01"` → `'2009-12-01'`; missing → null); `details returns hit with releaseDate` for movie (`first_release.date "2008-04-30"`) and series (`firstAired "2018-04-08"`); `details returns null on 404`.
  - works: `createWork stores releaseDate and seen` (`seen: true` → row `seen = 1`, `release_date = '2009-12-01'`); `setReleaseDate overwrites`.
  - matching: `commitAdd sets seen and releaseDate from hit`; `commitAdd with newName creates a collection and assigns the work` (collection name equals trimmed name, `work.collection_id` set); `commitAdd with blank newName throws and creates no work` (`SELECT COUNT(*) FROM work` = 0).
- [ ] **Step 2: Run** `npx vitest run tests/db tests/meta tests/domain/works.test.ts tests/domain/matching.test.ts` → FAIL.
- [ ] **Step 3: Implement** as in Interfaces. Existing callers of `commitAdd` in `src/routes/hinzufuegen/+page.svelte` pass `seen: false` for now (UI task 5 replaces it) so `npm run check` stays green.
- [ ] **Step 4: Run** `npm test` and `npm run check` → all pass, 0 errors.
- [ ] **Step 5: Commit** `feat: store release dates, seen-on-add and new-collection choice (migration 3)`

### Task 2: TVDB fetcher, single login, parallel list members, combined search

**Files:**
- Modify: `src/lib/net/fetcher.ts` (new `createConcurrentFetcher`)
- Modify: `src/lib/meta/tvdb.ts`
- Modify: `src/lib/services.ts` (TVDB client uses the new fetcher)
- Test: `tests/net/fetcher.test.ts`, `tests/meta/tvdb.test.ts`

**Interfaces:**
- Consumes: Task 1 `details`, `MetaHit.releaseDate`.
- Produces:
  - `createConcurrentFetcher(raw: RawFetch, opts?: { maxConcurrent?: number; maxRetries?: number; sleep?: (ms: number) => Promise<void> }): Fetcher` — defaults 5 / 3; on status 429 waits `Retry-After` seconds (header) or 2000 ms and retries, after `maxRetries` retries throws `HttpError(429, url)`. Needs headers: extend `RawFetch` result to `{ status: number; text: string; retryAfter?: string | null }` and fill it in `tauriRawFetch` from `res.headers.get('retry-after')`; the rate-limited fetcher ignores it.
  - Export `type RawFetch`.
  - `TvdbClient.searchBoth(query: string): Promise<{ hits: MetaHit[]; errors: string[] }>` — runs `search(query,'movie')` and `search(query,'series')` in parallel; merges by interleaving (movie 1, series 1, movie 2, …); a failing half contributes its `errorMessage` to `errors`; `MissingApiKeyError` from either half is rethrown.
  - `TvdbClient.listMembers(listId: string, onProgress?: (done: number, total: number, hit: MetaHit | null) => void): Promise<MetaHit[]>` — fetches the list, then all member `details` in parallel (concurrency comes from the fetcher), result in list order, 404/id 0 skipped (progress still counts them, `hit` null). Any other error rejects. The per-session `memberCache` is removed (Task 3 caches in the DB).
  - Login is single-flight: concurrent `get` calls without a token share one `/login` request.
  - `Services.tvdb` built with `createConcurrentFetcher(tauriRawFetch)`; Synchronkartei keeps `createRateLimitedFetcher`.

- [ ] **Step 1: Write failing tests**
  - fetcher: `concurrent fetcher runs at most 5 at once` (raw fake tracks in-flight max over 12 requests → 5); `retries 429 using Retry-After` (first raw call `{status:429, retryAfter:'1'}`, then 200 → resolves, fake sleep called with 1000); `gives up after 3 retries` (always 429 → `HttpError` status 429, raw called 4 times, sleep 2000 when no header).
  - tvdb: `single login under concurrency` (5 parallel `details` calls with no token → `/login` called once); `searchBoth interleaves movie and series hits`; `searchBoth keeps partial results` (series route throws `HttpError(500)` → hits contain the movies, `errors.length === 1`); `listMembers reports progress in list order` (3 entities incl. one 404 → onProgress called 3 times with `done` 1..3, `total` 3, result length 2, order preserved).
- [ ] **Step 2: Run** `npx vitest run tests/net tests/meta` → FAIL.
- [ ] **Step 3: Implement.** Concurrency: a simple semaphore (counter + waiting resolvers queue).
- [ ] **Step 4: Run** `npm test`, `npm run check` → pass.
- [ ] **Step 5: Commit** `feat: parallel TVDB fetcher with 429 retry, combined search, progress for list members`

### Task 3: Cached collection lists and release-date backfill

**Files:**
- Create: `src/lib/domain/listcache.ts`
- Modify: `src/lib/domain/matching.ts` (remove `missingFromCollection`; its callers move to listcache)
- Modify: `src/lib/domain/importer.ts` (`refreshWork` backfill)
- Test: `tests/domain/listcache.test.ts`, `tests/domain/importer.test.ts`

**Interfaces:**
- Consumes: Task 1 tables, `details`; Task 2 `listMembers(listId, onProgress)`.
- Produces (all in `listcache.ts`):
  - `getCachedMissing(db: Db, collectionId: number): Promise<{ items: MetaHit[]; fetchedAt: string | null; complete: boolean }>` — read-only. Members of all `collection_ref` rows (provider `tvdb`) of the collection from `tvdb_list_member`, deduplicated by `kind:external_id`, minus local works (`work.tvdb_kind/tvdb_id`), ordered by list then `position`. `fetchedAt` = oldest `tvdb_list.fetched_at` among the refs; `complete` = every ref has a `tvdb_list` row (otherwise `fetchedAt` is null).
  - `fetchCollectionLists(db: Db, tvdb: TvdbClient, collectionId: number, onProgress?: (p: { done: number; total: number; missing: MetaHit[] }) => void): Promise<{ listId: string; members: MetaHit[] }[]>` — no DB writes. `total` = sum of list sizes as known so far; `missing` = accumulated hits not present locally, in arrival-safe list order.
  - `storeListMembers(db: Db, listId: string, members: MetaHit[]): Promise<void>` — writes: delete rows of `listId`, insert members with `position` = index, upsert `tvdb_list(list_id, fetched_at = new Date().toISOString())`; then backfill `work.release_date` for local works matching `(tvdb_kind, tvdb_id)` where `release_date IS NULL` and the member has one.
  - `refreshWork(db: Db, adapters: Adapters, workId: number, tvdb?: TvdbClient): Promise<ImportResult[]>` — after the imports, if `tvdb` is given and the work has `tvdb_id` and `release_date IS NULL`: `tvdb.details(...)`, set `release_date` (and nothing else). Every error of this step is swallowed (no key, network); it never changes the returned results.

- [ ] **Step 1: Write failing tests** (`listcache.test.ts` with a fake `TvdbClient` object)
  - `getCachedMissing is empty and incomplete before first fetch`.
  - `store then getCachedMissing returns non-local members in list order` (3 members, one already a local work → 2 items, `complete` true, `fetchedAt` set).
  - `storeListMembers replaces the previous state of that list` (store [a,b], then [b] → only b).
  - `fetch failure keeps old cache` (store [a,b]; fake `listMembers` rejects → `fetchCollectionLists` rejects; `getCachedMissing` still returns a,b).
  - `fetchCollectionLists reports missing items progressively` (onProgress calls; last call `done === total`, `missing` excludes local work).
  - `storeListMembers backfills release_date` and `backfill never overwrites` (work with `release_date '2000-01-01'` keeps it).
  - importer: `refreshWork fills release_date via tvdb.details`; `refreshWork ignores tvdb errors` (details rejects → results unchanged, no throw); `refreshWork never overwrites release_date`.
- [ ] **Step 2: Run** `npx vitest run tests/domain/listcache.test.ts tests/domain/importer.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Move/delete `missingFromCollection` and its test; update its import in `src/routes/kollektion/[id]/+page.svelte` minimally (call `fetchCollectionLists` then `storeListMembers` per list inside `serialize`, then `getCachedMissing`) so `npm run check` stays green — Task 7 does the real UI.
- [ ] **Step 4: Run** `npm test`, `npm run check` → pass.
- [ ] **Step 5: Commit** `feat: cache TVDB list members in the database and backfill release dates`

### Task 4: Queries for start page and per-speaker collection roles

**Files:**
- Modify: `src/lib/domain/queries.ts`, `src/lib/domain/types.ts`
- Test: `tests/domain/queries.test.ts`

**Interfaces:**
- Consumes: Task 1 `release_date`.
- Produces:
  - `CollectionView.characters: { id: number; name: string; speakers: { id: number; name: string; known: boolean; works: WorkRef[] }[] }[]` — the character-level `works` field is removed; each speaker carries only the works (non-hidden credits) in which they speak this character. Works sorted by release order (below); speakers sorted by their earliest work in that order, then name.
  - `CollectionView.works[]` items gain `releaseDate` (via `WorkRef`).
  - `compareRelease(a: WorkRef, b: WorkRef): number` exported from `queries.ts` — order by `releaseDate`, else `year` as `YYYY-01-01`, missing both last, ties by title (`localeCompare`, `de`, sensitivity base), then id. UI sorts with it.
  - `listWorks(db: Db): Promise<WorkListItem[]>` with `WorkListItem = WorkRef & { seen: boolean; collectionId: number | null; collectionName: string | null }`, ordered by `work.id DESC` (newest first).

- [ ] **Step 1: Write failing tests**
  - `collection view assigns works per speaker` (character "Luke Triton", speaker A in work 2018, speaker B in work 2009 → speaker B first with only the 2009 work, A with only the 2018 work).
  - `single speaker keeps all works` of the character.
  - `compareRelease orders by date, then year, missing last, then title`.
  - `listWorks returns newest first with collection name and seen`.
- [ ] **Step 2: Run** `npx vitest run tests/domain/queries.test.ts` → FAIL.
- [ ] **Step 3: Implement**; adjust `src/routes/kollektion/[id]/+page.svelte` minimally to the new shape (flatten speakers' works where it read `character.works`) so `npm run check` passes.
- [ ] **Step 4: Run** `npm test`, `npm run check` → pass.
- [ ] **Step 5: Commit** `feat: per-speaker works in collection roles, release sort, work list query`

### Task 5 (UI, Neon): Start page and add flow

**Files:**
- Modify: `src/routes/+page.svelte`, `src/routes/hinzufuegen/+page.svelte`
- Create (optional): `src/lib/components/Icon.svelte` (shared inline-SVG icons: `star`, `star-filled`, `pencil`, `eye`, `eye-off`; props `name`, `title`) — used by Tasks 6 and 7 too

**Interfaces:**
- Consumes: `listWorks`, `WorkListItem` (Task 4); `tvdb.searchBoth` (Task 2); `AddChoice` with `seen` and `{ newName }`, `MetaHit.releaseDate` (Task 1); `createWork` with `seen`/`releaseDate` for manual works.

- [ ] **Step 1: Start page** — below the search field a table of all works (Titel → `/werk/[id]`, Typ, Jahr, Kollektion → `/kollektion/[id]`, Gesehen ✓), filter buttons Alle/Filme/Serien/Spiele, empty state with link to `/hinzufuegen`. While the search field has text, search results replace the table (as today).
- [ ] **Step 2: Combined search** — remove the Film/Serie toggle; one input calls `searchBoth`; each hit shows a badge Film/Serie and year; `errors` shown in a visible box above partial results. `?tvdb=kind:id&kollektion=&titel=` keeps working (highlight the matching hit).
- [ ] **Step 3: Add dialog** — checkbox „Gesehen“ default checked → `choice.seen`; collection choice gets „Neue Kollektion erstellen“ with a name field prefilled with the work title (blank → inline error, no submit). Manual creation form: „Gesehen“ checkbox (default checked) and optional date field (`<input type="date">`, empty → null).
- [ ] **Step 4: Controller runs** `npm run check` and `npm test` → 0 errors, all pass; manual test steps in report.
- [ ] **Step 5: Controller commits** `feat(ui): work list on start page, combined TVDB search, seen and new collection on add`

### Task 6 (UI, Neon): Work page icons and compact versions

**Files:**
- Modify: `src/routes/werk/[id]/+page.svelte`
- Use: `src/lib/components/Icon.svelte` (Task 5)

**Interfaces:**
- Consumes: `WorkView` (unchanged except `work.release_date`), `setReleaseDate` (Task 1), existing `setKnown`, `setCreditOverride`, `renameCharacter`.

- [ ] **Step 1: Icons in the cast table** — „Kenne ich“: star next to the speaker (filled = known); „Hauptrolle“: star next to the role (filled = main), visually distinct from the speaker star (e.g. colour); „Umbenennen“: pencil next to the role; „Ausblenden“: eye (hidden rows dimmed with eye-off). Each icon is a `<button>` with `title` and `aria-label`; the text buttons go away.
- [ ] **Step 2: Compact versions** — when `mappings.length <= 1`: no version column, no version labels, no „meine Fassung“ control; the mapping shows as one compact line (source, link, last fetched, error). From 2 mappings: today's display.
- [ ] **Step 3: Release date** — shown next to the year in the header; for manual works editable (date input → `setReleaseDate` in `serialize`). „Aktualisieren“ calls `refreshWork(db, adapters, id, tvdb)` (Task 3) so missing release dates get filled.
- [ ] **Step 4: Controller runs** `npm run check`, `npm test`.
- [ ] **Step 5: Controller commits** `feat(ui): icon actions and compact single-version display on work page`

### Task 7 (UI, Neon): Collection page

**Files:**
- Modify: `src/routes/kollektion/[id]/+page.svelte`
- Use: `src/lib/components/Icon.svelte`

**Interfaces:**
- Consumes: `getCachedMissing`, `fetchCollectionLists`, `storeListMembers` (Task 3); `CollectionView` per-speaker works and `compareRelease` (Task 4).

- [ ] **Step 1: Missing works** — on open show `getCachedMissing` immediately (with „Stand: <Datum>“ when `fetchedAt`); button „Prüfen“ (never fetched) / „Neu laden“. Fetch runs outside `serialize`, shows „x / n“ and appends missing items live; on success each list is written with `storeListMembers` inside one `serialize` call, then the view reloads from `getCachedMissing` and `getCollectionView` (release dates may have been backfilled). On error: error box, cached items stay. A sequence counter + collection id check discards progress from a fetch started for another collection/page visit.
- [ ] **Step 2: Sort** — works table toggle „Titel“ / „Erscheinungsdatum“ (default Erscheinungsdatum, via `compareRelease`); choice remembered in `localStorage` (wrapped in try/catch).
- [ ] **Step 3: Roles** — one row per speaker of a character: role cell (name, pencil icon) spans the speaker rows; each speaker row has name link, star icon (kenne ich), and that speaker's works (links with year). Matches the spec mockup.
- [ ] **Step 4: Controller runs** `npm run check`, `npm test`.
- [ ] **Step 5: Controller commits** `feat(ui): cached missing works with progress, sortable works, per-speaker role rows`

### Task 8: Spec sync and build

**Files:**
- Modify: `docs/superpowers/specs/2026-12-11-synchroninfo-design.md` (Höflichkeit: TVDB exception; pages: start page list, combined search)

- [ ] **Step 1:** Update the two spec sections to match the feedback design.
- [ ] **Step 2:** Run `npm test`, `npm run check`, `npm run tauri build` → pass, installer produced.
- [ ] **Step 3:** Commit `docs: sync main spec with feedback round 1`
