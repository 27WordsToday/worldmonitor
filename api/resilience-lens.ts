/**
 * Resilience Lens brief (LifeTrackLab fork).
 *
 * GET /api/resilience-lens?country=USA[&refresh=1]
 *
 * Fetches public World Bank indicators for the country, scores six pillars,
 * then asks the configured LLM (LLM_API_URL / OLLAMA_API_URL chain from
 * server/_shared/llm.ts) for the written brief. Not Pro-gated: it uses only
 * public data and the operator's own model.
 *
 * Results are kept in memory for CACHE_TTL_MS per country, so opening the
 * panel again is instant and the local GPU is not asked twice. `refresh=1`
 * regenerates, at most once per REFRESH_COOLDOWN_MS per country.
 *
 * 200 → LensResponse (brief may be null with briefError set when the model
 * failed; the indicator scores still render). 400 on an unknown country.
 */
export const config = { runtime: 'edge' };

// @ts-expect-error — JS module, no declaration file
import { getCorsHeaders } from './_cors.js';
// @ts-expect-error — JS module, no declaration file
import { jsonResponse } from './_json-response.js';
import { callLlm } from '../server/_shared/llm';
import { fetchCountrySeries, scorePillars } from '../server/resilience-lens/indicators';
import { formatPulseForPrompt, loadPillarPulse } from '../server/resilience-lens/pillar-news';
import { buildLensMessages, parseLensBrief } from '../server/resilience-lens/prompt';
import { findLensCountry, type LensResponse } from '../shared/resilience-lens';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 60 * 1000;
// nginx gives /api/ requests 120 s; leave room for the World Bank fetches.
const LLM_TIMEOUT_MS = 95_000;

interface CacheEntry {
  at: number;
  value: LensResponse;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<LensResponse>>();

async function buildLens(iso3: string): Promise<LensResponse> {
  const country = findLensCountry(iso3)!;
  const [series, pulse] = await Promise.all([fetchCountrySeries(country.iso3), loadPillarPulse(country).catch(() => null)]);
  const { pillars, needs, withdrawalIndex } = scorePillars(series);

  let brief: LensResponse['brief'] = null;
  let briefError: string | null = null;
  let model: string | null = null;
  try {
    const result = await callLlm({
      messages: buildLensMessages(country, pillars, needs, withdrawalIndex, formatPulseForPrompt(pulse, country)),
      temperature: 0.4,
      maxTokens: 1800,
      timeoutMs: LLM_TIMEOUT_MS,
      stage: 'resilience-lens',
      validate: (content) => parseLensBrief(content) !== null,
    });
    if (!result) {
      briefError = 'The AI model did not answer in time or in the expected format. Press Refresh to try again. If it keeps failing, check the server log for [llm] lines and that Ollama is running.';
    } else {
      brief = parseLensBrief(result.content);
      model = result.model;
      if (!brief) briefError = 'The AI model answered, but not in the expected format. Try Refresh, or a larger model.';
    }
  } catch (err) {
    briefError = `AI call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
  }

  return { country, pillars, needs, withdrawalIndex, brief, briefError, model, generatedAt: new Date().toISOString(), pulse };
}

export default async function handler(req: Request): Promise<Response> {
  const cors = getCorsHeaders(req) as Record<string, string>;
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS' } });
  }
  if (req.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405, { ...cors, Allow: 'GET, OPTIONS' });
  }

  const url = new URL(req.url);
  const country = findLensCountry(url.searchParams.get('country') ?? '');
  if (!country) return jsonResponse({ error: 'Unknown country' }, 400, cors);
  const key = country.iso3;

  const now = Date.now();
  const cached = cache.get(key);
  const wantsRefresh = url.searchParams.get('refresh') === '1'
    && (!cached || now - cached.at > REFRESH_COOLDOWN_MS);
  if (cached && now - cached.at < CACHE_TTL_MS && !wantsRefresh) {
    // The brief stays cached for hours; the headline pulse is refreshed every 30 minutes.
    const pulse = await loadPillarPulse(country).catch(() => null);
    return jsonResponse({ ...cached.value, pulse: pulse ?? cached.value.pulse }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }

  let pending = inFlight.get(key);
  if (!pending) {
    pending = buildLens(key).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  const value = await pending;
  // Keep a failed brief only briefly, so a fixed model setting shows up on the next open.
  cache.set(key, { at: value.brief ? Date.now() : Date.now() - CACHE_TTL_MS + 5 * 60 * 1000, value });
  return jsonResponse(value, 200, { ...cors, 'Cache-Control': 'no-store' });
}
