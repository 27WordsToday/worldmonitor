/**
 * Bright Spots (LifeTrackLab fork): community places near a point, from
 * OpenStreetMap through the public Overpass API, sorted into the three
 * Self-Determination Theory needs the Resilience Lens uses:
 *   useful  (competence)  - places to contribute a skill or effort
 *   belong  (relatedness) - places to gather and be known
 *   say     (autonomy)    - places to take part in decisions
 * OpenStreetMap is volunteer-mapped, so coverage varies by town: an empty
 * result means "not mapped", not "not there".
 */

import type { BrightCategory, BrightSpot, GeocodedPlace } from '../../shared/bright-spots';

export interface BrightKind {
  id: string;
  label: string;
  category: BrightCategory;
  /** Overpass tag filters; any one matching selects the place. */
  filters: string[];
  /** Same test on a returned element's tags (Overpass returns no reason). */
  match: (tags: Record<string, string>) => boolean;
}

export const BRIGHT_KINDS: readonly BrightKind[] = [
  { id: 'repair-cafe', label: 'Repair café', category: 'useful', filters: ['["repair"="assisted_self_service"]', '["amenity"="repair_cafe"]'], match: (t) => t.repair === 'assisted_self_service' || t.amenity === 'repair_cafe' },
  { id: 'makerspace', label: 'Makerspace', category: 'useful', filters: ['["leisure"="hackerspace"]'], match: (t) => t.leisure === 'hackerspace' },
  { id: 'tool-library', label: 'Tool library', category: 'useful', filters: ['["amenity"="tool_library"]'], match: (t) => t.amenity === 'tool_library' },
  { id: 'food-bank', label: 'Food bank', category: 'useful', filters: ['["amenity"="food_bank"]', '["social_facility"="food_bank"]'], match: (t) => t.amenity === 'food_bank' || t.social_facility === 'food_bank' },
  { id: 'charity-shop', label: 'Charity shop', category: 'useful', filters: ['["shop"="charity"]'], match: (t) => t.shop === 'charity' },
  { id: 'community-garden', label: 'Community garden', category: 'belong', filters: ['["leisure"="garden"]["garden:type"="community"]'], match: (t) => t.leisure === 'garden' && t['garden:type'] === 'community' },
  { id: 'community-centre', label: 'Community centre', category: 'belong', filters: ['["amenity"="community_centre"]'], match: (t) => t.amenity === 'community_centre' },
  { id: 'social-club', label: 'Club or social centre', category: 'belong', filters: ['["amenity"="social_centre"]', '["club"]'], match: (t) => t.amenity === 'social_centre' || !!t.club },
  { id: 'library', label: 'Library', category: 'belong', filters: ['["amenity"="library"]'], match: (t) => t.amenity === 'library' },
  { id: 'place-of-worship', label: 'Place of worship', category: 'belong', filters: ['["amenity"="place_of_worship"]'], match: (t) => t.amenity === 'place_of_worship' },
  { id: 'town-hall', label: 'Town hall', category: 'say', filters: ['["amenity"="townhall"]'], match: (t) => t.amenity === 'townhall' },
  { id: 'association', label: 'Association or nonprofit', category: 'say', filters: ['["office"="association"]', '["office"="ngo"]'], match: (t) => t.office === 'association' || t.office === 'ngo' },
  { id: 'co-op', label: 'Co-op', category: 'say', filters: ['["cooperative"]'], match: (t) => !!t.cooperative },
];

export const MAX_SPOTS = 400;

export function buildOverpassQuery(lat: number, lon: number, radiusM: number): string {
  const around = `(around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  const parts = BRIGHT_KINDS.flatMap((k) => k.filters.map((f) => `  nwr${around}${f};`));
  return `[out:json][timeout:25];\n(\n${parts.join('\n')}\n);\nout center tags ${MAX_SPOTS * 2};`;
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

const safeUrl = (u: string | undefined): string | null => {
  if (!u) return null;
  const v = u.trim();
  if (/^https?:\/\//i.test(v)) return v.slice(0, 300);
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(v)) return `https://${v}`.slice(0, 300);
  return null;
};

/** Overpass JSON to spots, nearest first, named before unnamed at equal kind. */
export function parseOverpass(json: unknown, lat: number, lon: number): BrightSpot[] {
  const elements = (json as { elements?: OverpassElement[] } | null)?.elements;
  if (!Array.isArray(elements)) return [];
  const seen = new Set<string>();
  const out: Array<BrightSpot & { d: number }> = [];
  for (const el of elements) {
    const tags = el.tags ?? {};
    const kind = BRIGHT_KINDS.find((k) => k.match(tags));
    const plat = el.lat ?? el.center?.lat;
    const plon = el.lon ?? el.center?.lon;
    if (!kind || typeof plat !== 'number' || typeof plon !== 'number' || !el.type || el.id == null) continue;
    const id = `${el.type}/${el.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const name = (tags.name ?? '').trim().slice(0, 120);
    out.push({
      id,
      name: name || kind.label,
      named: !!name,
      kind: kind.id,
      kindLabel: kind.label,
      category: kind.category,
      lat: plat,
      lon: plon,
      osmUrl: `https://www.openstreetmap.org/${id}`,
      website: safeUrl(tags.website ?? tags['contact:website']),
      openingHours: tags.opening_hours ? tags.opening_hours.slice(0, 120) : null,
      d: (plat - lat) ** 2 + ((plon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2,
    });
  }
  out.sort((a, b) => a.d - b.d);
  return out.slice(0, MAX_SPOTS).map(({ d: _d, ...s }) => s);
}

export function countByCategory(spots: readonly BrightSpot[]): Record<BrightCategory, number> {
  const c: Record<BrightCategory, number> = { useful: 0, belong: 0, say: 0 };
  for (const s of spots) c[s.category]++;
  return c;
}

interface NominatimResult {
  lat?: string;
  lon?: string;
  display_name?: string;
  address?: Record<string, string>;
}

export function parseNominatim(json: unknown): GeocodedPlace | null {
  const first = Array.isArray(json) ? (json[0] as NominatimResult | undefined) : undefined;
  if (!first) return null;
  const lat = Number(first.lat);
  const lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const a = first.address ?? {};
  const town = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? null;
  return {
    name: (first.display_name ?? '').split(',').slice(0, 3).join(',').trim().slice(0, 160) || 'Selected place',
    lat,
    lon,
    town,
    region: a.state ?? a.region ?? a.county ?? null,
  };
}
