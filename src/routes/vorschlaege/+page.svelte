<script lang="ts">
  import {
    acceptCollectionSuggestion,
    dismissSuggestion,
    listSuggestions,
    type CollectionSuggestion,
    type RoleSuggestion,
    type SpeakerSuggestion,
    type Suggestion
  } from '$lib/domain/suggestions';
  import { mergeSpeakers, renameCharacter } from '$lib/domain/works';
  import { errorMessage } from '$lib/errors';
  import { getServices, serialize } from '$lib/services';
  import { normName } from '$lib/text/normalize';

  type SectionKey = 'role' | 'speaker' | 'collection';

  interface ActionFeedback {
    text: string;
    href?: string;
    linkLabel?: string;
  }

  let suggestions = $state<Suggestion[]>([]);
  let loading = $state(true);
  let recomputing = $state(false);
  let loadError = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let feedback = $state<ActionFeedback | null>(null);

  let busyRowId = $state<string | null>(null);
  let busyAction = $state<'accept' | 'dismiss' | null>(null);

  // Eingabewerte und Tausch-Zustände je Vorschlag (Schlüssel = s.key)
  let roleNameEdits = $state<Record<string, string>>({});
  let collectionNameEdits = $state<Record<string, string>>({});
  let swappedSpeakers = $state<Record<string, boolean>>({});
  let rowErrors = $state<Record<string, string>>({});

  let collapsed = $state<Record<SectionKey, boolean>>({
    role: false,
    speaker: false,
    collection: false
  });

  const roleItems = $derived(
    suggestions.filter((s): s is RoleSuggestion => s.kind === 'role')
  );
  const speakerItems = $derived(
    suggestions.filter((s): s is SpeakerSuggestion => s.kind === 'speaker')
  );
  const collectionItems = $derived(
    suggestions.filter((s): s is CollectionSuggestion => s.kind === 'collection')
  );
  const anyBusy = $derived(busyRowId != null || recomputing);

  function rowIdOf(s: Suggestion): string {
    return `${s.kind}|${s.key}`;
  }

  function getRoleName(s: RoleSuggestion): string {
    return roleNameEdits[s.key] ?? s.to.name;
  }

  function setRoleName(key: string, value: string) {
    roleNameEdits[key] = value;
    const rid = `role|${key}`;
    if (rowErrors[rid]) {
      delete rowErrors[rid];
    }
  }

  function getCollectionName(s: CollectionSuggestion): string {
    return collectionNameEdits[s.key] ?? s.suggestedName ?? '';
  }

  function setCollectionName(key: string, value: string) {
    collectionNameEdits[key] = value;
    const rid = `collection|${key}`;
    if (rowErrors[rid]) {
      delete rowErrors[rid];
    }
  }

  function toggleSpeakerSwap(key: string) {
    swappedSpeakers[key] = !swappedSpeakers[key];
  }

  function toggleSection(section: SectionKey) {
    collapsed[section] = !collapsed[section];
  }

  function notifyLayoutCount(count: number) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('synchroninfo:suggestions-count', { detail: count }));
    }
  }

  function pruneDrafts(items: Suggestion[]) {
    const roleKeys = new Set<string>();
    const speakerKeys = new Set<string>();
    const collectionKeys = new Set<string>();
    const rowIds = new Set<string>();
    for (const s of items) {
      rowIds.add(rowIdOf(s));
      if (s.kind === 'role') roleKeys.add(s.key);
      else if (s.kind === 'speaker') speakerKeys.add(s.key);
      else collectionKeys.add(s.key);
    }
    for (const k of Object.keys(roleNameEdits)) {
      if (!roleKeys.has(k)) delete roleNameEdits[k];
    }
    for (const k of Object.keys(swappedSpeakers)) {
      if (!speakerKeys.has(k)) delete swappedSpeakers[k];
    }
    for (const k of Object.keys(collectionNameEdits)) {
      if (!collectionKeys.has(k)) delete collectionNameEdits[k];
    }
    for (const k of Object.keys(rowErrors)) {
      if (!rowIds.has(k)) delete rowErrors[k];
    }
  }

  let loadSeq = 0;

  async function loadSuggestions(initial: boolean): Promise<void> {
    const seq = ++loadSeq;
    if (initial) {
      loading = true;
      loadError = null;
    } else {
      recomputing = true;
    }
    try {
      const { db } = await getServices();
      const loaded = await listSuggestions(db);
      if (seq !== loadSeq) return;
      suggestions = loaded;
      pruneDrafts(loaded);
      loadError = null;
      notifyLayoutCount(loaded.length);
    } catch (e) {
      if (seq !== loadSeq) return;
      if (initial) {
        loadError = errorMessage(e);
        suggestions = [];
      } else {
        actionError = `Vorschläge konnten nicht neu berechnet werden: ${errorMessage(e)}`;
      }
    } finally {
      if (seq === loadSeq) {
        loading = false;
        recomputing = false;
      }
    }
  }

  $effect(() => {
    void loadSuggestions(true);
    return () => {
      loadSeq++;
    };
  });

  // ---------- Aktionen ----------

  async function onAcceptRole(event: SubmitEvent, s: RoleSuggestion) {
    event.preventDefault();
    if (busyRowId != null || recomputing) return;
    const rid = rowIdOf(s);
    const trimmed = getRoleName(s).trim();
    if (!trimmed) {
      rowErrors[rid] = 'Bitte einen Zielnamen für die Rolle eingeben.';
      return;
    }

    actionError = null;
    feedback = null;
    delete rowErrors[rid];
    busyRowId = rid;
    busyAction = 'accept';
    try {
      const targetNorm = normName(trimmed);
      const fromNorm = normName(s.from.name);
      await serialize(async () => {
        const { db } = await getServices();
        if (targetNorm === fromNorm) {
          // Ziel entspricht der Quellrolle: zuerst die andere Rolle dorthin zusammenführen.
          await renameCharacter(db, s.to.id, trimmed);
          if (trimmed !== s.from.name) {
            await renameCharacter(db, s.from.id, trimmed);
          }
        } else {
          await renameCharacter(db, s.from.id, trimmed);
          if (trimmed !== s.to.name) {
            // Geänderter Zielname oder andere Schreibweise: auch die zweite Rolle anpassen.
            await renameCharacter(db, s.to.id, trimmed);
          }
        }
      });
      feedback = {
        text: `Rollen „${s.from.name}“ und „${s.to.name}“ als „${trimmed}“ zusammengeführt.`,
        href:
          s.workId != null
            ? `/werk/${s.workId}`
            : s.collectionId != null
              ? `/kollektion/${s.collectionId}`
              : undefined,
        linkLabel:
          s.workId != null
            ? 'Werk öffnen'
            : s.collectionId != null
              ? 'Kollektion öffnen'
              : undefined
      };
      await loadSuggestions(false);
    } catch (e) {
      actionError = errorMessage(e);
      // Teilweise ausgeführte Schritte sichtbar machen, damit ein erneuter Versuch nicht ins Leere läuft.
      try {
        await loadSuggestions(false);
      } catch {
        // Fehler oben ist bereits sichtbar.
      }
    } finally {
      busyRowId = null;
      busyAction = null;
    }
  }

  async function onAcceptSpeaker(s: SpeakerSuggestion) {
    if (busyRowId != null || recomputing) return;
    const rid = rowIdOf(s);
    const swapped = !!swappedSpeakers[s.key];
    const keep = swapped ? s.merge : s.keep;
    const merge = swapped ? s.keep : s.merge;

    actionError = null;
    feedback = null;
    delete rowErrors[rid];
    busyRowId = rid;
    busyAction = 'accept';
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await mergeSpeakers(db, keep.id, merge.id);
      });
      feedback = {
        text: `„${merge.name}“ wurde mit „${keep.name}“ zusammengeführt.`,
        href: `/sprecher/${keep.id}`,
        linkLabel: 'Sprecher öffnen'
      };
      await loadSuggestions(false);
    } catch (e) {
      actionError = errorMessage(e);
      // Teilweise ausgeführte Schritte sichtbar machen, damit ein erneuter Versuch nicht ins Leere läuft.
      try {
        await loadSuggestions(false);
      } catch {
        // Fehler oben ist bereits sichtbar.
      }
    } finally {
      busyRowId = null;
      busyAction = null;
    }
  }

  async function executeAcceptCollection(s: CollectionSuggestion, name?: string) {
    if (busyRowId != null || recomputing) return;
    const rid = rowIdOf(s);
    let trimmedName: string | undefined;
    if (s.target.type === 'work') {
      trimmedName = (name ?? '').trim();
      if (!trimmedName) {
        rowErrors[rid] = 'Bitte einen Namen für die neue Kollektion eingeben.';
        return;
      }
    }

    actionError = null;
    feedback = null;
    delete rowErrors[rid];
    busyRowId = rid;
    busyAction = 'accept';
    try {
      const colId = await serialize(async () => {
        const { db } = await getServices();
        return acceptCollectionSuggestion(db, s, trimmedName);
      });
      if (s.target.type === 'collection') {
        feedback = {
          text: `„${s.work.title}“ wurde der Kollektion „${s.target.name}“ zugeordnet.`,
          href: `/kollektion/${colId}`,
          linkLabel: 'Kollektion öffnen'
        };
      } else {
        feedback = {
          text: `Kollektion „${trimmedName ?? ''}“ erstellt und „${s.work.title}“ sowie „${s.target.title}“ zugeordnet.`,
          href: `/kollektion/${colId}`,
          linkLabel: 'Kollektion öffnen'
        };
      }
      await loadSuggestions(false);
    } catch (e) {
      actionError = errorMessage(e);
      // Teilweise ausgeführte Schritte sichtbar machen, damit ein erneuter Versuch nicht ins Leere läuft.
      try {
        await loadSuggestions(false);
      } catch {
        // Fehler oben ist bereits sichtbar.
      }
    } finally {
      busyRowId = null;
      busyAction = null;
    }
  }

  async function onSubmitNewCollection(event: SubmitEvent, s: CollectionSuggestion) {
    event.preventDefault();
    await executeAcceptCollection(s, getCollectionName(s));
  }

  async function onDismiss(s: Suggestion) {
    if (busyRowId != null || recomputing) return;
    const rid = rowIdOf(s);
    actionError = null;
    feedback = null;
    delete rowErrors[rid];
    busyRowId = rid;
    busyAction = 'dismiss';
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await dismissSuggestion(db, s.kind, s.key);
      });
      feedback = { text: 'Vorschlag abgelehnt.' };
      await loadSuggestions(false);
    } catch (e) {
      actionError = errorMessage(e);
      // Teilweise ausgeführte Schritte sichtbar machen, damit ein erneuter Versuch nicht ins Leere läuft.
      try {
        await loadSuggestions(false);
      } catch {
        // Fehler oben ist bereits sichtbar.
      }
    } finally {
      busyRowId = null;
      busyAction = null;
    }
  }
</script>

{#snippet collectionReason(s: CollectionSuggestion)}
  {#if s.sharedSpeakers.length > 0}
    {#if s.sharedWord != null}gemeinsames Wort ‚{s.sharedWord}‘ · {/if}gemeinsame Sprecher:
    {#each s.sharedSpeakers as sp, i (sp.id)}{#if i > 0}, {/if}<a href={`/sprecher/${sp.id}`}
        >{sp.name}</a
      >{#if sp.main} (Hauptrolle){/if}{/each}
  {:else}
    {s.reason}
  {/if}
{/snippet}

<div class="page-head">
  <div class="head-title">
    <h1>Vorschläge</h1>
    {#if !loading && !loadError}
      <span class="badge num">{suggestions.length}</span>
    {/if}
  </div>
  <div class="head-controls">
    {#if recomputing}
      <span class="muted small" role="status" aria-live="polite">Berechne neu …</span>
    {/if}
    {#if !loading}
      <button
        type="button"
        class="sm"
        onclick={() => {
          actionError = null;
          feedback = null;
          void loadSuggestions(loadError != null);
        }}
        disabled={anyBusy}
      >
        Neu berechnen
      </button>
    {/if}
  </div>
</div>

<p class="intro muted small">
  Mögliche Doppelungen bei Rollen, Sprechern und Kollektionen. Nichts wird automatisch
  zusammengeführt – abgelehnte Vorschläge erscheinen nicht wieder.
</p>

{#if loadError}
  <div class="error-box" role="alert">
    <strong>Fehler beim Berechnen der Vorschläge:</strong> {loadError}
  </div>
  <p>
    <button type="button" class="sm" onclick={() => void loadSuggestions(true)}>
      Erneut versuchen
    </button>
  </p>
{:else if loading}
  <p class="muted" role="status" aria-live="polite">Berechne Vorschläge …</p>
{:else}
  {#if actionError}
    <div class="error-box" role="alert">
      <strong>Fehler:</strong> {actionError}
    </div>
  {/if}

  {#if feedback}
    <div class="success-box" role="status">
      {feedback.text}
      {#if feedback.href && feedback.linkLabel}
        <a href={feedback.href}>{feedback.linkLabel}</a>
      {/if}
    </div>
  {/if}

  {#if suggestions.length === 0}
    <div class="notice-box empty-state">
      <p><strong>Aktuell keine offenen Vorschläge.</strong></p>
      <p class="muted small">
        Wenn mehrere Quellen unterschiedliche Rollennamen, ähnliche Sprechernamen oder
        zusammengehörige Werke liefern, erscheinen sie hier zur Prüfung.
      </p>
    </div>
  {:else}
    <!-- 1. Rollen -->
    <section class="section">
      <div class="section-heading section-head">
        <h2 class="section-title">
          <button
            type="button"
            class="collapse-toggle"
            aria-expanded={!collapsed.role}
            onclick={() => toggleSection('role')}
          >
            <span class="chevron" class:is-collapsed={collapsed.role} aria-hidden="true">▾</span>
            Rollen zusammenführen
          </button>
          <span class="badge num">{roleItems.length}</span>
        </h2>
      </div>

      {#if !collapsed.role}
        {#if roleItems.length === 0}
          <p class="muted small">Keine offenen Vorschläge für Rollen.</p>
        {:else}
          <table class="suggestions-table">
            <thead>
              <tr>
                <th class="col-proposal">Vorschlag</th>
                <th class="col-actions">Aktion</th>
              </tr>
            </thead>
            <tbody>
              {#each roleItems as s (s.key)}
                {@const rid = rowIdOf(s)}
                {@const isAccepting = busyRowId === rid && busyAction === 'accept'}
                {@const isDismissing = busyRowId === rid && busyAction === 'dismiss'}
                <tr>
                  <td class="col-proposal">
                    <div class="proposal-line">
                      <span class="proposal-title">„{s.from.name}“ → „{s.to.name}“</span>
                      <span class="meta-links small">
                        <a href={`/sprecher/${s.speaker.id}`}>{s.speaker.name}</a>
                        {#if s.workId != null}
                          <span class="sep" aria-hidden="true">·</span>
                          <a href={`/werk/${s.workId}`}>Werk</a>
                        {/if}
                        {#if s.collectionId != null}
                          <span class="sep" aria-hidden="true">·</span>
                          <a href={`/kollektion/${s.collectionId}`}>Kollektion</a>
                        {/if}
                      </span>
                    </div>
                    <div class="reason muted small">{s.reason}</div>
                  </td>
                  <td class="col-actions">
                    <form class="action-form" onsubmit={(e) => onAcceptRole(e, s)}>
                      <label class="field-label muted small" for={`role-name-${s.key}`}>
                        Zielname
                      </label>
                      <input
                        id={`role-name-${s.key}`}
                        type="text"
                        class="name-input"
                        value={getRoleName(s)}
                        oninput={(e) => setRoleName(s.key, e.currentTarget.value)}
                        disabled={anyBusy}
                      />
                      <button type="submit" class="sm primary" disabled={anyBusy}>
                        {isAccepting ? 'Übernehme …' : 'Übernehmen'}
                      </button>
                      <button
                        type="button"
                        class="sm"
                        onclick={() => onDismiss(s)}
                        disabled={anyBusy}
                      >
                        {isDismissing ? 'Lehne ab …' : 'Ablehnen'}
                      </button>
                    </form>
                    {#if rowErrors[rid]}
                      <div class="inline-error small" role="alert">{rowErrors[rid]}</div>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {/if}
    </section>

    <!-- 2. Sprecher -->
    <section class="section">
      <div class="section-heading section-head">
        <h2 class="section-title">
          <button
            type="button"
            class="collapse-toggle"
            aria-expanded={!collapsed.speaker}
            onclick={() => toggleSection('speaker')}
          >
            <span class="chevron" class:is-collapsed={collapsed.speaker} aria-hidden="true">▾</span>
            Sprecher zusammenführen
          </button>
          <span class="badge num">{speakerItems.length}</span>
        </h2>
      </div>

      {#if !collapsed.speaker}
        {#if speakerItems.length === 0}
          <p class="muted small">Keine offenen Vorschläge für Sprecher.</p>
        {:else}
          <table class="suggestions-table">
            <thead>
              <tr>
                <th class="col-proposal">Vorschlag</th>
                <th class="col-actions">Aktion</th>
              </tr>
            </thead>
            <tbody>
              {#each speakerItems as s (s.key)}
                {@const rid = rowIdOf(s)}
                {@const swapped = !!swappedSpeakers[s.key]}
                {@const keep = swapped ? s.merge : s.keep}
                {@const merge = swapped ? s.keep : s.merge}
                {@const isAccepting = busyRowId === rid && busyAction === 'accept'}
                {@const isDismissing = busyRowId === rid && busyAction === 'dismiss'}
                <tr>
                  <td class="col-proposal">
                    <div class="proposal-line">
                      <a href={`/sprecher/${merge.id}`}>{merge.name}</a>
                      <span class="arrow" aria-hidden="true">→</span>
                      <a href={`/sprecher/${keep.id}`} class="keep-link">{keep.name}</a>
                      <span class="badge badge-accent">behalten</span>
                    </div>
                    <div class="reason muted small">{s.reason}</div>
                  </td>
                  <td class="col-actions">
                    <div class="action-row">
                      <button
                        type="button"
                        class="sm"
                        onclick={() => toggleSpeakerSwap(s.key)}
                        disabled={anyBusy}
                        title={`Stattdessen „${merge.name}“ behalten`}
                      >
                        Tauschen
                      </button>
                      <button
                        type="button"
                        class="sm primary"
                        onclick={() => onAcceptSpeaker(s)}
                        disabled={anyBusy}
                      >
                        {isAccepting ? 'Übernehme …' : 'Übernehmen'}
                      </button>
                      <button
                        type="button"
                        class="sm"
                        onclick={() => onDismiss(s)}
                        disabled={anyBusy}
                      >
                        {isDismissing ? 'Lehne ab …' : 'Ablehnen'}
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {/if}
    </section>

    <!-- 3. Kollektionen -->
    <section class="section">
      <div class="section-heading section-head">
        <h2 class="section-title">
          <button
            type="button"
            class="collapse-toggle"
            aria-expanded={!collapsed.collection}
            onclick={() => toggleSection('collection')}
          >
            <span class="chevron" class:is-collapsed={collapsed.collection} aria-hidden="true">▾</span>
            Kollektionen
          </button>
          <span class="badge num">{collectionItems.length}</span>
        </h2>
      </div>

      {#if !collapsed.collection}
        {#if collectionItems.length === 0}
          <p class="muted small">Keine offenen Vorschläge für Kollektionen.</p>
        {:else}
          <table class="suggestions-table">
            <thead>
              <tr>
                <th class="col-proposal">Vorschlag</th>
                <th class="col-actions">Aktion</th>
              </tr>
            </thead>
            <tbody>
              {#each collectionItems as s (s.key)}
                {@const rid = rowIdOf(s)}
                {@const isAccepting = busyRowId === rid && busyAction === 'accept'}
                {@const isDismissing = busyRowId === rid && busyAction === 'dismiss'}
                <tr>
                  <td class="col-proposal">
                    <div class="proposal-line">
                      {#if s.target.type === 'collection'}
                        <a href={`/werk/${s.work.id}`}>{s.work.title}</a>
                        <span class="arrow" aria-hidden="true">→</span>
                        <span class="badge">Kollektion</span>
                        <a href={`/kollektion/${s.target.id}`} class="keep-link">{s.target.name}</a>
                      {:else}
                        <a href={`/werk/${s.work.id}`}>{s.work.title}</a>
                        <span class="arrow" aria-hidden="true">+</span>
                        <a href={`/werk/${s.target.id}`}>{s.target.title}</a>
                        <span class="badge">neue Kollektion</span>
                      {/if}
                    </div>
                    <div class="reason muted small">
                      {@render collectionReason(s)}
                    </div>
                  </td>
                  <td class="col-actions">
                    {#if s.target.type === 'work'}
                      <form class="action-form" onsubmit={(e) => onSubmitNewCollection(e, s)}>
                        <label class="field-label muted small" for={`col-name-${s.key}`}>
                          Name
                        </label>
                        <input
                          id={`col-name-${s.key}`}
                          type="text"
                          class="name-input"
                          placeholder="Kollektionsname"
                          value={getCollectionName(s)}
                          oninput={(e) => setCollectionName(s.key, e.currentTarget.value)}
                          disabled={anyBusy}
                        />
                        <button type="submit" class="sm primary" disabled={anyBusy}>
                          {isAccepting ? 'Übernehme …' : 'Übernehmen'}
                        </button>
                        <button
                          type="button"
                          class="sm"
                          onclick={() => onDismiss(s)}
                          disabled={anyBusy}
                        >
                          {isDismissing ? 'Lehne ab …' : 'Ablehnen'}
                        </button>
                      </form>
                      {#if rowErrors[rid]}
                        <div class="inline-error small" role="alert">{rowErrors[rid]}</div>
                      {/if}
                    {:else}
                      <div class="action-row">
                        <button
                          type="button"
                          class="sm primary"
                          onclick={() => executeAcceptCollection(s)}
                          disabled={anyBusy}
                        >
                          {isAccepting ? 'Übernehme …' : 'Übernehmen'}
                        </button>
                        <button
                          type="button"
                          class="sm"
                          onclick={() => onDismiss(s)}
                          disabled={anyBusy}
                        >
                          {isDismissing ? 'Lehne ab …' : 'Ablehnen'}
                        </button>
                      </div>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      {/if}
    </section>
  {/if}
{/if}

<style>
  .page-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 0.25rem;
  }

  .head-title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .head-title h1 {
    margin: 0;
  }

  .head-controls {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .intro {
    margin-bottom: 0.75rem;
  }

  .empty-state p {
    margin: 0 0 0.25rem;
  }

  .empty-state p:last-child {
    margin-bottom: 0;
  }

  .section-head {
    align-items: center;
    padding-bottom: 0.35rem;
  }

  .section-title {
    margin: 0;
    font-size: inherit;
    font-weight: inherit;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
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

  .suggestions-table td {
    vertical-align: middle;
  }

  .col-proposal {
    width: auto;
  }

  .col-actions {
    width: 1%;
    text-align: right;
  }

  .proposal-line {
    display: flex;
    align-items: baseline;
    gap: 0.35rem;
    flex-wrap: wrap;
  }

  .proposal-title,
  .keep-link {
    font-weight: 600;
  }

  .arrow,
  .sep {
    color: var(--text-muted);
  }

  .meta-links {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-wrap: wrap;
    margin-left: 0.25rem;
  }

  .reason {
    margin-top: 0.2rem;
    line-height: 1.35;
  }

  .action-form,
  .action-row {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.35rem;
    flex-wrap: nowrap;
  }

  .field-label {
    font-weight: 400;
    white-space: nowrap;
  }

  .name-input {
    width: 11.5rem;
    min-width: 8rem;
    padding: 0.2rem 0.45rem;
    font-size: 0.9rem;
  }

  .inline-error {
    color: var(--danger);
    margin-top: 0.25rem;
    text-align: right;
  }

  .small {
    font-size: 0.85rem;
  }

  @media (max-width: 720px) {
    .col-actions {
      width: auto;
    }

    .action-form,
    .action-row {
      flex-wrap: wrap;
    }
  }
</style>
