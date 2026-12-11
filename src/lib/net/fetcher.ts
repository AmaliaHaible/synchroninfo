export interface FetchInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export interface Fetcher {
  text(url: string, init?: FetchInit): Promise<string>;
  json<T>(url: string, init?: FetchInit): Promise<T>;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public url: string
  ) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
  }
}

type RawFetch = (url: string, init: FetchInit) => Promise<{ status: number; text: string }>;

export function createRateLimitedFetcher(
  raw: RawFetch,
  opts: {
    minIntervalMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Fetcher {
  const minIntervalMs = opts.minIntervalMs ?? 1000;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // Pro Host: Ende der Promise-Kette (immer erfüllt) und Zeitpunkt der letzten Anfrage.
  const chains = new Map<string, Promise<void>>();
  const lastEnd = new Map<string, number>();

  async function request(url: string, init: FetchInit): Promise<string> {
    const host = new URL(url).hostname;
    const previous = chains.get(host) ?? Promise.resolve();

    const run = previous.then(async () => {
      const last = lastEnd.get(host);
      if (last !== undefined) {
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
      }
      try {
        return await raw(url, init);
      } finally {
        lastEnd.set(host, now());
      }
    });

    chains.set(
      host,
      run.then(
        () => undefined,
        () => undefined
      )
    );

    const res = await run;
    if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, url);
    return res.text;
  }

  return {
    text: (url, init = {}) => request(url, init),
    async json<T>(url: string, init: FetchInit = {}): Promise<T> {
      return JSON.parse(await request(url, init)) as T;
    }
  };
}

export const USER_AGENT = 'Synchroninfo/0.1 (private desktop app)';

/** Dünner Wrapper um @tauri-apps/plugin-http (benötigt die Tauri-Laufzeit, nicht unit-testbar). */
export async function tauriRawFetch(
  url: string,
  init: FetchInit
): Promise<{ status: number; text: string }> {
  const { fetch } = await import('@tauri-apps/plugin-http');
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: { ...(init.headers ?? {}), 'User-Agent': USER_AGENT },
    body: init.body
  });
  return { status: res.status, text: await res.text() };
}
