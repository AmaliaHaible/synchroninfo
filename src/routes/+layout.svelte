<script lang="ts">
  import '../app.css';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { countSuggestions } from '$lib/domain/suggestions';
  import { getServices } from '$lib/services';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  let headerQuery = $state('');
  let suggestionCount = $state(0);
  let countSeq = 0;

  async function refreshSuggestionCount() {
    const seq = ++countSeq;
    try {
      const { db } = await getServices();
      const n = await countSuggestions(db);
      if (seq === countSeq) {
        suggestionCount = n;
      }
    } catch {
      if (seq === countSeq) {
        suggestionCount = 0;
      }
    }
  }

  // Nur bei Seitenwechsel neu zählen (nicht bei ?q=-Änderungen der Suche); die Vorschlagsseite meldet selbst.
  afterNavigate(({ from, to }) => {
    if (to?.url.pathname === '/vorschlaege') return;
    if (from && from.url.pathname === to?.url.pathname) return;
    void refreshSuggestionCount();
  });

  $effect(() => {
    const onCount = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'number') {
        countSeq++;
        suggestionCount = event.detail;
      }
    };
    window.addEventListener('synchroninfo:suggestions-count', onCount);
    return () => {
      window.removeEventListener('synchroninfo:suggestions-count', onCount);
    };
  });

  $effect(() => {
    if (page.url.pathname === '/') {
      headerQuery = page.url.searchParams.get('q') ?? '';
    }
  });

  async function onHeaderSearch(event: SubmitEvent) {
    event.preventDefault();
    const q = headerQuery.trim();
    const target = q ? `/?q=${encodeURIComponent(q)}` : '/';
    await goto(target);
  }
</script>

<header class="site-header">
  <div class="header-inner">
    <a class="brand" href="/">Synchroninfo</a>

    <form class="header-search" role="search" onsubmit={onHeaderSearch}>
      <input
        type="search"
        bind:value={headerQuery}
        placeholder="Sprecher, Rolle, Werk …"
        aria-label="Schnellsuche"
      />
      <button type="submit" class="sm">Suchen</button>
    </form>

    <nav class="main-nav" aria-label="Hauptnavigation">
      <a
        href="/hinzufuegen"
        aria-current={page.url.pathname.startsWith('/hinzufuegen') ? 'page' : undefined}
      >
        Hinzufügen
      </a>
      <a
        href="/vorschlaege"
        class="nav-suggestions"
        aria-current={page.url.pathname.startsWith('/vorschlaege') ? 'page' : undefined}
      >
        Vorschläge{#if suggestionCount > 0}<span
            class="nav-badge num"
            aria-label={suggestionCount === 1
              ? '1 offener Vorschlag'
              : `${suggestionCount} offene Vorschläge`}>{suggestionCount}</span
          >{/if}
      </a>
      <a
        href="/einstellungen"
        aria-current={page.url.pathname.startsWith('/einstellungen') ? 'page' : undefined}
      >
        Einstellungen
      </a>
    </nav>
  </div>
</header>

<main class="container">
  {@render children()}
</main>

<style>
  .site-header {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }

  .header-inner {
    max-width: 980px;
    margin: 0 auto;
    padding: 0.5rem 1.25rem;
    display: flex;
    align-items: center;
    gap: 0.9rem;
    flex-wrap: wrap;
  }

  .brand {
    font-size: 1.05rem;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--text);
    text-decoration: none;
    white-space: nowrap;
  }

  .brand:hover {
    color: var(--accent);
    text-decoration: none;
  }

  .header-search {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex: 1 1 220px;
    max-width: 380px;
  }

  .header-search input {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0.25rem 0.5rem;
    font-size: 0.92rem;
  }

  .main-nav {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 0.9rem;
  }

  .main-nav a {
    color: var(--text);
    font-weight: 500;
    padding: 0.2rem 0;
    border-bottom: 2px solid transparent;
    text-decoration: none;
    white-space: nowrap;
  }

  .main-nav a.nav-suggestions {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .nav-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.25rem;
    padding: 0.05rem 0.35rem;
    font-size: 0.74rem;
    font-weight: 600;
    line-height: 1.2;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
  }

  .main-nav a:hover {
    color: var(--accent);
    text-decoration: none;
  }

  .main-nav a[aria-current='page'] {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }

  .main-nav a[aria-current='page'] .nav-badge {
    background: var(--accent);
    color: var(--accent-contrast);
  }
</style>
