<script lang="ts">
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    getCharacterTargets,
    getDbSummary,
    listWorks,
    searchAll,
    type CharacterTarget,
    type DbSummary,
    type SearchHit,
    type WorkListItem
  } from '$lib/domain/queries';
  import { errorMessage } from '$lib/errors';
  import { getServices } from '$lib/services';
  import type { WorkKind } from '$lib/sources/types';
  import { workKindLabel } from '$lib/sources/urls';

  type TypeFilter = 'all' | WorkKind;

  const TYPE_FILTERS: { key: TypeFilter; label: string; emptyLabel: string }[] = [
    { key: 'all', label: 'Alle', emptyLabel: 'Werke' },
    { key: 'film', label: 'Filme', emptyLabel: 'Filme' },
    { key: 'serie', label: 'Serien', emptyLabel: 'Serien' },
    { key: 'spiel', label: 'Spiele', emptyLabel: 'Spiele' }
  ];

  let query = $state('');
  let summary = $state<DbSummary | null>(null);
  let works = $state<WorkListItem[]>([]);
  let typeFilter = $state<TypeFilter>('all');
  let loadingDb = $state(true);
  let loadError = $state<string | null>(null);
  let searching = $state(false);
  let searchError = $state<string | null>(null);
  let hits = $state<SearchHit[]>([]);
  let characterTargets = $state.raw<Map<number, CharacterTarget>>(new Map());
  let lastSearched = $state('');

  const isEmptyDb = $derived(
    summary != null && summary.works === 0 && summary.speakers === 0 && summary.collections === 0
  );
  const activeError = $derived(query.trim() !== '' ? (searchError ?? loadError) : loadError);
  const filteredWorks = $derived(
    typeFilter === 'all' ? works : works.filter((w) => w.type === typeFilter)
  );
  const activeFilterEmptyLabel = $derived(
    TYPE_FILTERS.find((f) => f.key === typeFilter)?.emptyLabel ?? 'Werke'
  );
  const speakerHits = $derived(hits.filter((h) => h.kind === 'speaker'));
  const characterHits = $derived(hits.filter((h) => h.kind === 'character'));
  const workHits = $derived(hits.filter((h) => h.kind === 'work'));
  const collectionHits = $derived(hits.filter((h) => h.kind === 'collection'));

  function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
  }

  function characterHref(characterId: number): string | null {
    const target = characterTargets.get(characterId);
    if (!target) return null;
    return target.targetKind === 'collection'
      ? `/kollektion/${target.targetId}`
      : `/werk/${target.targetId}`;
  }

  // DB-Status und Werkliste beim Öffnen der Seite laden.
  $effect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { db } = await getServices();
        const [s, loadedWorks] = await Promise.all([getDbSummary(db), listWorks(db)]);
        if (!cancelled) {
          summary = s;
          works = loadedWorks;
          loadError = null;
          loadingDb = false;
        }
      } catch (e) {
        if (!cancelled) {
          loadError = errorMessage(e);
          loadingDb = false;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // URL-Parameter ?q= in das Suchfeld übernehmen (z. B. über die Kopfzeile oder Zurück-Navigation).
  let lastSyncedUrlQ: string | null = null;
  $effect(() => {
    const urlQ = page.url.searchParams.get('q') ?? '';
    if (urlQ !== lastSyncedUrlQ) {
      lastSyncedUrlQ = urlQ;
      query = urlQ;
    }
  });

  // Suche mit 200 ms Debounce.
  let requestCounter = 0;
  $effect(() => {
    const trimmed = query.trim();
    const reqId = ++requestCounter;

    if (trimmed === '') {
      hits = [];
      characterTargets = new Map();
      searching = false;
      searchError = null;
      lastSearched = '';
      if (lastSyncedUrlQ !== '') {
        lastSyncedUrlQ = '';
        if (untrack(() => page.url.searchParams.has('q'))) {
          void goto('/', { replaceState: true, keepFocus: true, noScroll: true });
        }
      }
      return;
    }

    searching = true;
    const timer = setTimeout(async () => {
      if ((page.url.searchParams.get('q') ?? '') !== trimmed) {
        lastSyncedUrlQ = trimmed;
        void goto(`/?q=${encodeURIComponent(trimmed)}`, {
          replaceState: true,
          keepFocus: true,
          noScroll: true
        });
      }

      try {
        const { db } = await getServices();
        const found = await searchAll(db, trimmed);
        const charIds = found.filter((h) => h.kind === 'character').map((h) => h.id);
        const targets = await getCharacterTargets(db, charIds);
        if (reqId !== requestCounter) return;
        hits = found;
        characterTargets = targets;
        lastSearched = trimmed;
        searchError = null;
      } catch (e) {
        if (reqId !== requestCounter) return;
        searchError = errorMessage(e);
        hits = [];
        characterTargets = new Map();
      } finally {
        if (reqId === requestCounter) searching = false;
      }
    }, 200);

    return () => {
      clearTimeout(timer);
    };
  });
</script>

<div class="page-head">
  <h1>Suche</h1>
  {#if summary && !isEmptyDb}
    <span class="muted num">
      {plural(summary.works, 'Werk', 'Werke')} ·
      {plural(summary.speakers, 'Sprecher', 'Sprecher')} ·
      {plural(summary.collections, 'Kollektion', 'Kollektionen')}
    </span>
  {/if}
</div>

<form class="search-bar" role="search" onsubmit={(e) => e.preventDefault()}>
  <label class="sr-only" for="search-input">Lokale Datenbank durchsuchen</label>
  <input
    id="search-input"
    type="search"
    bind:value={query}
    placeholder="Sprecher, Rolle, Werk oder Kollektion suchen …"
  />
  {#if query}
    <button type="button" onclick={() => (query = '')}>Leeren</button>
  {/if}
</form>

{#if activeError}
  <div class="error-box" role="alert">
    <strong>Fehler:</strong> {activeError}
  </div>
{/if}

{#if loadingDb}
  <p class="muted">Lade Datenbank …</p>
{:else if isEmptyDb}
  <div class="notice-box">
    <p>
      <strong>Die lokale Datenbank ist noch leer.</strong>
      Füge zuerst ein Werk hinzu, um Sprecher, Rollen und Besetzungen zu durchsuchen.
    </p>
    <p>
      <a class="btn btn-primary" href="/hinzufuegen">Werk hinzufügen</a>
    </p>
  </div>
{/if}

{#if query.trim() !== ''}
  {#if searching && hits.length === 0}
    <p class="muted">Suche …</p>
  {:else if !searching && hits.length === 0 && !activeError && !isEmptyDb}
    <p class="muted">
      Keine Treffer für „{lastSearched || query.trim()}“.
      <a href="/hinzufuegen">Werk hinzufügen</a>
    </p>
  {:else if hits.length > 0}
    <p class="muted result-meta num">
      {hits.length} Treffer{#if searching} (aktualisiere …){/if}
    </p>

    {#if speakerHits.length > 0}
      <section>
        <h2 class="section-heading">
          <span>Sprecher</span>
          <span class="badge num">{speakerHits.length}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
            </tr>
          </thead>
          <tbody>
            {#each speakerHits as hit (hit.id)}
              <tr>
                <td><a href={`/sprecher/${hit.id}`}>{hit.label}</a></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}

    {#if characterHits.length > 0}
      <section>
        <h2 class="section-heading">
          <span>Rollen</span>
          <span class="badge num">{characterHits.length}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Rolle</th>
              <th>Werk / Kollektion</th>
              <th>Sprecher</th>
            </tr>
          </thead>
          <tbody>
            {#each characterHits as hit (hit.id)}
              {@const href = characterHref(hit.id)}
              {@const speakers = characterTargets.get(hit.id)?.speakers ?? []}
              <tr>
                <td>
                  {#if href}
                    <a href={href}>{hit.label}</a>
                  {:else}
                    {hit.label}
                  {/if}
                </td>
                <td class="muted">
                  {#if href && hit.sub}
                    <a href={href}>{hit.sub}</a>
                  {:else}
                    {hit.sub ?? '–'}
                  {/if}
                </td>
                <td>
                  {#if speakers.length > 0}
                    {#each speakers as sp, i (sp.id)}
                      {#if i > 0}{', '}{/if}<a href={`/sprecher/${sp.id}`}>{sp.name}</a>
                    {/each}
                  {:else}
                    <span class="muted">–</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}

    {#if workHits.length > 0}
      <section>
        <h2 class="section-heading">
          <span>Werke</span>
          <span class="badge num">{workHits.length}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Titel</th>
              <th class="col-year">Jahr</th>
            </tr>
          </thead>
          <tbody>
            {#each workHits as hit (hit.id)}
              <tr>
                <td><a href={`/werk/${hit.id}`}>{hit.label}</a></td>
                <td class="col-year muted">{hit.sub ?? '–'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}

    {#if collectionHits.length > 0}
      <section>
        <h2 class="section-heading">
          <span>Kollektionen</span>
          <span class="badge num">{collectionHits.length}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
            </tr>
          </thead>
          <tbody>
            {#each collectionHits as hit (hit.id)}
              <tr>
                <td><a href={`/kollektion/${hit.id}`}>{hit.label}</a></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}
  {/if}
{:else if !loadingDb && !isEmptyDb && !loadError}
  {#if works.length === 0}
    <div class="notice-box">
      <p>
        <strong>Noch keine Werke vorhanden.</strong>
        Füge ein Werk hinzu, um hier alle deine Filme, Serien und Spiele im Überblick zu sehen.
      </p>
      <p>
        <a class="btn btn-primary" href="/hinzufuegen">Werk hinzufügen</a>
      </p>
    </div>
  {:else}
    <section>
      <div class="section-heading works-head">
        <span>
          Werke
          <span class="badge num">
            {#if typeFilter === 'all'}
              {works.length}
            {:else}
              {filteredWorks.length} / {works.length}
            {/if}
          </span>
        </span>
        <div class="filter-group" role="group" aria-label="Werke nach Typ filtern">
          {#each TYPE_FILTERS as f (f.key)}
            <button
              type="button"
              class="sm"
              class:primary={typeFilter === f.key}
              aria-pressed={typeFilter === f.key}
              onclick={() => (typeFilter = f.key)}
            >
              {f.label}
            </button>
          {/each}
        </div>
      </div>

      {#if filteredWorks.length === 0}
        <p class="muted">
          Keine {activeFilterEmptyLabel} vorhanden.
          <a href="/hinzufuegen">Werk hinzufügen</a>
        </p>
      {:else}
        <table class="works-table">
          <thead>
            <tr>
              <th>Titel</th>
              <th class="col-type">Typ</th>
              <th class="col-year">Jahr</th>
              <th>Kollektion</th>
              <th class="col-seen">Gesehen</th>
            </tr>
          </thead>
          <tbody>
            {#each filteredWorks as work (work.id)}
              <tr>
                <td><a href={`/werk/${work.id}`}>{work.title}</a></td>
                <td class="col-type"><span class="badge">{workKindLabel(work.type)}</span></td>
                <td class="col-year muted num">{work.year ?? '–'}</td>
                <td>
                  {#if work.collectionId != null && work.collectionName}
                    <a href={`/kollektion/${work.collectionId}`}>{work.collectionName}</a>
                  {:else}
                    <span class="muted">–</span>
                  {/if}
                </td>
                <td class="col-seen">
                  {#if work.seen}
                    <span class="seen-mark" title="Gesehen" aria-label="Gesehen">✓</span>
                  {:else}
                    <span class="muted" aria-label="Nicht gesehen">–</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </section>
  {/if}
{/if}

<style>
  .page-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 0.75rem;
  }

  .page-head h1 {
    margin: 0;
  }

  .search-bar {
    display: flex;
    gap: 0.45rem;
    margin-bottom: 0.85rem;
  }

  .search-bar input {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0.45rem 0.65rem;
    font-size: 0.98rem;
  }

  .result-meta {
    margin-bottom: 0.25rem;
    font-size: 0.88rem;
  }

  .works-head {
    align-items: center;
    flex-wrap: wrap;
    margin-top: 0.5rem;
    padding-bottom: 0.35rem;
  }

  .filter-group {
    display: inline-flex;
    gap: 0.25rem;
    flex-wrap: wrap;
  }

  .col-type {
    width: 5.5rem;
    white-space: nowrap;
  }

  .col-year {
    width: 5rem;
    white-space: nowrap;
  }

  .col-seen {
    width: 5.5rem;
    white-space: nowrap;
    text-align: center;
  }

  .seen-mark {
    color: var(--ok);
    font-weight: 600;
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
