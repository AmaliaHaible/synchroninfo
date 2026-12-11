import type { SourceId, WorkKind } from '$lib/sources/types';

/** Geltungsbereich von Rollen: 'c:<collection_id>' oder 'w:<work_id>' (Werk ohne Kollektion). */
export type Scope = string;

export interface WorkRef {
  id: number;
  title: string;
  year: number | null;
  releaseDate: string | null;
  type: WorkKind;
}

/** Werk einer Rolle eines Sprechers: automatische Details (Staffel, „2. Stimme“ …) und Zeitraum-Notiz des Nutzers. */
export type RoleWork = WorkRef & { details: string[]; note: string | null };

/** Eine Rolle eines Sprechers mit den zugehörigen Werken (innerhalb einer Kollektion einmal). */
export interface RoleEntry {
  characterId: number;
  characterName: string;
  collectionId: number | null;
  collectionName: string | null;
  isMain: boolean;
  works: RoleWork[];
  versionLabels: string[];
}

export interface TypeGroups {
  film: RoleEntry[];
  serie: RoleEntry[];
  spiel: RoleEntry[];
}

export interface SpeakerView {
  id: number;
  name: string;
  refs: { id: number; source: SourceId; url: string }[];
  known: RoleEntry[];
  seen: TypeGroups;
  other: TypeGroups;
}

export interface WorkRow {
  id: number;
  type: WorkKind;
  title: string;
  original_title: string | null;
  year: number | null;
  image_url: string | null;
  tvdb_id: string | null;
  tvdb_kind: 'movie' | 'series' | null;
  seen: number;
  collection_id: number | null;
  my_version_mapping_id: number | null;
  manual: number;
  release_date: string | null;
}

export interface WorkView {
  work: WorkRow;
  collection: { id: number; name: string } | null;
  mappings: {
    id: number;
    source: SourceId;
    url: string;
    title: string | null;
    versionLabel: string | null;
    lastFetchedAt: string | null;
    lastError: string | null;
    /** Anzahl der gescrapten Credits dieser Zuordnung. */
    creditCount: number;
  }[];
  credits: {
    id: number;
    characterId: number;
    characterName: string;
    speakerId: number;
    speakerName: string;
    isMain: boolean;
    hidden: boolean;
    manual: boolean;
    versionLabel: string | null;
    known: boolean;
  }[];
  /** Zusammengeführte Besetzungszeilen: eine je (Rolle, Sprecher, ausgeblendet) über alle Quellen. */
  rows: CastRow[];
  /** Anzahl der Synchronkartei-Zuordnungen (Fassungen). */
  versionCount: number;
}

export interface CastRow {
  key: string;
  characterId: number;
  characterName: string;
  speakerId: number;
  speakerName: string;
  /** Dedupliziert, Reihenfolge synchronkartei, anisearch, spielestimmen, manual. */
  sources: ('manual' | SourceId)[];
  versionLabels: string[];
  isMain: boolean;
  hidden: boolean;
  known: boolean;
  creditIds: number[];
  manualCreditId: number | null;
  /** Roher Quellname des Sprechers, wenn ein Credit der Zeile einen Sprecher-Override hat, sonst null. */
  correctedFrom: string | null;
  /** Automatische Details aus den Credits der Zeile (Staffel, „2. Stimme“, Fassung …). */
  details: string[];
  /** Zeitraum-Notiz des Nutzers zu (Werk, Rolle, Sprecher). */
  note: string | null;
}

export interface CollectionView {
  id: number;
  name: string;
  refs: { provider: string; externalId: string; name: string }[];
  works: (WorkRef & { seen: boolean; mappingCount: number; lastError: string | null })[];
  characters: {
    id: number;
    name: string;
    /** Mindestens ein sichtbarer Credit der Rolle ist als Hauptrolle markiert. */
    isMain: boolean;
    speakers: { id: number; name: string; known: boolean; works: RoleWork[] }[];
  }[];
}

export type WorkListItem = WorkRef & { seen: boolean; collectionId: number | null; collectionName: string | null };

export interface SearchHit {
  kind: 'speaker' | 'character' | 'work' | 'collection';
  id: number;
  label: string;
  sub: string | null;
}

export interface DbSummary {
  works: number;
  speakers: number;
  collections: number;
}

export interface CharacterTarget {
  characterId: number;
  targetKind: 'collection' | 'work';
  targetId: number;
  speakers: { id: number; name: string }[];
}
