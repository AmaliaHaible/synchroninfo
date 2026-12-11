import type { Fetcher } from '$lib/net/fetcher';
import {
  PageStructureError,
  type SourceAdapter,
  type SourceCandidate,
  type SourceCredit,
  type SourceWorkPage
} from './types';

const BASE = 'https://spielestimmen.de';

const MONTHS: Record<string, number> = {
  januar: 1,
  februar: 2,
  märz: 3,
  april: 4,
  mai: 5,
  juni: 6,
  juli: 7,
  august: 8,
  september: 9,
  oktober: 10,
  november: 11,
  dezember: 12
};

function collapse(s: string): string {
  return s.replace(/\s+/gu, ' ').trim();
}

function decodeEntities(s: string): string {
  const el = new DOMParser().parseFromString(`<body>${s}</body>`, 'text/html').body;
  return collapse(el.textContent ?? '');
}

function absUrl(href: string): string {
  return new URL(href, BASE + '/').href;
}

export function parseSearchJson(json: unknown): SourceCandidate[] {
  if (!Array.isArray(json)) {
    throw new PageStructureError('Spielestimmen: unerwartete Suchantwort (kein Array)');
  }
  const out: SourceCandidate[] = [];
  for (const item of json as Record<string, unknown>[]) {
    const link = item?.link;
    const rendered = (item?.title as { rendered?: unknown } | undefined)?.rendered;
    if (typeof link !== 'string' || typeof rendered !== 'string') continue;
    let title = decodeEntities(rendered);
    let year: number | null = null;
    const y = /\s*\((\d{4})\)$/u.exec(title);
    if (y) {
      year = Number(y[1]);
      title = title.slice(0, y.index).trim();
    }
    if (!title) continue;
    out.push({ source: 'spielestimmen', url: link, title, year, kind: 'spiel', versionLabel: null });
  }
  return out;
}

/** Liest „26. Oktober 2012“ bzw. „2012“; Datum nur bei vollständiger Angabe. */
function parseReleaseDate(text: string): { year: number | null; releaseDate: string | null } {
  const full = /(\d{1,2})\.\s*([A-Za-zÄÖÜäöüß]+)\s+(\d{4})/u.exec(text);
  if (full) {
    const month = MONTHS[full[2].toLowerCase()];
    const day = Number(full[1]);
    const t = month ? new Date(Date.UTC(Number(full[3]), month - 1, day)) : null;
    if (
      t &&
      t.getUTCFullYear() === Number(full[3]) &&
      t.getUTCMonth() === month - 1 &&
      t.getUTCDate() === day
    ) {
      const iso = `${full[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { year: Number(full[3]), releaseDate: iso };
    }
  }
  const y = /\b(\d{4})\b/u.exec(text);
  return { year: y ? Number(y[1]) : null, releaseDate: null };
}

export function parseGamePage(html: string): SourceWorkPage {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = collapse(doc.querySelector('h1.elementor-heading-title')?.textContent ?? '');
  const containers = Array.from(doc.querySelectorAll('.elementor-shortcode'));
  if (!title || containers.length === 0) {
    throw new PageStructureError('Spielestimmen: Titel oder Besetzung fehlt');
  }

  // „Weitere Rollen“ liegt außerhalb von .elementor-shortcode, im selben Shortcode-Widget.
  const scopes = new Set<Element>();
  for (const c of containers) scopes.add(c.closest('.elementor-widget-shortcode') ?? c);

  const credits: SourceCredit[] = [];
  let sections = 0;
  for (const scope of scopes) {
    for (const h of scope.querySelectorAll('h2, h3')) {
      const heading = collapse(h.textContent ?? '');
      if (h.tagName === 'H2') {
        const isMain = heading === 'Hauptrollen' ? true : heading === 'Nebenrollen' ? false : null;
        if (isMain === null) continue;
        sections++;
        let el = h.nextElementSibling;
        while (el && el.tagName !== 'TABLE' && el.tagName !== 'H2') el = el.nextElementSibling;
        if (!el || el.tagName !== 'TABLE') {
          throw new PageStructureError(`Spielestimmen: Tabelle zu „${heading}“ fehlt`);
        }
        for (const tr of el.querySelectorAll('tbody tr')) {
          const tds = tr.querySelectorAll('td');
          if (tds.length < 2) continue;
          const roleName = collapse(tds[0].textContent ?? '');
          const a = tds[1].querySelector('a[href*="/personen/"]');
          const speakerName = collapse((a ?? tds[1]).textContent ?? '');
          if (!roleName || !speakerName) continue;
          credits.push({
            roleName,
            speakerName,
            speakerUrl: a ? absUrl(a.getAttribute('href')!) : null,
            isMain,
            position: credits.length,
            imageUrl: null
          });
        }
      } else if (heading === 'Weitere Rollen') {
        sections++;
        let el = h.nextElementSibling;
        while (el && !(el.tagName === 'DIV' && el.classList.contains('list'))) {
          if (el.tagName === 'H2' || el.tagName === 'H3') break;
          el = el.nextElementSibling;
        }
        if (!el || !el.classList.contains('list')) {
          throw new PageStructureError('Spielestimmen: Liste zu „Weitere Rollen“ fehlt');
        }
        for (const a of el.querySelectorAll('a[href*="/personen/"]')) {
          const speakerName = collapse(a.textContent ?? '');
          if (!speakerName) continue;
          credits.push({
            roleName: 'Weitere Rollen',
            speakerName,
            speakerUrl: absUrl(a.getAttribute('href')!),
            isMain: false,
            position: credits.length,
            imageUrl: null
          });
        }
      }
    }
  }

  if (sections === 0) {
    throw new PageStructureError('Spielestimmen: keine Rollenüberschrift erkannt');
  }

  let year: number | null = null;
  let releaseDate: string | null = null;
  for (const w of doc.querySelectorAll('.elementor-widget-text-editor')) {
    const text = collapse(w.textContent ?? '');
    if (text.startsWith('Erstveröffentlichung:')) {
      ({ year, releaseDate } = parseReleaseDate(text.slice('Erstveröffentlichung:'.length)));
      break;
    }
  }

  const originalTitle =
    collapse(doc.querySelector('.game-title + .elementor-widget-text-editor')?.textContent ?? '') || null;

  return { title, year, originalTitle, releaseDate, versionLabel: null, credits };
}

export function createSpielestimmen(fetcher: Fetcher): SourceAdapter {
  return {
    id: 'spielestimmen',
    kinds: ['spiel'],
    async search(query) {
      const url = `${BASE}/wp-json/wp/v2/spiele?search=${encodeURIComponent(query)}&per_page=20&_fields=id,title,link,slug`;
      return parseSearchJson(await fetcher.json<unknown>(url));
    },
    async fetchWork(url) {
      return parseGamePage(await fetcher.text(url));
    }
  };
}
