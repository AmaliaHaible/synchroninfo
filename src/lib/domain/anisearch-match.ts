import { errorMessage } from '$lib/errors';
import type { Wikidata } from '$lib/meta/wikidata';
import type { AnisearchAdapter } from '$lib/sources/anisearch';
import type { SourceCandidate } from '$lib/sources/types';
import type { MatchResult } from './matching';

/** Höchstzahl der Kandidaten (Treffer + Fortsetzungen/Vorgänger). */
const MAX_ENTRIES = 6;
const CHAIN_RELATIONS = new Set(['Sequel', 'Prequel']);

function animeUrl(id: string): string {
  return `https://www.anisearch.de/anime/${id}`;
}

/**
 * aniSearch-Kandidaten ohne aniSearch-Suche: Wikidata liefert die aniSearch-ID zur TVDB-ID; dazu kommen
 * Fortsetzungen/Vorgänger derselben Art (je weiterer Schritt eine Relations-Abfrage). Der Treffer wird vorgewählt.
 */
export async function findAnisearchCandidates(
  wikidata: Wikidata,
  anisearch: AnisearchAdapter,
  work: { kind: 'film' | 'serie'; tvdbKind: 'movie' | 'series'; tvdbId: string }
): Promise<MatchResult> {
  const candidates: SourceCandidate[] = [];
  const autoPicked: SourceCandidate[] = [];
  try {
    const hitId = await wikidata.anisearchIdFor(work.tvdbKind, work.tvdbId);
    if (hitId == null) return { source: 'anisearch', candidates, autoPicked, error: null };

    let info: Awaited<ReturnType<AnisearchAdapter['fetchWorkInfo']>>;
    try {
      info = await anisearch.fetchWorkInfo(animeUrl(hitId));
    } catch (e) {
      // Die Wikidata-Verknüpfung bleibt nutzbar: ungeprüft und nicht vorgewählt anbieten.
      candidates.push({
        source: 'anisearch',
        url: animeUrl(hitId),
        title: `aniSearch #${hitId}`,
        year: null,
        kind: work.kind,
        versionLabel: null
      });
      return { source: 'anisearch', candidates, autoPicked, error: errorMessage(e) };
    }
    const hit: SourceCandidate = {
      source: 'anisearch',
      url: animeUrl(hitId),
      title: info.title,
      year: info.year,
      kind: info.kind,
      versionLabel: null
    };
    candidates.push(hit);
    // Nur bei passender Art vorwählen (Schutz vor falschen Wikidata-Verknüpfungen).
    if (info.kind === work.kind) autoPicked.push(hit);

    const seen = new Set([hitId]);
    const queue = [hitId];
    while (queue.length > 0 && candidates.length < MAX_ENTRIES) {
      const id = queue.shift()!;
      for (const r of await anisearch.related(id)) {
        if (candidates.length >= MAX_ENTRIES) break;
        if (!CHAIN_RELATIONS.has(r.relation) || r.kind !== work.kind || seen.has(r.anisearchId)) continue;
        seen.add(r.anisearchId);
        queue.push(r.anisearchId);
        candidates.push({
          source: 'anisearch',
          url: animeUrl(r.anisearchId),
          title: r.title,
          year: r.year,
          kind: r.kind,
          versionLabel: null
        });
      }
    }
  } catch (e) {
    // Bisher Gefundenes bleibt erhalten; der Ablauf geht ohne aniSearch weiter.
    return { source: 'anisearch', candidates, autoPicked, error: errorMessage(e) };
  }
  return { source: 'anisearch', candidates, autoPicked, error: null };
}
