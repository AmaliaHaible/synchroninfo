import type { Db } from '$lib/db/db';
import { openTauriDb } from '$lib/db/tauri-db';
import { getSetting } from '$lib/domain/settings';
import { createTvdbClient, type TvdbClient } from '$lib/meta/tvdb';
import { createConcurrentFetcher, createRateLimitedFetcher, tauriRawFetch, type Fetcher } from '$lib/net/fetcher';
import { createSynchronkartei } from '$lib/sources/synchronkartei';
import type { SourceAdapter, SourceId } from '$lib/sources/types';

export interface Services {
  db: Db;
  fetcher: Fetcher;
  adapters: Partial<Record<SourceId, SourceAdapter>>;
  adapterList: SourceAdapter[];
  tvdb: TvdbClient;
}

let servicesPromise: Promise<Services> | null = null;

async function initServices(): Promise<Services> {
  const db = await openTauriDb();
  const fetcher = createRateLimitedFetcher(tauriRawFetch);
  const synchronkartei = createSynchronkartei(fetcher);
  const adapters: Partial<Record<SourceId, SourceAdapter>> = { synchronkartei };
  const adapterList: SourceAdapter[] = [synchronkartei];
  const tvdb = createTvdbClient(createConcurrentFetcher(tauriRawFetch), () => getSetting(db, 'tvdbApiKey'));
  return { db, fetcher, adapters, adapterList, tvdb };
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
