<script lang="ts">
  import { page } from '$app/state';
  import { fetchCollectionLists, getCachedMissing, storeListMembers } from '$lib/domain/listcache';
  import {
    compareRelease,
    getCollectionView,
    searchAll,
    type CollectionView,
    type SearchHit
  } from '$lib/domain/queries';
  import {
    renameCharacter,
    renameCollection,
    setKnown,
    setSeen,
    setWorkCollection
  } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { MissingApiKeyError, type MetaHit } from '$lib/meta/tvdb';
  import { getServices, serialize } from '$lib/services';
  import { workKindLabel } from '$lib/sources/urls';
  import { normName } from '$lib/text/normalize';

  type CollectionWork = CollectionView['works'][number];
  type CollectionCharacter = CollectionView['characters'][number];
  type CharacterSpeaker = CollectionCharacter['speakers'][number];

  /** Alle Werke einer Rolle (Vereinigung der Werke aller Sprecher), in Erscheinungsreihenfolge. */
  function characterWorks(ch: CollectionCharacter) {
    const byId = new Map(ch.speakers.flatMap((sp) => sp.works).map((w) => [w.id, w]));
    return [...byId.values()].sort(compareRelease);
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

  // Werk-Aktionen
  let busySeenWorkId = $state<number | null>(null);
  let busyRemoveWorkId = $state<number | null>(null);

  // Lokales Werk hinzufügen
  let addWorkQuery = $state('');
  let addWorkSearching = $state(false);
  let addWorkSearchError = $state<string | null>(null);
  let addWorkRawHits = $state<SearchHit[]>([]);
  let addingWorkId = $state<number | null>(null);

  // Noch nicht importiert (TVDB)
  let missingLoading = $state(false);
  let missingChecked = $state(false);
  let missingItems = $state<MetaHit[]>([]);
  let missingError = $state<string | null>(null);
  let missingApiKey = $state(false);

  // Rollen: Umbenennen & „Kenne ich“
  let renamingCharId = $state<number | null>(null);
  let renameCharValue = $state('');
  let renameCharPendingMerge = $state(false);
  let renameCharSaving = $state(false);
  let renameCharError = $state<string | null>(null);
  let busyKnownKey = $state<string | null>(null);

  const collectionWorkIds = $derived(new Set(view ? view.works.map((w) => w.id) : []));
  const addableWorkHits = $derived(addWorkRawHits.filter((h) => !collectionWorkIds.has(h.id)));
  const alreadyInCollectionCount = $derived(addWorkRawHits.length - addableWorkHits.length);
  const hasTvdbRefs = $derived(view ? view.refs.some((r) => r.provider === 'tvdb') : false);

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
    const seq = ++missingSeq;
    missingLoading = true;
    missingError = null;
    missingApiKey = false;
    missingChecked = true;
    try {
      const { db, tvdb } = await getServices();
      const lists = await fetchCollectionLists(db, tvdb, id);
      await serialize(async () => {
        for (const l of lists) await storeListMembers(db, l.listId, l.members);
      });
      const { items } = await getCachedMissing(db, id);
      if (seq !== missingSeq || collectionId !== id) return;
      missingItems = items;
    } catch (e) {
      if (seq !== missingSeq || collectionId !== id) return;
      missingItems = [];
      if (e instanceof MissingApiKeyError) {
        missingApiKey = true;
      } else {
        missingError = errorMessage(e);
      }
    } finally {
      if (seq === missingSeq) missingLoading = false;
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
    missingItems = [];
    missingError = null;
    missingApiKey = false;
    missingChecked = false;
    renamingCharId = null;
    renameCharValue = '';
    renameCharPendingMerge = false;
    renameCharError = null;

    if (id == null) {
      viewSeq++;
      missingSeq++;
      view = null;
      loading = false;
      missingLoading = false;
      return;
    }

    const seq = ++viewSeq;
    loading = true;
    (async () => {
      try {
        const { db } = await getServices();
        const loaded = await getCollectionView(db, id);
        if (seq !== viewSeq) return;
        view = loaded;
        loading = false;
      } catch (e) {
        if (seq !== viewSeq) return;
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
        renamingCharId = null;
        renameCharValue = '';
        renameCharPendingMerge = false;
        renameCharError = null;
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

  // ---------- Rollen: Umbenennen & „Kenne ich“ ----------

  function startRenameChar(ch: CollectionCharacter) {
    if (renameCharSaving) return;
    renamingCharId = ch.id;
    renameCharValue = ch.name;
    renameCharPendingMerge = false;
    renameCharError = null;
  }

  function cancelRenameChar() {
    if (renameCharSaving) return;
    renamingCharId = null;
    renameCharValue = '';
    renameCharPendingMerge = false;
    renameCharError = null;
  }

  async function executeRenameChar(ch: CollectionCharacter, newName: string) {
    if (collectionId == null || renameCharSaving) return;
    const id = collectionId;
    renameCharError = null;
    actionError = null;
    renameCharSaving = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await renameCharacter(db, ch.id, newName);
      });
      renamingCharId = null;
      renameCharValue = '';
      renameCharPendingMerge = false;
      await reloadCollection(id);
    } catch (e) {
      renameCharError = errorMessage(e);
    } finally {
      renameCharSaving = false;
    }
  }

  async function onSubmitRenameChar(event: SubmitEvent, ch: CollectionCharacter) {
    event.preventDefault();
    if (renameCharSaving) return;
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
    <h2 class="section-heading">
      <span>Werke <span class="badge num">{view.works.length}</span></span>
    </h2>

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
          {#each view.works as w (w.id)}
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
              <td class="col-year muted num">{w.year ?? '–'}</td>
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
  </section>

  <!-- Noch nicht importiert -->
  <section class="section">
    <div class="section-heading">
      <span>
        Noch nicht importiert
        {#if missingChecked && !missingLoading && !missingError && !missingApiKey}
          <span class="badge num">{missingItems.length}</span>
        {/if}
      </span>
      {#if hasTvdbRefs}
        <button
          type="button"
          class="sm"
          onclick={() => {
            if (view) void loadMissing(view.id);
          }}
          disabled={missingLoading}
        >
          {missingLoading ? 'Lade …' : missingChecked ? 'Neu laden' : 'Prüfen'}
        </button>
      {/if}
    </div>

    {#if !missingChecked && !missingLoading}
      <p class="muted">
        {#if hasTvdbRefs}
          Mit „Prüfen“ wird die verknüpfte TVDB-Liste abgefragt (das kann bei langen Listen etwas dauern).
        {:else}
          Keine TVDB-Liste mit dieser Kollektion verknüpft.
        {/if}
      </p>
    {:else if missingLoading}
      <p class="muted">Lade noch nicht importierte Einträge von TVDB …</p>
    {:else if missingApiKey}
      <div class="notice-box" role="alert">
        TVDB-API-Key fehlt – zum Laden fehlender Einträge bitte in den
        <a href="/einstellungen">Einstellungen</a> hinterlegen.
      </div>
    {:else if missingError}
      <div class="error-box" role="alert">
        <strong>Fehler beim Laden von TVDB:</strong> {missingError}
      </div>
    {:else if missingItems.length === 0}
      <p class="muted">
        {#if hasTvdbRefs}
          Alle Einträge der verknüpften TVDB-Liste sind bereits lokal vorhanden.
        {:else}
          Keine TVDB-Liste mit dieser Kollektion verknüpft.
        {/if}
      </p>
    {:else}
      <table class="missing-table">
        <thead>
          <tr>
            <th>Titel</th>
            <th class="col-year">Jahr</th>
            <th class="col-actions">Aktion</th>
          </tr>
        </thead>
        <tbody>
          {#each missingItems as item (`${item.kind}:${item.externalId}`)}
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
              <td class="col-year muted num">{item.year ?? '–'}</td>
              <td class="col-actions">
                <a class="btn btn-sm" href={missingAddHref(item, view.id)}>Hinzufügen</a>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </section>

  <!-- Rollen -->
  <section class="section">
    <h2 class="section-heading">
      <span>Rollen <span class="badge num">{view.characters.length}</span></span>
    </h2>

    {#if view.characters.length === 0}
      <p class="muted">Noch keine Rollen in dieser Kollektion vorhanden.</p>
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
          {#each view.characters as ch (ch.id)}
            <tr>
              <td class="col-role">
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
                      disabled={renameCharSaving}
                    />
                    {#if renameMergeTarget && renameCharPendingMerge}
                      <button type="submit" class="sm primary" disabled={renameCharSaving}>
                        {renameCharSaving ? 'Führe zusammen …' : 'Wirklich zusammenführen'}
                      </button>
                    {:else}
                      <button type="submit" class="sm primary" disabled={renameCharSaving}>
                        {renameCharSaving ? 'Speichere …' : 'Speichern'}
                      </button>
                    {/if}
                    <button
                      type="button"
                      class="sm"
                      onclick={cancelRenameChar}
                      disabled={renameCharSaving}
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
                {:else}
                  <div class="role-cell">
                    <span>{ch.name}</span>
                    <button
                      type="button"
                      class="sm"
                      onclick={() => startRenameChar(ch)}
                      disabled={renameCharSaving}
                    >
                      Umbenennen
                    </button>
                  </div>
                {/if}
              </td>
              <td>
                {#if ch.speakers.length === 0}
                  <span class="muted">–</span>
                {:else}
                  <div class="speaker-list">
                    {#each ch.speakers as sp (sp.id)}
                      <div class="speaker-item">
                        <a href={`/sprecher/${sp.id}`}>{sp.name}</a>
                        <button
                          type="button"
                          class="sm"
                          class:active-known={sp.known}
                          aria-pressed={sp.known}
                          onclick={() => onToggleKnown(ch, sp)}
                          disabled={busyKnownKey != null}
                        >
                          {sp.known ? '★ Kenne ich' : 'Kenne ich'}
                        </button>
                      </div>
                    {/each}
                  </div>
                {/if}
              </td>
              <td>
                {#if characterWorks(ch).length === 0}
                  <span class="muted">–</span>
                {:else}
                  {#each characterWorks(ch) as w, i (w.id)}
                    {#if i > 0}, {/if}<a href={`/werk/${w.id}`}>{w.title}</a
                    >{#if w.year != null}&nbsp;<span class="muted num">({w.year})</span>{/if}
                  {/each}
                {/if}
              </td>
            </tr>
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
    min-width: 200px;
  }

  .role-cell {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    flex-wrap: wrap;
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

  .speaker-list {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .speaker-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  button.active-known {
    background: var(--ok-bg);
    border-color: var(--ok-border);
    color: var(--ok);
  }

  button.active-known:hover:not(:disabled) {
    background: var(--ok-bg);
    color: var(--ok);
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
