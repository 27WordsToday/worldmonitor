/**
 * get_resilience_lens (LifeTrackLab fork): the Resilience Lens scores for one
 * country — six pillars, three Self-Determination Theory needs and the
 * withdrawal index — with the World Bank and World Happiness Report signals
 * behind them. Deterministic: no LLM runs here, so an agent's own model reads
 * the numbers. The dashboard panel adds the AI-written brief on top.
 */
import { LENS_COUNTRIES, findLensCountry, type LensCountry } from '../../../shared/resilience-lens';
import { fetchCountrySeries, scorePillars } from '../../../server/resilience-lens/indicators';
import { loadPillarPulse } from '../../../server/resilience-lens/pillar-news';
import { RpcValidationError } from '../billing-denial';
import type { ToolDef } from '../types';

const CACHE_MS = 12 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: Record<string, unknown> }>();

const str = (description: string) => ({ type: 'string', description });
const score = (description: string) => ({ type: ['number', 'null'], description });

function resolveCountry(raw: unknown): LensCountry | undefined {
  if (typeof raw !== 'string') return undefined;
  const q = raw.trim().toLowerCase();
  if (!q) return undefined;
  return findLensCountry(q.toUpperCase()) ?? LENS_COUNTRIES.find((c) => c.name.toLowerCase() === q)
    ?? LENS_COUNTRIES.find((c) => c.name.toLowerCase().startsWith(q) || q.startsWith(c.name.toLowerCase()));
}

export const RESILIENCE_LENS_TOOLS: ToolDef[] = [{
  name: 'get_resilience_lens',
  title: 'Resilience Lens country scores',
  description: 'Social resilience scores for one country from the Resilience Lens: six pillars (connection, roles, family, material, institutions, despair) scored 0-100 where higher is healthier, the three Self-Determination Theory needs (competence, relatedness, autonomy), and a withdrawal index (100 minus the roles, family and connection average; higher means more pulling back from roles and ties). Each pillar lists its signals: latest value, year, change over about ten years and source (World Bank indicators; World Happiness Report social support and generosity, which are positions relative to other countries in that year, not raw survey answers). Also returns newsThisWeek: last-7-day headlines matched to each pillar (a sample of coverage, not a trend measure). Covers 38 countries; pass a name or ISO alpha-3 code. Deterministic, no AI; scores cached 12 hours, headlines 30 minutes. Scores are a lens for discussion, not a verdict on a society.',
  _outputBudgetBytes: 32768,
  _apiPaths: [], // Computes directly from World Bank and bundled WHR data; no World Monitor endpoint.
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { type: 'object', required: ['country'], properties: {
    country: str('Country name, such as Japan or United States, or ISO alpha-3 code, such as JPN.'),
  } },
  outputSchema: { type: 'object', required: ['country', 'pillars', 'needs', 'withdrawalIndex', 'generatedAt'], properties: {
    country: { type: 'object', properties: { iso3: str('ISO alpha-3 code.'), name: str('Country name.') } },
    withdrawalIndex: score('0-100, higher means more withdrawal from roles and ties; null when unavailable.'),
    needs: { type: 'object', description: 'Average pillar score per need, 0-100, higher is healthier; null when unavailable.', properties: {
      competence: score('Roles and material pillars.'), relatedness: score('Connection and family pillars.'), autonomy: score('Institutions and despair pillars.'),
    } },
    pillars: { type: 'array', items: { type: 'object', properties: {
      id: str('Pillar id.'), name: str('Pillar name.'), need: str('The need it feeds.'), score: score('0-100, higher is healthier; null when no signal resolved.'),
      signals: { type: 'array', items: { type: 'object', properties: {
        label: str('What the signal measures.'), value: score('Latest value; null when the source has none.'), unit: str('Unit of value.'),
        year: score('Year of the latest value.'), change: score('Change versus about ten years earlier, same unit.'),
        higherIsWorse: { type: 'boolean', description: 'True when a rise is bad news for resilience.' },
        neutral: { type: 'boolean', description: 'Context only; does not feed a score.' }, source: str('Data source.'),
      } } },
    } } },
    generatedAt: str('When the scores were computed (ISO 8601); up to 12 hours old when cached.'),
    newsThisWeek: { type: ['array', 'null'], description: 'Headlines from the last 7 days of the dashboard\'s world feeds matched to each pillar by term lists; a sample of coverage, not a measure of the country\'s trend. Null when the headline archive could not be read.', items: { type: 'object', properties: {
      pillar: str('Pillar id.'), name: str('Pillar name.'),
      count: { type: 'number', description: 'Distinct matching headlines worldwide.' },
      capped: { type: 'boolean', description: 'True when a search hit its result cap, so count is a floor.' },
      countryCount: { type: 'number', description: 'How many of them name the country.' },
      headlines: { type: 'array', description: 'Up to 3, those naming the country first, then newest.', items: { type: 'object', properties: {
        title: str('Headline.'), source: str('Publisher.'), link: str('Article URL.'),
        terms: { type: 'array', items: { type: 'string' }, description: 'Pillar terms the title matched.' },
        mentionsCountry: { type: 'boolean', description: 'True when the title names the country.' },
      } } },
    } } },
  } },
  async _execute(params) {
    const country = resolveCountry(params.country);
    if (!country) {
      throw new RpcValidationError('get_resilience_lens', [{ field: 'country', description: `Use one of: ${LENS_COUNTRIES.map((c) => c.name).join(', ')}.` }]);
    }
    const pulse = await loadPillarPulse(country).catch(() => null);
    const newsThisWeek = pulse ? pulse.pillars.map(({ id, name, count, capped, countryCount, headlines }) => ({
      pillar: id, name, count, capped, countryCount,
      headlines: headlines.map(({ title, source, link, terms, mentionsCountry }) => ({ title, source, link, terms, mentionsCountry })),
    })) : null;
    const hit = cache.get(country.iso3);
    if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.value, newsThisWeek };
    const { pillars, needs, withdrawalIndex } = scorePillars(await fetchCountrySeries(country.iso3));
    const value = { country, withdrawalIndex, needs, pillars, generatedAt: new Date().toISOString() };
    if (pillars.some((p) => p.score != null)) cache.set(country.iso3, { at: Date.now(), value });
    return { ...value, newsThisWeek };
  },
}];

export const __testing = { resolveCountry };
