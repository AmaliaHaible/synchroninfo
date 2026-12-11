<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import Icon from '$lib/components/Icon.svelte';
  import { findAnisearchCandidates } from '$lib/domain/anisearch-match';
  import { importMapping, refreshWork, type ImportResult } from '$lib/domain/importer';
  import type { MatchResult } from '$lib/domain/matching';
  import {
    findRenameTarget,
    getWorkView,
    listCollections,
    listMergedNames,
    searchAll,
    type CastRow,
    type SearchHit,
    type WorkView
  } from '$lib/domain/queries';
  import {
    addManualCredit,
    addMapping,
    checkSourceUrl,
    createCollection,
    deleteManualCredit,
    deleteWork,
    removeMapping,
    removeRenameRule,
    renameCharacter,
    setKnown,
    setMyVersion,
    setReleaseDate,
    setRoleNote,
    setRowHidden,
    setRowMain,
    setRowSpeaker,
    setSeen,
    setWorkCollection
  } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { getServices, serialize } from '$lib/services';
  import type { SourceId } from '$lib/sources/types';
  import { sourceLabel, workKindLabel } from '$lib/sources/urls';
  import { normName } from '$lib/text/normalize';

  const dateFormatter = new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  const workId = $derived.by(() => {
    const raw = page.params.id;
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  });

  let view = $state<WorkView | null>(null);
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let actionError = $state<string | null>(null);

  let statusMessage = $state<string | null>(null);
  let statusKind = $state<'success' | 'notice' | 'error'>('success');

  // Hinweis bei Weiterleitung von „Hinzufügen“ (?vorhanden=1)
  let dismissedExistingNotice = $state(false);
  const showExistingNotice = $derived(
    page.url.searchParams.get('vorhanden') === '1' && !dismissedExistingNotice
  );

  // Einzelne Ladezustände
  let busySeen = $state(false);
  let refreshing = $state(false);
  let addingUrl = $state(false);
  let busyMappingId = $state<number | null>(null);
  let busyMyVersion = $state(false);
  let myVersionRev = $state(0);
  let busyRowKey = $state<string | null>(null);
  let deletingWork = $state(false);

  // Erscheinungsdatum bearbeiten (nur manuelle Werke)
  let editingReleaseDate = $state(false);
  let releaseDateInput = $state('');
  let savingReleaseDate = $state(false);
  let releaseDateError = $state<string | null>(null);

  // Kollektion ändern
  let editingCollection = $state(false);
  let loadingCollections = $state(false);
  let availableCollections = $state<{ id: number; name: string }[]>([]);
  let collectionSelect = $state('');
  let newCollectionName = $state('');
  let savingCollection = $state(false);
  let collectionError = $state<string | null>(null);

  // Quellen
  let newUrl = $state('');
  let newUrlError = $state<string | null>(null);
  let confirmRemoveMappingId = $state<number | null>(null);

  // aniSearch nachrüsten
  let anisearchFinderOpen = $state(false);
  let anisearchSearching = $state(false);
  let anisearchResult = $state<MatchResult | null>(null);
  let anisearchSelectedUrls = $state<string[]>([]);
  let anisearchImporting = $state(false);
  let anisearchImportError = $state<string | null>(null);
  let anisearchOpenError = $state<string | null>(null);
  let anisearchUrlInput = $state('');
  let anisearchUrlError = $state<string | null>(null);
  let anisearchUrlAdding = $state(false);
  let anisearchSeq = 0;

  // Rolle umbenennen & Zusammenführungen aufheben (Inline)
  let renamingRowKey = $state<string | null>(null);
  let renameValue = $state('');
  let renameSaving = $state(false);
  let renameError = $state<string | null>(null);
  // Zielrolle, mit der die Umbenennung zusammenfallen würde (zweiter Klick bestätigt).
  let renameMergeTarget = $state<{ id: number; name: string } | null>(null);
  let mergedNames = $state<{ ruleId: number; fromName: string }[]>([]);
  let mergedNamesError = $state<string | null>(null);
  let confirmUnmergeRule = $state<{ ruleId: number; fromName: string } | null>(null);
  let unmergingRuleId = $state<number | null>(null);
  let mergedNamesSeq = 0;

  // Zeitraum-Notiz (Inline)
  let editingNoteRowKey = $state<string | null>(null);
  let noteInput = $state('');
  let noteSaving = $state(false);
  let noteError = $state<string | null>(null);

  // Sprecher korrigieren (Inline)
  let correctingRowKey = $state<string | null>(null);
  let speakerQuery = $state('');
  let speakerHits = $state<SearchHit[]>([]);
  let speakerSearching = $state(false);
  let speakerSearchError = $state<string | null>(null);
  let speakerSaving = $state(false);
  let speakerEditError = $state<string | null>(null);
  let speakerHighlightIndex = $state(-1);
  let speakerSearchSeq = 0;

  // Manuelle Besetzung hinzufügen
  let manualRole = $state('');
  let manualSpeaker = $state('');
  let manualIsMain = $state(false);
  let addingManualCredit = $state(false);
  let manualCreditError = $state<string | null>(null);

  // Werk löschen
  let confirmDeleteWork = $state(false);

  // Besetzung sortieren (Standard = Reihenfolge der Abfrage: Hauptrollen, dann Quellreihenfolge).
  type CastSort = 'standard' | 'role' | 'speaker';
  const CAST_SORT_KEY = 'synchroninfo.work.castSort';
  const SOURCES_COLLAPSED_KEY = 'synchroninfo.work.sourcesCollapsed';
  function readCastSort(): CastSort {
    try {
      const v = localStorage.getItem(CAST_SORT_KEY);
      if (v === 'standard' || v === 'role' || v === 'speaker') return v;
    } catch {
      // localStorage nicht verfügbar
    }
    return 'standard';
  }
  function readSourcesCollapsed(): boolean {
    try {
      return localStorage.getItem(SOURCES_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  }
  let castSort = $state<CastSort>(readCastSort());
  let sourcesCollapsed = $state(readSourcesCollapsed());
  function setCastSort(mode: CastSort) {
    castSort = mode;
    try {
      localStorage.setItem(CAST_SORT_KEY, mode);
    } catch {
      // ignorieren
    }
  }
  function toggleSources() {
    sourcesCollapsed = !sourcesCollapsed;
    try {
      localStorage.setItem(SOURCES_COLLAPSED_KEY, sourcesCollapsed ? '1' : '0');
    } catch {
      // ignorieren
    }
  }
  const byName = (a: string, b: string) => a.localeCompare(b, 'de', { sensitivity: 'base' });
  function sortRows(rows: CastRow[]): CastRow[] {
    if (castSort === 'role') {
      return [...rows].sort((a, b) => byName(a.characterName, b.characterName) || byName(a.speakerName, b.speakerName));
    }
    if (castSort === 'speaker') {
      return [...rows].sort((a, b) => byName(a.speakerName, b.speakerName) || byName(a.characterName, b.characterName));
    }
    return rows;
  }
  const roleNames = $derived(
    view ? [...new Set(view.rows.map((r) => r.characterName))].sort(byName) : []
  );

  const visibleRows = $derived(view ? sortRows(view.rows.filter((r) => !r.hidden)) : []);
  const hiddenRows = $derived(view ? view.rows.filter((r) => r.hidden) : []);
  const correctingRow = $derived(
    correctingRowKey != null && view ? (view.rows.find((r) => r.key === correctingRowKey) ?? null) : null
  );
  const workBusy = $derived(
    refreshing || addingUrl || busyMappingId != null || anisearchImporting || anisearchUrlAdding
  );
  const isSeen = $derived(view ? view.work.seen === 1 : false);
  const hasMultipleVersions = $derived(view != null && view.versionCount >= 2);
  const canBackfillReleaseDate = $derived(
    view != null &&
      view.work.tvdb_id != null &&
      view.work.tvdb_kind != null &&
      view.work.release_date == null
  );
  const canFindAnisearch = $derived(
    view != null &&
      (view.work.type === 'film' || view.work.type === 'serie') &&
      view.work.tvdb_id != null &&
      !view.mappings.some((m) => m.source === 'anisearch')
  );

  function rowSourceBadge(source: 'manual' | SourceId): { short: string; full: string } {
    switch (source) {
      case 'synchronkartei':
        return { short: 'SK', full: 'Synchronkartei' };
      case 'anisearch':
        return { short: 'aniSearch', full: 'aniSearch' };
      case 'spielestimmen':
        return { short: 'Spielestimmen', full: 'Spielestimmen' };
      case 'manual':
        return { short: 'manuell', full: 'Manuell hinzugefügt' };
    }
  }

  function formatDateTime(iso: string | null): string {
    if (!iso) return 'Noch nicht abgerufen';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return dateFormatter.format(d);
  }

  function formatReleaseDate(iso: string | null): string | null {
    if (!iso) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!match) return iso;
    return `${match[3]}.${match[2]}.${match[1]}`;
  }

  async function reloadWork(id: number): Promise<void> {
    const { db } = await getServices();
    const loaded = await getWorkView(db, id);
    if (workId === id) {
      view = loaded;
    }
  }

  $effect(() => {
    void workId;
    void page.url.search;
    dismissedExistingNotice = false;
  });

  $effect(() => {
    const id = workId;
    anisearchSeq += 1;
    speakerSearchSeq += 1;
    mergedNamesSeq += 1;
    loadError = null;
    actionError = null;
    statusMessage = null;
    statusKind = 'success';
    editingReleaseDate = false;
    releaseDateInput = '';
    releaseDateError = null;
    editingCollection = false;
    collectionError = null;
    newCollectionName = '';
    renamingRowKey = null;
    renameValue = '';
    renameError = null;
    renameMergeTarget = null;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;
    editingNoteRowKey = null;
    noteInput = '';
    noteError = null;
    correctingRowKey = null;
    speakerQuery = '';
    speakerHits = [];
    speakerSearching = false;
    speakerSearchError = null;
    speakerEditError = null;
    speakerHighlightIndex = -1;
    confirmDeleteWork = false;
    confirmRemoveMappingId = null;
    newUrl = '';
    newUrlError = null;
    anisearchFinderOpen = false;
    anisearchSearching = false;
    anisearchResult = null;
    anisearchSelectedUrls = [];
    anisearchImportError = null;
    anisearchOpenError = null;
    anisearchUrlInput = '';
    anisearchUrlError = null;
    manualRole = '';
    manualSpeaker = '';
    manualIsMain = false;
    manualCreditError = null;

    if (id == null) {
      view = null;
      loading = false;
      return;
    }

    let cancelled = false;
    loading = true;
    (async () => {
      try {
        const { db } = await getServices();
        const loaded = await getWorkView(db, id);
        if (!cancelled) {
          view = loaded;
          loading = false;
        }
      } catch (e) {
        if (!cancelled) {
          loadError = errorMessage(e);
          view = null;
          loading = false;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  // Sprecher-Vorschläge bei Korrektur (150 ms Debounce)
  $effect(() => {
    const row = correctingRow;
    const trimmed = speakerQuery.trim();
    const seq = ++speakerSearchSeq;

    if (!row || trimmed === '') {
      speakerHits = [];
      speakerSearchError = null;
      speakerSearching = false;
      speakerHighlightIndex = -1;
      return;
    }

    const currentSpeakerId = row.speakerId;
    speakerSearching = true;
    speakerSearchError = null;
    const timer = setTimeout(async () => {
      try {
        const { db } = await getServices();
        const found = await searchAll(db, trimmed, 20, ['speaker']);
        if (seq !== speakerSearchSeq) return;
        speakerHits = found.filter((h) => h.kind === 'speaker' && h.id !== currentSpeakerId);
        speakerHighlightIndex = -1;
      } catch (e) {
        if (seq !== speakerSearchSeq) return;
        speakerSearchError = errorMessage(e);
        speakerHits = [];
        speakerHighlightIndex = -1;
      } finally {
        if (seq === speakerSearchSeq) speakerSearching = false;
      }
    }, 150);

    return () => {
      clearTimeout(timer);
    };
  });

  // ---------- Erscheinungsdatum (manuelle Werke) ----------

  function openReleaseDateEditor() {
    if (!view || view.work.manual !== 1) return;
    releaseDateError = null;
    releaseDateInput = view.work.release_date ?? '';
    editingReleaseDate = true;
  }

  function cancelReleaseDateEdit() {
    if (savingReleaseDate) return;
    editingReleaseDate = false;
    releaseDateError = null;
  }

  async function saveReleaseDateValue(nextDate: string | null) {
    if (workId == null || savingReleaseDate) return;
    const id = workId;
    releaseDateError = null;
    actionError = null;
    savingReleaseDate = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setReleaseDate(db, id, nextDate);
      });
      await reloadWork(id);
      editingReleaseDate = false;
    } catch (e) {
      releaseDateError = errorMessage(e);
    } finally {
      savingReleaseDate = false;
    }
  }

  async function onSaveReleaseDate(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = releaseDateInput.trim();
    if (trimmed !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      releaseDateError =
        'Bitte ein gültiges Datum im Format JJJJ-MM-TT wählen oder das Feld leer lassen.';
      return;
    }
    await saveReleaseDateValue(trimmed === '' ? null : trimmed);
  }

  async function onClearReleaseDate() {
    await saveReleaseDateValue(null);
  }

  // ---------- Gesehen ----------

  async function onToggleSeen(event: Event & { currentTarget: HTMLInputElement }) {
    if (workId == null || busySeen) return;
    const input = event.currentTarget;
    const nextSeen = input.checked;
    const id = workId;
    actionError = null;
    busySeen = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setSeen(db, id, nextSeen);
      });
      await reloadWork(id);
    } catch (e) {
      input.checked = !nextSeen;
      actionError = errorMessage(e);
    } finally {
      busySeen = false;
    }
  }

  // ---------- Kollektion ----------

  async function openCollectionEditor() {
    if (!view) return;
    collectionError = null;
    newCollectionName = '';
    collectionSelect = view.collection ? String(view.collection.id) : '';
    editingCollection = true;
    loadingCollections = true;
    try {
      const { db } = await getServices();
      availableCollections = await listCollections(db);
    } catch (e) {
      collectionError = errorMessage(e);
    } finally {
      loadingCollections = false;
    }
  }

  async function onSaveCollection(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || savingCollection) return;
    const id = workId;
    collectionError = null;
    actionError = null;

    if (collectionSelect === '__new__' && newCollectionName.trim() === '') {
      collectionError = 'Bitte einen Namen für die neue Kollektion eingeben.';
      return;
    }

    const choice = collectionSelect;
    const newName = newCollectionName.trim();
    savingCollection = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        let targetColId: number | null;
        if (choice === '__new__') {
          targetColId = await createCollection(db, newName);
        } else if (choice === '') {
          targetColId = null;
        } else {
          targetColId = Number(choice);
        }
        await setWorkCollection(db, id, targetColId);
      });
      await reloadWork(id);
      editingCollection = false;
      newCollectionName = '';
    } catch (e) {
      collectionError = errorMessage(e);
    } finally {
      savingCollection = false;
    }
  }

  // ---------- Quellen & Aktualisieren ----------

  function summarizeRefresh(results: ImportResult[]): {
    kind: 'success' | 'notice' | 'error';
    text: string;
  } {
    if (results.length === 0) {
      return { kind: 'notice', text: 'Keine Quellen zum Aktualisieren vorhanden.' };
    }
    const failed = results.filter((r) => r.error != null);
    const totalCredits = results.reduce((sum, r) => sum + r.credits, 0);
    const entryWord = totalCredits === 1 ? 'Eintrag' : 'Einträge';
    if (failed.length === 0) {
      const srcWord = results.length === 1 ? 'Quelle' : 'Quellen';
      return {
        kind: 'success',
        text: `Aktualisiert: ${totalCredits} ${entryWord} aus ${results.length} ${srcWord} geladen.`
      };
    }
    if (failed.length === results.length) {
      const srcWord = failed.length === 1 ? 'Quelle' : 'Quellen';
      return {
        kind: 'error',
        text: `Aktualisierung fehlgeschlagen (${failed.length} ${srcWord} mit Fehler). Details siehe Quellen-Liste.`
      };
    }
    const errWord = failed.length === 1 ? 'Quelle' : 'Quellen';
    return {
      kind: 'notice',
      text: `Teilweise aktualisiert: ${totalCredits} ${entryWord} geladen, ${failed.length} ${errWord} mit Fehler.`
    };
  }

  /** aniSearch-Zuordnung erfolgreich geladen, aber ohne deutsche Besetzung. */
  function noAnisearchDub(m: WorkView['mappings'][number]): boolean {
    return m.source === 'anisearch' && m.lastFetchedAt != null && m.lastError == null && m.creditCount === 0;
  }

  async function onRefresh() {
    if (workId == null || refreshing || anisearchImporting || anisearchUrlAdding) return;
    const id = workId;
    const hadReleaseDate = view?.work.release_date != null;
    actionError = null;
    statusMessage = null;
    refreshing = true;
    try {
      const results = await serialize(async () => {
        const { db, adapters, tvdb } = await getServices();
        return refreshWork(db, adapters, id, tvdb);
      });
      await reloadWork(id);
      const filledReleaseDate = !hadReleaseDate && view?.work.release_date != null;
      if (results.length === 0 && filledReleaseDate) {
        statusKind = 'success';
        statusMessage = 'Erscheinungsdatum über TVDB ergänzt.';
      } else if (results.length === 0 && !hadReleaseDate) {
        statusKind = 'notice';
        statusMessage =
          'Kein Erscheinungsdatum von TVDB erhalten (TVDB-API-Key in den Einstellungen und Verbindung prüfen).';
      } else {
        const summary = summarizeRefresh(results);
        statusKind = summary.kind;
        statusMessage = summary.text;
      }
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      refreshing = false;
    }
  }

  function reportSingleUrlImport(result: ImportResult) {
    const addedMapping = view?.mappings.find((m) => m.id === result.mappingId);
    if (result.error) {
      statusKind = 'error';
      statusMessage = `Quelle hinzugefügt, Abruf fehlgeschlagen: ${result.error}`;
    } else if (result.credits === 0) {
      statusKind = 'notice';
      statusMessage =
        addedMapping?.source === 'anisearch'
          ? 'Quelle hinzugefügt: keine deutsche Synchro auf aniSearch.'
          : 'Quelle hinzugefügt: 0 Einträge importiert.';
    } else {
      statusKind = 'success';
      statusMessage = `Quelle hinzugefügt: ${result.credits} ${result.credits === 1 ? 'Eintrag' : 'Einträge'} importiert.`;
    }
  }

  async function onAddUrl(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || !view || addingUrl || anisearchUrlAdding || anisearchImporting) return;
    const id = workId;
    newUrlError = null;
    actionError = null;
    statusMessage = null;

    const rawInput = newUrl.trim();
    if (!rawInput) {
      newUrlError = 'Bitte eine URL eingeben.';
      return;
    }

    addingUrl = true;
    try {
      // Prüfen (inkl. aniSearch-Abruf) schreibt nichts und läuft daher außerhalb von serialize().
      const { db: checkDb, adapters: checkAdapters } = await getServices();
      const checked = await checkSourceUrl(checkDb, checkAdapters, id, rawInput);
      const outcome =
        'error' in checked
          ? { ok: false as const, error: checked.error }
          : await serialize(async () => {
              const { db, adapters } = await getServices();
              const mappingId = await addMapping(db, id, checked.source, checked.url);
              const result = await importMapping(db, adapters, mappingId);
              return { ok: true as const, result };
            });

      if (!outcome.ok) {
        newUrlError = outcome.error;
        return;
      }

      await reloadWork(id);
      newUrl = '';
      if (!canFindAnisearch) closeAnisearchFinder();
      reportSingleUrlImport(outcome.result);
    } catch (e) {
      newUrlError = errorMessage(e);
    } finally {
      addingUrl = false;
    }
  }

  // ---------- aniSearch nachrüsten ----------

  function closeAnisearchFinder() {
    if (anisearchImporting || anisearchUrlAdding) return;
    anisearchSeq += 1;
    anisearchFinderOpen = false;
    anisearchSearching = false;
    anisearchResult = null;
    anisearchSelectedUrls = [];
    anisearchImportError = null;
    anisearchOpenError = null;
    anisearchUrlInput = '';
    anisearchUrlError = null;
  }

  function toggleAnisearchCandidate(url: string) {
    if (anisearchSelectedUrls.includes(url)) {
      anisearchSelectedUrls = anisearchSelectedUrls.filter((u) => u !== url);
    } else {
      anisearchSelectedUrls = [...anisearchSelectedUrls, url];
    }
  }

  async function openAnisearchSearch(title: string) {
    anisearchOpenError = null;
    const url = `https://www.anisearch.de/anime/index?text=${encodeURIComponent(title)}`;
    try {
      await openUrl(url);
    } catch (e) {
      anisearchOpenError = errorMessage(e);
    }
  }

  async function onFindAnisearch() {
    if (workId == null || !view || anisearchSearching || anisearchImporting || anisearchUrlAdding) return;
    if (view.work.type !== 'film' && view.work.type !== 'serie') return;
    if (view.work.tvdb_id == null) return;

    // Ergebnisse erscheinen im Quellen-Abschnitt – also aufklappen.
    sourcesCollapsed = false;
    const workKind: 'film' | 'serie' = view.work.type;
    const tvdbKind: 'movie' | 'series' =
      view.work.tvdb_kind ?? (workKind === 'film' ? 'movie' : 'series');
    const tvdbId = view.work.tvdb_id;
    const seq = ++anisearchSeq;

    anisearchFinderOpen = true;
    anisearchSearching = true;
    anisearchResult = null;
    anisearchSelectedUrls = [];
    anisearchImportError = null;
    anisearchOpenError = null;
    anisearchUrlInput = '';
    anisearchUrlError = null;

    try {
      // Netzwerkabfrage bewusst außerhalb von serialize().
      const { wikidata, adapters } = await getServices();
      const res = await findAnisearchCandidates(wikidata, adapters.anisearch, {
        kind: workKind,
        tvdbKind,
        tvdbId
      });
      if (seq !== anisearchSeq) return;
      anisearchResult = res;
      const picked: string[] = [];
      for (const c of res.autoPicked) {
        if (c.kind === workKind && !picked.includes(c.url)) {
          picked.push(c.url);
        }
      }
      anisearchSelectedUrls = picked;
    } catch (e) {
      if (seq !== anisearchSeq) return;
      anisearchResult = {
        source: 'anisearch',
        candidates: [],
        autoPicked: [],
        error: errorMessage(e)
      };
    } finally {
      if (seq === anisearchSeq) anisearchSearching = false;
    }
  }

  async function onImportAnisearchCandidates(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || !view || !anisearchResult || anisearchImporting || anisearchUrlAdding) return;
    const id = workId;
    const workType = view.work.type;
    const existingUrls = new Set(view.mappings.map((m) => m.url));

    const chosen = anisearchResult.candidates.filter(
      (c) =>
        anisearchSelectedUrls.includes(c.url) &&
        c.kind === workType &&
        !existingUrls.has(c.url)
    );
    if (chosen.length === 0) {
      anisearchImportError = 'Bitte mindestens einen passenden aniSearch-Eintrag auswählen.';
      return;
    }

    anisearchImportError = null;
    actionError = null;
    statusMessage = null;
    anisearchImporting = true;
    try {
      const results = await serialize(async () => {
        const { db, adapters } = await getServices();
        const imported: ImportResult[] = [];
        for (const cand of chosen) {
          const mappingId = await addMapping(db, id, cand.source, cand.url, cand.versionLabel);
          imported.push(await importMapping(db, adapters, mappingId));
        }
        return imported;
      });
      await reloadWork(id);
      anisearchImporting = false;
      closeAnisearchFinder();

      const failed = results.filter((r) => r.error != null);
      const totalCredits = results.reduce((sum, r) => sum + r.credits, 0);
      const entryWord = totalCredits === 1 ? 'Eintrag' : 'Einträge';
      const srcWord = results.length === 1 ? 'aniSearch-Eintrag' : 'aniSearch-Einträgen';
      if (failed.length === 0) {
        if (totalCredits === 0) {
          statusKind = 'notice';
          statusMessage = 'aniSearch hinzugefügt: keine deutsche Synchro auf aniSearch.';
        } else {
          statusKind = 'success';
          statusMessage = `aniSearch hinzugefügt: ${totalCredits} ${entryWord} aus ${results.length} ${srcWord} importiert.`;
        }
      } else if (failed.length === results.length) {
        statusKind = 'error';
        statusMessage = `aniSearch hinzugefügt, Abruf fehlgeschlagen (${failed.length} mit Fehler). Details siehe Quellen-Liste.`;
      } else {
        statusKind = 'notice';
        statusMessage = `aniSearch teilweise importiert: ${totalCredits} ${entryWord} geladen, ${failed.length} mit Fehler.`;
      }
    } catch (e) {
      anisearchImportError = errorMessage(e);
      // Bereits angelegte Zuordnungen anzeigen, damit ein erneuter Versuch keine Dubletten anlegt.
      try {
        await reloadWork(id);
      } catch {
        // Fehler oben ist bereits sichtbar.
      }
    } finally {
      anisearchImporting = false;
    }
  }

  async function onAddAnisearchUrl(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || !view || anisearchUrlAdding || addingUrl || anisearchImporting) return;
    const id = workId;
    anisearchUrlError = null;
    actionError = null;
    statusMessage = null;

    const rawInput = anisearchUrlInput.trim();
    if (!rawInput) {
      anisearchUrlError = 'Bitte eine aniSearch-URL eingeben.';
      return;
    }

    anisearchUrlAdding = true;
    try {
      // Prüfen (inkl. aniSearch-Abruf) schreibt nichts und läuft daher außerhalb von serialize().
      const { db: checkDb, adapters: checkAdapters } = await getServices();
      const checked = await checkSourceUrl(checkDb, checkAdapters, id, rawInput);
      const outcome =
        'error' in checked
          ? { ok: false as const, error: checked.error }
          : await serialize(async () => {
              const { db, adapters } = await getServices();
              const mappingId = await addMapping(db, id, checked.source, checked.url);
              const result = await importMapping(db, adapters, mappingId);
              return { ok: true as const, result };
            });

      if (!outcome.ok) {
        anisearchUrlError = outcome.error;
        return;
      }

      await reloadWork(id);
      anisearchUrlInput = '';
      anisearchUrlAdding = false;
      closeAnisearchFinder();
      reportSingleUrlImport(outcome.result);
    } catch (e) {
      anisearchUrlError = errorMessage(e);
    } finally {
      anisearchUrlAdding = false;
    }
  }

  async function onRemoveMapping(mappingId: number) {
    if (workId == null || busyMappingId != null || anisearchImporting || anisearchUrlAdding) return;
    const id = workId;
    actionError = null;
    statusMessage = null;
    busyMappingId = mappingId;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await removeMapping(db, mappingId);
      });
      confirmRemoveMappingId = null;
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyMappingId = null;
    }
  }

  async function onSetMyVersion(mappingId: number | null) {
    if (workId == null || busyMyVersion) return;
    const id = workId;
    actionError = null;
    busyMyVersion = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setMyVersion(db, id, mappingId);
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
      if (view) {
        view = { ...view, work: { ...view.work } };
      }
      myVersionRev++;
    } finally {
      busyMyVersion = false;
    }
  }

  // ---------- Besetzung: Aktionen ----------

  async function onToggleKnown(row: CastRow) {
    if (workId == null || busyRowKey != null) return;
    const id = workId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setKnown(db, row.characterId, row.speakerId, !row.known);
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  async function onToggleMain(row: CastRow) {
    if (workId == null || busyRowKey != null) return;
    const id = workId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRowMain(db, row.creditIds, !row.isMain);
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  /** Details ohne Fassungs-Label, falls die Fassungsspalte dieses bereits zeigt. */
  function rowDetails(row: CastRow): string[] {
    if (!hasMultipleVersions || row.versionLabels.length === 0) return row.details;
    return row.details.filter((d) => !row.versionLabels.includes(d));
  }

  async function onHideRow(row: CastRow) {
    if (workId == null || busyRowKey != null) return;
    const id = workId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRowHidden(db, row.creditIds, true);
      });
      if (renamingRowKey === row.key) {
        resetRenameEditor();
      }
      if (editingNoteRowKey === row.key) {
        resetNoteEditor();
      }
      if (correctingRowKey === row.key) {
        resetSpeakerEditor();
      }
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  async function onRestoreRow(row: CastRow) {
    if (workId == null || busyRowKey != null) return;
    const id = workId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRowHidden(db, row.creditIds, null);
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  async function onDeleteManualCredit(row: CastRow) {
    if (workId == null || busyRowKey != null || row.manualCreditId == null) return;
    const id = workId;
    const manualId = row.manualCreditId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await deleteManualCredit(db, manualId);
      });
      if (renamingRowKey === row.key) {
        resetRenameEditor();
      }
      if (editingNoteRowKey === row.key) {
        resetNoteEditor();
      }
      if (correctingRowKey === row.key) {
        resetSpeakerEditor();
      }
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  // ---------- Rolle umbenennen & Zusammenführungen aufheben (Inline) ----------

  function resetRenameEditor() {
    mergedNamesSeq += 1;
    renamingRowKey = null;
    renameValue = '';
    renameError = null;
    renameMergeTarget = null;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;
  }

  function startRename(row: CastRow) {
    if (renameSaving || unmergingRuleId != null || busyRowKey != null || workBusy) return;
    if (correctingRowKey != null && !speakerSaving) {
      resetSpeakerEditor();
    }
    if (editingNoteRowKey != null && !noteSaving) {
      resetNoteEditor();
    }
    const seq = ++mergedNamesSeq;
    renamingRowKey = row.key;
    renameValue = row.characterName;
    renameError = null;
    renameMergeTarget = null;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;

    (async () => {
      try {
        const { db } = await getServices();
        const list = await listMergedNames(db, row.characterId);
        if (seq === mergedNamesSeq) {
          mergedNames = list;
        }
      } catch (e) {
        if (seq === mergedNamesSeq) {
          mergedNamesError = errorMessage(e);
        }
      }
    })();
  }

  function cancelRename() {
    if (renameSaving || unmergingRuleId != null) return;
    resetRenameEditor();
  }

  async function onSaveRename(event: SubmitEvent, row: CastRow) {
    event.preventDefault();
    if (workId == null || renameSaving || unmergingRuleId != null || busyRowKey != null || workBusy) return;
    const id = workId;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      renameError = 'Bitte einen Rollennamen eingeben.';
      return;
    }
    if (trimmed === row.characterName) {
      cancelRename();
      return;
    }

    renameError = null;
    actionError = null;
    renameSaving = true;
    try {
      // Erst prüfen, ob die Umbenennung zwei Rollen zusammenführt; dann einmal bestätigen lassen.
      if (renameMergeTarget?.name !== trimmed) {
        const { db } = await getServices();
        const target = await findRenameTarget(db, row.characterId, trimmed);
        if (target) {
          renameMergeTarget = { id: target.id, name: trimmed };
          renameError = null;
          return;
        }
      }
      await serialize(async () => {
        const { db } = await getServices();
        await renameCharacter(db, row.characterId, trimmed);
      });
      await reloadWork(id);
      resetRenameEditor();
    } catch (e) {
      renameError = errorMessage(e);
    } finally {
      renameSaving = false;
    }
  }

  async function onRemoveRenameRule(row: CastRow, item: { ruleId: number; fromName: string }) {
    if (workId == null || unmergingRuleId != null || renameSaving || busyRowKey != null || workBusy) return;
    const id = workId;
    renameError = null;
    actionError = null;
    unmergingRuleId = item.ruleId;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await removeRenameRule(db, item.ruleId);
      });
      await reloadWork(id);
      resetRenameEditor();
    } catch (e) {
      renameError = errorMessage(e);
    } finally {
      unmergingRuleId = null;
      busyRowKey = null;
    }
  }

  // ---------- Zeitraum-Notiz (Inline) ----------

  function resetNoteEditor() {
    editingNoteRowKey = null;
    noteInput = '';
    noteError = null;
  }

  function startEditNote(row: CastRow) {
    if (noteSaving || busyRowKey != null || workBusy) return;
    if (editingNoteRowKey === row.key) {
      cancelNoteEdit();
      return;
    }
    if (renamingRowKey != null && !renameSaving && unmergingRuleId == null) {
      cancelRename();
    }
    if (correctingRowKey != null && !speakerSaving) {
      resetSpeakerEditor();
    }
    editingNoteRowKey = row.key;
    noteInput = row.note ?? '';
    noteError = null;
  }

  function cancelNoteEdit() {
    if (noteSaving) return;
    resetNoteEditor();
  }

  async function saveNote(row: CastRow, rawValue: string | null) {
    if (workId == null || noteSaving || busyRowKey != null || workBusy) return;
    const trimmed = rawValue?.trim() ?? '';
    const nextNote = trimmed === '' ? null : trimmed;
    if (nextNote === row.note) {
      cancelNoteEdit();
      return;
    }

    const id = workId;
    noteError = null;
    actionError = null;
    noteSaving = true;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRoleNote(db, id, row.characterId, row.speakerId, nextNote);
      });
      await reloadWork(id);
      resetNoteEditor();
    } catch (e) {
      noteError = errorMessage(e);
    } finally {
      noteSaving = false;
      busyRowKey = null;
    }
  }

  async function onSaveNote(event: SubmitEvent, row: CastRow) {
    event.preventDefault();
    await saveNote(row, noteInput);
  }

  async function onClearNote(row: CastRow) {
    await saveNote(row, null);
  }

  // ---------- Sprecher korrigieren (Inline) ----------

  function focusOnMount(node: HTMLInputElement) {
    node.focus();
  }

  function resetSpeakerEditor() {
    speakerSearchSeq += 1;
    correctingRowKey = null;
    speakerQuery = '';
    speakerHits = [];
    speakerSearching = false;
    speakerSearchError = null;
    speakerEditError = null;
    speakerHighlightIndex = -1;
  }

  function startCorrectSpeaker(row: CastRow) {
    if (speakerSaving || busyRowKey != null || workBusy) return;
    if (renamingRowKey != null && !renameSaving && unmergingRuleId == null) {
      cancelRename();
    }
    if (editingNoteRowKey != null && !noteSaving) {
      resetNoteEditor();
    }
    speakerSearchSeq += 1;
    correctingRowKey = row.key;
    speakerQuery = '';
    speakerHits = [];
    speakerSearching = false;
    speakerSearchError = null;
    speakerEditError = null;
    speakerHighlightIndex = -1;
  }

  function cancelSpeakerEdit() {
    if (speakerSaving) return;
    resetSpeakerEditor();
  }

  function onSpeakerKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelSpeakerEdit();
    } else if (event.key === 'ArrowDown' && speakerHits.length > 0) {
      event.preventDefault();
      speakerHighlightIndex = (speakerHighlightIndex + 1) % speakerHits.length;
    } else if (event.key === 'ArrowUp' && speakerHits.length > 0) {
      event.preventDefault();
      speakerHighlightIndex =
        speakerHighlightIndex <= 0 ? speakerHits.length - 1 : speakerHighlightIndex - 1;
    }
  }

  async function applySpeakerCorrection(
    row: CastRow,
    target: { id: number } | { name: string }
  ) {
    if (workId == null || busyRowKey != null || speakerSaving || workBusy) return;
    const id = workId;
    speakerEditError = null;
    actionError = null;
    speakerSaving = true;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRowSpeaker(db, row.creditIds, target);
      });
      await reloadWork(id);
      resetSpeakerEditor();
    } catch (e) {
      speakerEditError = errorMessage(e);
    } finally {
      speakerSaving = false;
      busyRowKey = null;
    }
  }

  async function onSubmitSpeakerEdit(event: SubmitEvent, row: CastRow) {
    event.preventDefault();
    if (workId == null || busyRowKey != null || speakerSaving || workBusy) return;
    if (speakerHighlightIndex >= 0 && speakerHighlightIndex < speakerHits.length) {
      const hit = speakerHits[speakerHighlightIndex];
      await applySpeakerCorrection(row, { id: hit.id });
      return;
    }
    const trimmed = speakerQuery.trim();
    if (!trimmed) {
      speakerEditError = 'Bitte einen Sprechernamen eingeben.';
      return;
    }
    if (normName(trimmed) === normName(row.speakerName)) {
      cancelSpeakerEdit();
      return;
    }
    await applySpeakerCorrection(row, { name: trimmed });
  }

  async function onResetSpeaker(row: CastRow) {
    if (workId == null || busyRowKey != null || speakerSaving || workBusy) return;
    const id = workId;
    actionError = null;
    busyRowKey = row.key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setRowSpeaker(db, row.creditIds, null);
      });
      if (correctingRowKey === row.key) {
        resetSpeakerEditor();
      }
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRowKey = null;
    }
  }

  // ---------- Manuelle Besetzung hinzufügen ----------

  async function onAddManualCredit(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || addingManualCredit) return;
    const id = workId;
    manualCreditError = null;
    actionError = null;

    const role = manualRole.trim();
    const speaker = manualSpeaker.trim();
    if (!role || !speaker) {
      manualCreditError = 'Bitte Rolle und Sprecher angeben.';
      return;
    }

    const isMain = manualIsMain;
    addingManualCredit = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await addManualCredit(db, id, role, speaker, isMain);
      });
      manualRole = '';
      manualSpeaker = '';
      manualIsMain = false;
      await reloadWork(id);
    } catch (e) {
      manualCreditError = errorMessage(e);
    } finally {
      addingManualCredit = false;
    }
  }

  // ---------- Werk löschen ----------

  async function onDeleteWork() {
    if (workId == null || deletingWork) return;
    const id = workId;
    actionError = null;
    deletingWork = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await deleteWork(db, id);
      });
      await goto('/');
    } catch (e) {
      actionError = errorMessage(e);
      deletingWork = false;
    }
  }
</script>

{#if loadError}
  <div class="error-box" role="alert">
    <strong>Fehler beim Laden:</strong> {loadError}
  </div>
  <p><a href="/">Zurück zur Suche</a></p>
{:else if loading}
  <p class="muted">Lade Werk …</p>
{:else if !view}
  <div class="notice-box">
    <p><strong>Werk nicht gefunden.</strong></p>
    <p><a href="/">Zurück zur Suche</a></p>
  </div>
{:else}
  {#if showExistingNotice}
    <div class="notice-box dismissible-notice" role="status">
      <span>Dieses Spiel war bereits angelegt.</span>
      <button
        type="button"
        class="sm"
        onclick={() => (dismissedExistingNotice = true)}
        aria-label="Hinweis schließen"
      >
        Schließen
      </button>
    </div>
  {/if}

  <!-- Kopf -->
  <section class="work-header panel">
    {#if view.work.image_url}
      <img class="work-poster" src={view.work.image_url} alt={view.work.title} />
    {/if}

    <div class="work-meta">
      <div class="title-row">
        <h1>
          {view.work.title}
          {#if view.work.year != null}
            <span class="muted num">({view.work.year})</span>
          {/if}
        </h1>
        {#if view.work.release_date}
          <span class="release-date muted small num" title="Erscheinungsdatum">
            {formatReleaseDate(view.work.release_date)}
          </span>
        {/if}
        {#if view.work.manual === 1 && !editingReleaseDate}
          {#if view.work.release_date}
            <button
              type="button"
              class="icon-btn icon-inline"
              title="Erscheinungsdatum ändern"
              aria-label="Erscheinungsdatum ändern"
              onclick={openReleaseDateEditor}
            >
              <Icon name="pencil" size={13} />
            </button>
          {:else}
            <button
              type="button"
              class="sm"
              title="Erscheinungsdatum eintragen"
              aria-label="Erscheinungsdatum eintragen"
              onclick={openReleaseDateEditor}
            >
              Erscheinungsdatum
            </button>
          {/if}
        {/if}
        <span class="badge">{workKindLabel(view.work.type)}</span>
        {#if view.work.manual === 1}
          <span class="badge">Manuell</span>
        {/if}
      </div>

      {#if editingReleaseDate && view.work.manual === 1}
        <div class="meta-line">
          <label class="muted" for="work-release-date">Erscheinungsdatum:</label>
          <form class="inline-form" onsubmit={onSaveReleaseDate}>
            <input
              id="work-release-date"
              type="date"
              bind:value={releaseDateInput}
              disabled={savingReleaseDate}
            />
            <button type="submit" class="sm primary" disabled={savingReleaseDate}>
              {savingReleaseDate ? 'Speichere …' : 'Speichern'}
            </button>
            {#if view.work.release_date}
              <button
                type="button"
                class="sm"
                onclick={onClearReleaseDate}
                disabled={savingReleaseDate}
              >
                Entfernen
              </button>
            {/if}
            <button
              type="button"
              class="sm"
              onclick={cancelReleaseDateEdit}
              disabled={savingReleaseDate}
            >
              Abbrechen
            </button>
          </form>
        </div>
        {#if releaseDateError}
          <div class="error-box" role="alert">{releaseDateError}</div>
        {/if}
      {/if}

      {#if view.work.original_title}
        <p class="muted orig-title">Originaltitel: {view.work.original_title}</p>
      {/if}

      <div class="meta-line">
        <span class="muted">Kollektion:</span>
        {#if !editingCollection}
          {#if view.collection}
            <a href={`/kollektion/${view.collection.id}`}>{view.collection.name}</a>
          {:else}
            <span class="muted">Keine</span>
          {/if}
          <button type="button" class="sm" onclick={openCollectionEditor}>ändern</button>
        {:else}
          <form class="inline-form" onsubmit={onSaveCollection}>
            {#if loadingCollections}
              <span class="muted">Lade Kollektionen …</span>
            {:else}
              <select
                aria-label="Kollektion wählen"
                bind:value={collectionSelect}
                disabled={savingCollection}
              >
                <option value="">Keine Kollektion</option>
                {#each availableCollections as col (col.id)}
                  <option value={String(col.id)}>{col.name}</option>
                {/each}
                <option value="__new__">+ Neue Kollektion anlegen …</option>
              </select>

              {#if collectionSelect === '__new__'}
                <input
                  type="text"
                  bind:value={newCollectionName}
                  placeholder="Name der neuen Kollektion"
                  aria-label="Name der neuen Kollektion"
                  disabled={savingCollection}
                />
              {/if}

              <button type="submit" class="sm primary" disabled={savingCollection}>
                {savingCollection ? 'Speichere …' : 'Speichern'}
              </button>
              <button
                type="button"
                class="sm"
                onclick={() => {
                  editingCollection = false;
                  collectionError = null;
                }}
                disabled={savingCollection}
              >
                Abbrechen
              </button>
            {/if}
          </form>
        {/if}
      </div>

      {#if collectionError}
        <div class="error-box" role="alert">{collectionError}</div>
      {/if}

      <div class="header-controls">
        <label class="seen-toggle">
          <input
            type="checkbox"
            checked={isSeen}
            onchange={onToggleSeen}
            disabled={busySeen}
          />
          <span>{view.work.type === 'spiel' ? 'Gespielt' : 'Gesehen'}</span>
        </label>

        <button
          type="button"
          class="primary sm"
          onclick={onRefresh}
          disabled={refreshing ||
            anisearchImporting ||
            anisearchUrlAdding ||
            (view.mappings.length === 0 && !canBackfillReleaseDate)}
        >
          {refreshing ? 'Aktualisiere …' : 'Aktualisieren'}
        </button>
      </div>
    </div>
  </section>

  {#if actionError}
    <div class="error-box" role="alert">
      <strong>Fehler:</strong> {actionError}
    </div>
  {/if}

  {#if statusMessage}
    <div
      class={statusKind === 'error'
        ? 'error-box'
        : statusKind === 'notice'
          ? 'notice-box'
          : 'success-box'}
      role={statusKind === 'error' ? 'alert' : 'status'}
    >
      {statusMessage}
    </div>
  {/if}

  <!-- Quellen -->
  <section class="section">
    <div class="section-heading">
      <button type="button" class="collapse-toggle" aria-expanded={!sourcesCollapsed} onclick={toggleSources}>
        <span class="chevron" class:is-collapsed={sourcesCollapsed} aria-hidden="true">▾</span>
        {view.mappings.length === 1 ? 'Quelle' : 'Quellen'}
        {#if view.mappings.length !== 1}
          <span class="badge num">{view.mappings.length}</span>
        {/if}
      </button>
      <div class="row section-heading-actions">
        {#if canFindAnisearch}
          <button
            type="button"
            class="sm"
            onclick={onFindAnisearch}
            disabled={anisearchSearching || anisearchImporting || anisearchUrlAdding}
          >
            {anisearchSearching ? 'Suche auf aniSearch …' : 'Auf aniSearch finden'}
          </button>
        {/if}
        {#if hasMultipleVersions && view.work.my_version_mapping_id != null}
          <button
            type="button"
            class="sm"
            onclick={() => onSetMyVersion(null)}
            disabled={busyMyVersion}
          >
            „Meine Fassung“ zurücksetzen
          </button>
        {/if}
      </div>
    </div>

    {#if !sourcesCollapsed}

    {#if view.mappings.length === 0}
      <p class="muted">
        {#if view.work.type === 'spiel'}
          Noch keine Quellen verknüpft. Unten kannst du eine Spielestimmen-URL hinzufügen.
        {:else}
          Noch keine Quellen verknüpft. Unten kannst du eine Synchronkartei- oder aniSearch-URL hinzufügen.
        {/if}
      </p>
    {:else if view.mappings.length === 1}
      {@const m = view.mappings[0]}
      {@const displayTitle = m.title?.trim() || null}
      <div class="compact-source panel">
        <div class="compact-source-main">
          <strong>{sourceLabel(m.source)}</strong>
          <a
            href={m.url}
            target="_blank"
            rel="noopener noreferrer"
            class={displayTitle ? 'source-title-link' : 'mono small url-cell'}
            title={m.url}
          >
            {displayTitle ?? m.url}
          </a>
          <span class="muted small num">· {formatDateTime(m.lastFetchedAt)}</span>
        </div>
        <div class="compact-source-actions">
          {#if confirmRemoveMappingId === m.id}
            <button
              type="button"
              class="sm danger"
              onclick={() => onRemoveMapping(m.id)}
              disabled={busyMappingId === m.id || anisearchImporting || anisearchUrlAdding}
            >
              {busyMappingId === m.id ? 'Entferne …' : 'Wirklich entfernen'}
            </button>
            <button
              type="button"
              class="sm"
              onclick={() => (confirmRemoveMappingId = null)}
              disabled={busyMappingId === m.id}
            >
              Abbrechen
            </button>
          {:else}
            <button
              type="button"
              class="sm danger"
              onclick={() => (confirmRemoveMappingId = m.id)}
              disabled={busyMappingId != null || anisearchImporting || anisearchUrlAdding}
            >
              Entfernen
            </button>
          {/if}
        </div>
        {#if m.lastError}
          <div class="inline-error small compact-source-error" role="alert">
            Fehler: {m.lastError}
          </div>
        {/if}
        {#if noAnisearchDub(m)}
          <div class="muted small">keine deutsche Synchro auf aniSearch</div>
        {/if}
      </div>
    {:else}
      <table class="sources-table">
        <thead>
          <tr>
            <th>Quelle</th>
            {#if hasMultipleVersions}
              <th>Fassung</th>
            {/if}
            <th>Letzter Abruf</th>
            {#if hasMultipleVersions}
              <th class="col-my-version">Meine Fassung</th>
            {/if}
            <th class="col-actions">Aktionen</th>
          </tr>
        </thead>
        <tbody>
          {#each view.mappings as m (m.id)}
            {@const isMyVersion = view.work.my_version_mapping_id === m.id}
            {@const displayTitle = m.title?.trim() || null}
            <tr>
              <td>
                <div><strong>{sourceLabel(m.source)}</strong></div>
                <div>
                  <a
                    href={m.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    class={displayTitle ? 'source-title-link' : 'mono small url-cell'}
                    title={m.url}
                  >
                    {displayTitle ?? m.url}
                  </a>
                </div>
                {#if displayTitle}
                  <div class="muted mono small url-cell">{m.url}</div>
                {/if}
                {#if m.lastError}
                  <div class="inline-error small" role="alert">Fehler: {m.lastError}</div>
                {/if}
                {#if noAnisearchDub(m)}
                  <div class="muted small">keine deutsche Synchro auf aniSearch</div>
                {/if}
              </td>
              {#if hasMultipleVersions}
                <td>{m.source === 'synchronkartei' ? (m.versionLabel ?? '–') : '–'}</td>
              {/if}
              <td class="muted small num">{formatDateTime(m.lastFetchedAt)}</td>
              {#if hasMultipleVersions}
                <td class="col-my-version">
                  {#if m.source === 'synchronkartei'}
                    <label class="version-radio">
                      {#key myVersionRev}
                        <input
                          type="radio"
                          name="my-version"
                          checked={isMyVersion}
                          onchange={() => onSetMyVersion(m.id)}
                          disabled={busyMyVersion}
                        />
                      {/key}
                      <span>{isMyVersion ? 'Gewählt' : 'Wählen'}</span>
                    </label>
                  {:else}
                    <span class="muted">–</span>
                  {/if}
                </td>
              {/if}
              <td class="col-actions">
                {#if confirmRemoveMappingId === m.id}
                  <div class="row action-row">
                    <button
                      type="button"
                      class="sm danger"
                      onclick={() => onRemoveMapping(m.id)}
                      disabled={busyMappingId === m.id || anisearchImporting || anisearchUrlAdding}
                    >
                      {busyMappingId === m.id ? 'Entferne …' : 'Wirklich entfernen'}
                    </button>
                    <button
                      type="button"
                      class="sm"
                      onclick={() => (confirmRemoveMappingId = null)}
                      disabled={busyMappingId === m.id}
                    >
                      Abbrechen
                    </button>
                  </div>
                {:else}
                  <button
                    type="button"
                    class="sm danger"
                    onclick={() => (confirmRemoveMappingId = m.id)}
                    disabled={busyMappingId != null || anisearchImporting || anisearchUrlAdding}
                  >
                    Entfernen
                  </button>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}

    {#if canFindAnisearch && anisearchFinderOpen}
      {@const workTitle = view.work.title}
      <div class="panel anisearch-finder stack">
        <div class="anisearch-finder-header">
          <strong>Auf aniSearch finden</strong>
          <button
            type="button"
            class="sm"
            onclick={closeAnisearchFinder}
            disabled={anisearchImporting || anisearchUrlAdding}
          >
            Schließen
          </button>
        </div>

        {#if anisearchSearching}
          <p class="muted small">Suche aniSearch-Einträge über Wikidata …</p>
        {:else if anisearchResult}
          {#if anisearchResult.error}
            <div class="error-box" role="alert">
              Suche bei aniSearch fehlgeschlagen: {anisearchResult.error}
            </div>
          {/if}

          {#if anisearchResult.candidates.length > 0}
            <form class="stack" onsubmit={onImportAnisearchCandidates}>
              <ul class="candidate-list">
                {#each anisearchResult.candidates as cand (cand.url)}
                  {@const kindMismatch = cand.kind !== view.work.type}
                  {@const isAutoPicked = anisearchResult.autoPicked.some((a) => a.url === cand.url)}
                  <li>
                    <label class="candidate-row" class:candidate-disabled={kindMismatch}>
                      <input
                        type="checkbox"
                        checked={anisearchSelectedUrls.includes(cand.url)}
                        onchange={() => toggleAnisearchCandidate(cand.url)}
                        disabled={anisearchImporting || kindMismatch}
                      />
                      <div class="candidate-info">
                        <div class="candidate-title">
                          <strong>{cand.title}</strong>
                          {#if cand.year != null}
                            <span class="muted num">({cand.year})</span>
                          {/if}
                          {#if isAutoPicked}
                            <span class="badge badge-accent">automatisch gewählt</span>
                          {/if}
                          {#if kindMismatch}
                            <span class="badge">{workKindLabel(cand.kind)} – passt nicht</span>
                          {/if}
                        </div>
                        <div class="muted mono small url-cell">{cand.url}</div>
                      </div>
                    </label>
                  </li>
                {/each}
              </ul>

              {#if anisearchImportError}
                <div class="error-box" role="alert">{anisearchImportError}</div>
              {/if}

              <div class="row">
                <button
                  type="submit"
                  class="sm primary"
                  disabled={anisearchImporting || anisearchSelectedUrls.length === 0}
                >
                  {anisearchImporting ? 'Importiere …' : 'Ausgewählte hinzufügen & laden'}
                </button>
                <button
                  type="button"
                  class="sm"
                  onclick={() => openAnisearchSearch(workTitle)}
                  disabled={anisearchImporting}
                >
                  Bei aniSearch suchen
                </button>
              </div>
            </form>
          {:else}
            {#if !anisearchResult.error}
              <p class="muted small">Kein aniSearch-Eintrag über Wikidata gefunden.</p>
            {/if}
            <div class="row">
              <button
                type="button"
                class="sm"
                onclick={() => openAnisearchSearch(workTitle)}
                disabled={anisearchUrlAdding}
              >
                Bei aniSearch suchen
              </button>
            </div>
            <form class="add-url-form anisearch-url-form" novalidate onsubmit={onAddAnisearchUrl}>
              <label class="sr-only" for="anisearch-fallback-url">aniSearch-URL hinzufügen</label>
              <input
                id="anisearch-fallback-url"
                type="url"
                bind:value={anisearchUrlInput}
                oninput={() => (anisearchUrlError = null)}
                placeholder="https://www.anisearch.de/anime/..."
                disabled={anisearchUrlAdding || addingUrl}
              />
              <button
                type="submit"
                class="sm primary"
                disabled={anisearchUrlAdding || addingUrl || anisearchUrlInput.trim() === ''}
              >
                {anisearchUrlAdding ? 'Lade …' : 'URL hinzufügen'}
              </button>
            </form>
            {#if anisearchUrlError}
              <div class="error-box" role="alert">{anisearchUrlError}</div>
            {/if}
          {/if}

          {#if anisearchOpenError}
            <div class="error-box" role="alert">
              Browser konnte nicht geöffnet werden: {anisearchOpenError}
            </div>
          {/if}
        {/if}
      </div>
    {/if}

    <form class="add-url-form" novalidate onsubmit={onAddUrl}>
      <label class="sr-only" for="add-source-url">
        {view.work.type === 'spiel'
          ? 'Spielestimmen-URL hinzufügen'
          : 'Quell-URL hinzufügen (Synchronkartei oder aniSearch)'}
      </label>
      <input
        id="add-source-url"
        type="url"
        bind:value={newUrl}
        oninput={() => (newUrlError = null)}
        placeholder={view.work.type === 'spiel'
          ? 'https://spielestimmen.de/spiele/...'
          : 'https://www.synchronkartei.de/... oder https://www.anisearch.de/anime/...'}
        disabled={addingUrl || anisearchUrlAdding || anisearchImporting}
      />
      <button
        type="submit"
        class="sm"
        disabled={addingUrl || anisearchUrlAdding || anisearchImporting || newUrl.trim() === ''}
      >
        {addingUrl ? 'Lade …' : 'URL hinzufügen'}
      </button>
    </form>
    {#if newUrlError}
      <div class="error-box" role="alert">{newUrlError}</div>
    {/if}
    {/if}
  </section>

  <!-- Besetzung -->
  <section class="section">
    <div class="section-heading">
      <span>Besetzung <span class="badge num">{visibleRows.length}</span></span>
      {#if visibleRows.length > 1}
        <div class="row cast-sort" role="group" aria-label="Besetzung sortieren">
          <span class="muted small">Sortierung:</span>
          {#each [['standard', 'Standard'], ['role', 'Rolle'], ['speaker', 'Sprecher']] as [mode, label] (mode)}
            <button
              type="button"
              class="sm"
              class:primary={castSort === mode}
              aria-pressed={castSort === mode}
              onclick={() => setCastSort(mode as CastSort)}
            >
              {label}
            </button>
          {/each}
        </div>
      {/if}
    </div>
    <datalist id="role-names">
      {#each roleNames as name (name)}
        <option value={name}></option>
      {/each}
    </datalist>

    {#if visibleRows.length === 0}
      <p class="muted">Keine sichtbaren Besetzungseinträge vorhanden.</p>
    {:else}
      <table class="cast-table">
        <thead>
          <tr>
            <th>Rolle</th>
            <th>Sprecher</th>
            {#if hasMultipleVersions}
              <th>Fassung</th>
            {/if}
            <th class="col-sources">Quelle</th>
            <th class="col-credit-actions"><span class="sr-only">Aktionen</span></th>
          </tr>
        </thead>
        <tbody>
          {#each visibleRows as row (row.key)}
            {@const rowBusy =
              busyRowKey === row.key ||
              refreshing ||
              addingUrl ||
              busyMappingId != null ||
              anisearchImporting ||
              anisearchUrlAdding}
            {@const details = rowDetails(row)}
            <tr class:main-role={row.isMain}>
              <td class="col-role">
                {#if renamingRowKey === row.key}
                  <form class="rename-form" onsubmit={(e) => onSaveRename(e, row)}>
                    <input
                      type="text"
                      bind:value={renameValue}
                      aria-label="Neuer Rollenname"
                      list="role-names"
                      oninput={() => (renameMergeTarget = null)}
                      onkeydown={(e) => {
                        if (e.key === 'Escape') cancelRename();
                      }}
                      disabled={renameSaving || unmergingRuleId != null}
                    />
                    <button
                      type="submit"
                      class="sm primary"
                      disabled={renameSaving || unmergingRuleId != null || rowBusy}
                    >
                      {renameSaving ? '…' : renameMergeTarget ? 'Zusammenführen' : 'Speichern'}
                    </button>
                    <button
                      type="button"
                      class="sm"
                      onclick={cancelRename}
                      disabled={renameSaving || unmergingRuleId != null}
                    >
                      Abbrechen
                    </button>
                  </form>
                  {#if renameMergeTarget}
                    <div class="notice-box small merge-hint" role="status">
                      Die Rolle „{renameMergeTarget.name}“ gibt es schon{view.collection
                        ? ' in dieser Kollektion'
                        : ''}. Mit „Zusammenführen“ werden beide zu einer Rolle.
                    </div>
                  {/if}
                  {#if renameError}
                    <div class="inline-error small" role="alert">{renameError}</div>
                  {/if}
                  {#if mergedNamesError}
                    <div class="inline-error small" role="alert">
                      Zusammenführungen konnten nicht geladen werden: {mergedNamesError}
                    </div>
                  {:else if mergedNames.length > 0}
                    <div class="merged-section small">
                      <div class="merged-heading muted">Zusammenführung aufheben:</div>
                      <ul class="merged-list">
                        {#each mergedNames as item (item.ruleId)}
                          <li class="merged-item">
                            <div class="merged-item-row">
                              <span class="merged-name">„{item.fromName}“</span>
                              {#if confirmUnmergeRule?.ruleId !== item.ruleId}
                                <button
                                  type="button"
                                  class="sm"
                                  onclick={() => {
                                    confirmUnmergeRule = item;
                                    renameError = null;
                                  }}
                                  disabled={unmergingRuleId != null || renameSaving || rowBusy}
                                >
                                  trennen
                                </button>
                              {/if}
                            </div>
                            {#if confirmUnmergeRule?.ruleId === item.ruleId}
                              <div class="notice-box merged-confirm" role="alert">
                                <p>
                                  „{item.fromName}“ wieder als eigene Rolle trennen? „Kenne ich“ bleibt bei der Rolle
                                  „{row.characterName}“, die ihren Namen behält. Getrennt werden nur Einträge, die in der Quelle genau „{item.fromName}“ heißen.
                                </p>
                                <div class="row">
                                  <button
                                    type="button"
                                    class="sm danger"
                                    onclick={() => onRemoveRenameRule(row, item)}
                                    disabled={unmergingRuleId != null || renameSaving || rowBusy}
                                  >
                                    {unmergingRuleId === item.ruleId ? 'Trenne …' : 'Wirklich trennen'}
                                  </button>
                                  <button
                                    type="button"
                                    class="sm"
                                    onclick={() => (confirmUnmergeRule = null)}
                                    disabled={unmergingRuleId != null}
                                  >
                                    Abbrechen
                                  </button>
                                </div>
                              </div>
                            {/if}
                          </li>
                        {/each}
                      </ul>
                    </div>
                  {/if}
                {:else}
                  <div class="role-cell">
                    <button
                      type="button"
                      class="icon-btn icon-main"
                      class:is-active={row.isMain}
                      aria-pressed={row.isMain}
                      title={row.isMain ? 'Hauptrolle – als Nebenrolle markieren' : 'Als Hauptrolle markieren'}
                      aria-label={row.isMain
                        ? `${row.characterName}: Hauptrolle – als Nebenrolle markieren`
                        : `${row.characterName}: Als Hauptrolle markieren`}
                      onclick={() => onToggleMain(row)}
                      disabled={rowBusy}
                    >
                      <Icon name={row.isMain ? 'star-filled' : 'star'} size={14} />
                    </button>
                    <span class="role-name">{row.characterName}</span>
                    <button
                      type="button"
                      class="icon-btn icon-rename"
                      title="Rolle umbenennen"
                      aria-label={`Rolle „${row.characterName}“ umbenennen`}
                      onclick={() => startRename(row)}
                      disabled={rowBusy || renameSaving || unmergingRuleId != null}
                    >
                      <Icon name="pencil" size={13} />
                    </button>
                  </div>
                {/if}
              </td>
              <td class="col-speaker">
                {#if correctingRowKey === row.key}
                  <div class="speaker-edit">
                    <form class="speaker-edit-form" onsubmit={(e) => onSubmitSpeakerEdit(e, row)}>
                      <input
                        type="text"
                        use:focusOnMount
                        bind:value={speakerQuery}
                        aria-label={`Neuer Sprecher für „${row.characterName}“`}
                        placeholder="Sprecher suchen oder neu …"
                        autocomplete="off"
                        oninput={() => {
                          speakerEditError = null;
                          speakerHighlightIndex = -1;
                        }}
                        onkeydown={onSpeakerKeydown}
                        disabled={speakerSaving || rowBusy}
                      />
                      <button
                        type="submit"
                        class="sm primary"
                        disabled={speakerSaving || rowBusy}
                      >
                        {speakerSaving ? '…' : 'Speichern'}
                      </button>
                      <button
                        type="button"
                        class="sm"
                        onclick={cancelSpeakerEdit}
                        disabled={speakerSaving}
                      >
                        Abbrechen
                      </button>
                    </form>
                    {#if speakerEditError}
                      <div class="inline-error small" role="alert">{speakerEditError}</div>
                    {/if}
                    {#if speakerSearchError}
                      <div class="inline-error small" role="alert">{speakerSearchError}</div>
                    {:else if speakerQuery.trim() !== ''}
                      {#if speakerSearching && speakerHits.length === 0}
                        <div class="muted small speaker-hint">Suche Sprecher …</div>
                      {:else if speakerHits.length > 0}
                        <ul class="speaker-suggestions" aria-label="Vorhandene Sprecher">
                          {#each speakerHits as hit, i (hit.id)}
                            <li>
                              <button
                                type="button"
                                class="speaker-suggestion-btn"
                                class:is-highlighted={i === speakerHighlightIndex}
                                onclick={() => applySpeakerCorrection(row, { id: hit.id })}
                                disabled={speakerSaving || rowBusy}
                              >
                                <span class="speaker-suggestion-name">{hit.label}</span>
                                <span class="muted small">Wählen</span>
                              </button>
                            </li>
                          {/each}
                        </ul>
                      {:else if normName(speakerQuery) === normName(row.speakerName)}
                        <div class="muted small speaker-hint">
                          Das ist bereits der aktuelle Sprecher.
                        </div>
                      {:else}
                        <div class="muted small speaker-hint">
                          Kein vorhandener Sprecher – „Speichern“ legt „{speakerQuery.trim()}“ neu an.
                        </div>
                      {/if}
                    {/if}
                    {#if row.correctedFrom != null}
                      <div class="corrected-note muted">
                        <span>korrigiert (Quelle: {row.correctedFrom})</span>
                        <button
                          type="button"
                          class="link-btn"
                          onclick={() => onResetSpeaker(row)}
                          disabled={rowBusy || speakerSaving}
                        >
                          Zurücksetzen
                        </button>
                      </div>
                    {/if}
                  </div>
                {:else}
                  <div class="speaker-cell">
                    <a href={`/sprecher/${row.speakerId}`}>{row.speakerName}</a>
                    <button
                      type="button"
                      class="icon-btn icon-known"
                      class:is-active={row.known}
                      aria-pressed={row.known}
                      title={row.known ? 'Kenne ich – Markierung entfernen' : 'Als „Kenne ich“ markieren'}
                      aria-label={row.known
                        ? `${row.speakerName} als ${row.characterName}: Kenne ich – Markierung entfernen`
                        : `${row.speakerName} als ${row.characterName} als „Kenne ich“ markieren`}
                      onclick={() => onToggleKnown(row)}
                      disabled={rowBusy}
                    >
                      <Icon name={row.known ? 'star-filled' : 'star'} size={14} />
                    </button>
                    <button
                      type="button"
                      class="icon-btn icon-edit-speaker"
                      title="Sprecher korrigieren"
                      aria-label={`Sprecher von „${row.characterName}“ korrigieren`}
                      onclick={() => startCorrectSpeaker(row)}
                      disabled={rowBusy || speakerSaving}
                    >
                      <Icon name="pencil" size={13} />
                    </button>
                    <button
                      type="button"
                      class="icon-btn icon-note"
                      class:is-active={row.note != null}
                      aria-expanded={editingNoteRowKey === row.key}
                      title={row.note != null ? 'Zeitraum-Notiz bearbeiten' : 'Zeitraum notieren'}
                      aria-label={row.note != null
                        ? `Zeitraum-Notiz für ${row.speakerName} als ${row.characterName} bearbeiten`
                        : `Zeitraum für ${row.speakerName} als ${row.characterName} notieren`}
                      onclick={() => startEditNote(row)}
                      disabled={rowBusy || noteSaving}
                    >
                      <Icon name="note" size={13} />
                    </button>
                  </div>
                  {#if editingNoteRowKey === row.key}
                    {#if details.length > 0}
                      <div class="role-details muted">{details.join(' · ')}</div>
                    {/if}
                    <form class="note-form" onsubmit={(e) => onSaveNote(e, row)}>
                      <input
                        type="text"
                        use:focusOnMount
                        bind:value={noteInput}
                        aria-label={`Zeitraum-Notiz für ${row.speakerName} als ${row.characterName}`}
                        placeholder="z. B. Staffel 1–4, ab Folge 20"
                        oninput={() => (noteError = null)}
                        onkeydown={(e) => {
                          if (e.key === 'Escape') cancelNoteEdit();
                        }}
                        disabled={noteSaving || rowBusy}
                      />
                      <button type="submit" class="sm primary" disabled={noteSaving || rowBusy}>
                        {noteSaving ? '…' : 'Speichern'}
                      </button>
                      {#if row.note != null}
                        <button
                          type="button"
                          class="sm"
                          onclick={() => onClearNote(row)}
                          disabled={noteSaving || rowBusy}
                        >
                          Leeren
                        </button>
                      {/if}
                      <button
                        type="button"
                        class="sm"
                        onclick={cancelNoteEdit}
                        disabled={noteSaving}
                      >
                        Abbrechen
                      </button>
                    </form>
                    {#if noteError}
                      <div class="inline-error small" role="alert">{noteError}</div>
                    {/if}
                  {:else if details.length > 0 || row.note != null}
                    <div class="role-details muted">
                      {#if details.length > 0}<span>{details.join(' · ')}</span>{/if}{#if details.length > 0 && row.note != null}<span>{' — '}</span>{/if}{#if row.note != null}<span>Notiz: {row.note}</span>{/if}
                    </div>
                  {/if}
                  {#if row.correctedFrom != null}
                    <div class="corrected-note muted">
                      <span>korrigiert (Quelle: {row.correctedFrom})</span>
                      <button
                        type="button"
                        class="link-btn"
                        onclick={() => onResetSpeaker(row)}
                        disabled={rowBusy || speakerSaving}
                      >
                        Zurücksetzen
                      </button>
                    </div>
                  {/if}
                {/if}
              </td>
              {#if hasMultipleVersions}
                <td>
                  {#if row.versionLabels.length > 0}
                    {row.versionLabels.join(', ')}
                  {:else}
                    <span class="muted">–</span>
                  {/if}
                </td>
              {/if}
              <td class="col-sources">
                <div class="source-badges">
                  {#each row.sources as src (src)}
                    {@const badge = rowSourceBadge(src)}
                    <span class="badge source-badge" title={badge.full}>{badge.short}</span>
                  {/each}
                </div>
              </td>
              <td class="col-credit-actions">
                <div class="row action-row">
                  <button
                    type="button"
                    class="icon-btn icon-hide"
                    title="Eintrag ausblenden"
                    aria-label={`${row.characterName} (${row.speakerName}) ausblenden`}
                    onclick={() => onHideRow(row)}
                    disabled={rowBusy}
                  >
                    <Icon name="eye" size={14} />
                  </button>
                  {#if row.manualCreditId != null}
                    <button
                      type="button"
                      class="sm danger"
                      title={row.sources.length > 1 ? 'Manuellen Eintrag entfernen' : 'Manuellen Eintrag löschen'}
                      onclick={() => onDeleteManualCredit(row)}
                      disabled={rowBusy}
                    >
                      Löschen
                    </button>
                  {/if}
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}

    {#if hiddenRows.length > 0}
      <details class="hidden-credits">
        <summary>Ausgeblendet ({hiddenRows.length})</summary>
        <table class="cast-table hidden-table">
          <thead>
            <tr>
              <th>Rolle</th>
              <th>Sprecher</th>
              {#if hasMultipleVersions}
                <th>Fassung</th>
              {/if}
              <th class="col-sources">Quelle</th>
              <th class="col-credit-actions"><span class="sr-only">Aktionen</span></th>
            </tr>
          </thead>
          <tbody>
            {#each hiddenRows as row (row.key)}
              {@const rowBusy =
                busyRowKey === row.key ||
                refreshing ||
                addingUrl ||
                busyMappingId != null ||
                anisearchImporting ||
                anisearchUrlAdding}
              {@const details = rowDetails(row)}
              <tr class="hidden-row">
                <td>{row.characterName}</td>
                <td>
                  <a href={`/sprecher/${row.speakerId}`}>{row.speakerName}</a>
                  {#if details.length > 0 || row.note != null}
                    <div class="role-details muted">
                      {#if details.length > 0}<span>{details.join(' · ')}</span>{/if}{#if details.length > 0 && row.note != null}<span>{' — '}</span>{/if}{#if row.note != null}<span>Notiz: {row.note}</span>{/if}
                    </div>
                  {/if}
                  {#if row.correctedFrom != null}
                    <div class="corrected-note muted">
                      <span>korrigiert (Quelle: {row.correctedFrom})</span>
                      <button
                        type="button"
                        class="link-btn"
                        onclick={() => onResetSpeaker(row)}
                        disabled={rowBusy || speakerSaving}
                      >
                        Zurücksetzen
                      </button>
                    </div>
                  {/if}
                </td>
                {#if hasMultipleVersions}
                  <td>
                    {#if row.versionLabels.length > 0}
                      {row.versionLabels.join(', ')}
                    {:else}
                      –
                    {/if}
                  </td>
                {/if}
                <td class="col-sources">
                  <div class="source-badges">
                    {#each row.sources as src (src)}
                      {@const badge = rowSourceBadge(src)}
                      <span class="badge source-badge" title={badge.full}>{badge.short}</span>
                    {/each}
                  </div>
                </td>
                <td class="col-credit-actions">
                  <div class="row action-row">
                    <button
                      type="button"
                      class="icon-btn icon-restore"
                      title="Eintrag wieder einblenden"
                      aria-label={`${row.characterName} (${row.speakerName}) wieder einblenden`}
                      onclick={() => onRestoreRow(row)}
                      disabled={rowBusy}
                    >
                      <Icon name="eye-off" size={14} />
                    </button>
                    {#if row.manualCreditId != null}
                      <button
                        type="button"
                        class="sm danger"
                        title={row.sources.length > 1 ? 'Manuellen Eintrag entfernen' : 'Manuellen Eintrag löschen'}
                        onclick={() => onDeleteManualCredit(row)}
                        disabled={rowBusy}
                      >
                        Löschen
                      </button>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </details>
    {/if}
  </section>

  <!-- Besetzung hinzufügen -->
  <section class="section">
    <h2 class="section-heading">Besetzung hinzufügen</h2>
    <div class="panel">
      {#if manualCreditError}
        <div class="error-box" role="alert">{manualCreditError}</div>
      {/if}
      <form class="manual-credit-form" onsubmit={onAddManualCredit}>
        <div class="field field-grow">
          <label for="manual-role">Rolle</label>
          <input
            id="manual-role"
            type="text"
            bind:value={manualRole}
            placeholder="z. B. Tony Stark"
            required
            disabled={addingManualCredit}
          />
        </div>

        <div class="field field-grow">
          <label for="manual-speaker">Sprecher</label>
          <input
            id="manual-speaker"
            type="text"
            bind:value={manualSpeaker}
            placeholder="z. B. Tobias Meister"
            required
            disabled={addingManualCredit}
          />
        </div>

        <label class="checkbox-field">
          <input type="checkbox" bind:checked={manualIsMain} disabled={addingManualCredit} />
          <span>Hauptrolle</span>
        </label>

        <button type="submit" class="primary" disabled={addingManualCredit}>
          {addingManualCredit ? 'Füge hinzu …' : 'Hinzufügen'}
        </button>
      </form>
    </div>
  </section>

  <!-- Werk löschen -->
  <section class="section danger-zone">
    {#if !confirmDeleteWork}
      <button
        type="button"
        class="danger"
        onclick={() => (confirmDeleteWork = true)}
        disabled={deletingWork}
      >
        Werk löschen
      </button>
    {:else}
      <div class="error-box delete-confirm" role="alert">
        <p>
          <strong>Werk „{view.work.title}“ wirklich löschen?</strong>
          Alle Quell-Zuordnungen, Besetzungseinträge und werkbezogenen Einstellungen werden entfernt.
        </p>
        <div class="row">
          <button
            type="button"
            class="danger"
            onclick={onDeleteWork}
            disabled={deletingWork}
          >
            {deletingWork ? 'Lösche …' : 'Endgültig löschen'}
          </button>
          <button
            type="button"
            onclick={() => (confirmDeleteWork = false)}
            disabled={deletingWork}
          >
            Abbrechen
          </button>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .work-header {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
  }

  .work-poster {
    width: 92px;
    height: 132px;
    object-fit: cover;
    border-radius: 2px;
    border: 1px solid var(--border-subtle);
    flex-shrink: 0;
    background: var(--surface-subtle);
  }

  .work-meta {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .title-row {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .title-row h1 {
    margin: 0;
  }

  .release-date {
    white-space: nowrap;
  }

  .orig-title {
    margin: 0;
    font-size: 0.92rem;
  }

  .meta-line {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
  }

  .inline-form {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .inline-form input[type='date'] {
    font: inherit;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0.2rem 0.45rem;
    line-height: 1.35;
  }

  .header-controls {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    flex-wrap: wrap;
    margin-top: 0.2rem;
  }

  .seen-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    cursor: pointer;
    user-select: none;
  }

  .small {
    font-size: 0.85rem;
  }

  .url-cell {
    word-break: break-all;
  }

  .inline-error {
    color: var(--danger);
    margin-top: 0.2rem;
  }

  .compact-source {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.45rem 0.75rem;
    flex-wrap: wrap;
    padding: 0.45rem 0.7rem;
  }

  .compact-source-main {
    display: flex;
    align-items: baseline;
    gap: 0.45rem;
    flex-wrap: wrap;
    min-width: 0;
    flex: 1 1 auto;
  }

  .compact-source-actions {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
  }

  .compact-source-error {
    flex: 1 0 100%;
    margin-top: 0.1rem;
  }

  .sources-table .col-my-version {
    width: 8rem;
    white-space: nowrap;
  }

  .sources-table .col-actions {
    width: 1%;
    white-space: nowrap;
  }

  .version-radio {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-weight: 400;
    cursor: pointer;
  }

  .add-url-form {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin-top: 0.6rem;
    flex-wrap: wrap;
  }

  .add-url-form input[type='url'] {
    flex: 1 1 320px;
    min-width: 0;
  }

  .cast-table .col-credit-actions {
    width: 1%;
    white-space: nowrap;
  }

  .action-row {
    flex-wrap: nowrap;
    gap: 0.3rem;
  }

  .col-credit-actions .action-row {
    justify-content: flex-end;
  }

  .main-role .role-name {
    font-weight: 700;
  }

  .main-role td:nth-child(2) {
    font-weight: 600;
  }

  .col-role,
  .col-speaker {
    min-width: 180px;
  }

  .role-cell,
  .speaker-cell {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .rename-form,
  .speaker-edit-form,
  .note-form {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-wrap: wrap;
    font-weight: 400;
  }

  .note-form {
    margin-top: 0.25rem;
  }

  .rename-form input[type='text'],
  .speaker-edit-form input[type='text'],
  .note-form input[type='text'] {
    flex: 1 1 160px;
    min-width: 120px;
    padding: 0.2rem 0.45rem;
  }

  .merged-section {
    margin-top: 0.4rem;
    padding-top: 0.35rem;
    border-top: 1px solid var(--border-subtle);
    font-weight: 400;
  }

  .merged-heading {
    margin-bottom: 0.25rem;
  }

  .merged-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .merged-item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .merged-name {
    min-width: 0;
    word-break: break-word;
  }

  .merged-confirm {
    margin-top: 0.25rem;
    padding: 0.4rem 0.55rem;
  }

  .merged-confirm p {
    margin: 0 0 0.35rem;
  }

  .speaker-edit {
    font-weight: 400;
    min-width: 220px;
  }

  .speaker-suggestions {
    list-style: none;
    margin: 0.3rem 0 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--surface);
    max-height: 12rem;
    overflow-y: auto;
  }

  .speaker-suggestions li + li {
    border-top: 1px solid var(--border-subtle);
  }

  button.speaker-suggestion-btn {
    width: 100%;
    justify-content: space-between;
    padding: 0.25rem 0.5rem;
    border: none;
    border-radius: 0;
    background: var(--surface);
    font-weight: 400;
    text-align: left;
    white-space: normal;
  }

  button.speaker-suggestion-btn:hover:not(:disabled),
  button.speaker-suggestion-btn.is-highlighted:not(:disabled) {
    background: var(--accent-soft);
    color: var(--text);
  }

  .speaker-suggestion-name {
    min-width: 0;
    word-break: break-word;
  }

  .speaker-hint {
    margin-top: 0.25rem;
  }

  .role-details {
    margin-top: 0.15rem;
    font-size: 0.78rem;
    font-weight: 400;
    line-height: 1.3;
  }

  .corrected-note {
    display: flex;
    align-items: baseline;
    gap: 0.4rem;
    flex-wrap: wrap;
    margin-top: 0.15rem;
    font-size: 0.78rem;
    font-weight: 400;
    line-height: 1.3;
  }

  button.link-btn {
    background: transparent;
    border: none;
    padding: 0;
    color: var(--accent);
    font-weight: 400;
    font-size: inherit;
    line-height: inherit;
  }

  button.link-btn:hover:not(:disabled) {
    background: transparent;
    color: var(--accent-hover);
    text-decoration: underline;
  }

  button.icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 3px;
    background: transparent;
    color: var(--text-muted);
    line-height: 1;
    flex-shrink: 0;
  }

  button.icon-btn:hover:not(:disabled) {
    background: var(--surface-subtle);
    border-color: var(--border-subtle);
  }

  button.icon-btn:disabled {
    opacity: 0.35;
  }

  button.icon-inline {
    align-self: center;
    opacity: 0.7;
  }

  button.icon-inline:hover:not(:disabled) {
    color: var(--text);
    opacity: 1;
  }

  button.icon-main {
    opacity: 0.55;
  }

  button.icon-main.is-active {
    color: var(--accent);
    opacity: 1;
  }

  button.icon-main:hover:not(:disabled) {
    color: var(--accent);
    opacity: 1;
  }

  button.icon-known {
    opacity: 0.55;
  }

  button.icon-known.is-active {
    color: var(--star-known);
    opacity: 1;
  }

  button.icon-btn.is-active:disabled {
    opacity: 0.6;
  }

  button.icon-known:hover:not(:disabled) {
    color: var(--star-known);
    opacity: 1;
  }

  button.icon-rename,
  button.icon-edit-speaker,
  button.icon-note {
    opacity: 0.6;
  }

  button.icon-note.is-active {
    color: var(--accent);
    opacity: 1;
  }

  button.icon-rename:hover:not(:disabled),
  button.icon-edit-speaker:hover:not(:disabled),
  button.icon-note:hover:not(:disabled) {
    color: var(--text);
    opacity: 1;
  }

  button.icon-note.is-active:hover:not(:disabled) {
    color: var(--accent);
  }

  button.icon-hide {
    opacity: 0.65;
  }

  button.icon-hide:hover:not(:disabled) {
    color: var(--text);
    opacity: 1;
  }

  button.icon-restore {
    opacity: 0.9;
  }

  button.icon-restore:hover:not(:disabled) {
    color: var(--text);
    opacity: 1;
  }

  .hidden-credits {
    margin-top: 0.75rem;
  }

  .hidden-credits summary {
    cursor: pointer;
    font-weight: 500;
    color: var(--text-muted);
    padding: 0.25rem 0;
    user-select: none;
  }

  .hidden-table {
    margin-top: 0.4rem;
  }

  tr.hidden-row {
    color: var(--text-muted);
    opacity: 0.72;
  }

  tr.hidden-row a {
    color: var(--text-muted);
  }

  tr.hidden-row:hover {
    opacity: 0.95;
  }

  .manual-credit-form {
    display: flex;
    align-items: flex-end;
    gap: 0.65rem;
    flex-wrap: wrap;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .field-grow {
    flex: 1 1 180px;
    min-width: 150px;
  }

  .checkbox-field {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding-bottom: 0.4rem;
    cursor: pointer;
    font-weight: 400;
  }

  .danger-zone {
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
  }

  .delete-confirm {
    margin: 0;
  }

  .dismissible-notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 0.75rem;
  }

  .section-heading-actions {
    gap: 0.4rem;
  }

  .source-title-link {
    word-break: break-word;
  }

  .anisearch-finder {
    margin-top: 0.6rem;
  }

  .anisearch-finder-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .candidate-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .candidate-row {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--border-subtle);
    border-radius: 3px;
    background: var(--surface);
    cursor: pointer;
    font-weight: 400;
  }

  .candidate-row.candidate-disabled {
    opacity: 0.6;
    cursor: default;
  }

  .candidate-info {
    min-width: 0;
    flex: 1 1 auto;
  }

  .candidate-title {
    display: flex;
    align-items: baseline;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .anisearch-url-form {
    margin-top: 0;
  }

  .cast-table .col-sources {
    width: 1%;
    white-space: nowrap;
  }

  .source-badges {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    flex-wrap: nowrap;
  }

  .collapse-toggle {
    all: unset;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font: inherit;
  }

  .collapse-toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .chevron {
    display: inline-block;
    transition: transform 0.12s ease;
  }

  .chevron.is-collapsed {
    transform: rotate(-90deg);
  }

  .cast-sort {
    gap: 0.35rem;
    align-items: center;
  }

  .merge-hint {
    margin-top: 0.3rem;
    max-width: 32rem;
  }

  .source-badge {
    font-size: 0.72rem;
    padding: 0.05rem 0.35rem;
    line-height: 1.35;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
