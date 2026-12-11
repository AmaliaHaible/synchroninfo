<script lang="ts">
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import { fetchCollectionLists, getCachedMissing, storeListMembers } from '$lib/domain/listcache';
  import {
    compareRelease,
    getCollectionView,
    listMergedNames,
    searchAll,
    type CollectionView,
    type SearchHit
  } from '$lib/domain/queries';
  import {
    removeRenameRule,
    renameCharacter,
    renameCollection,
    setKnown,
    setSeen,
    setWorkCollection
  } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { CancelledError, MissingApiKeyError, type MetaHit } from '$lib/meta/tvdb';
  import { getServices, serialize } from '$lib/services';
  import { workKindLabel } from '$lib/sources/urls';
  import { normName } from '$lib/text/normalize';

  type CollectionWork = CollectionView['works'][number];
  type CollectionCharacter = CollectionView['characters'][number];
  type CharacterSpeaker = CollectionCharacter['speakers'][number];
  type WorkSort = 'release' | 'title';
  type RoleSort = 'role' | 'speaker';

  const WORK_SORT_STORAGE_KEY = 'synchroninfo.collection.workSort';
  const ROLE_SORT_STORAGE_KEY = 'synchroninfo.collection.roleSort';
  const COLLAPSED_STORAGE_KEY = 'synchroninfo.collection.collapsed';

  type Collapsible = 'works' | 'missing';

  function readSavedCollapsed(): Record<Collapsible, boolean> {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '{}');
      return { works: raw?.works === true, missing: raw?.missing === true };
    } catch {
      return { works: false, missing: false };
    }
  }

  const dateFormatter = new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  function readSavedWorkSort(): WorkSort {
    try {
      const raw = localStorage.getItem(WORK_SORT_STORAGE_KEY);
      if (raw === 'title' || raw === 'release') return raw;
    } catch {
      // localStorage nicht verfügbar
    }
    return 'release';
  }

  function saveWorkSort(mode: WorkSort): void {
    try {
      localStorage.setItem(WORK_SORT_STORAGE_KEY, mode);
    } catch {
      // ignorieren
    }
  }

  function readSavedRoleSort(): RoleSort {
    try {
      const raw = localStorage.getItem(ROLE_SORT_STORAGE_KEY);
      if (raw === 'role' || raw === 'speaker') return raw;
    } catch {
      // localStorage nicht verfügbar
    }
    return 'role';
  }

  function saveRoleSort(mode: RoleSort): void {
    try {
      localStorage.setItem(ROLE_SORT_STORAGE_KEY, mode);
    } catch {
      // ignorieren
    }
  }

  function compareName(a: string, b: string): number {
    return a.localeCompare(b, 'de', { sensitivity: 'base' });
  }

  function compareTitle(a: CollectionWork, b: CollectionWork): number {
    return a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }) || compareRelease(a, b);
  }

  function formatDateTime(iso: string): string {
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

  const collectionId = $derived.by(() => {
    const raw = page.params.id;
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  });

  let view = $state<CollectionView | null>(null);
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let actionError = $state<string | null>(null);

  // Kollektion umbenennen
  let editingName = $state(false);
  let nameInput = $state('');
  let savingName = $state(false);
  let nameError = $state<string | null>(null);

  // Werk-Sortierung & Aktionen
  let workSort = $state<WorkSort>(readSavedWorkSort());
  let busySeenWorkId = $state<number | null>(null);
  let busyRemoveWorkId = $state<number | null>(null);

  // Lokales Werk hinzufügen
  let addWorkQuery = $state('');
  let addWorkSearching = $state(false);
  let addWorkSearchError = $state<string | null>(null);
  let addWorkRawHits = $state<SearchHit[]>([]);
  let addingWorkId = $state<number | null>(null);

  // Noch nicht importiert (TVDB)
  let cachedMissing = $state<MetaHit[]>([]);
  let missingFetchedAt = $state<string | null>(null);
  let missingComplete = $state(false);
  let missingLoading = $state(false);
  let missingProgress = $state<{ done: number; total: number } | null>(null);
  let liveMissing = $state<MetaHit[]>([]);
  let missingError = $state<string | null>(null);
  // Phase, in der der Fehler auftrat: Laden von TVDB oder Speichern/Neuladen der lokalen Daten.
  let missingErrorPhase = $state<'fetch' | 'store'>('fetch');
  let missingApiKey = $state(false);

  // Rollen: Umbenennen, Zusammenführungen aufheben & „Kenne ich“
  let renamingCharId = $state<number | null>(null);
  let renameCharValue = $state('');
  let renameCharPendingMerge = $state(false);
  let renameCharSaving = $state(false);
  let renameCharError = $state<string | null>(null);
  let mergedNames = $state<{ ruleId: number; fromName: string }[]>([]);
  let mergedNamesError = $state<string | null>(null);
  let confirmUnmergeRule = $state<{ ruleId: number; fromName: string } | null>(null);
  let unmergingRuleId = $state<number | null>(null);
  let mergedNamesSeq = 0;
  let busyKnownKey = $state<string | null>(null);
  let roleSort = $state<RoleSort>(readSavedRoleSort());
  let collapsed = $state<Record<Collapsible, boolean>>(readSavedCollapsed());

  function toggleSection(key: Collapsible) {
    collapsed[key] = !collapsed[key];
    try {
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(collapsed));
    } catch {
      // ignorieren
    }
  }

  // Nach Rolle: Hauptrollen zuerst, sonst alphabetisch (Reihenfolge der Abfrage).
  const sortedCharacters = $derived.by(() => {
    if (!view) return [];
    return [...view.characters].sort((a, b) => Number(b.isMain) - Number(a.isMain));
  });

  // Nach Sprecher: eine Zeile je (Sprecher, Rolle); Rollen ohne Sprecher am Ende.
  const speakerRows = $derived.by(() => {
    if (!view) return [];
    const rows: { ch: CollectionCharacter; sp: CharacterSpeaker | null }[] = [];
    for (const ch of view.characters) {
      if (ch.speakers.length === 0) rows.push({ ch, sp: null });
      for (const sp of ch.speakers) rows.push({ ch, sp });
    }
    return rows.sort((a, b) => {
      if (!a.sp || !b.sp) return a.sp === b.sp ? compareName(a.ch.name, b.ch.name) : a.sp ? -1 : 1;
      return compareName(a.sp.name, b.sp.name) || a.sp.id - b.sp.id || compareName(a.ch.name, b.ch.name);
    });
  });

  function setRoleSort(mode: RoleSort) {
    roleSort = mode;
    saveRoleSort(mode);
  }

  const sortedWorks = $derived.by(() => {
    if (!view) return [];
    const list = [...view.works];
    return list.sort(workSort === 'release' ? compareRelease : compareTitle);
  });
  const collectionWorkIds = $derived(new Set(view ? view.works.map((w) => w.id) : []));
  const addableWorkHits = $derived(addWorkRawHits.filter((h) => !collectionWorkIds.has(h.id)));
  const alreadyInCollectionCount = $derived(addWorkRawHits.length - addableWorkHits.length);
  const hasTvdbRefs = $derived(view ? view.refs.some((r) => r.provider === 'tvdb') : false);
  const displayedMissing = $derived(missingLoading ? liveMissing : cachedMissing);

  const renameMergeTarget = $derived.by(() => {
    if (renamingCharId == null || !view) return null;
    const trimmed = renameCharValue.trim();
    if (!trimmed) return null;
    const targetNorm = normName(trimmed);
    if (!targetNorm) return null;
    return (
      view.characters.find((c) => c.id !== renamingCharId && normName(c.name) === targetNorm) ??
      null
    );
  });

  function setWorkSort(mode: WorkSort) {
    workSort = mode;
    saveWorkSort(mode);
  }

  function providerLabel(provider: string): string {
    return provider === 'tvdb' ? 'TVDB' : provider;
  }

  function missingAddHref(item: MetaHit, colId: number): string {
    const tvdb = `${item.kind}:${encodeURIComponent(item.externalId)}`;
    return `/hinzufuegen?tvdb=${tvdb}&kollektion=${colId}&titel=${encodeURIComponent(item.title)}`;
  }

  let viewSeq = 0;
  async function reloadCollection(id: number): Promise<void> {
    const seq = ++viewSeq;
    const { db } = await getServices();
    const loaded = await getCollectionView(db, id);
    if (seq === viewSeq && collectionId === id) {
      view = loaded;
    }
  }

  let missingSeq = 0;
  async function loadMissing(id: number): Promise<void> {
    if (missingLoading) return;
    const seq = ++missingSeq;
    missingLoading = true;
    missingError = null;
    missingApiKey = false;
    missingProgress = null;
    liveMissing = [];
    missingErrorPhase = 'fetch';
    const isStale = () => seq !== missingSeq || collectionId !== id;
    try {
      const { db, tvdb } = await getServices();
      const lists = await fetchCollectionLists(
        db,
        tvdb,
        id,
        (p) => {
          if (isStale()) return;
          missingProgress = { done: p.done, total: p.total };
          liveMissing = p.missing;
        },
        // Beim Verlassen/Wechsel der Kollektion keine weiteren TVDB-Abfragen starten.
        { cancelled: isStale }
      );
      if (seq !== missingSeq || collectionId !== id) return;
      missingErrorPhase = 'store';
      await serialize(async () => {
        for (const l of lists) {
          await storeListMembers(db, l.listId, l.members);
        }
      });
      if (seq !== missingSeq || collectionId !== id) return;
      const [cached] = await Promise.all([getCachedMissing(db, id), reloadCollection(id)]);
      if (seq !== missingSeq || collectionId !== id) return;
      cachedMissing = cached.items;
      missingFetchedAt = cached.fetchedAt;
      missingComplete = cached.complete;
    } catch (e) {
      if (e instanceof CancelledError || seq !== missingSeq || collectionId !== id) return;
      if (e instanceof MissingApiKeyError) {
        missingApiKey = true;
      } else {
        missingError = errorMessage(e);
      }
    } finally {
      if (seq === missingSeq) {
        missingLoading = false;
        missingProgress = null;
        liveMissing = [];
      }
    }
  }

  $effect(() => {
    const id = collectionId;
    loadError = null;
    actionError = null;
    editingName = false;
    nameInput = '';
    nameError = null;
    addWorkQuery = '';
    addWorkRawHits = [];
    addWorkSearchError = null;
    addWorkSearching = false;
    cachedMissing = [];
    missingFetchedAt = null;
    missingComplete = false;
    missingLoading = false;
    missingProgress = null;
    liveMissing = [];
    missingError = null;
    missingApiKey = false;
    renamingCharId = null;
    renameCharValue = '';
    renameCharPendingMerge = false;
    renameCharError = null;
    mergedNamesSeq += 1;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;

    if (id == null) {
      viewSeq++;
      missingSeq++;
      view = null;
      loading = false;
      return;
    }

    const seq = ++viewSeq;
    loading = true;
    (async () => {
      try {
        const { db } = await getServices();
        const [loaded, cached] = await Promise.all([
          getCollectionView(db, id),
          getCachedMissing(db, id)
        ]);
        if (seq !== viewSeq || collectionId !== id) return;
        view = loaded;
        cachedMissing = cached.items;
        missingFetchedAt = cached.fetchedAt;
        missingComplete = cached.complete;
        loading = false;
      } catch (e) {
        if (seq !== viewSeq || collectionId !== id) return;
        loadError = errorMessage(e);
        view = null;
        loading = false;
      }
    })();

    return () => {
      viewSeq++;
      missingSeq++;
    };
  });

  // Lokale Werke suchen (200 ms Debounce)
  let addSearchSeq = 0;
  $effect(() => {
    const id = collectionId;
    const trimmed = addWorkQuery.trim();
    const seq = ++addSearchSeq;

    if (id == null || trimmed === '') {
      addWorkRawHits = [];
      addWorkSearchError = null;
      addWorkSearching = false;
      return;
    }

    addWorkSearching = true;
    addWorkSearchError = null;
    const timer = setTimeout(async () => {
      try {
        const { db } = await getServices();
        const found = await searchAll(db, trimmed, 50, ['work']);
        if (seq !== addSearchSeq) return;
        addWorkRawHits = found.filter((h) => h.kind === 'work');
      } catch (e) {
        if (seq !== addSearchSeq) return;
        addWorkSearchError = errorMessage(e);
        addWorkRawHits = [];
      } finally {
        if (seq === addSearchSeq) addWorkSearching = false;
      }
    }, 200);

    return () => {
      clearTimeout(timer);
    };
  });

  // ---------- Kollektion umbenennen ----------

  function startEditName() {
    if (!view || savingName) return;
    nameInput = view.name;
    nameError = null;
    editingName = true;
  }

  function cancelEditName() {
    if (savingName) return;
    editingName = false;
    nameInput = '';
    nameError = null;
  }

  async function onSaveName(event: SubmitEvent) {
    event.preventDefault();
    if (collectionId == null || !view || savingName) return;
    const id = collectionId;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      nameError = 'Bitte einen Namen für die Kollektion eingeben.';
      return;
    }
    if (trimmed === view.name) {
      cancelEditName();
      return;
    }

    nameError = null;
    actionError = null;
    savingName = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await renameCollection(db, id, trimmed);
      });
      editingName = false;
      nameInput = '';
      await reloadCollection(id);
    } catch (e) {
      nameError = errorMessage(e);
    } finally {
      savingName = false;
    }
  }

  // ---------- Werke: Gesehen / Entfernen / Hinzufügen ----------

  async function onToggleWorkSeen(
    work: CollectionWork,
    event: Event & { currentTarget: HTMLInputElement }
  ) {
    if (collectionId == null || busySeenWorkId != null || busyRemoveWorkId != null) return;
    const input = event.currentTarget;
    const nextSeen = input.checked;
    const id = collectionId;
    actionError = null;
    busySeenWorkId = work.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setSeen(db, work.id, nextSeen);
      });
      await reloadCollection(id);
    } catch (e) {
      input.checked = !nextSeen;
      actionError = errorMessage(e);
    } finally {
      busySeenWorkId = null;
    }
  }

  async function onRemoveWork(work: CollectionWork) {
    if (collectionId == null || busySeenWorkId != null || busyRemoveWorkId != null) return;
    const id = collectionId;
    actionError = null;
    busyRemoveWorkId = work.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setWorkCollection(db, work.id, null);
      });
      if (renamingCharId != null) {
        resetRenameCharEditor();
      }
      await reloadCollection(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyRemoveWorkId = null;
    }
  }

  async function onAddExistingWork(hit: SearchHit) {
    if (collectionId == null || addingWorkId != null) return;
    const id = collectionId;
    actionError = null;
    addingWorkId = hit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setWorkCollection(db, hit.id, id);
      });
      await reloadCollection(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      addingWorkId = null;
    }
  }

  // ---------- Rollen: Umbenennen, Zusammenführungen aufheben & „Kenne ich“ ----------

  function resetRenameCharEditor() {
    mergedNamesSeq += 1;
    renamingCharId = null;
    renameCharValue = '';
    renameCharPendingMerge = false;
    renameCharError = null;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;
  }

  function startRenameChar(ch: CollectionCharacter) {
    if (renameCharSaving || unmergingRuleId != null) return;
    const seq = ++mergedNamesSeq;
    renamingCharId = ch.id;
    renameCharValue = ch.name;
    renameCharPendingMerge = false;
    renameCharError = null;
    mergedNames = [];
    mergedNamesError = null;
    confirmUnmergeRule = null;

    (async () => {
      try {
        const { db } = await getServices();
        const list = await listMergedNames(db, ch.id);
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

  function cancelRenameChar() {
    if (renameCharSaving || unmergingRuleId != null) return;
    resetRenameCharEditor();
  }

  async function executeRenameChar(ch: CollectionCharacter, newName: string) {
    if (collectionId == null || renameCharSaving || unmergingRuleId != null) return;
    const id = collectionId;
    renameCharError = null;
    actionError = null;
    renameCharSaving = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await renameCharacter(db, ch.id, newName);
      });
      await reloadCollection(id);
      resetRenameCharEditor();
    } catch (e) {
      renameCharError = errorMessage(e);
    } finally {
      renameCharSaving = false;
    }
  }

  async function onSubmitRenameChar(event: SubmitEvent, ch: CollectionCharacter) {
    event.preventDefault();
    if (renameCharSaving || unmergingRuleId != null) return;
    const trimmed = renameCharValue.trim();
    if (!trimmed) {
      renameCharError = 'Bitte einen Rollennamen eingeben.';
      return;
    }
    if (trimmed === ch.name) {
      cancelRenameChar();
      return;
    }
    if (renameMergeTarget != null && !renameCharPendingMerge) {
      renameCharPendingMerge = true;
      return;
    }
    await executeRenameChar(ch, trimmed);
  }

  async function onRemoveRenameRule(item: { ruleId: number; fromName: string }) {
    if (collectionId == null || unmergingRuleId != null || renameCharSaving) return;
    const id = collectionId;
    renameCharError = null;
    actionError = null;
    unmergingRuleId = item.ruleId;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await removeRenameRule(db, item.ruleId);
      });
      await reloadCollection(id);
      resetRenameCharEditor();
    } catch (e) {
      renameCharError = errorMessage(e);
    } finally {
      unmergingRuleId = null;
    }
  }

  /** Formatiert Details und Notiz für einen Werkeintrag in der Rollentabelle. */
  function workDetailText(work: CharacterSpeaker['works'][number]): string | null {
    const parts: string[] = [];
    if (work.details.length > 0) parts.push(work.details.join(' · '));
    if (work.note != null) parts.push(`Notiz: ${work.note}`);
    return parts.length > 0 ? parts.join(' — ') : null;
  }

  async function onToggleKnown(ch: CollectionCharacter, sp: CharacterSpeaker) {
    if (collectionId == null || busyKnownKey != null) return;
    const id = collectionId;
    const key = `${ch.id}:${sp.id}`;
    actionError = null;
    busyKnownKey = key;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setKnown(db, ch.id, sp.id, !sp.known);
      });
      await reloadCollection(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyKnownKey = null;
    }
  }
</script>

{#if loadError}
  <div class="error-box" role="alert">
    <strong>Fehler beim Laden:</strong> {loadError}
  </div>
  <p><a href="/">Zurück zur Suche</a></p>
{:else if loading}
  <p class="muted">Lade Kollektion …</p>
{:else if !view}
  <div class="notice-box">
    <p><strong>Kollektion nicht gefunden.</strong></p>
    <p><a href="/">Zurück zur Suche</a></p>
  </div>
{:else}
  <!-- Kopf -->
  <section class="panel collection-header">
    {#if editingName}
      <form class="inline-form" onsubmit={onSaveName}>
        <label class="sr-only" for="collection-name-input">Name der Kollektion</label>
        <input
          id="collection-name-input"
          type="text"
          bind:value={nameInput}
          onkeydown={(e) => {
            if (e.key === 'Escape') cancelEditName();
          }}
          disabled={savingName}
        />
        <button type="submit" class="sm primary" disabled={savingName}>
          {savingName ? 'Speichere …' : 'Speichern'}
        </button>
        <button type="button" class="sm" onclick={cancelEditName} disabled={savingName}>
          Abbrechen
        </button>
      </form>
      {#if nameError}
        <div class="error-box" role="alert">{nameError}</div>
      {/if}
    {:else}
      <div class="title-row">
        <h1>{view.name}</h1>
        <button type="button" class="sm" onclick={startEditName}>Umbenennen</button>
      </div>
    {/if}

    {#if view.refs.length > 0}
      <div class="refs-line">
        <span class="muted small">Externe Referenzen:</span>
        {#each view.refs as ref (`${ref.provider}:${ref.externalId}`)}
          <span class="badge">
            {providerLabel(ref.provider)}: {ref.name}
            <span class="mono">#{ref.externalId}</span>
          </span>
        {/each}
      </div>
    {/if}
  </section>

  {#if actionError}
    <div class="error-box" role="alert">
      <strong>Fehler:</strong> {actionError}
    </div>
  {/if}

  <!-- Werke -->
  <section class="section">
    <div class="section-heading works-head">
      <h2 class="section-title">
        <button
          type="button"
          class="collapse-toggle"
          aria-expanded={!collapsed.works}
          onclick={() => toggleSection('works')}
        >
          <span class="chevron" class:is-collapsed={collapsed.works} aria-hidden="true">▾</span>
          Werke
        </button> <span class="badge num">{view.works.length}</span>
      </h2>
      {#if view.works.length > 0}
        <div class="sort-toggle" role="group" aria-label="Werke sortieren">
          <span class="muted small">Sortierung:</span>
          <button
            type="button"
            class="sm"
            class:primary={workSort === 'release'}
            aria-pressed={workSort === 'release'}
            onclick={() => setWorkSort('release')}
          >
            Erscheinungsdatum
          </button>
          <button
            type="button"
            class="sm"
            class:primary={workSort === 'title'}
            aria-pressed={workSort === 'title'}
            onclick={() => setWorkSort('title')}
          >
            Titel
          </button>
        </div>
      {/if}
    </div>

    {#if !collapsed.works}

    {#if view.works.length === 0}
      <p class="muted">Diese Kollektion enthält noch keine Werke.</p>
    {:else}
      <table class="works-table">
        <thead>
          <tr>
            <th>Titel</th>
            <th class="col-year">Jahr</th>
            <th class="col-seen">Gesehen</th>
            <th class="col-actions">Aktionen</th>
          </tr>
        </thead>
        <tbody>
          {#each sortedWorks as w (w.id)}
            {@const anyWorkBusy = busySeenWorkId != null || busyRemoveWorkId != null}
            {@const removingThis = busyRemoveWorkId === w.id}
            <tr>
              <td>
                <div class="work-title-line">
                  <a href={`/werk/${w.id}`}>{w.title}</a>
                  <span class="badge">{workKindLabel(w.type)}</span>
                </div>
                {#if w.mappingCount === 0}
                  <div class="muted small">keine Quelle zugeordnet</div>
                {/if}
                {#if w.lastError}
                  <div class="inline-error small" role="alert">Fehler: {w.lastError}</div>
                {/if}
              </td>
              <td
                class="col-year muted num"
                title={formatReleaseDate(w.releaseDate) ?? undefined}
              >
                {w.year ?? '–'}
              </td>
              <td class="col-seen">
                <label class="seen-check">
                  <input
                    type="checkbox"
                    checked={w.seen}
                    onchange={(e) => onToggleWorkSeen(w, e)}
                    disabled={anyWorkBusy}
                  />
                  <span>{w.seen ? 'Ja' : 'Nein'}</span>
                </label>
              </td>
              <td class="col-actions">
                <button
                  type="button"
                  class="sm danger"
                  onclick={() => onRemoveWork(w)}
                  disabled={anyWorkBusy}
                >
                  {removingThis ? 'Entferne …' : 'Entfernen'}
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}

    <!-- Lokales Werk hinzufügen -->
    <div class="panel add-work-box">
      <div class="add-work-head">
        <label for="add-local-work">Werk hinzufügen</label>
        <span class="muted small">Lokales Werk dieser Kollektion zuordnen</span>
      </div>
      <div class="row">
        <input
          id="add-local-work"
          type="search"
          bind:value={addWorkQuery}
          placeholder="Nach lokalem Werk suchen …"
        />
        {#if addWorkQuery}
          <button type="button" class="sm" onclick={() => (addWorkQuery = '')}>Leeren</button>
        {/if}
      </div>

      {#if addWorkSearchError}
        <div class="error-box" role="alert">{addWorkSearchError}</div>
      {:else if addWorkQuery.trim() !== ''}
        {#if addWorkSearching && addWorkRawHits.length === 0}
          <p class="muted small">Suche …</p>
        {:else if addableWorkHits.length === 0}
          <p class="muted small">
            {#if alreadyInCollectionCount > 0}
              Alle gefundenen Werke sind bereits in dieser Kollektion.
            {:else}
              Keine passenden lokalen Werke gefunden.
            {/if}
          </p>
        {:else}
          <table class="add-work-results">
            <tbody>
              {#each addableWorkHits as hit (hit.id)}
                <tr>
                  <td><a href={`/werk/${hit.id}`}>{hit.label}</a></td>
                  <td class="col-year muted num">{hit.sub ?? '–'}</td>
                  <td class="col-actions">
                    <button
                      type="button"
                      class="sm primary"
                      onclick={() => onAddExistingWork(hit)}
                      disabled={addingWorkId != null}
                    >
                      {addingWorkId === hit.id ? 'Füge hinzu …' : 'Hinzufügen'}
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {/if}
    </div>
    {/if}
  </section>

  <!-- Noch nicht importiert -->
  <section class="section">
    <div class="section-heading missing-head">
      <h2 class="section-title">
        <button
          type="button"
          class="collapse-toggle"
          aria-expanded={!collapsed.missing}
          onclick={() => toggleSection('missing')}
        >
          <span class="chevron" class:is-collapsed={collapsed.missing} aria-hidden="true">▾</span>
          Noch nicht importiert
        </button>
        {#if hasTvdbRefs && (missingLoading || missingComplete || cachedMissing.length > 0)}
          <span class="badge num">{displayedMissing.length}</span>
        {/if}
      </h2>
      {#if hasTvdbRefs}
        <div class="missing-controls">
          {#if missingFetchedAt}
            <span class="muted small num">Stand: {formatDateTime(missingFetchedAt)}</span>
          {/if}
          <button
            type="button"
            class="sm"
            onclick={() => {
              if (view) void loadMissing(view.id);
            }}
            disabled={missingLoading}
          >
            {missingLoading ? 'Lade …' : missingComplete ? 'Neu laden' : 'Prüfen'}
          </button>
        </div>
      {/if}
    </div>

    {#if !collapsed.missing}

    {#if missingApiKey}
      <div class="notice-box" role="alert">
        TVDB-API-Key fehlt – zum Laden fehlender Einträge bitte in den
        <a href="/einstellungen">Einstellungen</a> hinterlegen.
      </div>
    {:else if missingError}
      <div class="error-box" role="alert">
        <strong>{missingErrorPhase === 'store' ? 'Fehler beim Speichern' : 'Fehler beim Laden von TVDB'}:</strong>
        {missingError}
      </div>
    {/if}

    {#if missingLoading}
      <div class="missing-progress" role="status" aria-live="polite">
        <span class="muted small num">
          {#if missingProgress && missingProgress.total > 0}
            Lade von TVDB … {missingProgress.done} / {missingProgress.total}
          {:else}
            Lade TVDB-Liste …
          {/if}
        </span>
        {#if missingProgress && missingProgress.total > 0}
          <progress value={missingProgress.done} max={missingProgress.total}></progress>
        {/if}
      </div>
    {/if}

    {#if !hasTvdbRefs}
      <p class="muted">Keine TVDB-Liste mit dieser Kollektion verknüpft.</p>
    {:else if displayedMissing.length > 0}
      <table class="missing-table">
        <thead>
          <tr>
            <th>Titel</th>
            <th class="col-year">Jahr</th>
            <th class="col-actions">Aktion</th>
          </tr>
        </thead>
        <tbody>
          {#each displayedMissing as item (`${item.kind}:${item.externalId}`)}
            <tr>
              <td>
                <div class="work-title-line">
                  <span>{item.title}</span>
                  <span class="badge">{item.kind === 'movie' ? 'Film' : 'Serie'}</span>
                </div>
                {#if item.originalTitle}
                  <div class="muted small">{item.originalTitle}</div>
                {/if}
              </td>
              <td
                class="col-year muted num"
                title={formatReleaseDate(item.releaseDate ?? null) ?? undefined}
              >
                {item.year ?? '–'}
              </td>
              <td class="col-actions">
                <a class="btn btn-sm" href={missingAddHref(item, view.id)}>Hinzufügen</a>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else if !missingLoading && !missingComplete && !missingError && !missingApiKey}
      <p class="muted">
        Mit „Prüfen“ wird die verknüpfte TVDB-Liste abgefragt (das kann bei langen Listen etwas dauern).
      </p>
    {:else if !missingLoading && missingComplete}
      <p class="muted">
        Alle Einträge der verknüpften TVDB-Liste sind bereits lokal vorhanden.
      </p>
    {/if}
    {/if}
  </section>

  <!-- Rollen -->
  <section class="section">
    <div class="section-heading works-head">
      <h2 class="section-title">
        Rollen <span class="badge num">{view.characters.length}</span>
      </h2>
      {#if view.characters.length > 0}
        <div class="sort-toggle" role="group" aria-label="Rollen sortieren">
          <span class="muted small">Sortierung:</span>
          <button
            type="button"
            class="sm"
            class:primary={roleSort === 'role'}
            aria-pressed={roleSort === 'role'}
            onclick={() => setRoleSort('role')}
          >
            Rolle
          </button>
          <button
            type="button"
            class="sm"
            class:primary={roleSort === 'speaker'}
            aria-pressed={roleSort === 'speaker'}
            onclick={() => setRoleSort('speaker')}
          >
            Sprecher
          </button>
        </div>
      {/if}
    </div>

    {#snippet roleCell(ch: CollectionCharacter)}
      {#if renamingCharId === ch.id}
        <form class="rename-form" onsubmit={(e) => onSubmitRenameChar(e, ch)}>
          <input
            type="text"
            bind:value={renameCharValue}
            aria-label="Neuer Rollenname"
            oninput={() => {
              renameCharPendingMerge = false;
              renameCharError = null;
            }}
            onkeydown={(e) => {
              if (e.key === 'Escape') cancelRenameChar();
            }}
            disabled={renameCharSaving || unmergingRuleId != null}
          />
          {#if renameMergeTarget && renameCharPendingMerge}
            <button
              type="submit"
              class="sm primary"
              disabled={renameCharSaving || unmergingRuleId != null}
            >
              {renameCharSaving ? 'Führe zusammen …' : 'Wirklich zusammenführen'}
            </button>
          {:else}
            <button
              type="submit"
              class="sm primary"
              disabled={renameCharSaving || unmergingRuleId != null}
            >
              {renameCharSaving ? 'Speichere …' : 'Speichern'}
            </button>
          {/if}
          <button
            type="button"
            class="sm"
            onclick={cancelRenameChar}
            disabled={renameCharSaving || unmergingRuleId != null}
          >
            Abbrechen
          </button>
        </form>
        {#if renameMergeTarget}
          <div class="notice-box merge-hint small" role="alert">
            <strong>Hinweis:</strong> Die Rolle „{renameMergeTarget.name}“ existiert in
            dieser Kollektion bereits. Durch das Umbenennen werden beide Rollen
            zusammengeführt.
          </div>
        {/if}
        {#if renameCharError}
          <div class="inline-error small" role="alert">{renameCharError}</div>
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
                          renameCharError = null;
                        }}
                        disabled={unmergingRuleId != null || renameCharSaving}
                      >
                        trennen
                      </button>
                    {/if}
                  </div>
                  {#if confirmUnmergeRule?.ruleId === item.ruleId}
                    <div class="notice-box merged-confirm" role="alert">
                      <p>
                        „{item.fromName}“ wieder als eigene Rolle trennen? „Kenne ich“ bleibt bei der Rolle
                        „{ch.name}“, die ihren Namen behält. Getrennt werden nur Einträge, die in der Quelle genau „{item.fromName}“ heißen.
                      </p>
                      <div class="row">
                        <button
                          type="button"
                          class="sm danger"
                          onclick={() => onRemoveRenameRule(item)}
                          disabled={unmergingRuleId != null || renameCharSaving}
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
          {#if ch.isMain}
            <span class="main-mark" title="Hauptrolle" aria-label="Hauptrolle" role="img"
              ><Icon name="star-filled" size={12} /></span
            >
          {/if}
          <span class="role-name" class:is-main={ch.isMain}>{ch.name}</span>
          <button
            type="button"
            class="icon-btn icon-rename"
            title="Rolle umbenennen"
            aria-label={`Rolle „${ch.name}“ umbenennen`}
            onclick={() => startRenameChar(ch)}
            disabled={renameCharSaving || unmergingRuleId != null}
          >
            <Icon name="pencil" size={13} />
          </button>
        </div>
      {/if}
    {/snippet}

    {#snippet speakerCell(ch: CollectionCharacter, sp: CharacterSpeaker)}
      <div class="speaker-cell">
        <a href={`/sprecher/${sp.id}`}>{sp.name}</a>
        <button
          type="button"
          class="icon-btn icon-known"
          class:is-active={sp.known}
          aria-pressed={sp.known}
          title={sp.known ? 'Kenne ich – Markierung entfernen' : 'Als „Kenne ich“ markieren'}
          aria-label={sp.known
            ? `${sp.name} als ${ch.name}: Kenne ich – Markierung entfernen`
            : `${sp.name} als ${ch.name} als „Kenne ich“ markieren`}
          onclick={() => onToggleKnown(ch, sp)}
          disabled={busyKnownKey != null}
        >
          <Icon name={sp.known ? 'star-filled' : 'star'} size={14} />
        </button>
      </div>
    {/snippet}

    {#snippet worksCell(sp: CharacterSpeaker)}
      {@const workItems = sp.works.map((w) => ({ work: w, detail: workDetailText(w) }))}
      {@const stackWorks = workItems.length > 1 && workItems.some((item) => item.detail != null)}
      {#if workItems.length === 0}
        <span class="muted">–</span>
      {:else if stackWorks}
        <ul class="work-list">
          {#each workItems as { work: w, detail } (w.id)}
            <li>
              <a href={`/werk/${w.id}`}>{w.title}</a
              >{#if w.year != null}&nbsp;<span class="muted num">({w.year})</span>{/if}{#if detail != null}&nbsp;<span class="muted small">– {detail}</span>{/if}
            </li>
          {/each}
        </ul>
      {:else}
        {#each workItems as { work: w, detail }, i (w.id)}
          {#if i > 0}{', '}{/if}<a href={`/werk/${w.id}`}>{w.title}</a
          >{#if w.year != null}&nbsp;<span class="muted num">({w.year})</span>{/if}{#if detail != null}&nbsp;<span class="muted small">– {detail}</span>{/if}
        {/each}
      {/if}
    {/snippet}

    {#if view.characters.length === 0}
      <p class="muted">Noch keine Rollen in dieser Kollektion vorhanden.</p>
    {:else if roleSort === 'speaker'}
      <table class="roles-table">
        <thead>
          <tr>
            <th>Sprecher</th>
            <th>Rolle</th>
            <th>Werke</th>
          </tr>
        </thead>
        <tbody>
          {#each speakerRows as row (`${row.ch.id}:${row.sp?.id ?? 0}`)}
            <tr>
              <td class="col-speaker">
                {#if row.sp}{@render speakerCell(row.ch, row.sp)}{:else}<span class="muted">–</span>{/if}
              </td>
              <td class="col-role">{@render roleCell(row.ch)}</td>
              <td>{#if row.sp}{@render worksCell(row.sp)}{:else}<span class="muted">–</span>{/if}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <table class="roles-table">
        <thead>
          <tr>
            <th>Rolle</th>
            <th>Sprecher</th>
            <th>Werke</th>
          </tr>
        </thead>
        <tbody>
          {#each sortedCharacters as ch (ch.id)}
            {#if ch.speakers.length === 0}
              <tr>
                <td class="col-role">{@render roleCell(ch)}</td>
                <td class="col-speaker"><span class="muted">–</span></td>
                <td><span class="muted">–</span></td>
              </tr>
            {:else}
              {#each ch.speakers as sp, idx (sp.id)}
                <tr
                  class:char-multi-start={idx === 0 && ch.speakers.length > 1}
                  class:char-has-next={idx < ch.speakers.length - 1}
                >
                  {#if idx === 0}
                    <td
                      class="col-role"
                      rowspan={ch.speakers.length > 1 ? ch.speakers.length : undefined}
                    >
                      {@render roleCell(ch)}
                    </td>
                  {/if}
                  <td class="col-speaker">{@render speakerCell(ch, sp)}</td>
                  <td>{@render worksCell(sp)}</td>
                </tr>
              {/each}
            {/if}
          {/each}
        </tbody>
      </table>
    {/if}
  </section>
{/if}

<style>
  .collection-header {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .title-row {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    flex-wrap: wrap;
  }

  .title-row h1 {
    margin: 0;
  }

  .inline-form {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .inline-form input[type='text'] {
    flex: 1 1 220px;
    max-width: 420px;
  }

  .refs-line {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .small {
    font-size: 0.85rem;
  }

  .inline-error {
    color: var(--danger);
    margin-top: 0.2rem;
  }

  .works-head,
  .missing-head {
    align-items: center;
    flex-wrap: wrap;
    padding-bottom: 0.35rem;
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

  .section-title {
    margin: 0;
    font-size: inherit;
    font-weight: inherit;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .sort-toggle,
  .missing-controls {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .missing-progress {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-bottom: 0.5rem;
    flex-wrap: wrap;
  }

  .missing-progress progress {
    width: 180px;
    height: 0.45rem;
    accent-color: var(--accent);
  }

  .work-title-line {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-wrap: wrap;
  }

  .col-year {
    width: 5rem;
    white-space: nowrap;
  }

  .col-seen {
    width: 6.5rem;
    white-space: nowrap;
  }

  .col-actions {
    width: 1%;
    white-space: nowrap;
    text-align: right;
  }

  .seen-check {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-weight: 400;
    cursor: pointer;
    user-select: none;
  }

  .add-work-box {
    margin-top: 0.7rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .add-work-head {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .add-work-box input[type='search'] {
    flex: 1 1 260px;
    min-width: 0;
  }

  .add-work-results {
    margin-top: 0.15rem;
  }

  .col-role {
    min-width: 180px;
  }

  .col-speaker {
    min-width: 160px;
    white-space: nowrap;
  }

  .role-cell,
  .speaker-cell {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .main-mark {
    display: inline-flex;
    color: var(--accent);
  }

  .role-name.is-main {
    font-weight: 600;
  }

  .roles-table tr.char-multi-start td.col-role {
    background: var(--surface);
  }

  .roles-table tr.char-has-next td:not(.col-role) {
    border-bottom: 1px dotted var(--border-subtle);
  }

  .rename-form {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-wrap: wrap;
  }

  .rename-form input[type='text'] {
    flex: 1 1 150px;
    min-width: 120px;
    padding: 0.2rem 0.45rem;
  }

  .merge-hint {
    margin: 0.4rem 0 0;
    padding: 0.45rem 0.65rem;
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

  .work-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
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

  button.icon-known {
    opacity: 0.55;
  }

  button.icon-known.is-active {
    color: var(--star-known);
    opacity: 1;
  }

  button.icon-btn.is-active:disabled {
    opacity: 0.35;
  }

  button.icon-known:hover:not(:disabled) {
    color: var(--star-known);
    opacity: 1;
  }

  button.icon-rename {
    opacity: 0.6;
  }

  button.icon-rename:hover:not(:disabled) {
    color: var(--text);
    opacity: 1;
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
