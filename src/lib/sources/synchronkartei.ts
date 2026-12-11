import type { Fetcher } from '$lib/net/fetcher';
import { normName, parseYearRange } from '$lib/text/normalize';
import {
  PageStructureError,
  type SourceAdapter,
  type SourceCandidate,
  type SourceCredit,
  type SourceWorkPage,
  type WorkKind
} from './types';

const BASE = 'https://www.synchronkartei.de';

function parseDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function absUrl(href: string): string {
  return new URL(href, BASE + '/').href;
}

function collapse(s: string): string {
  return s.replace(/\s+/gu, ' ').trim();
}

const LISTS: { id: string; kind: WorkKind }[] = [
  { id: 'filme', kind: 'film' },
  { id: 'serien', kind: 'serie' }
];

export function parseSearch(html: string): SourceCandidate[] {
  const doc = parseDoc(html);
  const out: SourceCandidate[] = [];
  for (const { id, kind } of LISTS) {
    let el = doc.getElementById(id)?.nextElementSibling ?? null;
    while (el && el.tagName !== 'UL' && el.tagName !== 'H2') el = el.nextElementSibling;
    if (!el || el.tagName !== 'UL') continue;
    for (const a of el.querySelectorAll('li > a[href]')) {
      let text = collapse(a.textContent ?? '');
      let versionLabel: string | null = null;
      const v = /\s*\[([^\]]*)\]$/u.exec(text);
      if (v) {
        versionLabel = v[1].trim() || null;
        text = text.slice(0, v.index);
      }
      const y = /\s*(\(\s*\d{4}[^)]*\))$/u.exec(text);
      let year: number | null = null;
      if (y) {
        year = parseYearRange(y[1]).from;
        text = text.slice(0, y.index);
      }
      const title = text.trim();
      if (!title) continue;
      out.push({
        source: 'synchronkartei',
        url: absUrl(a.getAttribute('href')!),
        title,
        year,
        kind,
        versionLabel
      });
    }
  }
  return out;
}

export function parseWorkPage(html: string): SourceWorkPage {
  const doc = parseDoc(html);
  const h1 = doc.querySelector('h1');
  const table = doc.querySelector('table.table');
  if (!h1 || !table) throw new PageStructureError('Synchronkartei: Titel oder Besetzungstabelle fehlt');

  const small = h1.querySelector('small');
  const year = small ? parseYearRange(small.textContent ?? '').from : null;
  const h1c = h1.cloneNode(true) as Element;
  h1c.querySelectorAll('small, a').forEach((n) => n.remove());
  const title = collapse(h1c.textContent ?? '');
  if (!title) throw new PageStructureError('Synchronkartei: leerer Titel');

  let versionLabel: string | null = null;
  for (const strong of doc.querySelectorAll('p > strong')) {
    if (collapse(strong.textContent ?? '').replace(/:$/, '') === 'Version') {
      const clone = strong.parentElement!.cloneNode(true) as Element;
      clone.querySelector('strong')?.remove();
      versionLabel = collapse(clone.textContent ?? '') || null;
      break;
    }
  }

  const credits: SourceCredit[] = [];
  const seen = new Set<string>();
  for (const tr of table.querySelectorAll('tbody tr')) {
    const cells = Array.from(tr.children);
    const idx = cells.findIndex((c) => c.querySelector('a[href$="/sprecher"]'));
    if (idx < 0) continue;
    const link = cells[idx].querySelector('a[href$="/sprecher"]')!;
    const speakerName = (link.textContent ?? '').trim();
    const roleName = collapse(cells[idx + 1]?.textContent ?? '');
    if (!speakerName || !roleName) continue;
    const speakerUrl = absUrl(link.getAttribute('href')!);
    const key = `${normName(roleName)}|${speakerUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    credits.push({
      roleName,
      speakerName,
      speakerUrl,
      isMain: null,
      position: credits.length,
      imageUrl: null
    });
  }
  return { title, year, versionLabel, credits };
}

export function createSynchronkartei(fetcher: Fetcher): SourceAdapter {
  return {
    id: 'synchronkartei',
    kinds: ['film', 'serie'],
    async search(query) {
      return parseSearch(await fetcher.text(`${BASE}/suche?q=${encodeURIComponent(query)}`));
    },
    async fetchWork(url) {
      return parseWorkPage(await fetcher.text(url));
    }
  };
}
