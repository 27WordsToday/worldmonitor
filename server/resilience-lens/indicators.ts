/**
 * Resilience Lens — World Bank indicators and pillar scoring.
 *
 * Pure functions plus one fetch helper. Every score is a simple, documented
 * band so a reader can check it by hand: 0 is the weak end, 100 the healthy
 * end, clamped. The bands are a starting calibration for a personal
 * dashboard, not a published index.
 */
import type { LensPillar, LensSignal, NeedId, PillarId } from '../../shared/resilience-lens';
import { WHR_CONNECTION, WHR_REPORT } from './whr-connection.generated';

export interface IndicatorDef {
  code: string;
  /**
   * Other places the same series lives, tried in order when `code` returns
   * nothing (the World Bank renames series). `source: null` drops the source
   * parameter; omitted keeps the definition's source.
   */
  altCodes?: ReadonlyArray<{ code: string; source?: number | null }>;
  /** World Bank source id; omitted for the default WDI source. */
  source?: number;
  pillar: PillarId;
  label: string;
  unit: string;
  decimals: number;
  higherIsWorse: boolean;
  /** Maps the latest value to 0–100 (higher healthier); null = shown but not scored. */
  score: ((v: number) => number) | null;
  sourceName: string;
  /** Bundled yearly data (not fetched from the World Bank). */
  local?: 'whr-social' | 'whr-generosity';
}

const clamp = (v: number): number => Math.max(0, Math.min(100, v));
const band = (v: number, lo: number, hi: number): number => clamp(((v - lo) / (hi - lo)) * 100);

export const INDICATORS: readonly IndicatorDef[] = [
  { code: 'WHR.SOCIAL', local: 'whr-social', pillar: 'connection', label: 'Social support (vs other countries, 0–100)', unit: '', decimals: 1, higherIsWorse: false,
    score: (v) => clamp(v), sourceName: `${WHR_REPORT} (Gallup World Poll)` },
  { code: 'WHR.GENEROSITY', local: 'whr-generosity', pillar: 'connection', label: 'Generosity (vs other countries, 0–100)', unit: '', decimals: 1, higherIsWorse: false,
    score: null, sourceName: `${WHR_REPORT} (Gallup World Poll)` },
  { code: 'SP.DYN.TFRT.IN', pillar: 'family', label: 'Births per woman', unit: '', decimals: 2, higherIsWorse: false,
    score: (v) => band(v, 1.0, 2.1), sourceName: 'World Bank / UN Population Division' },
  { code: 'SP.POP.65UP.TO.ZS', pillar: 'family', label: 'Population aged 65+', unit: '%', decimals: 1, higherIsWorse: false,
    score: null, sourceName: 'World Bank / UN Population Division' },
  { code: 'SL.TLF.CACT.ZS', pillar: 'roles', label: 'Labour-force participation (15+)', unit: '%', decimals: 1, higherIsWorse: false,
    score: (v) => band(v, 45, 75), sourceName: 'World Bank / ILO' },
  { code: 'SL.UEM.NEET.ZS', pillar: 'roles', label: 'Youth not in work, school or training', unit: '%', decimals: 1, higherIsWorse: true,
    score: (v) => clamp(100 - v * 3), sourceName: 'World Bank / ILO' },
  { code: 'NY.GDP.PCAP.KD', pillar: 'material', label: 'GDP per person (2015 US$)', unit: '$', decimals: 0, higherIsWorse: false,
    score: (v) => (v > 0 ? band(Math.log10(v), 3, 4.8) : 0), sourceName: 'World Bank' },
  { code: 'FP.CPI.TOTL.ZG', pillar: 'material', label: 'Inflation, consumer prices', unit: '%', decimals: 1, higherIsWorse: true,
    score: (v) => clamp(100 - Math.max(0, v - 2) * 8), sourceName: 'World Bank / IMF' },
  // WGI 2025 revision renamed GE.EST / RL.EST; the old codes now return nothing.
  { code: 'GOV_WGI_GE.EST', altCodes: [{ code: 'GOV_WGI_GE_EST', source: null }], source: 3, pillar: 'institutions', label: 'Government effectiveness (−2.5 to 2.5)', unit: '', decimals: 2, higherIsWorse: false,
    score: (v) => band(v, -2.5, 2.5), sourceName: 'Worldwide Governance Indicators' },
  { code: 'GOV_WGI_RL.EST', altCodes: [{ code: 'GOV_WGI_RL_EST', source: null }], source: 3, pillar: 'institutions', label: 'Rule of law (−2.5 to 2.5)', unit: '', decimals: 2, higherIsWorse: false,
    score: (v) => band(v, -2.5, 2.5), sourceName: 'Worldwide Governance Indicators' },
  { code: 'SH.STA.SUIC.P5', pillar: 'despair', label: 'Suicide rate per 100,000', unit: '', decimals: 1, higherIsWorse: true,
    score: (v) => clamp(100 - v * 4), sourceName: 'World Bank / WHO' },
];

export const PILLARS: ReadonlyArray<{ id: PillarId; name: string; need: NeedId }> = [
  { id: 'connection', name: 'Connection', need: 'relatedness' },
  { id: 'roles', name: 'Roles and purpose', need: 'competence' },
  { id: 'family', name: 'Family and demography', need: 'relatedness' },
  { id: 'material', name: 'Material pressure', need: 'competence' },
  { id: 'institutions', name: 'Institutional cohesion', need: 'autonomy' },
  { id: 'despair', name: 'Despair signals', need: 'autonomy' },
];

/** One year's reading, newest first after parsing. */
export interface Reading {
  year: number;
  value: number;
}

/**
 * Parses a World Bank v2 JSON response ([meta, rows]) into non-null readings,
 * newest first. Anything unexpected yields an empty list, never a throw.
 */
export function parseWorldBankSeries(payload: unknown): Reading[] {
  if (!Array.isArray(payload) || !Array.isArray(payload[1])) return [];
  const out: Reading[] = [];
  for (const row of payload[1] as unknown[]) {
    if (!row || typeof row !== 'object') continue;
    const r = row as { date?: unknown; value?: unknown };
    const year = Number(r.date);
    const value = typeof r.value === 'number' ? r.value : Number.NaN;
    if (Number.isFinite(year) && Number.isFinite(value)) out.push({ year, value });
  }
  return out.sort((a, b) => b.year - a.year);
}

const round = (v: number, d: number): number => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

/** Reads a bundled World Happiness Report series for one country, newest first. */
export function whrSeries(iso3: string, which: 'whr-social' | 'whr-generosity'): Reading[] {
  const rows = WHR_CONNECTION[iso3] ?? [];
  const col = which === 'whr-social' ? 1 : 2;
  return rows.flatMap((r) => (typeof r[col] === 'number' ? [{ year: r[0], value: r[col] as number }] : []));
}

/** Builds a display signal from a series: latest value and its change over ~10 years. */
export function toSignal(def: IndicatorDef, series: Reading[]): LensSignal {
  const latest = series[0];
  let change: number | null = null;
  if (latest) {
    // The reading closest to ten years before the latest, at least six years back.
    const past = series
      .filter((r) => latest.year - r.year >= 6)
      .sort((a, b) => Math.abs(latest.year - 10 - a.year) - Math.abs(latest.year - 10 - b.year))[0];
    if (past) change = round(latest.value - past.value, def.decimals);
  }
  return {
    label: def.label,
    value: latest ? round(latest.value, def.decimals) : null,
    unit: def.unit,
    year: latest ? latest.year : null,
    change,
    higherIsWorse: def.higherIsWorse,
    neutral: def.score === null,
    source: def.sourceName,
  };
}

function mean(values: Array<number | null>): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}

/** Combines series (keyed by indicator code) into pillars, needs and the withdrawal index. */
export function scorePillars(seriesByCode: Record<string, Reading[]>): {
  pillars: LensPillar[];
  needs: Record<NeedId, number | null>;
  withdrawalIndex: number | null;
} {
  const pillars: LensPillar[] = PILLARS.map((p) => {
    const defs = INDICATORS.filter((d) => d.pillar === p.id);
    const signals = defs.map((d) => toSignal(d, seriesByCode[d.code] ?? []));
    const scores = defs.map((d) => {
      const latest = (seriesByCode[d.code] ?? [])[0];
      return d.score && latest ? d.score(latest.value) : null;
    });
    return { id: p.id, name: p.name, need: p.need, score: mean(scores), signals };
  });
  const byNeed = (need: NeedId) => mean(pillars.filter((p) => p.need === need).map((p) => p.score));
  const needs: Record<NeedId, number | null> = {
    competence: byNeed('competence'),
    relatedness: byNeed('relatedness'),
    autonomy: byNeed('autonomy'),
  };
  // Withdrawal ("Beautiful Ones") index: the inverse of the pillars that measure
  // taking up roles and ties. Material comfort is deliberately left out.
  const engagement = mean(pillars.filter((p) => ['roles', 'family', 'connection'].includes(p.id)).map((p) => p.score));
  return { pillars, needs, withdrawalIndex: engagement == null ? null : 100 - engagement };
}

export function worldBankUrl(
  iso3: string,
  def: IndicatorDef,
  code: string = def.code,
  sourceId: number | null | undefined = def.source,
): string {
  const source = sourceId ? `&source=${sourceId}` : '';
  return `https://api.worldbank.org/v2/country/${encodeURIComponent(iso3)}/indicator/${encodeURIComponent(code)}?format=json&mrv=15&per_page=15${source}`;
}

/**
 * Fetches every indicator for one country, a few at a time (the World Bank
 * refuses bursts), retrying each request once. A series that still fails
 * becomes empty, so the panel renders the rest; the reason goes to the log.
 */
export async function fetchCountrySeries(
  iso3: string,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
  timeoutMs = 11_000,
  concurrency = 3,
  retryDelayMs = 800,
): Promise<Record<string, Reading[]>> {
  const fetchOnce = async (url: string): Promise<{ series: Reading[]; problem: string | null }> => {
    try {
      const resp = await fetchImpl(url, {
        headers: { 'User-Agent': 'WorldMonitor-ResilienceLens/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) return { series: [], problem: `HTTP ${resp.status}` };
      const series = parseWorldBankSeries(await resp.json());
      return { series, problem: series.length ? null : 'no values' };
    } catch (err) {
      return { series: [], problem: err instanceof Error ? err.message : String(err) };
    }
  };
  const fetchWithRetry = async (url: string) => {
    const first = await fetchOnce(url);
    // "no values" is an answer, not a failure: do not ask again.
    if (!first.problem || first.problem === 'no values') return first;
    await new Promise((r) => setTimeout(r, retryDelayMs));
    return fetchOnce(url);
  };

  const results: Record<string, Reading[]> = {};
  for (const def of INDICATORS) if (def.local) results[def.code] = whrSeries(iso3, def.local);
  const queue = INDICATORS.filter((d) => !d.local);
  const worker = async () => {
    for (let def = queue.shift(); def; def = queue.shift()) {
      const places = [{ code: def.code, source: def.source as number | null | undefined }, ...(def.altCodes ?? [])
        .map((a) => ({ code: a.code, source: a.source === undefined ? def.source : a.source }))];
      const problems: string[] = [];
      let series: Reading[] = [];
      for (const place of places) {
        const got = await fetchWithRetry(worldBankUrl(iso3, def, place.code, place.source));
        if (got.series.length) { series = got.series; break; }
        problems.push(`${place.code}: ${got.problem}`);
      }
      if (!series.length) console.warn(`[resilience-lens] ${iso3} ${def.code} unavailable (${problems.join('; ')})`);
      results[def.code] = series;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}
