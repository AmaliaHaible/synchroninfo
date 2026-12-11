# Synchroninfo Paket B1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** aniSearch (anime cast) and Spielestimmen (game cast) as sources, adding games, finding aniSearch entries via Wikidata, and one merged cast row per role+speaker across sources.

**Architecture:** Two new `SourceAdapter`s parse fixtures with `DOMParser`; a Wikidata module maps TVDB ids to aniSearch ids; domain functions add game/aniSearch flows; `getWorkView` merges credits for display while storage stays per source. Two UI tasks by Gemini Neon.

**Tech Stack:** Tauri 2, SvelteKit (Svelte 5 runes, TS), tauri-plugin-sql, Vitest + jsdom + better-sqlite3.

**Spec:** `docs/superpowers/specs/2026-12-11-synchroninfo-paket-b1-design.md` (extends `2026-12-11-synchroninfo-design.md` and `2026-12-11-synchroninfo-feedback-1-design.md`).

## Global Constraints

- Gescrapte Seiten und Wikidata: höchstens 1 Anfrage/s pro Host, sequentiell (`createRateLimitedFetcher`); User-Agent `Synchroninfo/0.1 (private desktop app)`. TVDB wie bisher (eigener Fetcher).
- Keine Umgehung von Bot-Schutz: die aniSearch-Suche (`/anime/index`, `/ajax/search/…`) wird nie aufgerufen.
- SQL nur positional `?`; keine Transaktionen/Cascades; Migrationen über `PRAGMA user_version`.
- Manuelle Nutzerdaten werden von Import/Aktualisieren nie gelöscht oder überschrieben; Werkfelder (Jahr, Datum, Originaltitel) werden nur gefüllt, wenn leer, und nur von Spielestimmen bei Spielen.
- UI: alle Schreibzugriffe über `serialize`, nie verschachtelt; Netzwerk ohne Schreiben außerhalb; Fehler sichtbar; Deutsch; jedes Icon mit `title` + `aria-label`.
- aniSearch-Typ → Art: „Film“ → `film`, alles andere → `serie`.
- Fassungen = Synchronkartei-Zuordnungen; nur ≥ 2 Synchronkartei-Zuordnungen zeigen die Fassungs-UI.

## Review Focus

1. aniSearch-Seite mit vielen Sprachen (Film 5316): nur `seiyuu_de` wird importiert, Rollenname ohne Episoden-Hinweis (Task 3 tests).
2. Gleicher Sprecher aus Synchronkartei („Corinna Dorenkamp“) und aniSearch („Corinna DORENKAMP“) wird ein Sprecher (Task 3 name casing + Task 5 merge test).
3. Ausblenden/Hauptrolle auf einer zusammengeführten Zeile wirkt auf alle Credits und überlebt Aktualisieren (Task 5 test `row override survives refresh`).
4. Wikidata ohne Treffer oder nicht erreichbar → Hinzufügen geht weiter, Fehler bzw. Hinweis sichtbar (Task 4 tests).
5. Spiel zweimal hinzufügen → bestehendes Werk wird geöffnet, kein Duplikat (Task 4 test `game duplicate`).

---

### Task 1: Migration 4, URL parsing, import extras

**Files:**
- Modify: `src/lib/db/schema.ts`, `src/lib/sources/types.ts`, `src/lib/sources/urls.ts`, `src/lib/domain/importer.ts`, `src/lib/domain/types.ts`, `src/lib/domain/queries.ts` (`getWorkView` mappings carry `title`)
- Test: `tests/db/schema.test.ts`, `tests/sources/urls.test.ts`, `tests/domain/importer.test.ts`

**Interfaces:**
- Produces:
  - Migration 4: `ALTER TABLE source_mapping ADD COLUMN title TEXT`.
  - `SourceWorkPage` gains optional `originalTitle?: string | null; releaseDate?: string | null` (ISO `YYYY-MM-DD`).
  - `parseSourceUrl(input: string): ParsedSourceUrl` in `urls.ts` with `ParsedSourceUrl = { ok: true; source: SourceId; url: string; kind: WorkKind | null } | { ok: false; error: string }`:
    - Synchronkartei as today (kind film/serie).
    - `https://www.anisearch.de/anime/<id>[,<slug>][/anything][?…]` (also without `www.`) → `https://www.anisearch.de/anime/<id>`, kind `null` (unknown until fetched).
    - `https://spielestimmen.de/spiele/<slug>[/]` (also `www.`) → `https://spielestimmen.de/spiele/<slug>/`, kind `spiel`.
    - Error text lists the three accepted forms. `parseSynchronkarteiUrl` stays (thin wrapper or kept) so existing callers compile.
  - `importMapping` stores `page.title` into `source_mapping.title`; when the work's `type = 'spiel'` it fills `work.year`, `work.release_date`, `work.original_title` from the page **only where NULL**.
  - `WorkView.mappings[]` gains `title: string | null`.

- [ ] **Step 1: Failing tests** — schema: 4 migrations, `source_mapping` has `title`. urls: each accepted form normalizes as above (`anime/12883,layton-…/seiyuu` → `https://www.anisearch.de/anime/12883`; `spielestimmen.de/spiele/xel` → `https://spielestimmen.de/spiele/xel/`), garbage → `ok:false`. importer: `import stores mapping title`; `game import fills empty work fields` (year 2012, release_date '2012-10-26', original_title); `game import never overwrites work fields`; `non-game import leaves work fields alone`.
- [ ] **Step 2:** `npx vitest run tests/db tests/sources/urls.test.ts tests/domain/importer.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, `npm run check` → pass.
- [ ] **Step 5:** Commit `feat: mapping titles, multi-source URL parsing, game metadata on import (migration 4)`

### Task 2: Spielestimmen adapter

**Files:**
- Create: `src/lib/sources/spielestimmen.ts`
- Test: `tests/sources/spielestimmen.test.ts`; fixtures already in `tests/fixtures/spielestimmen/` (`search-layton.json`, `game-neue-welt-des-dampfes.html` – has „Weitere Rollen“, `game-maske-der-wunder.html`)

**Interfaces:**
- Produces:
  - `parseSearchJson(json: unknown): SourceCandidate[]` — `{source:'spielestimmen', url: link, title: decoded title.rendered, year: from a trailing "(YYYY)" in the title else null, kind:'spiel', versionLabel:null}`.
  - `parseGamePage(html: string): SourceWorkPage` — title = first `h1.elementor-heading-title`; credits from `.elementor-shortcode`: each `h2` („Hauptrollen“ → isMain true, „Nebenrollen“ → false) followed by its `table tbody tr` (td1 role text trimmed, td2 first `a[href*="/personen/"]` → speakerName/speakerUrl; row without anchor → speakerName = td2 text, speakerUrl null; empty speaker → skip); then `h3` „Weitere Rollen“ + `div.list a` → roleName `'Weitere Rollen'`, isMain false. Position runs across all. imageUrl null. `year`/`releaseDate` from the „Erstveröffentlichung:“ text (German month names → ISO; year-only → releaseDate null), `originalTitle` from `.game-title + .elementor-widget-text-editor` text (null if absent), `versionLabel` null. No cast container → `PageStructureError`.
  - `createSpielestimmen(fetcher: Fetcher): SourceAdapter` — id `spielestimmen`, kinds `['spiel']`; `search(q)` → `GET https://spielestimmen.de/wp-json/wp/v2/spiele?search=<q>&per_page=20&_fields=id,title,link,slug`; `fetchWork(url)` → `parseGamePage`.

- [ ] **Step 1: Failing tests** — search: 8 Layton hits, first `{url:'https://spielestimmen.de/spiele/professor-layton-und-die-neue-welt-des-dampfes/', title:'Professor Layton und die Neue Welt des Dampfes', kind:'spiel'}`, entities decoded (’). Game page (Maske der Wunder): title, a Hauptrolle row `['Professor Hershel Layton','Mario Hassert', true]` with speakerUrl `https://spielestimmen.de/personen/mario-hassert/`, at least one Nebenrolle with isMain false, positions strictly increasing, year and releaseDate as on the page. Neue Welt: contains `Weitere Rollen` credits with isMain false. Read the exact expected values from the fixtures and pin them.
- [ ] **Step 2:** `npx vitest run tests/sources/spielestimmen.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, `npm run check` → pass.
- [ ] **Step 5:** Commit `feat: Spielestimmen source adapter`

### Task 3: aniSearch adapter

**Files:**
- Create: `src/lib/sources/anisearch.ts`
- Test: `tests/sources/anisearch.test.ts`; fixtures in `tests/fixtures/anisearch/` (`seiyuu-12883.html` series ja+de, `seiyuu-5316.html` film with 6 languages, `relations-12883.html`, `relations-17452.html` with a Sequel)

**Interfaces:**
- Produces:
  - `formatAnisearchName(name: string): string` — words fully in uppercase letters (≥2 letters) become capitalized per part, keeping `-` and `'` separators: `'Corinna DORENKAMP'` → `'Corinna Dorenkamp'`, `'Philip SÜSS'` → `'Philip Süss'`, `'Jan-David RÖNFELDT'` → `'Jan-David Rönfeldt'`, `'Kyousuke IKEDA'` → `'Kyousuke Ikeda'`; mixed-case words unchanged.
  - `parseAnisearchKindText(type: string): WorkKind` — starts with „Film“ → `film`, else `serie`.
  - `parseSeiyuuPage(html: string): SourceWorkPage & { kind: WorkKind; anisearchId: string }` — title `h1#htitle` without the year span, year from `span.release_year`, kind from `#information .type`, id from `link[rel=canonical]`. Credits: all `section[id^=seiyuu]` in document order; rows `table.fseiyuu tbody tr` having `.seiyuuItem.seiyuu_de`; role = text of `.seiyuu_de` before the `<br>`, with `span.f10g` removed and trimmed (empty → skip); speaker = each `a[href^="person/"]` in `.seiyuu_de` → `formatAnisearchName(text)`, url `https://www.anisearch.de/person/<id>` (strip slug); isMain = section id `seiyuu1`; imageUrl = `th a.thumb img` `src` or null; position = running index. A page without any `section[id^=seiyuu]` and without `h1#htitle` → `PageStructureError`; a valid page with no German rows → zero credits (not an error).
  - `parseRelations(html: string): { anisearchId: string; title: string; year: number | null; kind: WorkKind; relation: string }[]` — from `section#relations_anime li`: relation = `.header` text, link `a.anime-item` href `anime/<id>,…`, `.title`, `.date` („TV-Serie, 13 (2024)“ → kind via `parseAnisearchKindText`, year from `(YYYY)`).
  - `createAnisearch(fetcher: Fetcher): SourceAdapter & { related(anisearchId: string): Promise<ReturnType<typeof parseRelations>>; fetchWorkInfo(url: string): Promise<ReturnType<typeof parseSeiyuuPage>> }` — id `anisearch`, kinds `['film','serie']`; `search()` resolves `[]` without any request; `fetchWork(url)` fetches `<url>/seiyuu` (url is the normalized `https://www.anisearch.de/anime/<id>`); `related(id)` fetches `https://www.anisearch.de/anime/<id>/relations`.

- [ ] **Step 1: Failing tests** — name casing cases above. Series 12883: title, year 2018, kind `serie`, Hauptcharakter rows isMain true and Nebencharakter false, German role differs from original (e.g. role „Ernest Drowrig“ speaker „Alexander Merbeth“ — confirm in fixture), no `(Ep …)` text in any role, speaker URLs `https://www.anisearch.de/person/<id>`, some imageUrl set and some null. Film 5316: kind `film`, only German speakers (assert no Japanese/English names from the fixture appear; count equals number of `.seiyuu_de` rows). Relations 17452: contains `{anisearchId:'18488', relation:'Sequel', kind:'serie', year:2024}`. `search()` makes no fetcher call.
- [ ] **Step 2:** `npx vitest run tests/sources/anisearch.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Resolve relative hrefs manually (DOMParser has no base URL).
- [ ] **Step 4:** `npm test`, `npm run check` → pass.
- [ ] **Step 5:** Commit `feat: aniSearch source adapter (German cast, relations, name casing)`

### Task 4: Wikidata lookup, aniSearch candidates, game add, URL check

**Files:**
- Create: `src/lib/meta/wikidata.ts`, `src/lib/domain/anisearch-match.ts`, `src/lib/domain/games.ts`
- Modify: `src/lib/domain/matching.ts` (`prepareAdd`), `src/lib/services.ts` (register adapters + wikidata), `src/lib/domain/works.ts` (`addMappingChecked`)
- Test: `tests/meta/wikidata.test.ts`, `tests/domain/anisearch-match.test.ts`, `tests/domain/games.test.ts`, `tests/domain/matching.test.ts`

**Interfaces:**
- Consumes: Task 1 `parseSourceUrl`; Task 2 `createSpielestimmen`; Task 3 `createAnisearch`, `parseRelations` result, `fetchWorkInfo`.
- Produces:
  - `createWikidata(fetcher: Fetcher): { anisearchIdFor(tvdbKind: 'movie' | 'series', tvdbId: string): Promise<string | null> }` — SPARQL `SELECT ?as WHERE { ?item wdt:<P4835|P12196> "<id>" . ?item wdt:P12477 ?as } LIMIT 1` via GET `https://query.wikidata.org/sparql?query=…` with `Accept: application/sparql-results+json` (put the header in `FetchInit.headers`); first binding or null. The id is validated `^\d+$` before interpolation.
  - `findAnisearchCandidates(wikidata, anisearch, work: { kind: 'film' | 'serie'; tvdbKind: 'movie' | 'series'; tvdbId: string }): Promise<MatchResult>` (MatchResult from matching.ts, `source:'anisearch'`). No Wikidata hit → `{candidates:[], autoPicked:[], error:null}`. Hit → fetch `related(id)`; candidates = the hit (title/year from `fetchWorkInfo`) + Sequel/Prequel chain entries of the same kind, following Sequel and Prequel links up to 6 entries total (each further hop = one `related` call); autoPicked = [the hit]. Any error → `error` set, candidates so far kept.
  - `prepareAdd` additionally runs `findAnisearchCandidates` for TVDB hits (always for film/serie) and adds its MatchResult to `matches`. Signature gains a trailing param `extra: { wikidata: Wikidata; anisearch: AnisearchAdapter }` (exported types).
  - `addMappingChecked(db: Db, adapters, workId: number, input: string): Promise<{ mappingId: number } | { error: string }>` — `parseSourceUrl`; source must support the work's type (adapter `kinds`); for aniSearch fetch `fetchWorkInfo` once and compare kind; duplicate URL on this work → error; then `addMapping`. (Import stays the caller's step.)
  - `commitAddGame(db: Db, adapters, candidate: SourceCandidate, choice: { collection: AddChoice['collection']; seen: boolean }): Promise<{ workId: number; existing: boolean; results: ImportResult[] }>` — if a work already has a `source_mapping` with this URL → `{workId, existing:true, results:[]}`; else create work `{type:'spiel', title: candidate.title, year: candidate.year, seen}`, collection as in `commitAdd` (blank newName throws before writing), add mapping, import.
  - `Services` gains `wikidata` and registers `anisearch` + `spielestimmen` in `adapters`/`adapterList`, each on the shared rate-limited fetcher.

- [ ] **Step 1: Failing tests** — wikidata: query URL contains `P4835` for series / `P12196` for movies and the id; returns `'12883'` from a fake JSON; null on empty bindings; rejects non-numeric ids without fetching. anisearch-match: no hit → empty, no error; hit 17452 → candidates `[17452, 18488]`, autoPicked `[17452]` (fake adapter returning fixture-parsed relations); related failing → error set, hit kept. matching: `prepareAdd includes anisearch match` (fake wikidata/anisearch). games: `commitAddGame creates spiel work and imports`; `game duplicate returns existing work`; blank newName throws before writing. works: `addMappingChecked rejects spielestimmen URL on a film`, `rejects anisearch film on a serie`, accepts matching kinds.
- [ ] **Step 2:** Run the new test files → FAIL.
- [ ] **Step 3:** Implement; update existing `prepareAdd` callers (`hinzufuegen` page) minimally so `npm run check` passes.
- [ ] **Step 4:** `npm test`, `npm run check` → pass.
- [ ] **Step 5:** Commit `feat: aniSearch lookup via Wikidata, game add flow, checked URL mappings`

### Task 5: Merged cast rows and version scope

**Files:**
- Modify: `src/lib/domain/queries.ts` (`getWorkView`), `src/lib/domain/types.ts`, `src/lib/domain/works.ts` (row actions)
- Test: `tests/domain/queries.test.ts`, `tests/domain/works.test.ts`

**Interfaces:**
- Produces:
  - `WorkView.rows: { key: string; characterId: number; characterName: string; speakerId: number; speakerName: string; sources: ('manual' | SourceId)[]; versionLabels: string[]; isMain: boolean; hidden: boolean; known: boolean; creditIds: number[]; manualCreditId: number | null }[]` — one row per (characterId, speakerId, hidden); `sources` deduplicated in order synchronkartei, anisearch, spielestimmen, manual; isMain = any credit is_main; `manualCreditId` set if the row contains a manual credit (for delete). Sorted: main first, then min position, then id. The existing `credits` array stays (other code uses it) — or is removed if nothing else reads it after Task 6/7; keep it for now.
  - `WorkView.versionCount: number` = number of synchronkartei mappings.
  - `setRowHidden(db: Db, creditIds: number[], hidden: boolean | null): Promise<void>` and `setRowMain(db: Db, creditIds: number[], isMain: boolean | null): Promise<void>` — apply `setCreditOverride` per credit, deduplicated by override key (work, source, roleNorm, speakerNorm) so each raw tuple gets exactly one override; manual credits updated directly (as `setCreditOverride` does).
  - `setMyVersion` rejects a non-synchronkartei mapping (`Error('Nur Synchronkartei-Fassungen sind wählbar')`).

- [ ] **Step 1: Failing tests** — `work view merges sources into one row` (SK credit „Ernest“/„Alexander Merbeth“ + aniSearch credit same role/speaker, speaker names „Alexander Merbeth“ and „Alexander MERBETH“→formatted → one speaker, one row with sources `['synchronkartei','anisearch']`); `row isMain if any source marks it`; `row override survives refresh` (setRowHidden on merged row → both credits hidden; re-import both mappings → still hidden); `versionCount counts only synchronkartei mappings`; `setMyVersion rejects anisearch mapping`.
- [ ] **Step 2:** `npx vitest run tests/domain/queries.test.ts tests/domain/works.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, `npm run check` → pass.
- [ ] **Step 5:** Commit `feat: merge cast rows across sources; versions are Synchronkartei-only`

### Task 6 (UI, Neon): Add page — games and aniSearch

**Files:** Modify `src/routes/hinzufuegen/+page.svelte`.
**Consumes:** `prepareAdd` with aniSearch MatchResult (Task 4), `commitAdd`, `commitAddGame`, `parseSourceUrl`, `adapters.spielestimmen.search`, `getServices().wikidata`.

- [ ] **Step 1:** Switch „Film / Serie“ (TVDB, as today) ↔ „Spiel“ (Spielestimmen search; works without TVDB key). Game hits: title (+ year if known); choose → dialog with collection choice (keine/bestehende/neu) and „Gespielt“ (default on) → `commitAddGame`; `existing: true` → navigate to that work with a notice.
- [ ] **Step 2:** In the film/series add dialog the aniSearch match appears like Synchronkartei: auto-picked entry checked, further seasons as unchecked checkboxes (title + year); no hit → text „Kein aniSearch-Eintrag über Wikidata gefunden“ + button „Bei aniSearch suchen“ (opens `https://www.anisearch.de/anime/index?text=<encoded title>` in the default browser via `@tauri-apps/plugin-opener` `openUrl` — check `src-tauri/capabilities` permits it; if not, report it) + URL field (validated with `parseSourceUrl`, source anisearch).
- [ ] **Step 3:** Controller: `npm run check`, `npm test`; commit `feat(ui): add games via Spielestimmen and aniSearch matches on add`.

### Task 7 (UI, Neon): Work page — merged rows, sources, aniSearch finder

**Files:** Modify `src/routes/werk/[id]/+page.svelte`.
**Consumes:** `WorkView.rows`, `versionCount`, `mappings[].title` (Tasks 1, 5), `setRowHidden`, `setRowMain`, `addMappingChecked`, `findAnisearchCandidates` (Task 4), `importMapping`.

- [ ] **Step 1:** Cast table renders `rows` (one row per role+speaker) with small source badges (SK / aniSearch / Spielestimmen / manuell); main/hide icons call `setRowMain`/`setRowHidden`; „Kenne ich“, rename and manual delete as today.
- [ ] **Step 2:** Versions UI only when `versionCount >= 2`; „meine Fassung“ lists only Synchronkartei mappings. Source list shows `mappings[].title` (fallback URL) per mapping.
- [ ] **Step 3:** „URL einfügen“ uses `addMappingChecked` (all three sources) then `importMapping`; errors inline.
- [ ] **Step 4:** For film/serie works with `tvdb_id` and no aniSearch mapping: button „Auf aniSearch finden“ → `findAnisearchCandidates` (network outside `serialize`) → checkboxes → add mappings + import in one `serialize`. No hit → „Bei aniSearch suchen“ (browser) + URL field.
- [ ] **Step 5:** For `type = 'spiel'` the seen toggle reads „Gespielt“.
- [ ] **Step 6:** Controller: `npm run check`, `npm test`; commit `feat(ui): merged cast rows, source titles, aniSearch finder on work page`.

### Task 8: Spec sync and build

- [ ] Update `docs/superpowers/specs/2026-12-11-synchroninfo-design.md` (Datenquellen: Spiele via Spielestimmen-Suche, aniSearch via Wikidata; IGDB entfällt). `npm test`, `npm run check`, `npm run tauri build`. Commit `docs: sync main spec with package B1`.
