/**
 * Resilience Lens — shared types and country list.
 *
 * A self-hosted analysis panel (LifeTrackLab fork) that reads a country's
 * social resilience through Self-Determination Theory (competence,
 * relatedness, autonomy) and six pillars. Pillar scores come from public
 * World Bank indicators; the written brief (finding, advocate, skeptic,
 * verdict, bright spots, starter plan) comes from the configured LLM.
 */

export type PillarId = 'connection' | 'roles' | 'family' | 'material' | 'institutions' | 'despair';
export type NeedId = 'competence' | 'relatedness' | 'autonomy';
export type Verdict = 'strong' | 'mixed' | 'weak';

export interface LensCountry {
  iso3: string;
  name: string;
}

/** Countries offered in the picker. World Bank uses ISO 3166-1 alpha-3 codes. */
export const LENS_COUNTRIES: readonly LensCountry[] = [
  { iso3: 'USA', name: 'United States' },
  { iso3: 'CAN', name: 'Canada' },
  { iso3: 'MEX', name: 'Mexico' },
  { iso3: 'BRA', name: 'Brazil' },
  { iso3: 'ARG', name: 'Argentina' },
  { iso3: 'GBR', name: 'United Kingdom' },
  { iso3: 'IRL', name: 'Ireland' },
  { iso3: 'FRA', name: 'France' },
  { iso3: 'DEU', name: 'Germany' },
  { iso3: 'ITA', name: 'Italy' },
  { iso3: 'ESP', name: 'Spain' },
  { iso3: 'NLD', name: 'Netherlands' },
  { iso3: 'SWE', name: 'Sweden' },
  { iso3: 'NOR', name: 'Norway' },
  { iso3: 'FIN', name: 'Finland' },
  { iso3: 'DNK', name: 'Denmark' },
  { iso3: 'POL', name: 'Poland' },
  { iso3: 'UKR', name: 'Ukraine' },
  { iso3: 'RUS', name: 'Russia' },
  { iso3: 'TUR', name: 'Turkey' },
  { iso3: 'ISR', name: 'Israel' },
  { iso3: 'IRN', name: 'Iran' },
  { iso3: 'SAU', name: 'Saudi Arabia' },
  { iso3: 'EGY', name: 'Egypt' },
  { iso3: 'NGA', name: 'Nigeria' },
  { iso3: 'KEN', name: 'Kenya' },
  { iso3: 'ZAF', name: 'South Africa' },
  { iso3: 'IND', name: 'India' },
  { iso3: 'PAK', name: 'Pakistan' },
  { iso3: 'BGD', name: 'Bangladesh' },
  { iso3: 'CHN', name: 'China' },
  { iso3: 'JPN', name: 'Japan' },
  { iso3: 'KOR', name: 'South Korea' },
  { iso3: 'IDN', name: 'Indonesia' },
  { iso3: 'PHL', name: 'Philippines' },
  { iso3: 'VNM', name: 'Vietnam' },
  { iso3: 'AUS', name: 'Australia' },
  { iso3: 'NZL', name: 'New Zealand' },
];

export function findLensCountry(iso3: string): LensCountry | undefined {
  const code = iso3.trim().toUpperCase();
  return LENS_COUNTRIES.find((c) => c.iso3 === code);
}

export interface LensSignal {
  /** Plain-language label, e.g. "Births per woman". */
  label: string;
  /** Latest value, already rounded for display; null when the source has none. */
  value: number | null;
  unit: string;
  year: number | null;
  /** Change versus roughly ten years earlier, same unit; null when unknown. */
  change: number | null;
  /** True when a rise in this signal is bad news for resilience. */
  higherIsWorse: boolean;
  /** True for context-only signals that do not feed a score (no good/bad direction). */
  neutral: boolean;
  source: string;
}

export interface LensPillar {
  id: PillarId;
  name: string;
  need: NeedId;
  /** 0–100, higher is healthier; null when no indicator resolved. */
  score: number | null;
  signals: LensSignal[];
}

export interface LensBrightSpot {
  name: string;
  what: string;
  anchor: string;
}

export interface LensPlanStep {
  step: string;
  why: string;
  need: NeedId;
}

export interface LensBrief {
  finding: string;
  connectionNote: string;
  /** How this week's headlines touch the pillars; empty when the model gave none. */
  newsNote: string;
  advocate: string;
  skeptic: string;
  verdict: Verdict;
  verdictReason: string;
  brightSpots: LensBrightSpot[];
  plan: LensPlanStep[];
}

export interface LensResponse {
  country: LensCountry;
  pillars: LensPillar[];
  needs: Record<NeedId, number | null>;
  /** 0–100, higher means more withdrawal from roles and ties; null when unknown. */
  withdrawalIndex: number | null;
  brief: LensBrief | null;
  /** Why the brief is missing, when it is. */
  briefError: string | null;
  model: string | null;
  generatedAt: string;
  /** This week's headlines matched to the pillars; null when the archive was unreadable. */
  pulse: LensPulse | null;
}

export interface LensPulseHeadline {
  title: string;
  source: string;
  link: string;
  publishedAt: number;
  /** The pillar terms the title matched, e.g. "layoffs". */
  terms: string[];
  /** True when the title names the selected country. */
  mentionsCountry: boolean;
}

export interface LensPulsePillar {
  id: PillarId;
  name: string;
  /** Distinct headlines in the window matching any of the pillar's terms. */
  count: number;
  /** True when a term hit the search's result cap, so count is a floor. */
  capped: boolean;
  /** How many of them name the selected country. */
  countryCount: number;
  /** Up to 3, those naming the country first, then newest. */
  headlines: LensPulseHeadline[];
}

export interface LensPulse {
  windowHours: number;
  pillars: LensPulsePillar[];
  generatedAt: string;
}
