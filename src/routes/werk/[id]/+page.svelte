<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import { importMapping, refreshWork, type ImportResult } from '$lib/domain/importer';
  import { getWorkView, listCollections, type WorkView } from '$lib/domain/queries';
  import {
    addManualCredit,
    addMapping,
    createCollection,
    deleteManualCredit,
    deleteWork,
    removeMapping,
    renameCharacter,
    setCreditOverride,
    setKnown,
    setMyVersion,
    setReleaseDate,
    setSeen,
    setWorkCollection
  } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { getServices, serialize } from '$lib/services';
  import { parseSynchronkarteiUrl, sourceLabel, workKindLabel } from '$lib/sources/urls';

  type WorkCredit = WorkView['credits'][number];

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

  // Einzelne Ladezustände
  let busySeen = $state(false);
  let refreshing = $state(false);
  let addingUrl = $state(false);
  let busyMappingId = $state<number | null>(null);
  let busyMyVersion = $state(false);
  let myVersionRev = $state(0);
  let busyCreditId = $state<number | null>(null);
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

  // Rolle umbenennen (Inline)
  let renamingCreditId = $state<number | null>(null);
  let renameValue = $state('');
  let renameSaving = $state(false);
  let renameError = $state<string | null>(null);

  // Manuelle Besetzung hinzufügen
  let manualRole = $state('');
  let manualSpeaker = $state('');
  let manualIsMain = $state(false);
  let addingManualCredit = $state(false);
  let manualCreditError = $state<string | null>(null);

  // Werk löschen
  let confirmDeleteWork = $state(false);

  const visibleCredits = $derived(view ? view.credits.filter((c) => !c.hidden) : []);
  const hiddenCredits = $derived(view ? view.credits.filter((c) => c.hidden) : []);
  const isSeen = $derived(view ? view.work.seen === 1 : false);
  const hasMultipleVersions = $derived(view != null && view.mappings.length >= 2);
  const canBackfillReleaseDate = $derived(
    view != null &&
      view.work.tvdb_id != null &&
      view.work.tvdb_kind != null &&
      view.work.release_date == null
  );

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
    const id = workId;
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
    renamingCreditId = null;
    renameValue = '';
    renameError = null;
    confirmDeleteWork = false;
    confirmRemoveMappingId = null;
    newUrl = '';
    newUrlError = null;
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

  async function onRefresh() {
    if (workId == null || refreshing) return;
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

  async function onAddUrl(event: SubmitEvent) {
    event.preventDefault();
    if (workId == null || !view || addingUrl) return;
    const id = workId;
    newUrlError = null;
    actionError = null;
    statusMessage = null;

    const parsed = parseSynchronkarteiUrl(newUrl);
    if (!parsed.ok) {
      newUrlError = parsed.error;
      return;
    }

    if (parsed.kind !== view.work.type) {
      newUrlError = `Diese Synchronkartei-URL ist für ${parsed.kind === 'film' ? 'einen Film' : 'eine Serie'}, das Werk hat aber den Typ „${workKindLabel(view.work.type)}“.`;
      return;
    }

    if (view.mappings.some((m) => m.url === parsed.url)) {
      newUrlError = 'Diese URL ist bereits zugeordnet.';
      return;
    }

    addingUrl = true;
    try {
      const result = await serialize(async () => {
        const { db, adapters } = await getServices();
        const mappingId = await addMapping(db, id, parsed.source, parsed.url);
        return importMapping(db, adapters, mappingId);
      });
      await reloadWork(id);
      newUrl = '';
      if (result.error) {
        statusKind = 'error';
        statusMessage = `Quelle hinzugefügt, Abruf fehlgeschlagen: ${result.error}`;
      } else {
        statusKind = 'success';
        statusMessage = `Quelle hinzugefügt: ${result.credits} ${result.credits === 1 ? 'Eintrag' : 'Einträge'} importiert.`;
      }
    } catch (e) {
      newUrlError = errorMessage(e);
    } finally {
      addingUrl = false;
    }
  }

  async function onRemoveMapping(mappingId: number) {
    if (workId == null || busyMappingId != null) return;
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

  async function onToggleKnown(credit: WorkCredit) {
    if (workId == null || busyCreditId != null) return;
    const id = workId;
    actionError = null;
    busyCreditId = credit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setKnown(db, credit.characterId, credit.speakerId, !credit.known);
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyCreditId = null;
    }
  }

  async function onToggleMain(credit: WorkCredit) {
    if (workId == null || busyCreditId != null) return;
    const id = workId;
    actionError = null;
    busyCreditId = credit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setCreditOverride(db, credit.id, { isMain: !credit.isMain });
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyCreditId = null;
    }
  }

  async function onHideCredit(credit: WorkCredit) {
    if (workId == null || busyCreditId != null) return;
    const id = workId;
    actionError = null;
    busyCreditId = credit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setCreditOverride(db, credit.id, { hidden: true });
      });
      if (renamingCreditId === credit.id) {
        renamingCreditId = null;
        renameError = null;
      }
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyCreditId = null;
    }
  }

  async function onRestoreCredit(credit: WorkCredit) {
    if (workId == null || busyCreditId != null) return;
    const id = workId;
    actionError = null;
    busyCreditId = credit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setCreditOverride(db, credit.id, { hidden: null });
      });
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyCreditId = null;
    }
  }

  async function onDeleteManualCredit(credit: WorkCredit) {
    if (workId == null || busyCreditId != null) return;
    const id = workId;
    actionError = null;
    busyCreditId = credit.id;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await deleteManualCredit(db, credit.id);
      });
      if (renamingCreditId === credit.id) {
        renamingCreditId = null;
        renameError = null;
      }
      await reloadWork(id);
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busyCreditId = null;
    }
  }

  // ---------- Rolle umbenennen (Inline) ----------

  function startRename(credit: WorkCredit) {
    renamingCreditId = credit.id;
    renameValue = credit.characterName;
    renameError = null;
  }

  function cancelRename() {
    if (renameSaving) return;
    renamingCreditId = null;
    renameValue = '';
    renameError = null;
  }

  async function onSaveRename(event: SubmitEvent, credit: WorkCredit) {
    event.preventDefault();
    if (workId == null || renameSaving) return;
    const id = workId;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      renameError = 'Bitte einen Rollennamen eingeben.';
      return;
    }
    if (trimmed === credit.characterName) {
      cancelRename();
      return;
    }

    renameError = null;
    actionError = null;
    renameSaving = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await renameCharacter(db, credit.characterId, trimmed);
      });
      renamingCreditId = null;
      renameValue = '';
      await reloadWork(id);
    } catch (e) {
      renameError = errorMessage(e);
    } finally {
      renameSaving = false;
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
          <span>Gesehen</span>
        </label>

        <button
          type="button"
          class="primary sm"
          onclick={onRefresh}
          disabled={refreshing || (view.mappings.length === 0 && !canBackfillReleaseDate)}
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
      <span>
        {view.mappings.length === 1 ? 'Quelle' : 'Quellen'}
        {#if view.mappings.length !== 1}
          <span class="badge num">{view.mappings.length}</span>
        {/if}
      </span>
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

    {#if view.mappings.length === 0}
      <p class="muted">
        Noch keine Quellen verknüpft. Unten kannst du eine Synchronkartei-URL hinzufügen.
      </p>
    {:else if !hasMultipleVersions}
      {@const m = view.mappings[0]}
      <div class="compact-source panel">
        <div class="compact-source-main">
          <strong>{sourceLabel(m.source)}</strong>
          <a href={m.url} target="_blank" rel="noopener noreferrer" class="mono small url-cell">
            {m.url}
          </a>
          <span class="muted small num">· {formatDateTime(m.lastFetchedAt)}</span>
        </div>
        <div class="compact-source-actions">
          {#if confirmRemoveMappingId === m.id}
            <button
              type="button"
              class="sm danger"
              onclick={() => onRemoveMapping(m.id)}
              disabled={busyMappingId === m.id}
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
              disabled={busyMappingId != null}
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
      </div>
    {:else}
      <table class="sources-table">
        <thead>
          <tr>
            <th>Quelle / URL</th>
            <th>Fassung</th>
            <th>Letzter Abruf</th>
            <th class="col-my-version">Meine Fassung</th>
            <th class="col-actions">Aktionen</th>
          </tr>
        </thead>
        <tbody>
          {#each view.mappings as m (m.id)}
            {@const isMyVersion = view.work.my_version_mapping_id === m.id}
            <tr>
              <td>
                <div><strong>{sourceLabel(m.source)}</strong></div>
                <div>
                  <a
                    href={m.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="mono small url-cell"
                  >
                    {m.url}
                  </a>
                </div>
                {#if m.lastError}
                  <div class="inline-error small" role="alert">Fehler: {m.lastError}</div>
                {/if}
              </td>
              <td>{m.versionLabel ?? '–'}</td>
              <td class="muted small num">{formatDateTime(m.lastFetchedAt)}</td>
              <td class="col-my-version">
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
              </td>
              <td class="col-actions">
                {#if confirmRemoveMappingId === m.id}
                  <div class="row action-row">
                    <button
                      type="button"
                      class="sm danger"
                      onclick={() => onRemoveMapping(m.id)}
                      disabled={busyMappingId === m.id}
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
                    disabled={busyMappingId != null}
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

    <form class="add-url-form" onsubmit={onAddUrl}>
      <label class="sr-only" for="add-source-url">Synchronkartei-URL hinzufügen</label>
      <input
        id="add-source-url"
        type="url"
        bind:value={newUrl}
        oninput={() => (newUrlError = null)}
        placeholder="https://www.synchronkartei.de/film/... oder /serie/..."
        disabled={addingUrl}
      />
      <button type="submit" class="sm" disabled={addingUrl || newUrl.trim() === ''}>
        {addingUrl ? 'Lade …' : 'URL hinzufügen'}
      </button>
    </form>
    {#if newUrlError}
      <div class="error-box" role="alert">{newUrlError}</div>
    {/if}
  </section>

  <!-- Besetzung -->
  <section class="section">
    <h2 class="section-heading">
      <span>Besetzung</span>
      <span class="badge num">{visibleCredits.length}</span>
    </h2>

    {#if visibleCredits.length === 0}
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
            <th class="col-credit-actions"><span class="sr-only">Aktionen</span></th>
          </tr>
        </thead>
        <tbody>
          {#each visibleCredits as c (c.id)}
            {@const rowBusy = busyCreditId === c.id || refreshing || addingUrl || busyMappingId != null}
            <tr class:main-role={c.isMain}>
              <td class="col-role">
                {#if renamingCreditId === c.id}
                  <form class="rename-form" onsubmit={(e) => onSaveRename(e, c)}>
                    <input
                      type="text"
                      bind:value={renameValue}
                      aria-label="Neuer Rollenname"
                      onkeydown={(e) => {
                        if (e.key === 'Escape') cancelRename();
                      }}
                      disabled={renameSaving}
                    />
                    <button type="submit" class="sm primary" disabled={renameSaving}>
                      {renameSaving ? '…' : 'Speichern'}
                    </button>
                    <button type="button" class="sm" onclick={cancelRename} disabled={renameSaving}>
                      Abbrechen
                    </button>
                  </form>
                  {#if renameError}
                    <div class="inline-error small" role="alert">{renameError}</div>
                  {/if}
                {:else}
                  <div class="role-cell">
                    <button
                      type="button"
                      class="icon-btn icon-main"
                      class:is-active={c.isMain}
                      aria-pressed={c.isMain}
                      title={c.isMain ? 'Hauptrolle – als Nebenrolle markieren' : 'Als Hauptrolle markieren'}
                      aria-label={c.isMain
                        ? `${c.characterName}: Hauptrolle – als Nebenrolle markieren`
                        : `${c.characterName}: Als Hauptrolle markieren`}
                      onclick={() => onToggleMain(c)}
                      disabled={rowBusy}
                    >
                      <Icon name={c.isMain ? 'star-filled' : 'star'} size={14} />
                    </button>
                    <span class="role-name">{c.characterName}</span>
                    <button
                      type="button"
                      class="icon-btn icon-rename"
                      title="Rolle umbenennen"
                      aria-label={`Rolle „${c.characterName}“ umbenennen`}
                      onclick={() => startRename(c)}
                      disabled={rowBusy || renameSaving}
                    >
                      <Icon name="pencil" size={13} />
                    </button>
                  </div>
                {/if}
              </td>
              <td>
                <div class="speaker-cell">
                  <a href={`/sprecher/${c.speakerId}`}>{c.speakerName}</a>
                  <button
                    type="button"
                    class="icon-btn icon-known"
                    class:is-active={c.known}
                    aria-pressed={c.known}
                    title={c.known ? 'Kenne ich – Markierung entfernen' : 'Als „Kenne ich“ markieren'}
                    aria-label={c.known
                      ? `${c.speakerName} als ${c.characterName}: Kenne ich – Markierung entfernen`
                      : `${c.speakerName} als ${c.characterName} als „Kenne ich“ markieren`}
                    onclick={() => onToggleKnown(c)}
                    disabled={rowBusy}
                  >
                    <Icon name={c.known ? 'star-filled' : 'star'} size={14} />
                  </button>
                </div>
              </td>
              {#if hasMultipleVersions}
                <td>
                  {#if c.manual}
                    <span class="badge">Manuell</span>
                  {:else if c.versionLabel}
                    {c.versionLabel}
                  {:else}
                    <span class="muted">–</span>
                  {/if}
                </td>
              {/if}
              <td class="col-credit-actions">
                <div class="row action-row">
                  <button
                    type="button"
                    class="icon-btn icon-hide"
                    title="Eintrag ausblenden"
                    aria-label={`${c.characterName} (${c.speakerName}) ausblenden`}
                    onclick={() => onHideCredit(c)}
                    disabled={rowBusy}
                  >
                    <Icon name="eye" size={14} />
                  </button>
                  {#if c.manual}
                    <button
                      type="button"
                      class="sm danger"
                      onclick={() => onDeleteManualCredit(c)}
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

    {#if hiddenCredits.length > 0}
      <details class="hidden-credits">
        <summary>Ausgeblendet ({hiddenCredits.length})</summary>
        <table class="cast-table hidden-table">
          <thead>
            <tr>
              <th>Rolle</th>
              <th>Sprecher</th>
              {#if hasMultipleVersions}
                <th>Fassung</th>
              {/if}
              <th class="col-credit-actions"><span class="sr-only">Aktionen</span></th>
            </tr>
          </thead>
          <tbody>
            {#each hiddenCredits as c (c.id)}
              {@const rowBusy = busyCreditId === c.id || refreshing || addingUrl || busyMappingId != null}
              <tr class="hidden-row">
                <td>{c.characterName}</td>
                <td><a href={`/sprecher/${c.speakerId}`}>{c.speakerName}</a></td>
                {#if hasMultipleVersions}
                  <td>
                    {#if c.manual}
                      <span class="badge">Manuell</span>
                    {:else if c.versionLabel}
                      {c.versionLabel}
                    {:else}
                      –
                    {/if}
                  </td>
                {/if}
                <td class="col-credit-actions">
                  <div class="row action-row">
                    <button
                      type="button"
                      class="icon-btn icon-restore"
                      title="Eintrag wieder einblenden"
                      aria-label={`${c.characterName} (${c.speakerName}) wieder einblenden`}
                      onclick={() => onRestoreCredit(c)}
                      disabled={rowBusy}
                    >
                      <Icon name="eye-off" size={14} />
                    </button>
                    {#if c.manual}
                      <button
                        type="button"
                        class="sm danger"
                        onclick={() => onDeleteManualCredit(c)}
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

  .cast-table {
    --star-known: #b45309;
  }

  @media (prefers-color-scheme: dark) {
    .cast-table {
      --star-known: #f5b82e;
    }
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

  .col-role {
    min-width: 180px;
  }

  .role-cell,
  .speaker-cell {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .rename-form {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-wrap: wrap;
  }

  .rename-form input[type='text'] {
    flex: 1 1 160px;
    min-width: 120px;
    padding: 0.2rem 0.45rem;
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
