<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { commitAddGame } from '$lib/domain/games';
  import {
    commitAdd,
    prepareAdd,
    WorkExistsError,
    type AddChoice,
    type AddPlan
  } from '$lib/domain/matching';
  import { getCachedHit } from '$lib/domain/listcache';
  import { listCollections } from '$lib/domain/queries';
  import { createWork, setWorkCollection } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { MissingApiKeyError, type MetaHit, type MetaList } from '$lib/meta/tvdb';
  import { getServices, serialize } from '$lib/services';
  import type { SourceCandidate, SourceId, WorkKind } from '$lib/sources/types';
  import { parseSourceUrl, sourceLabel, workKindLabel } from '$lib/sources/urls';

  type TvdbKind = 'movie' | 'series';
  type AddSearchMode = 'film-serie' | 'spiel';
  type CollectionMode = 'none' | 'existing' | 'tvdb' | 'new';
  type GameCollectionMode = 'none' | 'existing' | 'new';

  interface HighlightTarget {
    kind: TvdbKind;
    externalId: string;
  }

  interface DirectUrlEntry {
    source: SourceId;
    url: string;
    title?: string;
    year?: number | null;
  }

  // Suchmodus: Film / Serie (TVDB) oder Spiel (Spielestimmen)
  let searchMode = $state<AddSearchMode>('film-serie');

  // TVDB-Suche
  let searchQuery = $state('');
  let searching = $state(false);
  let hasSearched = $state(false);
  let lastSearchedQuery = $state('');
  let hits = $state<MetaHit[]>([]);
  let searchError = $state<string | null>(null);
  let searchErrors = $state<string[]>([]);
  let missingApiKey = $state(false);

  // Spielestimmen-Suche (funktioniert ohne TVDB-API-Key)
  let gameSearchQuery = $state('');
  let gameSearching = $state(false);
  let gameHasSearched = $state(false);
  let gameLastSearchedQuery = $state('');
  let gameHits = $state<SourceCandidate[]>([]);
  let gameSearchError = $state<string | null>(null);

  // Query-Parameter (z. B. von Kollektionsseite „Noch nicht importiert“)
  let highlightTarget = $state<HighlightTarget | null>(null);
  let preselectedCollectionId = $state<number | null>(null);
  // Dialog kam direkt aus einer Kollektion: Schließen führt dorthin zurück.
  let openedFromLink = $state(false);

  // Lokale Kollektionen (für Vorauswahl und manuelles Anlegen)
  let localCollections = $state<{ id: number; name: string }[]>([]);
  let collectionsError = $state<string | null>(null);

  // Hinzufügen-Dialog Film / Serie (prepareAdd -> commitAdd)
  let preparingHit = $state<MetaHit | null>(null);
  let preparing = $state(false);
  let prepareError = $state<string | null>(null);
  let plan = $state<AddPlan | null>(null);
  let selectedUrls = $state<string[]>([]);
  let directUrlInput = $state('');
  let directUrlError = $state<string | null>(null);
  let directUrlChecking = $state(false);
  let directUrls = $state<DirectUrlEntry[]>([]);
  let anisearchUrlInput = $state('');
  let anisearchUrlError = $state<string | null>(null);
  let anisearchUrlChecking = $state(false);
  let anisearchOpenError = $state<string | null>(null);
  let collectionMode = $state<CollectionMode>('none');
  let selectedExistingCollectionId = $state('');
  let selectedTvdbListId = $state('');
  let newCollectionName = $state('');
  let newCollectionError = $state<string | null>(null);
  // Name einer bereits vorhandenen lokalen Kollektion, falls der Neu-Name (ohne Groß-/Kleinschreibung) gleich ist.
  const duplicateCollectionName = $derived.by(() => {
    const wanted = newCollectionName.trim().toLowerCase();
    if (!wanted) return null;
    return localCollections.find((c) => c.name.trim().toLowerCase() === wanted)?.name ?? null;
  });
  let addSeen = $state(true);
  let committing = $state(false);
  let commitError = $state<string | null>(null);
  let existingWorkId = $state<number | null>(null);

  // Hinzufügen-Dialog Spiel (commitAddGame)
  let selectedGame = $state<SourceCandidate | null>(null);
  let gameCollectionMode = $state<GameCollectionMode>('none');
  let gameSelectedExistingCollectionId = $state('');
  let gameNewCollectionName = $state('');
  let gameNewCollectionError = $state<string | null>(null);
  let gameCollectionTouched = $state(false);
  const gameDuplicateCollectionName = $derived.by(() => {
    const wanted = gameNewCollectionName.trim().toLowerCase();
    if (!wanted) return null;
    return localCollections.find((c) => c.name.trim().toLowerCase() === wanted)?.name ?? null;
  });
  let gameSeen = $state(true);
  let gameCommitting = $state(false);
  let gameCommitError = $state<string | null>(null);

  // Manuell anlegen
  let showManualForm = $state(false);
  let manualType = $state<WorkKind>('film');
  let manualTitle = $state('');
  let manualOriginalTitle = $state('');
  let manualYear = $state('');
  let manualReleaseDate = $state('');
  let manualSeen = $state(true);
  let manualCollectionId = $state('');
  let manualSaving = $state(false);
  let manualError = $state<string | null>(null);

  const preselectedCollection = $derived(
    preselectedCollectionId != null
      ? (localCollections.find((c) => c.id === preselectedCollectionId) ?? null)
      : null
  );

  const displayHits = $derived.by(() => {
    const target = highlightTarget;
    if (!target) return hits;
    const idx = hits.findIndex(
      (h) => h.kind === target.kind && h.externalId === target.externalId
    );
    if (idx <= 0) return hits;
    return [hits[idx], ...hits.slice(0, idx), ...hits.slice(idx + 1)];
  });

  const anisearchDirectUrls = $derived(directUrls.filter((d) => d.source === 'anisearch'));
  const otherDirectUrls = $derived(directUrls.filter((d) => d.source !== 'anisearch'));
  const totalSelectedMappings = $derived(selectedUrls.length + directUrls.length);

  function parseTvdbParam(raw: string | null): HighlightTarget | null {
    if (!raw) return null;
    const idx = raw.indexOf(':');
    if (idx <= 0) return null;
    const kind = raw.slice(0, idx);
    const externalId = raw.slice(idx + 1).trim();
    if ((kind !== 'movie' && kind !== 'series') || !externalId) return null;
    return { kind, externalId };
  }

  function parsePositiveInt(raw: string | null): number | null {
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function isHighlightedHit(hit: MetaHit): boolean {
    return (
      highlightTarget != null &&
      hit.kind === highlightTarget.kind &&
      hit.externalId === highlightTarget.externalId
    );
  }

  // Lokale Kollektionen beim Öffnen der Seite laden.
  $effect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { db } = await getServices();
        const cols = await listCollections(db);
        if (!cancelled) {
          localCollections = cols;
          collectionsError = null;
          if (
            preselectedCollectionId != null &&
            cols.some((c) => c.id === preselectedCollectionId) &&
            manualCollectionId === ''
          ) {
            manualCollectionId = String(preselectedCollectionId);
          }
        }
      } catch (e) {
        if (!cancelled) {
          collectionsError = errorMessage(e);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // URL-Parameter ?tvdb=<kind>:<id>&kollektion=<id>&titel=<title> auswerten.
  let lastSyncedSearch: string | null = null;
  $effect(() => {
    const currentSearch = page.url.search;
    if (currentSearch === lastSyncedSearch) return;
    lastSyncedSearch = currentSearch;

    const params = page.url.searchParams;
    const target = parseTvdbParam(params.get('tvdb'));
    const colId = parsePositiveInt(params.get('kollektion'));
    const titleParam = params.get('titel')?.trim() ?? '';

    highlightTarget = target;
    openedFromLink = false;
    preselectedCollectionId = colId;

    if (colId != null) {
      manualCollectionId = String(colId);
    }
    if (target != null || titleParam !== '') {
      searchMode = 'film-serie';
    }
    if (titleParam) {
      searchQuery = titleParam;
    }
    if (target) void openTarget(target, titleParam);
    else if (titleParam) void runTvdbSearch(titleParam);
  });

  let searchSeq = 0;

  /** Öffnet den Dialog direkt für den verlinkten TVDB-Eintrag; nur wenn er nicht ladbar ist, wird gesucht. */
  async function openTarget(target: HighlightTarget, title: string) {
    const seq = ++searchSeq;
    searching = true;
    searchError = null;
    missingApiKey = false;
    let hit: MetaHit | null = null;
    try {
      const { db, tvdb } = await getServices();
      hit =
        (await getCachedHit(db, target.kind, target.externalId)) ??
        (await tvdb.details(target.kind, target.externalId));
    } catch (e) {
      if (seq !== searchSeq) return;
      if (e instanceof MissingApiKeyError) missingApiKey = true;
      else searchError = errorMessage(e);
      searching = false;
      return;
    }
    if (seq !== searchSeq) return;
    searching = false;
    if (hit) {
      openedFromLink = true;
      void selectHit(hit);
    } else if (title) {
      void runTvdbSearch(title);
    } else {
      searchError = 'Der TVDB-Eintrag wurde nicht gefunden.';
    }
  }

  async function runTvdbSearch(rawQuery: string) {
    const q = rawQuery.trim();
    if (!q) return;
    const seq = ++searchSeq;
    searching = true;
    searchError = null;
    searchErrors = [];
    missingApiKey = false;
    try {
      const { tvdb } = await getServices();
      const { hits: found, errors } = await tvdb.searchBoth(q);
      if (seq !== searchSeq) return;
      hits = found;
      searchErrors = errors;
      hasSearched = true;
      lastSearchedQuery = q;
    } catch (e) {
      if (seq !== searchSeq) return;
      hits = [];
      searchErrors = [];
      hasSearched = true;
      lastSearchedQuery = q;
      if (e instanceof MissingApiKeyError) {
        missingApiKey = true;
      } else {
        searchError = errorMessage(e);
      }
    } finally {
      if (seq === searchSeq) searching = false;
    }
  }

  async function onSearchSubmit(event: SubmitEvent) {
    event.preventDefault();
    await runTvdbSearch(searchQuery);
  }

  let gameSearchSeq = 0;
  async function runGameSearch(rawQuery: string) {
    const q = rawQuery.trim();
    if (!q) return;
    const seq = ++gameSearchSeq;
    gameSearching = true;
    gameSearchError = null;
    try {
      const { adapters } = await getServices();
      const spielestimmen = adapters.spielestimmen;
      if (!spielestimmen) {
        throw new Error('Spielestimmen-Adapter ist nicht verfügbar.');
      }
      const found = await spielestimmen.search(q);
      if (seq !== gameSearchSeq) return;
      gameHits = found;
      gameHasSearched = true;
      gameLastSearchedQuery = q;
    } catch (e) {
      if (seq !== gameSearchSeq) return;
      gameHits = [];
      gameHasSearched = true;
      gameLastSearchedQuery = q;
      gameSearchError = errorMessage(e);
    } finally {
      if (seq === gameSearchSeq) gameSearching = false;
    }
  }

  async function onGameSearchSubmit(event: SubmitEvent) {
    event.preventDefault();
    await runGameSearch(gameSearchQuery);
  }

  function applyInitialGameCollection(cols: { id: number; name: string }[]) {
    const preferred =
      preselectedCollectionId != null && cols.some((c) => c.id === preselectedCollectionId)
        ? preselectedCollectionId
        : null;
    if (preferred != null) {
      gameCollectionMode = 'existing';
      gameSelectedExistingCollectionId = String(preferred);
    } else {
      gameCollectionMode = 'none';
      gameSelectedExistingCollectionId = cols[0] ? String(cols[0].id) : '';
    }
  }

  let gameDialogSeq = 0;
  async function selectGame(cand: SourceCandidate) {
    if (committing || gameCommitting) return;
    const seq = ++gameDialogSeq;
    selectedGame = cand;
    gameNewCollectionName = cand.title;
    gameNewCollectionError = null;
    gameCollectionTouched = false;
    gameSeen = true;
    gameCommitError = null;
    applyInitialGameCollection(localCollections);

    try {
      const { db } = await getServices();
      const cols = await listCollections(db);
      if (seq !== gameDialogSeq) return;
      localCollections = cols;
      collectionsError = null;
      if (!gameCollectionTouched) {
        applyInitialGameCollection(cols);
      } else if (
        gameSelectedExistingCollectionId === '' &&
        cols.length > 0
      ) {
        gameSelectedExistingCollectionId = String(cols[0].id);
      }
    } catch (e) {
      if (seq !== gameDialogSeq) return;
      collectionsError = errorMessage(e);
    }
  }

  function closeGameDialog() {
    if (gameCommitting) return;
    gameDialogSeq++;
    selectedGame = null;
    gameCommitError = null;
    gameNewCollectionError = null;
  }

  async function onCommitGame(event: SubmitEvent) {
    event.preventDefault();
    if (!selectedGame || gameCommitting) return;

    gameCommitError = null;
    gameNewCollectionError = null;

    let collection: AddChoice['collection'] = null;
    if (gameCollectionMode === 'existing' && gameSelectedExistingCollectionId) {
      collection = { existingId: Number(gameSelectedExistingCollectionId) };
    } else if (gameCollectionMode === 'new') {
      const trimmedName = gameNewCollectionName.trim();
      if (!trimmedName) {
        gameNewCollectionError = 'Bitte einen Namen für die neue Kollektion eingeben.';
        return;
      }
      collection = { newName: trimmedName };
    }

    const gameToCommit = selectedGame;
    const seenChoice = gameSeen;
    gameCommitting = true;
    try {
      const { workId, existing } = await serialize(async () => {
        const { db, adapters } = await getServices();
        return commitAddGame(db, adapters, gameToCommit, { collection, seen: seenChoice });
      });
      await goto(existing ? `/werk/${workId}?vorhanden=1` : `/werk/${workId}`);
    } catch (e) {
      gameCommitError = errorMessage(e);
    } finally {
      gameCommitting = false;
    }
  }

  let prepareSeq = 0;
  async function selectHit(hit: MetaHit) {
    if (committing || gameCommitting) return;
    const seq = ++prepareSeq;
    preparingHit = hit;
    preparing = true;
    prepareError = null;
    plan = null;
    selectedUrls = [];
    directUrlInput = '';
    directUrlError = null;
    directUrlChecking = false;
    directUrls = [];
    anisearchUrlInput = '';
    anisearchUrlError = null;
    anisearchUrlChecking = false;
    anisearchOpenError = null;
    collectionMode = 'none';
    selectedExistingCollectionId = '';
    selectedTvdbListId = '';
    newCollectionName = hit.title;
    newCollectionError = null;
    addSeen = true;
    commitError = null;
    existingWorkId = null;

    try {
      const { db, tvdb, adapterList, adapters, wikidata } = await getServices();
      const [loadedPlan, cols] = await Promise.all([
        prepareAdd(db, tvdb, adapterList, hit, { wikidata, anisearch: adapters.anisearch }),
        listCollections(db)
      ]);
      if (seq !== prepareSeq) return;

      localCollections = cols;
      collectionsError = null;
      plan = loadedPlan;

      const picked: string[] = [];
      for (const m of loadedPlan.matches) {
        for (const c of m.autoPicked) {
          if (!picked.includes(c.url)) picked.push(c.url);
        }
      }
      selectedUrls = picked;

      const preferredExisting =
        preselectedCollectionId != null && cols.some((c) => c.id === preselectedCollectionId)
          ? preselectedCollectionId
          : loadedPlan.existingCollectionId != null &&
              cols.some((c) => c.id === loadedPlan.existingCollectionId)
            ? loadedPlan.existingCollectionId
            : null;

      if (preferredExisting != null) {
        collectionMode = 'existing';
        selectedExistingCollectionId = String(preferredExisting);
      } else {
        collectionMode = 'none';
        selectedExistingCollectionId = cols[0] ? String(cols[0].id) : '';
      }
      selectedTvdbListId = loadedPlan.collectionOptions[0]?.externalId ?? '';
    } catch (e) {
      if (seq !== prepareSeq) return;
      if (e instanceof MissingApiKeyError) {
        missingApiKey = true;
        prepareError = 'TVDB-API-Key fehlt. Bitte in den Einstellungen hinterlegen.';
      } else {
        prepareError = errorMessage(e);
      }
    } finally {
      if (seq === prepareSeq) preparing = false;
    }
  }

  function closeDialog() {
    if (committing) return;
    prepareSeq++;
    preparingHit = null;
    preparing = false;
    prepareError = null;
    plan = null;
    commitError = null;
    newCollectionError = null;
    existingWorkId = null;
    directUrlError = null;
    directUrlChecking = false;
    anisearchUrlInput = '';
    anisearchUrlError = null;
    anisearchUrlChecking = false;
    anisearchOpenError = null;
    if (openedFromLink) {
      openedFromLink = false;
      history.back();
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    if (preparingHit && !committing) {
      closeDialog();
    } else if (selectedGame && !gameCommitting) {
      closeGameDialog();
    }
  }

  function toggleCandidateUrl(url: string) {
    if (selectedUrls.includes(url)) {
      selectedUrls = selectedUrls.filter((u) => u !== url);
    } else {
      selectedUrls = [...selectedUrls, url];
    }
  }

  function findCandidateByUrl(url: string): SourceCandidate | null {
    if (!plan) return null;
    for (const m of plan.matches) {
      for (const c of m.candidates) {
        if (c.url === url) return c;
      }
    }
    return null;
  }

  function kindMismatchError(source: SourceId, expectedKind: 'film' | 'serie'): string {
    const label = sourceLabel(source);
    return expectedKind === 'film'
      ? `Diese ${label}-URL gehört zu einer Serie, das ausgewählte Werk ist aber ein Film.`
      : `Diese ${label}-URL gehört zu einem Film, das ausgewählte Werk ist aber eine Serie.`;
  }

  async function validateAndAddSourceUrl(
    rawInput: string,
    requiredSource: 'anisearch' | null
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const raw = rawInput.trim();
    if (!raw) return { ok: true };

    const parsed = parseSourceUrl(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        error:
          requiredSource === 'anisearch'
            ? 'Bitte eine gültige aniSearch-URL im Format https://www.anisearch.de/anime/<Nr> eingeben.'
            : parsed.error
      };
    }

    if (requiredSource === 'anisearch' && parsed.source !== 'anisearch') {
      return {
        ok: false,
        error:
          'Bitte eine gültige aniSearch-URL im Format https://www.anisearch.de/anime/<Nr> eingeben.'
      };
    }

    if (parsed.source === 'spielestimmen') {
      return {
        ok: false,
        error: 'Spielestimmen-URLs sind nur für Spiele zulässig.'
      };
    }

    if (!plan) {
      return { ok: false, error: 'Kein Werk ausgewählt.' };
    }

    const expectedKind: 'film' | 'serie' = plan.hit.kind === 'movie' ? 'film' : 'serie';

    if (parsed.kind != null && parsed.kind !== expectedKind) {
      return { ok: false, error: kindMismatchError(parsed.source, expectedKind) };
    }

    const existingCand = findCandidateByUrl(parsed.url);
    if (existingCand) {
      if (existingCand.kind !== expectedKind) {
        return { ok: false, error: kindMismatchError(parsed.source, expectedKind) };
      }
      if (!selectedUrls.includes(parsed.url)) {
        selectedUrls = [...selectedUrls, parsed.url];
      }
      return { ok: true };
    }

    if (directUrls.some((d) => d.url === parsed.url)) {
      return { ok: false, error: 'Diese URL wurde bereits hinzugefügt.' };
    }

    if (parsed.source === 'anisearch') {
      const seq = prepareSeq;
      try {
        const { adapters } = await getServices();
        const info = await adapters.anisearch.fetchWorkInfo(parsed.url);
        if (seq !== prepareSeq) return { ok: false, error: '' };
        if (info.kind !== expectedKind) {
          return { ok: false, error: kindMismatchError('anisearch', expectedKind) };
        }
        if (!directUrls.some((d) => d.url === parsed.url)) {
          directUrls = [
            ...directUrls,
            { source: parsed.source, url: parsed.url, title: info.title, year: info.year }
          ];
        }
        return { ok: true };
      } catch (e) {
        if (seq !== prepareSeq) return { ok: false, error: '' };
        return { ok: false, error: errorMessage(e) };
      }
    }

    directUrls = [...directUrls, { source: parsed.source, url: parsed.url }];
    return { ok: true };
  }

  async function addAnisearchUrl(): Promise<boolean> {
    if (anisearchUrlChecking) return false;
    anisearchUrlError = null;
    if (!anisearchUrlInput.trim()) return true;
    const seq = prepareSeq;
    anisearchUrlChecking = true;
    try {
      const res = await validateAndAddSourceUrl(anisearchUrlInput, 'anisearch');
      if (seq !== prepareSeq) return false;
      if (!res.ok) {
        if (res.error) anisearchUrlError = res.error;
        return false;
      }
      anisearchUrlInput = '';
      return true;
    } finally {
      if (seq === prepareSeq) anisearchUrlChecking = false;
    }
  }

  async function addDirectUrl(): Promise<boolean> {
    if (directUrlChecking) return false;
    directUrlError = null;
    if (!directUrlInput.trim()) return true;
    const seq = prepareSeq;
    directUrlChecking = true;
    try {
      const res = await validateAndAddSourceUrl(directUrlInput, null);
      if (seq !== prepareSeq) return false;
      if (!res.ok) {
        if (res.error) directUrlError = res.error;
        return false;
      }
      directUrlInput = '';
      return true;
    } finally {
      if (seq === prepareSeq) directUrlChecking = false;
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

  function removeDirectUrl(url: string) {
    directUrls = directUrls.filter((d) => d.url !== url);
  }

  async function onCommitAdd(event: SubmitEvent) {
    event.preventDefault();
    if (!plan || committing || anisearchUrlChecking || directUrlChecking) return;

    commitError = null;
    newCollectionError = null;
    existingWorkId = null;

    const seq = prepareSeq;

    // Falls noch eine URL in einem Eingabefeld steht, prüfen und übernehmen.
    if (anisearchUrlInput.trim() !== '') {
      if (!(await addAnisearchUrl())) return;
      if (seq !== prepareSeq || !plan) return;
    }
    if (directUrlInput.trim() !== '') {
      if (!(await addDirectUrl())) return;
      if (seq !== prepareSeq || !plan) return;
    }

    let collection: AddChoice['collection'] = null;
    if (collectionMode === 'existing' && selectedExistingCollectionId) {
      collection = { existingId: Number(selectedExistingCollectionId) };
    } else if (collectionMode === 'tvdb' && selectedTvdbListId) {
      const list: MetaList | undefined = plan.collectionOptions.find(
        (l) => l.externalId === selectedTvdbListId
      );
      if (list) collection = { tvdbList: list };
    } else if (collectionMode === 'new') {
      const trimmedName = newCollectionName.trim();
      if (!trimmedName) {
        newCollectionError = 'Bitte einen Namen für die neue Kollektion eingeben.';
        return;
      }
      collection = { newName: trimmedName };
    }

    const mappings: AddChoice['mappings'] = [];
    const seenUrls = new Set<string>();
    for (const m of plan.matches) {
      for (const c of m.candidates) {
        if (!selectedUrls.includes(c.url) || seenUrls.has(c.url)) continue;
        seenUrls.add(c.url);
        mappings.push({
          source: c.source,
          url: c.url,
          versionLabel: c.versionLabel,
          kind: c.kind
        });
      }
    }
    for (const d of directUrls) {
      if (seenUrls.has(d.url)) continue;
      seenUrls.add(d.url);
      mappings.push({
        source: d.source,
        url: d.url,
        versionLabel: null
      });
    }

    const hitToCommit = plan.hit;
    const seenChoice = addSeen;
    committing = true;
    try {
      const { workId } = await serialize(async () => {
        const { db, adapters } = await getServices();
        return commitAdd(db, adapters, hitToCommit, { mappings, collection, seen: seenChoice });
      });
      // Aus einer Kollektion geöffnet: „Zurück“ führt zur Kollektion, nicht erneut in den Dialog.
      await goto(`/werk/${workId}`, { replaceState: openedFromLink });
    } catch (e) {
      if (e instanceof WorkExistsError) {
        existingWorkId = e.workId;
      } else {
        commitError = errorMessage(e);
      }
    } finally {
      committing = false;
    }
  }

  async function onManualSubmit(event: SubmitEvent) {
    event.preventDefault();
    manualError = null;

    const title = manualTitle.trim();
    if (!title) {
      manualError = 'Bitte einen Titel eingeben.';
      return;
    }

    const rawYear = manualYear.trim();
    let parsedYear: number | null = null;
    if (rawYear !== '') {
      if (!/^\d{4}$/.test(rawYear)) {
        manualError = 'Bitte ein vierstelliges Jahr angeben (z. B. 2008) oder das Feld leer lassen.';
        return;
      }
      parsedYear = Number(rawYear);
    }

    const rawReleaseDate = manualReleaseDate.trim();
    let parsedReleaseDate: string | null = null;
    if (rawReleaseDate !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawReleaseDate)) {
        manualError =
          'Bitte ein gültiges Erscheinungsdatum im Format JJJJ-MM-TT angeben oder das Feld leer lassen.';
        return;
      }
      parsedReleaseDate = rawReleaseDate;
      // Ohne Jahr: aus dem Datum übernehmen, damit Listen das Jahr zeigen.
      if (parsedYear == null) parsedYear = Number(rawReleaseDate.slice(0, 4));
    }

    const orig = manualOriginalTitle.trim() || null;
    const colId =
      manualCollectionId && localCollections.some((c) => String(c.id) === manualCollectionId)
        ? Number(manualCollectionId)
        : null;
    const seenChoice = manualSeen;

    manualSaving = true;
    try {
      const workId = await serialize(async () => {
        const { db } = await getServices();
        const id = await createWork(db, {
          type: manualType,
          title,
          originalTitle: orig,
          year: parsedYear,
          releaseDate: parsedReleaseDate,
          seen: seenChoice,
          manual: true
        });
        if (colId != null) {
          await setWorkCollection(db, id, colId);
        }
        return id;
      });
      await goto(`/werk/${workId}`);
    } catch (e) {
      manualError = errorMessage(e);
    } finally {
      manualSaving = false;
    }
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="page-head">
  <h1>Werk hinzufügen</h1>
  <button
    type="button"
    onclick={() => {
      showManualForm = !showManualForm;
      manualError = null;
    }}
  >
    {showManualForm ? 'Manuell anlegen schließen' : 'Manuell anlegen'}
  </button>
</div>

{#if preselectedCollection}
  <div class="notice-box">
    Kollektion vorausgewählt:
    <a href={`/kollektion/${preselectedCollection.id}`}>{preselectedCollection.name}</a>
  </div>
{/if}

{#if collectionsError}
  <div class="error-box" role="alert">
    <strong>Fehler beim Laden der Kollektionen:</strong> {collectionsError}
  </div>
{/if}

{#if showManualForm}
  <section class="section">
    <h2 class="section-heading">Werk manuell anlegen</h2>
    <div class="panel">
      {#if manualError}
        <div class="error-box" role="alert">{manualError}</div>
      {/if}
      <form class="manual-form" onsubmit={onManualSubmit}>
        <div class="field">
          <label for="manual-type">Typ</label>
          <select id="manual-type" bind:value={manualType} disabled={manualSaving}>
            <option value="film">Film</option>
            <option value="serie">Serie</option>
            <option value="spiel">Spiel</option>
          </select>
        </div>

        <div class="field field-grow">
          <label for="manual-title">Titel</label>
          <input
            id="manual-title"
            type="text"
            bind:value={manualTitle}
            placeholder="z. B. Iron Man"
            required
            disabled={manualSaving}
          />
        </div>

        <div class="field field-grow">
          <label for="manual-orig-title">Originaltitel <span class="muted">(optional)</span></label>
          <input
            id="manual-orig-title"
            type="text"
            bind:value={manualOriginalTitle}
            placeholder="optional"
            disabled={manualSaving}
          />
        </div>

        <div class="field field-year">
          <label for="manual-year">Jahr</label>
          <input
            id="manual-year"
            type="text"
            inputmode="numeric"
            bind:value={manualYear}
            placeholder="2008"
            disabled={manualSaving}
          />
        </div>

        <div class="field field-date">
          <label for="manual-release-date">
            Erscheinungsdatum <span class="muted">(optional)</span>
          </label>
          <input
            id="manual-release-date"
            type="date"
            bind:value={manualReleaseDate}
            disabled={manualSaving}
          />
        </div>

        {#if localCollections.length > 0}
          <div class="field field-grow">
            <label for="manual-collection">Kollektion <span class="muted">(optional)</span></label>
            <select id="manual-collection" bind:value={manualCollectionId} disabled={manualSaving}>
              <option value="">Keine Kollektion</option>
              {#each localCollections as col (col.id)}
                <option value={String(col.id)}>{col.name}</option>
              {/each}
            </select>
          </div>
        {/if}

        <div class="manual-form-footer">
          <label class="checkbox-row">
            <input type="checkbox" bind:checked={manualSeen} disabled={manualSaving} />
            <span>{manualType === 'spiel' ? 'Gespielt' : 'Gesehen'}</span>
          </label>

          <button type="submit" class="primary" disabled={manualSaving}>
            {manualSaving ? 'Lege an …' : 'Anlegen'}
          </button>
        </div>
      </form>
    </div>
  </section>
{/if}

<section class="section">
  <div class="mode-bar">
    <div class="mode-switch" role="tablist" aria-label="Suchmodus">
      <button
        type="button"
        role="tab"
        aria-selected={searchMode === 'film-serie'}
        class:active={searchMode === 'film-serie'}
        onclick={() => (searchMode = 'film-serie')}
      >
        Film / Serie
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={searchMode === 'spiel'}
        class:active={searchMode === 'spiel'}
        onclick={() => (searchMode = 'spiel')}
      >
        Spiel
      </button>
    </div>
    <span class="muted small">
      {searchMode === 'film-serie'
        ? 'Suche über TVDB (Synchronkartei & aniSearch)'
        : 'Suche über Spielestimmen'}
    </span>
  </div>

  {#if searchMode === 'film-serie'}
    <form class="tvdb-search" role="search" onsubmit={onSearchSubmit}>
      <input
        type="search"
        bind:value={searchQuery}
        placeholder="Film- oder Serientitel bei TVDB suchen …"
        aria-label="TVDB-Suchbegriff"
      />
      <button type="submit" class="primary" disabled={searching || searchQuery.trim() === ''}>
        {searching ? 'Suche …' : 'Suchen'}
      </button>
    </form>

    {#if missingApiKey}
      <div class="notice-box" role="alert">
        <strong>TVDB-API-Key fehlt.</strong>
        Bitte hinterlege deinen API-Key in den <a href="/einstellungen">Einstellungen</a>, um Werke über TVDB zu suchen.
        Alternativ kannst du ein Werk oben über „Manuell anlegen“ erstellen oder oben zu „Spiel“ wechseln.
      </div>
    {/if}

    {#if searchError}
      <div class="error-box" role="alert">
        <strong>Fehler bei der TVDB-Suche:</strong> {searchError}
      </div>
    {/if}

    {#if searchErrors.length > 0}
      <div class="error-box" role="alert">
        <strong>
          {displayHits.length > 0
            ? 'Teilweiser Fehler bei der TVDB-Suche:'
            : 'Fehler bei der TVDB-Suche:'}
        </strong>
        {#if searchErrors.length === 1}
          {searchErrors[0]}
        {:else}
          <ul class="error-list">
            {#each searchErrors as err, i (i)}
              <li>{err}</li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    {#if searching}
      <p class="muted">Suche bei TVDB …</p>
    {:else if hasSearched && displayHits.length === 0 && !missingApiKey && !searchError && searchErrors.length === 0}
      <p class="muted">
        Keine Filme oder Serien für „{lastSearchedQuery}“ bei TVDB gefunden.
      </p>
    {:else if displayHits.length > 0}
      <p class="muted result-meta num">
        {displayHits.length} Treffer bei TVDB
      </p>
      <table class="hits-table">
        <thead>
          <tr>
            <th class="col-thumb">Bild</th>
            <th>Titel</th>
            <th class="col-year">Jahr</th>
            <th class="col-action">Aktion</th>
          </tr>
        </thead>
        <tbody>
          {#each displayHits as hit (`${hit.kind}:${hit.externalId}`)}
            {@const highlighted = isHighlightedHit(hit)}
            <tr class:hit-highlighted={highlighted}>
              <td class="col-thumb">
                {#if hit.imageUrl}
                  <img class="thumb" src={hit.imageUrl} alt="" loading="lazy" />
                {:else}
                  <div class="thumb thumb-empty" aria-hidden="true">–</div>
                {/if}
              </td>
              <td>
                <div class="hit-title-line">
                  <strong>{hit.title}</strong>
                  <span class="badge">{hit.kind === 'movie' ? 'Film' : 'Serie'}</span>
                  {#if highlighted}
                    <span class="badge badge-accent">Aus Kollektion</span>
                  {/if}
                </div>
                {#if hit.originalTitle}
                  <div class="muted small">{hit.originalTitle}</div>
                {/if}
              </td>
              <td class="col-year muted num">{hit.year ?? '–'}</td>
              <td class="col-action">
                <button
                  type="button"
                  class:primary={highlighted}
                  class="sm"
                  onclick={() => selectHit(hit)}
                  disabled={committing || gameCommitting}
                >
                  Auswählen
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else if !missingApiKey && !searchError && searchErrors.length === 0}
      <p class="muted">
        Gib einen Film- oder Serientitel ein, um Metadaten von TVDB zu laden und passende Einträge bei Synchronkartei und aniSearch zuzuordnen.
      </p>
    {/if}
  {:else}
    <form class="tvdb-search" role="search" onsubmit={onGameSearchSubmit}>
      <input
        type="search"
        bind:value={gameSearchQuery}
        placeholder="Spieltitel bei Spielestimmen suchen …"
        aria-label="Spielestimmen-Suchbegriff"
      />
      <button
        type="submit"
        class="primary"
        disabled={gameSearching || gameSearchQuery.trim() === ''}
      >
        {gameSearching ? 'Suche …' : 'Suchen'}
      </button>
    </form>

    {#if gameSearchError}
      <div class="error-box" role="alert">
        <strong>Fehler bei der Spielestimmen-Suche:</strong> {gameSearchError}
      </div>
    {/if}

    {#if gameSearching}
      <p class="muted">Suche bei Spielestimmen …</p>
    {:else if gameHasSearched && gameHits.length === 0 && !gameSearchError}
      <p class="muted">
        Keine Spiele für „{gameLastSearchedQuery}“ bei Spielestimmen gefunden.
      </p>
    {:else if gameHits.length > 0}
      <p class="muted result-meta num">
        {gameHits.length} Treffer bei Spielestimmen
      </p>
      <table class="hits-table">
        <thead>
          <tr>
            <th>Titel</th>
            <th class="col-year">Jahr</th>
            <th class="col-action">Aktion</th>
          </tr>
        </thead>
        <tbody>
          {#each gameHits as cand (cand.url)}
            <tr>
              <td>
                <div class="hit-title-line">
                  <strong>{cand.title}</strong>
                  <span class="badge">Spiel</span>
                </div>
                <div class="muted mono small">{cand.url}</div>
              </td>
              <td class="col-year muted num">{cand.year ?? '–'}</td>
              <td class="col-action">
                <button
                  type="button"
                  class="sm"
                  onclick={() => selectGame(cand)}
                  disabled={committing || gameCommitting}
                >
                  Auswählen
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else if !gameSearchError}
      <p class="muted">
        Gib einen Spieltitel ein, um bei Spielestimmen nach deutschen Synchronbesetzungen zu suchen.
      </p>
    {/if}
  {/if}
</section>

{#if preparingHit}
  <div class="modal-layer">
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Dialog schließen"
      tabindex="-1"
      onclick={closeDialog}
    ></button>

    <div class="modal panel" role="dialog" aria-modal="true" aria-labelledby="add-dialog-title">
      <div class="modal-head">
        <div class="modal-title-wrap">
          {#if preparingHit.imageUrl}
            <img class="dialog-thumb" src={preparingHit.imageUrl} alt="" />
          {/if}
          <div>
            <h2 id="add-dialog-title">
              {preparingHit.title}
              {#if preparingHit.year}
                <span class="muted num">({preparingHit.year})</span>
              {/if}
            </h2>
            {#if preparingHit.originalTitle}
              <div class="muted small">{preparingHit.originalTitle}</div>
            {/if}
            <span class="badge">{preparingHit.kind === 'movie' ? 'Film' : 'Serie'}</span>
          </div>
        </div>
        <button type="button" class="sm" onclick={closeDialog} disabled={committing}>
          Schließen
        </button>
      </div>

      {#if preparing}
        <p class="muted">Suche Quellen und Kollektionen …</p>
      {:else if prepareError}
        <div class="error-box" role="alert">
          <strong>Fehler:</strong> {prepareError}
          {#if missingApiKey}
            <p><a href="/einstellungen">Zu den Einstellungen</a></p>
          {/if}
        </div>
        <div class="row">
          <button
            type="button"
            onclick={() => {
              if (preparingHit) void selectHit(preparingHit);
            }}
          >
            Erneut versuchen
          </button>
          <button type="button" onclick={closeDialog}>Abbrechen</button>
        </div>
      {:else if plan}
        <form class="stack" onsubmit={onCommitAdd}>
          {#if existingWorkId != null}
            <div class="notice-box" role="alert">
              <strong>Dieses Werk ist bereits vorhanden.</strong>
              <a href={`/werk/${existingWorkId}`}>Zur Werk-Seite wechseln</a>
            </div>
          {/if}

          {#if commitError}
            <div class="error-box" role="alert">
              <strong>Fehler beim Hinzufügen:</strong> {commitError}
            </div>
          {/if}

          <div>
            <h3>Quellen</h3>
            {#each plan.matches as match (match.source)}
              {@const expectedKind = plan.hit.kind === 'movie' ? 'film' : 'serie'}
              {@const matchCount =
                match.candidates.length +
                (match.source === 'anisearch' ? anisearchDirectUrls.length : 0)}
              <div class="source-block">
                <div class="source-title">
                  <strong>{sourceLabel(match.source)}</strong>
                  {#if matchCount > 0}
                    <span class="badge num">{matchCount}</span>
                  {/if}
                </div>

                {#if match.error}
                  <div class="error-box" role="alert">
                    {match.source === 'anisearch'
                      ? 'aniSearch-Nachschlagen (Wikidata) fehlgeschlagen'
                      : `Suche bei ${sourceLabel(match.source)} fehlgeschlagen`}: {match.error}
                  </div>
                {/if}

                {#if match.candidates.length > 0}
                  <ul class="candidate-list">
                    {#each match.candidates as cand (cand.url)}
                      {@const checked = selectedUrls.includes(cand.url)}
                      {@const auto = match.autoPicked.some((a) => a.url === cand.url)}
                      <li>
                        <label class="candidate-row">
                          <input
                            type="checkbox"
                            {checked}
                            onchange={() => toggleCandidateUrl(cand.url)}
                            disabled={committing}
                          />
                          <span class="candidate-info">
                            <span class="candidate-main">
                              <span>{cand.title}</span>
                              {#if cand.year != null}
                                <span class="muted num">({cand.year})</span>
                              {/if}
                              {#if cand.kind !== expectedKind}
                                <span class="badge">{workKindLabel(cand.kind)}</span>
                              {/if}
                              {#if cand.versionLabel}
                                <span class="badge">{cand.versionLabel}</span>
                              {/if}
                              {#if auto}
                                <span class="badge badge-accent">automatisch gewählt</span>
                              {/if}
                            </span>
                            <span class="muted mono small">{cand.url}</span>
                          </span>
                        </label>
                      </li>
                    {/each}
                  </ul>
                {:else if match.source === 'anisearch'}
                  {#if !match.error}
                    <p class="muted small">Kein aniSearch-Eintrag über Wikidata gefunden.</p>
                  {/if}
                  <div class="anisearch-fallback">
                    <div class="row">
                      <button
                        type="button"
                        class="sm"
                        onclick={() => {
                          if (plan) void openAnisearchSearch(plan.hit.title);
                        }}
                        disabled={committing}
                      >
                        Bei aniSearch suchen
                      </button>
                    </div>
                    {#if anisearchOpenError}
                      <div class="error-box" role="alert">{anisearchOpenError}</div>
                    {/if}
                    <div class="row anisearch-url-row">
                      <input
                        id="anisearch-url-input"
                        type="url"
                        bind:value={anisearchUrlInput}
                        oninput={() => (anisearchUrlError = null)}
                        placeholder="https://www.anisearch.de/anime/..."
                        aria-label="aniSearch-URL einfügen"
                        disabled={committing || anisearchUrlChecking}
                      />
                      <button
                        type="button"
                        class="sm"
                        onclick={() => void addAnisearchUrl()}
                        disabled={committing ||
                          anisearchUrlChecking ||
                          anisearchUrlInput.trim() === ''}
                      >
                        {anisearchUrlChecking ? 'Prüfe …' : 'Übernehmen'}
                      </button>
                    </div>
                    {#if anisearchUrlError}
                      <div class="error-box" role="alert">{anisearchUrlError}</div>
                    {/if}
                  </div>
                {:else if !match.error}
                  <p class="muted small">
                    Keine Treffer gefunden. Du kannst unten eine URL direkt einfügen.
                  </p>
                {/if}

                {#if match.source === 'anisearch' && anisearchDirectUrls.length > 0}
                  <ul class="direct-url-list">
                    {#each anisearchDirectUrls as entry (entry.url)}
                      <li class="row">
                        <span class="direct-entry-info">
                          {#if entry.title}
                            <span>
                              {entry.title}
                              {#if entry.year != null}
                                <span class="muted num">({entry.year})</span>
                              {/if}
                            </span>
                          {/if}
                          <span class="muted mono small">{entry.url}</span>
                        </span>
                        <button
                          type="button"
                          class="sm danger"
                          onclick={() => removeDirectUrl(entry.url)}
                          disabled={committing}
                        >
                          Entfernen
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/each}

            <div class="direct-url-box">
              <label for="direct-url-input">URL direkt einfügen</label>
              <div class="row">
                <input
                  id="direct-url-input"
                  type="url"
                  bind:value={directUrlInput}
                  oninput={() => (directUrlError = null)}
                  placeholder="https://www.synchronkartei.de/film/... oder https://www.anisearch.de/anime/..."
                  disabled={committing || directUrlChecking}
                />
                <button
                  type="button"
                  class="sm"
                  onclick={() => void addDirectUrl()}
                  disabled={committing || directUrlChecking || directUrlInput.trim() === ''}
                >
                  {directUrlChecking ? 'Prüfe …' : 'Übernehmen'}
                </button>
              </div>
              {#if directUrlError}
                <div class="error-box" role="alert">{directUrlError}</div>
              {/if}
              {#if otherDirectUrls.length > 0}
                <ul class="direct-url-list">
                  {#each otherDirectUrls as entry (entry.url)}
                    <li class="row">
                      <span class="badge">{sourceLabel(entry.source)}</span>
                      <span class="mono small">{entry.url}</span>
                      <button
                        type="button"
                        class="sm danger"
                        onclick={() => removeDirectUrl(entry.url)}
                        disabled={committing}
                      >
                        Entfernen
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>

          <div class="collection-box">
            <h3>Kollektion</h3>
            <div class="stack collection-options">
              <label class="radio-row">
                <input
                  type="radio"
                  name="add-collection"
                  checked={collectionMode === 'none'}
                  onchange={() => {
                    collectionMode = 'none';
                    newCollectionError = null;
                  }}
                  disabled={committing}
                />
                <span>Keine Kollektion</span>
              </label>

              {#if localCollections.length > 0}
                <div class="radio-row">
                  <label class="radio-inline">
                    <input
                      type="radio"
                      name="add-collection"
                      checked={collectionMode === 'existing'}
                      onchange={() => {
                        collectionMode = 'existing';
                        newCollectionError = null;
                      }}
                      disabled={committing}
                    />
                    <span>Bestehende Kollektion:</span>
                  </label>
                  <select
                    aria-label="Bestehende Kollektion auswählen"
                    bind:value={selectedExistingCollectionId}
                    onchange={() => {
                      collectionMode = 'existing';
                      newCollectionError = null;
                    }}
                    disabled={committing}
                  >
                    {#each localCollections as col (col.id)}
                      <option value={String(col.id)}>{col.name}</option>
                    {/each}
                  </select>
                </div>
              {/if}

              {#if plan.listsError}
                <p class="muted small">
                  TVDB-Listen konnten nicht geladen werden: {plan.listsError}
                </p>
              {/if}

              {#each plan.collectionOptions as list (list.externalId)}
                <label class="radio-row">
                  <input
                    type="radio"
                    name="add-collection"
                    checked={collectionMode === 'tvdb' && selectedTvdbListId === list.externalId}
                    onchange={() => {
                      collectionMode = 'tvdb';
                      selectedTvdbListId = list.externalId;
                      newCollectionError = null;
                    }}
                    disabled={committing}
                  />
                  <span>
                    {list.name}
                    <span class="badge">TVDB-Liste</span>
                  </span>
                </label>
              {/each}

              <div class="radio-row">
                <label class="radio-inline">
                  <input
                    type="radio"
                    name="add-collection"
                    checked={collectionMode === 'new'}
                    onchange={() => {
                      collectionMode = 'new';
                      newCollectionError = null;
                    }}
                    disabled={committing}
                  />
                  <span>Neue Kollektion erstellen:</span>
                </label>
                <input
                  type="text"
                  class="new-collection-input"
                  aria-label="Name der neuen Kollektion"
                  bind:value={newCollectionName}
                  oninput={() => {
                    collectionMode = 'new';
                    newCollectionError = null;
                  }}
                  placeholder="Kollektionsname"
                  disabled={committing}
                />
              </div>
              {#if newCollectionError}
                <div class="inline-error small" role="alert">{newCollectionError}</div>
              {:else if collectionMode === 'new' && duplicateCollectionName}
                <div class="muted small" role="status">
                  Eine Kollektion „{duplicateCollectionName}“ gibt es bereits – wähle sie lieber oben aus,
                  statt eine zweite mit demselben Namen anzulegen.
                </div>
              {/if}
            </div>
          </div>

          <div class="seen-box">
            <label class="checkbox-row">
              <input type="checkbox" bind:checked={addSeen} disabled={committing} />
              <span>Gesehen</span>
            </label>
          </div>

          {#if totalSelectedMappings === 0 && directUrlInput.trim() === '' && anisearchUrlInput.trim() === ''}
            <p class="muted small">
              Keine Quelle ausgewählt – das Werk wird zunächst ohne Besetzung angelegt.
            </p>
          {/if}

          <div class="modal-actions">
            <button
              type="submit"
              class="primary"
              disabled={committing || anisearchUrlChecking || directUrlChecking}
            >
              {committing ? 'Füge hinzu und lade Besetzung …' : 'Hinzufügen'}
            </button>
            <button type="button" onclick={closeDialog} disabled={committing}>Abbrechen</button>
          </div>
        </form>
      {/if}
    </div>
  </div>
{/if}

{#if selectedGame}
  <div class="modal-layer">
    <button
      type="button"
      class="modal-backdrop"
      aria-label="Dialog schließen"
      tabindex="-1"
      onclick={closeGameDialog}
    ></button>

    <div class="modal panel" role="dialog" aria-modal="true" aria-labelledby="add-game-dialog-title">
      <div class="modal-head">
        <div class="modal-title-wrap">
          <div>
            <h2 id="add-game-dialog-title">
              {selectedGame.title}
              {#if selectedGame.year != null}
                <span class="muted num">({selectedGame.year})</span>
              {/if}
            </h2>
            <div class="muted mono small">{selectedGame.url}</div>
            <span class="badge">Spiel</span>
          </div>
        </div>
        <button type="button" class="sm" onclick={closeGameDialog} disabled={gameCommitting}>
          Schließen
        </button>
      </div>

      <form class="stack" onsubmit={onCommitGame}>
        {#if gameCommitError}
          <div class="error-box" role="alert">
            <strong>Fehler beim Hinzufügen:</strong> {gameCommitError}
          </div>
        {/if}

        <div class="collection-box">
          <h3>Kollektion</h3>
          <div class="stack collection-options">
            <label class="radio-row">
              <input
                type="radio"
                name="add-game-collection"
                checked={gameCollectionMode === 'none'}
                onchange={() => {
                  gameCollectionMode = 'none';
                  gameCollectionTouched = true;
                  gameNewCollectionError = null;
                }}
                disabled={gameCommitting}
              />
              <span>Keine Kollektion</span>
            </label>

            {#if localCollections.length > 0}
              <div class="radio-row">
                <label class="radio-inline">
                  <input
                    type="radio"
                    name="add-game-collection"
                    checked={gameCollectionMode === 'existing'}
                    onchange={() => {
                      gameCollectionMode = 'existing';
                      gameCollectionTouched = true;
                      gameNewCollectionError = null;
                    }}
                    disabled={gameCommitting}
                  />
                  <span>Bestehende Kollektion:</span>
                </label>
                <select
                  aria-label="Bestehende Kollektion auswählen"
                  bind:value={gameSelectedExistingCollectionId}
                  onchange={() => {
                    gameCollectionMode = 'existing';
                    gameCollectionTouched = true;
                    gameNewCollectionError = null;
                  }}
                  disabled={gameCommitting}
                >
                  {#each localCollections as col (col.id)}
                    <option value={String(col.id)}>{col.name}</option>
                  {/each}
                </select>
              </div>
            {/if}

            <div class="radio-row">
              <label class="radio-inline">
                <input
                  type="radio"
                  name="add-game-collection"
                  checked={gameCollectionMode === 'new'}
                  onchange={() => {
                    gameCollectionMode = 'new';
                    gameCollectionTouched = true;
                    gameNewCollectionError = null;
                  }}
                  disabled={gameCommitting}
                />
                <span>Neue Kollektion erstellen:</span>
              </label>
              <input
                type="text"
                class="new-collection-input"
                aria-label="Name der neuen Kollektion"
                bind:value={gameNewCollectionName}
                oninput={() => {
                  gameCollectionMode = 'new';
                  gameCollectionTouched = true;
                  gameNewCollectionError = null;
                }}
                placeholder="Kollektionsname"
                disabled={gameCommitting}
              />
            </div>
            {#if gameNewCollectionError}
              <div class="inline-error small" role="alert">{gameNewCollectionError}</div>
            {:else if gameCollectionMode === 'new' && gameDuplicateCollectionName}
              <div class="muted small" role="status">
                Eine Kollektion „{gameDuplicateCollectionName}“ gibt es bereits – wähle sie lieber oben aus,
                statt eine zweite mit demselben Namen anzulegen.
              </div>
            {/if}
          </div>
        </div>

        <div class="seen-box">
          <label class="checkbox-row">
            <input type="checkbox" bind:checked={gameSeen} disabled={gameCommitting} />
            <span>Gespielt</span>
          </label>
        </div>

        <div class="modal-actions">
          <button type="submit" class="primary" disabled={gameCommitting}>
            {gameCommitting ? 'Füge hinzu und lade Besetzung …' : 'Hinzufügen'}
          </button>
          <button type="button" onclick={closeGameDialog} disabled={gameCommitting}>
            Abbrechen
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}

<style>
  .page-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 0.75rem;
  }

  .page-head h1 {
    margin: 0;
  }

  .mode-bar {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 0.65rem;
  }

  .mode-switch {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: 3px;
    overflow: hidden;
  }

  .mode-switch button {
    border: none;
    border-radius: 0;
    border-right: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    padding: 0.35rem 0.75rem;
    font-weight: 500;
  }

  .mode-switch button:last-child {
    border-right: none;
  }

  .mode-switch button:hover:not(.active) {
    background: var(--surface-subtle);
  }

  .mode-switch button.active {
    background: var(--accent);
    color: var(--accent-contrast);
  }

  .mode-switch button.active:hover {
    background: var(--accent-hover);
  }

  .tvdb-search {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
    margin-bottom: 0.85rem;
  }

  .tvdb-search input[type='search'] {
    flex: 1 1 260px;
    min-width: 0;
    padding: 0.4rem 0.6rem;
  }

  .error-list {
    margin: 0.3rem 0 0;
    padding-left: 1.25rem;
  }

  .manual-form {
    display: flex;
    flex-wrap: wrap;
    gap: 0.65rem;
    align-items: flex-end;
  }

  .manual-form input[type='date'] {
    font: inherit;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0.35rem 0.55rem;
    line-height: 1.35;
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

  .field-year {
    width: 6.5rem;
  }

  .field-date {
    width: 11.5rem;
  }

  .manual-form-footer {
    flex: 1 0 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    padding-top: 0.25rem;
  }

  .checkbox-row {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    font-weight: 400;
    cursor: pointer;
  }

  .result-meta {
    margin-bottom: 0.35rem;
    font-size: 0.88rem;
  }

  .hits-table .col-thumb {
    width: 52px;
    padding-right: 0.35rem;
  }

  .hits-table .col-year {
    width: 5.5rem;
    white-space: nowrap;
  }

  .hits-table .col-action {
    width: 6.5rem;
    white-space: nowrap;
    text-align: right;
  }

  .thumb {
    width: 38px;
    height: 54px;
    object-fit: cover;
    border-radius: 2px;
    border: 1px solid var(--border-subtle);
    display: block;
    background: var(--surface-subtle);
  }

  .thumb-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    font-size: 0.8rem;
  }

  .hit-title-line {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .hit-highlighted {
    background: var(--accent-soft);
  }

  .hit-highlighted:hover {
    background: var(--accent-soft);
  }

  .small {
    font-size: 0.86rem;
  }

  /* Modal */

  .modal-layer {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 2rem 1rem;
    overflow-y: auto;
  }

  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    border: none;
    border-radius: 0;
    padding: 0;
    cursor: default;
  }

  .modal-backdrop:hover:not(:disabled) {
    background: rgba(0, 0, 0, 0.45);
  }

  .modal {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 680px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.25);
  }

  .modal-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
    padding-bottom: 0.65rem;
    margin-bottom: 0.75rem;
    border-bottom: 1px solid var(--border);
  }

  .modal-title-wrap {
    display: flex;
    align-items: flex-start;
    gap: 0.7rem;
  }

  .modal-head h2 {
    margin: 0 0 0.2rem;
  }

  .dialog-thumb {
    width: 48px;
    height: 68px;
    object-fit: cover;
    border-radius: 2px;
    border: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }

  .source-block {
    margin-bottom: 0.75rem;
  }

  .source-title {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.35rem;
  }

  .candidate-list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border-subtle);
    border-radius: 3px;
  }

  .candidate-list li {
    border-bottom: 1px solid var(--border-subtle);
  }

  .candidate-list li:last-child {
    border-bottom: none;
  }

  .candidate-row {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    padding: 0.45rem 0.6rem;
    font-weight: 400;
    cursor: pointer;
  }

  .candidate-row:hover {
    background: var(--surface-subtle);
  }

  .candidate-row input[type='checkbox'] {
    margin-top: 0.2rem;
  }

  .candidate-info {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .candidate-main {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .anisearch-fallback {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-top: 0.35rem;
  }

  .anisearch-url-row input[type='url'] {
    flex: 1 1 260px;
    min-width: 0;
  }

  .direct-entry-info {
    display: flex;
    flex-direction: column;
    gap: 0.05rem;
    min-width: 0;
  }

  .direct-url-box {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding-top: 0.4rem;
  }

  .direct-url-box input[type='url'] {
    flex: 1 1 260px;
    min-width: 0;
  }

  .direct-url-list {
    list-style: none;
    margin: 0.25rem 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .collection-box {
    padding-top: 0.5rem;
    border-top: 1px solid var(--border-subtle);
  }

  .collection-options {
    gap: 0.4rem;
  }

  .radio-row {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
    font-weight: 400;
  }

  .radio-inline {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    font-weight: 400;
  }

  .new-collection-input {
    flex: 1 1 200px;
    min-width: 160px;
  }

  .inline-error {
    color: var(--danger);
    padding-left: 1.45rem;
  }

  .seen-box {
    padding-top: 0.5rem;
    border-top: 1px solid var(--border-subtle);
  }

  .modal-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding-top: 0.65rem;
    border-top: 1px solid var(--border);
  }
</style>
