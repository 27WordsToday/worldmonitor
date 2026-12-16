/**
 * Bright Spots (LifeTrackLab fork): shared shapes for /api/bright-spots,
 * the Bright Spots panel and their tests.
 */
import type { LensPulse } from './resilience-lens';

/** The three needs: useful = competence, belong = relatedness, say = autonomy. */
export type BrightCategory = 'useful' | 'belong' | 'say';

export const BRIGHT_CATEGORY_LABEL: Record<BrightCategory, string> = {
  useful: 'Places to be useful',
  belong: 'Places to belong',
  say: 'Places to have a say',
};

export interface BrightSpot {
  /** OpenStreetMap element, e.g. "node/123". */
  id: string;
  name: string;
  /** False when the map has no name for it; name is then the kind label. */
  named: boolean;
  kind: string;
  kindLabel: string;
  category: BrightCategory;
  lat: number;
  lon: number;
  osmUrl: string;
  website: string | null;
  openingHours: string | null;
}

export interface GeocodedPlace {
  name: string;
  lat: number;
  lon: number;
  /** Town or city, for spotting local headlines; null when unknown. */
  town: string | null;
  /** State or region; null when unknown. */
  region: string | null;
}

export interface BrightSpotsResponse {
  place: GeocodedPlace;
  radiusKm: number;
  spots: BrightSpot[];
  counts: Record<BrightCategory, number>;
  /** Null when OpenStreetMap could not be reached; spots is then empty. */
  spotsError: string | null;
  /** Good News headlines matched to the pillars; null when the archive was unreadable. */
  goodNews: LensPulse | null;
  generatedAt: string;
}

export const BRIGHT_RADIUS_KM = [8, 16, 40] as const;
