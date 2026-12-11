# Synchroninfo B2 Nachtrag: Umbesetzungen sichtbar machen

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** When one role has several voices (recast), every page shows which speaker voices it where (season/part, "2. Stimme"), the user can add a free-text period note per role+speaker on a work, and a merge done by renaming can be undone.

**Why (user feedback 2026-12-11):** After accepting recast suggestions (Attack on Titan: Moblit, Connie, Nanaba, Anka …) both speakers share one role and the speaker page no longer tells which voice belongs to which season. The data is there: aniSearch has one mapping per season (mapping title „Attack on Titan: Staffel 2“), Synchronkartei's raw role keeps „Moblit (2. Stimme)“. For series without such data (e.g. Family Guy, Synchronkartei only) the user wants to note it manually.

**Decisions (Claude, user delegated the design):**
- One role per character stays (option 1). Per (work, role, speaker) the app shows **automatic details** + an optional **user note** („Zeitraum“, free text, e.g. „Staffel 1–4“, „ab Folge 20“).
- Automatic details per (work, character, speaker) from that pair's visible credits:
  - aniSearch credits: the mapping title with the work-title prefix removed (`normTitle` comparison; strip the work title and following `:`/`-`/whitespace). If nothing remains (title equals the work title) and the work is a `serie` with ≥ 2 aniSearch mappings → „Staffel 1“; otherwise omit. Keep mapping order (by mapping id); deduplicate.
  - Synchronkartei/Spielestimmen credits: if `normName(raw_role) !== normName(character name)` and the raw role starts with the character name (normalized), add the remainder without surrounding brackets/punctuation (e.g. „2. Stimme“, „jung“); if it doesn't start with it, add „als <raw role>“. Deduplicate.
  - Synchronkartei version label when the work has ≥ 2 Synchronkartei mappings (as today).
- Seasons on the work and collection pages only for recast roles (≥ 2 visible speakers in the work; user decision 2026-12-11); the speaker page always shows them.
- User note: new table (migration 6) `role_note (work_id INTEGER NOT NULL, character_id INTEGER NOT NULL, speaker_id INTEGER NOT NULL, note TEXT NOT NULL, PRIMARY KEY (work_id, character_id, speaker_id))`. It is user data: must survive refresh, scope changes (reassignScope: repoint to the surviving character like known_role), rename merges (renameCharacter merge path), speaker merges (mergeSpeakers: repoint speaker; on conflict keep the existing note and append the other with „ / “), deleteWork deletes the work's notes. `cleanupOrphans` must not delete characters/speakers referenced by role_note. Empty note = delete row.
- Undo a merge: rename rules (`rename_rule(scope, from_norm, to_name)`) that point at a character's name are the record of merges. New functions list them and remove one; removing a rule re-runs `reassignScope(scope)` so credits whose raw role matched `from_norm` get their own character again (known_role / notes stay with the character that keeps the name; nothing user-owned is deleted).

## Global Constraints
- SQL positional `?`; no transactions; migration 6 via `PRAGMA user_version`, `IF NOT EXISTS`.
- Manual user data (notes, known_role, rename rules not explicitly removed) is never lost by import/refresh/rename/merge.
- UI writes via `serialize`, never nested; errors visible; German; icons with `title` + `aria-label`.

## Review Focus
1. Note survives `refreshWork`, moving the work into a collection, renaming the role into another, merging the speaker (tests in Task 1).
2. Removing a rename rule splits the credits back and keeps known_role on the remaining character (Task 2 test).
3. Details for the real Attack on Titan pattern: Walenta → „Staffel 2“, „Staffel 3“, „Staffel 3 (Teil 2)“, „2. Stimme“; Kohn → „Staffel 1“, „1. Stimme“ (Task 1 test with that data shape).

---

### Task 1: Details and notes in the domain (migration 6)

**Files:** `src/lib/db/schema.ts`, `src/lib/domain/types.ts`, `src/lib/domain/queries.ts`, `src/lib/domain/works.ts`, `src/lib/domain/resolve.ts`, `src/lib/domain/importer.ts` (cleanupOrphans); tests in `tests/domain/*.test.ts`, `tests/db/schema.test.ts`.

**Produces:**
- `setRoleNote(db, workId: number, characterId: number, speakerId: number, note: string | null): Promise<void>` (trimmed; empty/null deletes).
- `CastRow` gains `details: string[]` and `note: string | null`.
- Speaker view: `RoleEntry.works` items become `WorkRef & { details: string[]; note: string | null }` (details/note for this speaker + role in that work).
- Collection view: `characters[].speakers[].works` items likewise `WorkRef & { details: string[]; note: string | null }`.
- A pure exported helper `creditDetails(...)` (shape up to the implementer) with unit tests for the rules above.

- [ ] Failing tests (Review Focus 1 and 3, plus: empty note deletes; deleteWork removes notes; cleanupOrphans keeps a speaker referenced only by a note) → implement → `npm test`, `npm run check` → commit `feat: per-speaker role details (seasons, voices) and period notes (migration 6)`.

### Task 2: Undo a merge

**Files:** `src/lib/domain/works.ts`, `src/lib/domain/queries.ts`; tests `tests/domain/works.test.ts`.

**Produces:**
- `listMergedNames(db, characterId: number): Promise<{ ruleId: number; fromName: string }[]>` — rename rules in the character's scope whose `to_name` normalizes to the character's name (excluding a rule whose from_norm equals the character's own norm). `fromName` = a display form (use a raw_role of a credit with that norm if any, else `from_norm`).
- `removeRenameRule(db, ruleId: number): Promise<void>` — delete the rule, then `reassignScope(scope)`.

- [ ] Failing tests (Review Focus 2; listing excludes unrelated rules; removing an unknown id throws) → implement → tests/check → commit `feat: undo role merges by removing a rename rule`.

### Task 3 (UI, Neon): Show details, edit notes, undo merges

**Files:** `src/routes/werk/[id]/+page.svelte`, `src/routes/sprecher/[id]/+page.svelte`, `src/routes/kollektion/[id]/+page.svelte`.

- [ ] Work page: in each cast row, details and note as a compact muted line under the speaker (e.g. „Staffel 2 · Staffel 3 · 2. Stimme — Notiz: ab Folge 20“); an icon button „Zeitraum notieren“ opens an inline text field (save/clear → `setRoleNote`). In the role rename editor (or next to the pencil when merges exist) a „Zusammenführung aufheben“ list from `listMergedNames` with a button per name → `removeRenameRule`. Rows stay single-height when there are no details.
- [ ] Speaker page: each work entry shows its details/note after the title, e.g. „Attack on Titan (2013) – Staffel 2, Staffel 3 · 2. Stimme“.
- [ ] Collection page: per speaker row, each work shows its details/note the same way.
- [ ] Controller: `npm run check`, `npm test`; commit `feat(ui): show recast details, period notes and undo merges`.
