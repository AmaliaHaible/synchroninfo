import type { Fetcher } from '$lib/net/fetcher';
import {
  PageStructureError,
  type SourceAdapter,
  type SourceCredit,
  type SourceWorkPage,
  type WorkKind
} from './types';

const BASE = 'https://www.anisearch.de';

function collapse(s: string): string {
  return s.replace(/\s+/gu, ' ').trim();
}

function capitalize(part: string): string {
  const chars = Array.from(part);
  return chars.length === 0 ? '' : chars[0].toUpperCase() + chars.slice(1).join('').toLowerCase();
}

/**
 * aniSearch schreibt Nachnamen in Großbuchstaben („Corinna DORENKAMP“).
 * Wörter, die komplett aus Großbuchstaben bestehen (mind. 2 Buchstaben), werden
 * je Teil kapitalisiert; Trenner `-`, `'`, `’` und `.` bleiben erhalten.
 */
export function formatAnisearchName(name: string): string {
  return name
    .split(/(\s+)/u)
    .map((word) => {
      const letters = word.match(/\p{L}/gu) ?? [];
      if (letters.length < 2 || word !== word.toUpperCase() || word === word.toLowerCase()) return word;
      return word
        .split(/([-'’.])/u)
        .map((part) => (/^[-'’.]$/u.test(part) ? part : capitalize(part)))
        .join('');
    })
    .join('');
}

export function parseAnisearchKindText(type: string): WorkKind {
  return collapse(type).startsWith('Film') ? 'film' : 'serie';
}

function personUrl(href: string): string | null {
  const m = /person\/(\d+)/u.exec(href);
  return m ? `${BASE}/person/${m[1]}` : null;
}

/** Text des Elements bis zum ersten <br>, ohne `span.f10g` (Episodenangaben) und ohne Bilder. */
function roleText(item: Element): string {
  let out = '';
  for (const node of Array.from(item.childNodes)) {
    if (node.nodeType === 1) {
      const el = node as Element;
      if (el.tagName === 'BR') break;
      if (el.tagName === 'IMG' || el.classList.contains('f10g')) continue;
      out += el.textContent ?? '';
    } else if (node.nodeType === 3) {
      out += node.textContent ?? '';
    }
  }
  return collapse(out);
}

function kindOfDocument(doc: Document): WorkKind {
  const info = doc.querySelector('#information .type');
  if (info) return parseAnisearchKindText(info.textContent ?? '');
  // Die Sprecherseite hat keinen #information-Block; dort steht die Art im Open-Graph-Typ.
  const og = doc.querySelector('meta[property="og:type"]')?.getAttribute('content') ?? '';
  return og === 'video.movie' ? 'film' : 'serie';
}

export type AnisearchWorkInfo = SourceWorkPage & { kind: WorkKind; anisearchId: string };

export function parseSeiyuuPage(html: string): AnisearchWorkInfo {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const h1 = doc.querySelector('h1#htitle');
  const sections = Array.from(doc.querySelectorAll('section[id^=seiyuu]'));
  if (!h1 && sections.length === 0) {
    throw new PageStructureError('aniSearch: weder Titel noch Sprecherabschnitt gefunden');
  }
  if (!h1) throw new PageStructureError('aniSearch: Titel (h1#htitle) fehlt');

  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';
  const idMatch = /\/anime\/(\d+)/u.exec(canonical);
  if (!idMatch) throw new PageStructureError('aniSearch: Anime-ID (canonical) fehlt');
  // Ohne Sprecherabschnitte ist es nur dann eine gültige (leere) Sprecherseite, wenn sie sich als solche ausweist.
  if (sections.length === 0 && !/\/seiyuu\/?$/u.test(canonical)) {
    throw new PageStructureError('aniSearch: keine Sprecherseite (kein Sprecherabschnitt)');
  }

  const clone = h1.cloneNode(true) as Element;
  clone.querySelector('span.release_year')?.remove();
  const title = collapse(clone.textContent ?? '');
  if (!title) throw new PageStructureError('aniSearch: Titel ist leer');
  const yearMatch = /\d{4}/u.exec(h1.querySelector('span.release_year')?.textContent ?? '');
  const year = yearMatch ? Number(yearMatch[0]) : null;

  const credits: SourceCredit[] = [];
  for (const section of sections) {
    const isMain = section.id === 'seiyuu1';
    for (const tr of section.querySelectorAll('table.fseiyuu tbody tr')) {
      const item = tr.querySelector('.seiyuuItem.seiyuu_de');
      if (!item) continue;
      const roleName = roleText(item);
      if (!roleName) continue;
      const imageUrl = tr.querySelector('th a.thumb img')?.getAttribute('src') || null;
      for (const a of item.querySelectorAll('a[href^="person/"]')) {
        const speakerName = formatAnisearchName(collapse(a.textContent ?? ''));
        if (!speakerName) continue;
        credits.push({
          roleName,
          speakerName,
          speakerUrl: personUrl(a.getAttribute('href') ?? ''),
          isMain,
          position: credits.length,
          imageUrl
        });
      }
    }
  }

  return {
    title,
    year,
    versionLabel: null,
    credits,
    kind: kindOfDocument(doc),
    anisearchId: idMatch[1]
  };
}

export interface AnisearchRelation {
  anisearchId: string;
  title: string;
  year: number | null;
  kind: WorkKind;
  relation: string;
}

export function parseRelations(html: string): AnisearchRelation[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: AnisearchRelation[] = [];
  for (const li of doc.querySelectorAll('section#relations_anime li')) {
    const a = li.querySelector('a.anime-item');
    const id = /^\/?anime\/(\d+)/u.exec(a?.getAttribute('href') ?? '')?.[1];
    const title = collapse(li.querySelector('.title')?.textContent ?? '');
    if (!a || !id || !title) continue;
    const date = collapse(li.querySelector('.date')?.textContent ?? '');
    const y = /\((\d{4})\)/u.exec(date);
    out.push({
      anisearchId: id,
      title,
      year: y ? Number(y[1]) : null,
      kind: parseAnisearchKindText(date),
      relation: collapse(li.querySelector('.header')?.textContent ?? '')
    });
  }
  return out;
}

export function createAnisearch(fetcher: Fetcher) {
  const fetchWorkInfo = async (url: string): Promise<AnisearchWorkInfo> =>
    parseSeiyuuPage(await fetcher.text(`${url.replace(/\/+$/u, '')}/seiyuu`));

  const adapter: SourceAdapter & {
    related(anisearchId: string): Promise<AnisearchRelation[]>;
    fetchWorkInfo(url: string): Promise<AnisearchWorkInfo>;
  } = {
    id: 'anisearch',
    kinds: ['film', 'serie'],
    // Die aniSearch-Suche ist bot-geschützt und wird nie aufgerufen.
    async search() {
      return [];
    },
    fetchWork: fetchWorkInfo,
    fetchWorkInfo,
    async related(anisearchId) {
      return parseRelations(await fetcher.text(`${BASE}/anime/${anisearchId}/relations`));
    }
  };
  return adapter;
}

export type AnisearchAdapter = ReturnType<typeof createAnisearch>;
