<script lang="ts">
  import { page } from '$app/state';
  import {
    getSpeakerView,
    searchAll,
    type RoleEntry,
    type SearchHit,
    type SpeakerView,
    type TypeGroups
  } from '$lib/domain/queries';
  import { mergeSpeakers, splitSpeakerRef } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { getServices, serialize } from '$lib/services';
  import { sourceLabel } from '$lib/sources/urls';

  type SpeakerRefItem = SpeakerView['refs'][number];

  const speakerId = $derived.by(() => {
    const raw = page.params.id;
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  });

  let view = $state<SpeakerView | null>(null);
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let actionError = $state<string | null>(null);

  // Quell-Ref abtrennen
  let confirmSplitRefId = $state<number | null>(null);
  let busySplitRefId = $state<number | null>(null);
  let splitResult = $state<{ newId: number; name: string } | null>(null);

  // Mit anderem Sprecher zusammenführen
  let showMergePanel = $state(false);
  let mergeQuery = $state('');
  let mergeSearching = $state(false);
  let mergeSearchError = $state<string | null>(null);
  let mergeHits = $state<SearchHit[]>([]);
  let confirmMergeTarget = $state<SearchHit | null>(null);
  let merging = $state(false);
  let mergeSuccess = $state<string | null>(null);

  function countTypeGroups(g: TypeGroups): number {
    return g.film.length + g.serie.length + g.spiel.length;
  }

  const seenCount = $derived(view ? countTypeGroups(view.seen) : 0);
  const otherCount = $derived(view ? countTypeGroups(view.other) : 0);

  let viewSeq = 0;
  async function reloadSpeaker(id: number): Promise<void> {
    const seq = ++viewSeq;
    const { db } = await getServices();
    const loaded = await getSpeakerView(db, id);
    if (seq === viewSeq && speakerId === id) {
      view = loaded;
    }
  }

  $effect(() => {
    const id = speakerId;
    loadError = null;
    actionError = null;
    confirmSplitRefId = null;
    splitResult = null;
    showMergePanel = false;
    mergeQuery = '';
    mergeHits = [];
    mergeSearchError = null;
    mergeSearching = false;
    confirmMergeTarget = null;
    mergeSuccess = null;

    if (id == null) {
      viewSeq++;
      view = null;
      loading = false;
      return;
    }

    const seq = ++viewSeq;
    loading = true;
    (async () => {
      try {
        const { db } = await getServices();
        const loaded = await getSpeakerView(db, id);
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
    };
  });

  // Sprecher-Suche zum Zusammenführen (200 ms Debounce)
  let mergeSearchSeq = 0;
  $effect(() => {
    const id = speakerId;
    const open = showMergePanel;
    const trimmed = mergeQuery.trim();
    const seq = ++mergeSearchSeq;

    if (!open || id == null || trimmed === '') {
      mergeHits = [];
      mergeSearchError = null;
      mergeSearching = false;
      return;
    }

    mergeSearching = true;
    mergeSearchError = null;
    const timer = setTimeout(async () => {
      try {
        const { db } = await getServices();
        const found = await searchAll(db, trimmed, 50, ['speaker']);
        if (seq !== mergeSearchSeq) return;
        mergeHits = found.filter((h) => h.kind === 'speaker' && h.id !== id);
      } catch (e) {
        if (seq !== mergeSearchSeq) return;
        mergeSearchError = errorMessage(e);
        mergeHits = [];
      } finally {
        if (seq === mergeSearchSeq) mergeSearching = false;
      }
    }, 200);

    return () => {
      clearTimeout(timer);
    };
  });

  // ---------- Quell-Ref abtrennen ----------

  async function onSplitRef(ref: SpeakerRefItem) {
    if (speakerId == null || !view || busySplitRefId != null) return;
    const id = speakerId;
    const speakerName = view.name;
    actionError = null;
    mergeSuccess = null;
    splitResult = null;
    busySplitRefId = ref.id;
    try {
      const newId = await serialize(async () => {
        const { db } = await getServices();
        return splitSpeakerRef(db, ref.id);
      });
      confirmSplitRefId = null;
      await reloadSpeaker(id);
      splitResult = { newId, name: speakerName };
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      busySplitRefId = null;
    }
  }

  // ---------- Sprecher zusammenführen ----------

  function toggleMergePanel() {
    if (merging) return;
    showMergePanel = !showMergePanel;
    if (!showMergePanel) {
      mergeQuery = '';
      mergeHits = [];
      mergeSearchError = null;
      confirmMergeTarget = null;
    }
  }

  async function onConfirmMerge() {
    if (speakerId == null || !view || !confirmMergeTarget || merging) return;
    const id = speakerId;
    const target = confirmMergeTarget;
    const keepName = view.name;
    actionError = null;
    splitResult = null;
    mergeSuccess = null;
    merging = true;
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await mergeSpeakers(db, id, target.id);
      });
      confirmMergeTarget = null;
      mergeQuery = '';
      mergeHits = [];
      showMergePanel = false;
      await reloadSpeaker(id);
      mergeSuccess = `„${target.label}“ wurde mit „${keepName}“ zusammengeführt.`;
    } catch (e) {
      actionError = errorMessage(e);
    } finally {
      merging = false;
    }
  }
  /** Formatiert Details und Notiz für einen Werkeintrag (ohne doppelte Fassung bei 1 Werk). */
  function workDetailText(work: RoleEntry['works'][number], entry: RoleEntry): string | null {
    const details =
      entry.works.length === 1 && entry.versionLabels.length > 0
        ? work.details.filter((d) => !entry.versionLabels.includes(d))
        : work.details;
    const parts: string[] = [];
    if (details.length > 0) parts.push(details.join(' · '));
    if (work.note != null) parts.push(`Notiz: ${work.note}`);
    return parts.length > 0 ? parts.join(' — ') : null;
  }
</script>

{#snippet roleTable(entries: RoleEntry[])}
  <table class="roles-table">
    <thead>
      <tr>
        <th>Rolle</th>
        <th>Kollektion</th>
        <th>Werke</th>
        <th>Fassung</th>
      </tr>
    </thead>
    <tbody>
      {#each entries as entry (entry.characterId)}
        {@const workItems = entry.works.map((w) => ({ work: w, detail: workDetailText(w, entry) }))}
        {@const stackWorks = workItems.length > 1 && workItems.some((item) => item.detail != null)}
        <tr>
          <td class:main-role={entry.isMain}>{entry.characterName}</td>
          <td>
            {#if entry.collectionId != null && entry.collectionName}
              <a href={`/kollektion/${entry.collectionId}`}>{entry.collectionName}</a>
            {:else}
              <span class="muted">–</span>
            {/if}
          </td>
          <td>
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
          </td>
          <td class="muted small">
            {entry.versionLabels.length > 0 ? entry.versionLabels.join(', ') : '–'}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{/snippet}

{#snippet groupedSection(title: string, groups: TypeGroups, total: number, emptyText: string)}
  <section class="section">
    <h2 class="section-heading">
      <span>{title} <span class="badge num">{total}</span></span>
    </h2>

    {#if total === 0}
      <p class="muted">{emptyText}</p>
    {:else}
      {#if groups.film.length > 0}
        <h3 class="sub-heading">
          Filme <span class="badge num">{groups.film.length}</span>
        </h3>
        {@render roleTable(groups.film)}
      {/if}

      {#if groups.serie.length > 0}
        <h3 class="sub-heading">
          Serien <span class="badge num">{groups.serie.length}</span>
        </h3>
        {@render roleTable(groups.serie)}
      {/if}

      {#if groups.spiel.length > 0}
        <h3 class="sub-heading">
          Spiele <span class="badge num">{groups.spiel.length}</span>
        </h3>
        {@render roleTable(groups.spiel)}
      {/if}
    {/if}
  </section>
{/snippet}

{#if loadError}
  <div class="error-box" role="alert">
    <strong>Fehler beim Laden:</strong> {loadError}
  </div>
  <p><a href="/">Zurück zur Suche</a></p>
{:else if loading}
  <p class="muted">Lade Sprecher …</p>
{:else if !view}
  <div class="notice-box">
    <p><strong>Sprecher nicht gefunden.</strong></p>
    <p><a href="/">Zurück zur Suche</a></p>
  </div>
{:else}
  <!-- Kopf -->
  <section class="panel speaker-header">
    <div class="title-row">
      <h1>{view.name}</h1>
      <button type="button" class="sm" onclick={toggleMergePanel} disabled={merging}>
        {showMergePanel ? 'Zusammenführen schließen' : 'Mit anderem Sprecher zusammenführen'}
      </button>
    </div>

    <div class="refs-section">
      <div class="refs-label muted small">Quellseiten</div>
      {#if view.refs.length === 0}
        <div class="muted small">Keine externen Quellseiten verknüpft.</div>
      {:else}
        <ul class="refs-list">
          {#each view.refs as ref (ref.id)}
            <li class="ref-item">
              <div class="ref-link-wrap">
                <span class="badge">{sourceLabel(ref.source)}</span>
                <a
                  href={ref.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="mono small ref-url"
                >
                  {ref.url}
                </a>
              </div>
              <div class="ref-actions">
                {#if confirmSplitRefId === ref.id}
                  <span class="small muted">Als eigenen Sprecher abtrennen?</span>
                  <button
                    type="button"
                    class="sm danger"
                    onclick={() => onSplitRef(ref)}
                    disabled={busySplitRefId != null}
                  >
                    {busySplitRefId === ref.id ? 'Trenne ab …' : 'Abtrennen'}
                  </button>
                  <button
                    type="button"
                    class="sm"
                    onclick={() => (confirmSplitRefId = null)}
                    disabled={busySplitRefId != null}
                  >
                    Abbrechen
                  </button>
                {:else}
                  <button
                    type="button"
                    class="sm"
                    onclick={() => {
                      confirmSplitRefId = ref.id;
                      actionError = null;
                    }}
                    disabled={busySplitRefId != null}
                  >
                    Abtrennen
                  </button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>

  {#if actionError}
    <div class="error-box" role="alert">
      <strong>Fehler:</strong> {actionError}
    </div>
  {/if}

  {#if splitResult}
    <div class="success-box" role="status">
      Quellseite wurde als eigener Sprecher abgetrennt:
      <a href={`/sprecher/${splitResult.newId}`}>
        {splitResult.name} (neuer Eintrag #{splitResult.newId})
      </a>
    </div>
  {/if}

  {#if mergeSuccess}
    <div class="success-box" role="status">{mergeSuccess}</div>
  {/if}

  {#if showMergePanel}
    <section class="section">
      <div class="panel merge-panel">
        <div class="merge-head">
          <strong>Mit anderem Sprecher zusammenführen</strong>
          <span class="muted small">
            Der gewählte Sprecher wird in „{view.name}“ zusammengeführt und anschließend gelöscht.
          </span>
        </div>

        <div class="row">
          <label class="sr-only" for="merge-speaker-search">Sprecher suchen</label>
          <input
            id="merge-speaker-search"
            type="search"
            bind:value={mergeQuery}
            placeholder="Anderen Sprecher suchen …"
            oninput={() => {
              confirmMergeTarget = null;
            }}
            disabled={merging}
          />
          {#if mergeQuery}
            <button
              type="button"
              class="sm"
              onclick={() => {
                mergeQuery = '';
                confirmMergeTarget = null;
              }}
              disabled={merging}
            >
              Leeren
            </button>
          {/if}
        </div>

        {#if confirmMergeTarget}
          <div class="notice-box merge-confirm" role="alert">
            <p>
              <strong>„{confirmMergeTarget.label}“</strong> wirklich in
              <strong>„{view.name}“</strong> zusammenführen? Alle Quellseiten, Besetzungen und
              „Kenne ich“-Markierungen werden übernommen, der Eintrag
              „{confirmMergeTarget.label}“ wird gelöscht.
            </p>
            <div class="row">
              <button
                type="button"
                class="sm danger"
                onclick={onConfirmMerge}
                disabled={merging}
              >
                {merging ? 'Führe zusammen …' : 'Wirklich zusammenführen'}
              </button>
              <button
                type="button"
                class="sm"
                onclick={() => (confirmMergeTarget = null)}
                disabled={merging}
              >
                Abbrechen
              </button>
            </div>
          </div>
        {/if}

        {#if mergeSearchError}
          <div class="error-box" role="alert">{mergeSearchError}</div>
        {:else if mergeQuery.trim() !== ''}
          {#if mergeSearching && mergeHits.length === 0}
            <p class="muted small">Suche …</p>
          {:else if mergeHits.length === 0}
            <p class="muted small">Keine anderen Sprecher für „{mergeQuery.trim()}“ gefunden.</p>
          {:else}
            <table class="merge-results">
              <tbody>
                {#each mergeHits as hit (hit.id)}
                  <tr>
                    <td><a href={`/sprecher/${hit.id}`}>{hit.label}</a></td>
                    <td class="col-actions">
                      <button
                        type="button"
                        class="sm primary"
                        onclick={() => (confirmMergeTarget = hit)}
                        disabled={merging}
                      >
                        Auswählen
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
  {/if}

  <!-- Bekannte Rollen -->
  <section class="section">
    <h2 class="section-heading">
      <span>Bekannte Rollen <span class="badge num">{view.known.length}</span></span>
    </h2>

    {#if view.known.length === 0}
      <p class="muted">Keine als „kenne ich“ markierten Rollen.</p>
    {:else}
      {@render roleTable(view.known)}
    {/if}
  </section>

  <!-- Gesehen/gespielt -->
  {@render groupedSection(
    'Gesehen/gespielt',
    view.seen,
    seenCount,
    'Keine Rollen in gesehenen oder gespielten Werken.'
  )}

  <!-- Alle anderen -->
  {@render groupedSection(
    'Alle anderen',
    view.other,
    otherCount,
    'Keine weiteren Rollen.'
  )}
{/if}

<style>
  .speaker-header {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .title-row h1 {
    margin: 0;
  }

  .refs-section {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .refs-label {
    font-weight: 600;
  }

  .refs-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .ref-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 0.75rem;
    flex-wrap: wrap;
    padding: 0.3rem 0;
    border-top: 1px solid var(--border);
  }

  .ref-item:first-child {
    border-top: none;
    padding-top: 0;
  }

  .ref-link-wrap {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex-wrap: wrap;
    min-width: 0;
  }

  .ref-url {
    word-break: break-all;
  }

  .ref-actions {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .merge-panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .merge-head {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .merge-panel input[type='search'] {
    flex: 1 1 260px;
    min-width: 0;
  }

  .merge-confirm {
    margin: 0;
  }

  .merge-confirm p {
    margin: 0 0 0.5rem;
  }

  .merge-results {
    margin-top: 0.1rem;
  }

  .col-actions {
    width: 1%;
    white-space: nowrap;
    text-align: right;
  }

  .sub-heading {
    margin: 0.9rem 0 0.35rem;
    font-size: 0.95rem;
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }

  .sub-heading:first-of-type {
    margin-top: 0.35rem;
  }

  .main-role {
    font-weight: 700;
  }

  .work-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .small {
    font-size: 0.85rem;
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
