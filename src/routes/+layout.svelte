<script lang="ts">
  import '../app.css';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  let headerQuery = $state('');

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

  .main-nav a:hover {
    color: var(--accent);
    text-decoration: none;
  }

  .main-nav a[aria-current='page'] {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }
</style>
