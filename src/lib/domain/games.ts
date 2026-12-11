import type { Db } from '$lib/db/db';
import type { SourceAdapter, SourceCandidate, SourceId } from '$lib/sources/types';
import { parseSourceUrl } from '$lib/sources/urls';
import { importMapping, type ImportResult } from './importer';
import { applyCollectionChoice, assertCollectionChoice, type AddChoice } from './matching';
import { addMapping, createWork } from './works';

/**
 * Legt ein Spiel aus einem Quell-Treffer (Spielestimmen) an, ordnet es der Kollektion zu und importiert die
 * Besetzung. Ist die URL schon einem Werk zugeordnet, wird dieses zurückgegeben.
 */
export async function commitAddGame(
  db: Db,
  adapters: Partial<Record<SourceId, SourceAdapter>>,
  candidate: SourceCandidate,
  choice: { collection: AddChoice['collection']; seen: boolean }
): Promise<{ workId: number; existing: boolean; results: ImportResult[] }> {
  const parsed = parseSourceUrl(candidate.url);
  if (!parsed.ok || parsed.source !== 'spielestimmen') throw new Error('Keine gültige Spielestimmen-URL');
  const url = parsed.url;
  const dup = await db.select<{ work_id: number }>('SELECT work_id FROM source_mapping WHERE url = ? LIMIT 1', [url]);
  if (dup.length > 0) return { workId: dup[0].work_id, existing: true, results: [] };
  assertCollectionChoice(choice.collection);

  const workId = await createWork(db, {
    type: 'spiel',
    title: candidate.title,
    year: candidate.year,
    seen: choice.seen
  });
  // Kollektion zuerst, damit Rollen beim Import direkt im richtigen Scope landen.
  await applyCollectionChoice(db, workId, choice.collection);
  const mappingId = await addMapping(db, workId, 'spielestimmen', url, candidate.versionLabel);
  return { workId, existing: false, results: [await importMapping(db, adapters, mappingId)] };
}
