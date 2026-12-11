# Synchroninfo Paket B2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Suggestions page (role merges, speaker duplicates, collection suggestions) and correcting the speaker of a cast row.

**Architecture:** Pure read-only suggestion functions in `src/lib/domain/suggestions.ts` computed on demand; dismissals in a new table; accept actions reuse existing write functions. A row-level speaker override in `works.ts`. Two Neon UI tasks.

**Tech Stack:** Tauri 2, SvelteKit (Svelte 5 runes, TS), tauri-plugin-sql, Vitest + better-sqlite3.

**Spec:** `docs/superpowers/specs/2026-12-11-synchroninfo-paket-b2-design.md`

## Global Constraints

- Nothing is merged without a user click; dismissed suggestions never reappear (same kind + key).
- Suggestion computation is read-only (no writes).
- SQL positional `?`; no transactions/cascades; migration 5 via `PRAGMA user_version` with `IF NOT EXISTS`.
- Speaker corrections are overrides on the raw tuple and survive refresh; `null` restores the source value.
- UI: writes via `serialize`, never nested; errors visible; German; icons with `title` + `aria-label`.
- Speaker-duplicate detection under 1 s for 5 000 speakers.

## Review Focus

1. One speaker voicing several distinct anime roles in one work from a single source must NOT produce role suggestions (Task 1 test `no suggestion for one-source multi-role`).
2. Dismissed suggestion stays gone after recompute; accepting one removes it naturally (Task 1 tests).
3. Speaker correction survives `refreshWork` and applies to all sources of a merged row (Task 2 test).
4. Collection suggestions only for works without collection; no suggestion from a single shared speaker without a shared word (Task 1 test).
5. 5 000 generated speakers → `speakerSuggestions` < 1 s (Task 1 perf test, generous bound 2 s in CI).

---

### Task 1: Suggestions domain (migration 5)

**Files:** Modify `src/lib/db/schema.ts`; Create `src/lib/domain/suggestions.ts`; Test `tests/domain/suggestions.test.ts`, `tests/db/schema.test.ts`.

**Interfaces (Produces):**
- Migration 5: `CREATE TABLE IF NOT EXISTS dismissed_suggestion (kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (kind, key))`.
- Types:
  ```ts
  type RoleSuggestion = { kind: 'role'; key: string; scope: string; workId: number | null; collectionId: number | null;
    from: { id: number; name: string }; to: { id: number; name: string }; speaker: { id: number; name: string };
    reason: string };
  type SpeakerSuggestion = { kind: 'speaker'; key: string; keep: SpeakerInfo; merge: SpeakerInfo; reason: string };
  type SpeakerInfo = { id: number; name: string; credits: number; sources: string[] };
  type CollectionSuggestion = { kind: 'collection'; key: string; work: { id: number; title: string };
    target: { type: 'collection'; id: number; name: string } | { type: 'work'; id: number; title: string };
    suggestedName: string | null; sharedWord: string | null; sharedSpeakers: { id: number; name: string; main: boolean }[];
    reason: string };
  type Suggestion = RoleSuggestion | SpeakerSuggestion | CollectionSuggestion;
  ```
- `roleSuggestions(db): Promise<RoleSuggestion[]>`, `speakerSuggestions(db): Promise<SpeakerSuggestion[]>`, `collectionSuggestions(db): Promise<CollectionSuggestion[]>` — rules exactly as in the spec section „Vorschlagsarten“; `from` = shorter name, `to` = longer (ties: more credits); `keep` = more credits.
- `listSuggestions(db): Promise<Suggestion[]>` — all three, minus dismissed, ordered role, speaker, collection.
- `countSuggestions(db): Promise<number>`.
- `dismissSuggestion(db, kind: Suggestion['kind'], key: string): Promise<void>` (INSERT OR IGNORE).
- `acceptCollectionSuggestion(db, s: CollectionSuggestion, name?: string): Promise<number>` — target collection → `setWorkCollection`; target work → `createCollection(name ?? suggestedName)` (blank → throw before writing) then assign both works; returns collection id.
- Role accept = existing `renameCharacter(from.id, name)`; speaker accept = existing `mergeSpeakers(keep.id, merge.id)` — no new functions.

- [ ] **Step 1: Failing tests** (build data via existing helpers `createWork`, `setWorkCollection`, imports with fake adapters as in tests/domain/queries.test.ts):
  - role same work: SK credit „Ernest“/Alexander Merbeth + aniSearch „Ernest Drowrig“/same speaker → one suggestion from „Ernest“ to „Ernest Drowrig“.
  - `no suggestion for one-source multi-role`: one aniSearch mapping with the speaker in „Wache“ and „Bote“ → none.
  - role collection: „Hershel Layton“ (work A) and „Professor Layton“ (work B), both Mario Hassert, same collection → suggestion; different collections → none.
  - speaker: „Tobias Meister“ vs „Tobias Meiser“ → suggestion; „Meister Tobias“ (order) → suggestion; „Anna Lena“ vs „Anna Lisa“ (short, distance 2) → none.
  - collection: two uncollected works sharing 2 speakers → work↔work suggestion; work sharing word „Layton“ + 1 speaker with collection „Layton“ → work→collection; only 1 shared speaker, no word → none; work already in a collection → never.
  - dismiss: after `dismissSuggestion`, `listSuggestions` omits it; `countSuggestions` decreases.
  - accept: renameCharacter on a role suggestion → recompute shows it gone; `acceptCollectionSuggestion` work↔work creates collection named by shared word.
  - perf: 5 000 generated speakers (random names, one credit each) → `speakerSuggestions` resolves in < 2000 ms.
  - schema: 5 migrations, table exists.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npm test`, `npm run check` pass. **Step 5:** commit `feat: suggestions (roles, speaker duplicates, collections) with dismissals (migration 5)`.

### Task 2: Row speaker correction

**Files:** Modify `src/lib/domain/works.ts`, `src/lib/domain/queries.ts`, `src/lib/domain/types.ts`; Test `tests/domain/works.test.ts`.

**Interfaces (Produces):**
- `setRowSpeaker(db, creditIds: number[], speaker: { id: number } | { name: string } | null): Promise<void>` — `{name}` → `resolveSpeaker(db, name.trim(), null, 'manual')` (blank → throw before writing); writes the `speakerId` override per raw tuple via the existing row-override mechanism (one per tuple); manual credits updated directly; `null` restores the source speaker.
- `CastRow` gains `correctedFrom: string | null` — the raw source speaker name when any credit of the row has a speaker override, else null.
- `cleanupOrphans` keeps override-referenced speakers (already true — verify with a test).

- [ ] **Step 1: Failing tests:** correct a merged SK+aniSearch row to an existing speaker → row shows new speaker, `correctedFrom` = old name, one override per tuple; survives `refreshWork`; `{name:'Neuer Name'}` creates/reuses speaker; `null` restores; blank name throws without writes.
- [ ] **Step 2–5:** implement, `npm test`, `npm run check`, commit `feat: correct the speaker of a cast row`.

### Task 3 (UI, Neon): Vorschläge page + nav badge

**Files:** Create `src/routes/vorschlaege/+page.svelte`; Modify `src/routes/+layout.svelte`.
**Consumes:** `listSuggestions`, `countSuggestions`, `dismissSuggestion`, `acceptCollectionSuggestion`, `renameCharacter`, `mergeSpeakers`.

- [ ] Page with three sections (Rollen / Sprecher / Kollektionen); each suggestion shows names as links (werk/sprecher/kollektion), the reason, „Übernehmen“ (role: editable target name, default `to.name`; speaker: switch which one to keep; collection: editable name for new collections) and „Ablehnen“. Writes in `serialize`, then recompute. Empty state text. Layout nav link „Vorschläge“ with count badge (recomputed on navigation).
- [ ] Controller: `npm run check`, `npm test`; commit `feat(ui): suggestions page`.

### Task 4 (UI, Neon): Speaker correction on the work page

**Files:** Modify `src/routes/werk/[id]/+page.svelte`. **Consumes:** `setRowSpeaker`, `CastRow.correctedFrom`, `searchAll(db, q, 20, ['speaker'])`.

- [ ] Per row an icon button „Sprecher korrigieren“ (pencil-like; add an icon name to `Icon.svelte` if needed) → inline field with suggestions from `searchAll`; choose existing or enter new name → `setRowSpeaker`. Corrected rows show a small note „korrigiert (Quelle: X)“ with „Zurücksetzen“ (`setRowSpeaker(…, null)`). Disabled while row busy.
- [ ] Controller: `npm run check`, `npm test`; commit `feat(ui): correct speaker on work page`.

### Task 5: Spec sync and build
- [ ] Main spec: page list „Vorschläge“ marked done per B2 doc. `npm test`, `npm run check`, `npm run tauri build`. Commit `docs: sync main spec with package B2`.
