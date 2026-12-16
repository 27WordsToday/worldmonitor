/**
 * Bright Spots (LifeTrackLab fork).
 *
 * GET /api/bright-spots?place=Menomonie%2C%20WI[&radius=16]
 *
 * Finds the place with OpenStreetMap Nominatim, lists community places within
 * the radius from OpenStreetMap through the Overpass API (sorted into places
 * to be useful, to belong and to have a say), and matches this week's Good
 * News headlines to the Resilience Lens pillars. No LLM, no Pro gate.
 *
 * Nominatim and Overpass are free community services: requests carry a
 * User-Agent, Nominatim calls are spaced at least a second apart, and results
 * are cached in memory (places 7 days, spots 24 hours).
 *
 * 200 → BrightSpotsResponse (spotsError set when Overpass failed);
 * 400 when the place is missing or not found.
 */
export const config = { runtime: 'edge' };

// @ts-expect-error — JS module, no declaration file
import { getCorsHeaders } from './_cors.js';
// @ts-expect-error — JS module, no declaration file
import { jsonResponse } from './_json-response.js';
import { buildOverpassQuery, countByCategory, parseNominatim, parseOverpass } from '../server/bright-spots/osm';
import { loadGoodNews } from '../server/bright-spots/good-news';
import { BRIGHT_RADIUS_KM, type BrightSpot, type BrightSpotsResponse, type GeocodedPlace } from '../shared/bright-spots';

const USER_AGENT = 'WorldMonitor-LifeTrackLab/1.0 (self-hosted; https://github.com/27WordsToday/worldmonitor)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const PLACE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SPOTS_TTL_MS = 24 * 60 * 60 * 1000;
const SPOTS_FAIL_TTL_MS = 10 * 60 * 1000;
const MAX_PLACE_CHARS = 120;

const places = new Map<string, { at: number; value: GeocodedPlace | null }>();
const spotsCache = new Map<string, { at: number; spots: BrightSpot[]; error: string | null }>();
const inFlight = new Map<string, Promise<{ spots: BrightSpot[]; error: string | null }>>();
let lastNominatimAt = 0;

async function geocode(query: string, fetchImpl: typeof fetch): Promise<GeocodedPlace | null> {
  const key = query.toLowerCase();
  const hit = places.get(key);
  if (hit && Date.now() - hit.at < PLACE_TTL_MS) return hit.value;
  // Nominatim's policy: at most one request per second.
  const wait = lastNominatimAt + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatimAt = Date.now();
  const url = `${NOMINATIM}?format=jsonv2&addressdetails=1&limit=1&q=${encodeURIComponent(query)}`;
  const res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const value = parseNominatim(await res.json());
  places.set(key, { at: Date.now(), value });
  return value;
}

async function fetchSpots(place: GeocodedPlace, radiusKm: number, fetchImpl: typeof fetch): Promise<{ spots: BrightSpot[]; error: string | null }> {
  const body = `data=${encodeURIComponent(buildOverpassQuery(place.lat, place.lon, radiusKm * 1000))}`;
  let lastError = 'OpenStreetMap could not be reached.';
  for (const endpoint of OVERPASS) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
        signal: AbortSignal.timeout(35_000),
      });
      if (!res.ok) {
        lastError = `OpenStreetMap (Overpass) answered HTTP ${res.status}. Try again in a few minutes.`;
        continue;
      }
      return { spots: parseOverpass(await res.json(), place.lat, place.lon), error: null };
    } catch (err) {
      lastError = `OpenStreetMap (Overpass) did not answer: ${(err as Error).message}`;
    }
  }
  console.warn(`[bright-spots] ${lastError}`);
  return { spots: [], error: lastError };
}

export async function buildBrightSpots(query: string, radiusKm: number, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)): Promise<BrightSpotsResponse | null> {
  const place = await geocode(query, fetchImpl);
  if (!place) return null;
  const key = `${place.lat.toFixed(3)},${place.lon.toFixed(3)},${radiusKm}`;
  const cached = spotsCache.get(key);
  let result: { spots: BrightSpot[]; error: string | null };
  if (cached && Date.now() - cached.at < (cached.error ? SPOTS_FAIL_TTL_MS : SPOTS_TTL_MS)) {
    result = cached;
  } else {
    let pending = inFlight.get(key);
    if (!pending) {
      pending = fetchSpots(place, radiusKm, fetchImpl).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    result = await pending;
    spotsCache.set(key, { at: Date.now(), ...result });
  }
  const goodNews = await loadGoodNews(place).catch(() => null);
  return {
    place,
    radiusKm,
    spots: result.spots,
    counts: countByCategory(result.spots),
    spotsError: result.error,
    goodNews,
    generatedAt: new Date().toISOString(),
  };
}

export default async function handler(req: Request): Promise<Response> {
  const cors = getCorsHeaders(req) as Record<string, string>;
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS' } });
  }
  if (req.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405, { ...cors, Allow: 'GET, OPTIONS' });
  }
  // Only the dashboard itself may ask: another site's page must not spend this server's OpenStreetMap budget.
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return jsonResponse({ error: 'Cross-site requests are not allowed' }, 403, cors);
  }
  const url = new URL(req.url);
  const query = (url.searchParams.get('place') ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, MAX_PLACE_CHARS);
  if (query.length < 2) return jsonResponse({ error: 'Type a town or address.' }, 400, cors);
  const asked = Number(url.searchParams.get('radius'));
  const radiusKm = (BRIGHT_RADIUS_KM as readonly number[]).includes(asked) ? asked : 16;
  try {
    const value = await buildBrightSpots(query, radiusKm);
    if (!value) return jsonResponse({ error: `Could not find "${query}" on the map. Try adding the state or country.` }, 400, cors);
    return jsonResponse(value, 200, { ...cors, 'Cache-Control': 'no-store' });
  } catch (err) {
    console.warn(`[bright-spots] ${(err as Error).message}`);
    return jsonResponse({ error: 'The place search (OpenStreetMap Nominatim) did not answer. Try again in a minute.' }, 502, cors);
  }
}

export const __testing = { places, spotsCache };
