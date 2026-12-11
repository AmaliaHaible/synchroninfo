export type SourceId = 'synchronkartei' | 'anisearch' | 'spielestimmen';
export type WorkKind = 'film' | 'serie' | 'spiel';

export interface SourceCandidate {
  source: SourceId;
  url: string;
  title: string;
  year: number | null;
  kind: WorkKind;
  versionLabel: string | null;
}

export interface SourceCredit {
  roleName: string;
  speakerName: string;
  speakerUrl: string | null;
  isMain: boolean | null;
  position: number;
  imageUrl: string | null;
}

export interface SourceWorkPage {
  title: string;
  year: number | null;
  /** Originaltitel, ISO-Erscheinungsdatum (YYYY-MM-DD) – von Spielestimmen geliefert. */
  originalTitle?: string | null;
  releaseDate?: string | null;
  versionLabel: string | null;
  credits: SourceCredit[];
}

export interface SourceAdapter {
  id: SourceId;
  kinds: WorkKind[];
  search(query: string): Promise<SourceCandidate[]>;
  fetchWork(url: string): Promise<SourceWorkPage>;
}

/** Die Seite hat nicht die erwartete Struktur (Layout geändert oder falsche Seite). */
export class PageStructureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageStructureError';
  }
}
