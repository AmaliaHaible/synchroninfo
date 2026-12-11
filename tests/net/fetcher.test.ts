import { describe, it, expect, vi } from 'vitest';
import { createConcurrentFetcher, createRateLimitedFetcher, HttpError } from '$lib/net/fetcher';

function setup(rawImpl?: (url: string) => Promise<{ status: number; text: string }>) {
  let clock = 0;
  const sleep = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const raw = vi.fn(rawImpl ?? (async () => ({ status: 200, text: 'ok' })));
  const fetcher = createRateLimitedFetcher(raw, { now: () => clock, sleep });
  return { fetcher, raw, sleep };
}

describe('createRateLimitedFetcher', () => {
  it('waits between requests to same host', async () => {
    const { fetcher, sleep } = setup();
    await fetcher.text('https://a.de/1');
    await fetcher.text('https://a.de/2');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(900);
    expect(sleep.mock.calls[0][0]).toBeLessThanOrEqual(1000);
  });

  it('does not wait across hosts', async () => {
    const { fetcher, sleep } = setup();
    await fetcher.text('https://a.de/1');
    await fetcher.text('https://b.de/1');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('requests are sequential per host', async () => {
    let open = 0;
    let maxOpen = 0;
    const { fetcher, raw } = setup(async () => {
      open++;
      maxOpen = Math.max(maxOpen, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return { status: 200, text: 'ok' };
    });
    await Promise.all([fetcher.text('https://a.de/1'), fetcher.text('https://a.de/2'), fetcher.text('https://a.de/3')]);
    expect(raw).toHaveBeenCalledTimes(3);
    expect(maxOpen).toBe(1);
  });

  it('non-2xx throws HttpError', async () => {
    const { fetcher } = setup(async () => ({ status: 404, text: 'nope' }));
    const err = await fetcher.text('https://a.de/x').catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(404);
    expect(err.url).toBe('https://a.de/x');
  });

  it('a failed request does not block the next one', async () => {
    let n = 0;
    const { fetcher } = setup(async () => {
      if (n++ === 0) throw new Error('network');
      return { status: 200, text: 'ok' };
    });
    await expect(fetcher.text('https://a.de/1')).rejects.toThrow('network');
    await expect(fetcher.text('https://a.de/2')).resolves.toBe('ok');
  });

  it('json parses the body and passes init through', async () => {
    const { fetcher, raw } = setup(async () => ({ status: 200, text: '{"a":1}' }));
    const init = { method: 'POST' as const, headers: { Authorization: 'Bearer x' }, body: '{"q":1}' };
    const res = await fetcher.json<{ a: number }>('https://a.de/j', init);
    expect(res).toEqual({ a: 1 });
    expect(raw).toHaveBeenCalledWith('https://a.de/j', init);
  });
});

describe('createConcurrentFetcher', () => {
  it('concurrent fetcher runs at most 5 at once', async () => {
    let open = 0;
    let maxOpen = 0;
    const raw = vi.fn(async () => {
      open++;
      maxOpen = Math.max(maxOpen, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return { status: 200, text: 'ok' };
    });
    const fetcher = createConcurrentFetcher(raw);
    await Promise.all(Array.from({ length: 12 }, (_, i) => fetcher.text(`https://a.de/${i}`)));
    expect(raw).toHaveBeenCalledTimes(12);
    expect(maxOpen).toBe(5);
  });

  it('retries 429 using Retry-After', async () => {
    const sleep = vi.fn(async () => {});
    const raw = vi
      .fn<(url: string) => Promise<{ status: number; text: string; retryAfter?: string | null }>>()
      .mockResolvedValueOnce({ status: 429, text: '', retryAfter: '1' })
      .mockResolvedValueOnce({ status: 200, text: 'ok' });
    const fetcher = createConcurrentFetcher(raw, { sleep });
    await expect(fetcher.text('https://a.de/x')).resolves.toBe('ok');
    expect(raw).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it('caps Retry-After at 30 seconds', async () => {
    const sleep = vi.fn(async () => {});
    const raw = vi
      .fn<(url: string) => Promise<{ status: number; text: string; retryAfter?: string | null }>>()
      .mockResolvedValueOnce({ status: 429, text: '', retryAfter: '3600' })
      .mockResolvedValueOnce({ status: 200, text: 'ok' });
    const fetcher = createConcurrentFetcher(raw, { sleep });
    await expect(fetcher.text('https://a.de/x')).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledWith(30000);
  });

  it('gives up after 3 retries', async () => {
    const sleep = vi.fn(async () => {});
    const raw = vi.fn(async () => ({ status: 429, text: '' }));
    const fetcher = createConcurrentFetcher(raw, { sleep });
    const err = await fetcher.text('https://a.de/x').catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(429);
    expect(raw).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('non-2xx throws HttpError and releases its slot', async () => {
    let n = 0;
    const raw = vi.fn(async () => ({ status: n++ === 0 ? 500 : 200, text: 'ok' }));
    const fetcher = createConcurrentFetcher(raw, { maxConcurrent: 1 });
    await expect(fetcher.text('https://a.de/1')).rejects.toMatchObject({ status: 500 });
    await expect(fetcher.text('https://a.de/2')).resolves.toBe('ok');
  });
});
