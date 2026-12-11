<script lang="ts">
  import { appConfigDir, join } from '@tauri-apps/api/path';
  import { getSetting, setSetting } from '$lib/domain/settings';
  import { getServices, serialize } from '$lib/services';

  let tvdbApiKey = $state('');
  let showKey = $state(false);
  let loading = $state(true);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let savedMessage = $state<string | null>(null);
  let dbPath = $state<string | null>(null);
  let dbPathLoading = $state(true);

  function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  $effect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { db } = await getServices();
        const existing = await getSetting(db, 'tvdbApiKey');
        if (!cancelled) {
          tvdbApiKey = existing ?? '';
          loading = false;
        }
      } catch (e) {
        if (!cancelled) {
          error = errorMessage(e);
          loading = false;
        }
      }
    })();

    (async () => {
      try {
        const dir = await appConfigDir();
        const full = await join(dir, 'synchroninfo.db');
        if (!cancelled) dbPath = full;
      } catch {
        // Außerhalb der Tauri-Laufzeit (z. B. im Browser) bleibt der Fallback-Hinweis stehen.
      } finally {
        if (!cancelled) dbPathLoading = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  async function onSave(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    savedMessage = null;
    saving = true;
    const trimmed = tvdbApiKey.trim();
    try {
      await serialize(async () => {
        const { db } = await getServices();
        await setSetting(db, 'tvdbApiKey', trimmed);
      });
      tvdbApiKey = trimmed;
      savedMessage = trimmed ? 'TVDB-API-Key gespeichert.' : 'TVDB-API-Key entfernt.';
    } catch (e) {
      error = errorMessage(e);
    } finally {
      saving = false;
    }
  }
</script>

<h1>Einstellungen</h1>

{#if error}
  <div class="error-box" role="alert">
    <strong>Fehler:</strong> {error}
  </div>
{/if}

<section class="section">
  <h2 class="section-heading">TVDB-API</h2>
  <div class="panel">
    {#if loading}
      <p class="muted">Lade Einstellungen …</p>
    {:else}
      <form class="stack" onsubmit={onSave}>
        <div class="field">
          <label for="tvdb-api-key">TVDB-API-Key</label>
          <div class="row key-row">
            <input
              id="tvdb-api-key"
              type={showKey ? 'text' : 'password'}
              bind:value={tvdbApiKey}
              oninput={() => (savedMessage = null)}
              autocomplete="off"
              spellcheck={false}
              placeholder="API-Key für TheTVDB v4 eingeben"
              disabled={saving}
            />
            <button
              type="button"
              onclick={() => (showKey = !showKey)}
              disabled={saving}
            >
              {showKey ? 'Verbergen' : 'Anzeigen'}
            </button>
          </div>
          <p class="muted hint">
            Wird für die Suche und Metadaten (Titel, Jahr, Kollektionen) von Filmen und Serien über die TVDB v4 API benötigt.
          </p>
        </div>

        <div class="row">
          <button type="submit" class="primary" disabled={saving}>
            {saving ? 'Speichere …' : 'Speichern'}
          </button>
        </div>

        {#if savedMessage}
          <div class="success-box" role="status">{savedMessage}</div>
        {/if}
      </form>
    {/if}
  </div>
</section>

<section class="section">
  <h2 class="section-heading">Datenbank</h2>
  <div class="panel stack">
    <p>
      Alle Werke, Besetzungen, Markierungen und Einstellungen werden lokal in einer SQLite-Datenbank gespeichert.
    </p>
    <p>
      <strong>Speicherort:</strong>
      {#if dbPathLoading}
        <span class="muted">wird ermittelt …</span>
      {:else if dbPath}
        <code>{dbPath}</code>
      {:else}
        <code>synchroninfo.db</code> im App-Konfigurationsverzeichnis
        <span class="muted">(unter Windows üblicherweise <code>%APPDATA%\de.synchroninfo.app\synchroninfo.db</code>)</span>
      {/if}
    </p>
    <p class="muted hint">
      Für Sicherungen oder den Umzug auf einen anderen Rechner kann diese Datei (bei geschlossener App) einfach kopiert werden.
    </p>
  </div>
</section>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .key-row input {
    flex: 1 1 280px;
    max-width: 460px;
  }

  .hint {
    font-size: 0.88rem;
  }
</style>
