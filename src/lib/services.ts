import type { Db } from '$lib/db/db';
import { openTauriDb } from '$lib/db/tauri-db';
import { getSetting } from '$lib/domain/settings';
import { createTvdbClient, type TvdbClient } from '$lib/meta/tvdb';
import { createWikidata, type Wikidata } from '$lib/meta/wikidata';
import { createConcurrentFetcher, createRateLimitedFetcher, tauriRawFetch, type Fetcher } from '$lib/net/fetcher';
import { createAnisearch, type AnisearchAdapter } from '$lib/sources/anisearch';
import { createSpielestimmen } from '$lib/sources/spielestimmen';
import { createSynchronkartei } from '$lib/sources/synchronkartei';
import type { SourceAdapter, SourceId } from '$lib/sources/types';

export interface Services {
  db: Db;
  fetcher: Fetcher;
  adapters: Partial<Record<SourceId, SourceAdapter>> & { anisearch: AnisearchAdapter };
  adapterList: SourceAdapter[];
  tvdb: TvdbClient;
  wikidata: Wikidata;
}

let servicesPromise: Promise<Services> | null = null;

async function initServices(): Promise<Services> {
  const db = await openTauriDb();
  const fetcher = createRateLimitedFetcher(tauriRawFetch);
  // Gescrapte Quellen und Wikidata teilen sich den Fetcher mit 1 Anfrage/s pro Host.
  const synchronkartei = createSynchronkartei(fetcher);
  const anisearch = createAnisearch(fetcher);
  const spielestimmen = createSpielestimmen(fetcher);
  const adapters = { synchronkartei, anisearch, spielestimmen };
  const adapterList: SourceAdapter[] = [synchronkartei, anisearch, spielestimmen];
  const wikidata = createWikidata(fetcher);
  const tvdb = createTvdbClient(createConcurrentFetcher(tauriRawFetch), () => getSetting(db, 'tvdbApiKey'));
  return { db, fetcher, adapters, adapterList, tvdb, wikidata };
}

/** Initialisiert Datenbank, HTTP-Fetcher, Quellen-Adapter und TVDB-Client einmalig (memoisiert). */
export function getServices(): Promise<Services> {
  if (!servicesPromise) {
    servicesPromise = initServices().catch((err) => {
      servicesPromise = null;
      throw err;
    });
  }
  return servicesPromise;
}

let writeQueue: Promise<void> = Promise.resolve();

/** Führt schreibende DB-Operationen strikt nacheinander aus, damit sich Writes nicht überschneiden. */
export function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
