/**
 * Ask Joshua (LifeTrackLab fork).
 *
 * POST /api/ask-joshua  { question, history? }  →  AskJoshuaResponse
 *
 * Answers a question from the dashboard's own headline history (the last 24
 * hours of feed headlines, the same index the Ctrl+K search reads) plus
 * Resilience Lens scores for any country the question names, using the
 * configured LLM (OLLAMA_API_URL / LLM_API_URL chain). Not Pro-gated: it
 * reads only the free 24-hour window and the operator's own model.
 *
 * Questions run one at a time so a single local GPU is never asked twice at
 * once. 200 with `error` set when the model fails; 400 on a bad request.
 */
export const config = { runtime: 'edge' };

// @ts-expect-error — JS module, no declaration file
import { getCorsHeaders } from './_cors.js';
// @ts-expect-error — JS module, no declaration file
import { jsonResponse } from './_json-response.js';
import { callLlm } from '../server/_shared/llm';
import {
  HEADLINE_HISTORY_FREE_HOURS,
  searchHeadlineHistory,
} from '../server/worldmonitor/news/v1/_headline-history';
import { fetchCountrySeries, scorePillars } from '../server/resilience-lens/indicators';
import { pillarNamesForTitle } from '../server/resilience-lens/pillar-news';
import {
  buildJoshuaMessages,
  citedNumbers,
  cleanAnswer,
  gatherHeadlines,
  mentionedCountries,
  questionKeywords,
  type CountryLens,
  type JoshuaHeadline,
} from '../server/ask-joshua/context';
import {
  ASK_JOSHUA_MAX_HISTORY,
  ASK_JOSHUA_MAX_QUESTION,
  type AskJoshuaResponse,
  type AskJoshuaTurn,
} from '../shared/ask-joshua';

const LLM_TIMEOUT_MS = 95_000;
const LENS_TTL_MS = 12 * 60 * 60 * 1000;
const lensCache = new Map<string, { at: number; value: CountryLens }>();
let queue: Promise<unknown> = Promise.resolve();

async function lensFor(country: CountryLens['country']): Promise<CountryLens> {
  const hit = lensCache.get(country.iso3);
  if (hit && Date.now() - hit.at < LENS_TTL_MS) return hit.value;
  const scored = scorePillars(await fetchCountrySeries(country.iso3));
  const value: CountryLens = { country, ...scored };
  lensCache.set(country.iso3, { at: Date.now(), value });
  return value;
}

const searchHistory = async (words: string[]): Promise<JoshuaHeadline[] | null> => {
  const result = await searchHeadlineHistory(words, 'full', 'en', HEADLINE_HISTORY_FREE_HOURS, 'local:ask-joshua');
  return result.state === 'complete' ? result.headlines : null;
};

function readTurns(raw: unknown): AskJoshuaTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-ASK_JOSHUA_MAX_HISTORY).flatMap((t) => {
    if (!t || typeof t !== 'object') return [];
    const { q, a } = t as Record<string, unknown>;
    return typeof q === 'string' && typeof a === 'string'
      ? [{ q: q.slice(0, ASK_JOSHUA_MAX_QUESTION), a: a.slice(0, 1200) }]
      : [];
  });
}

async function answer(question: string, history: AskJoshuaTurn[]): Promise<AskJoshuaResponse> {
  // A short follow-up ("and Japan?") borrows topic words from the previous question.
  let keywords = questionKeywords(question);
  const previous = history[history.length - 1]?.q ?? '';
  if (keywords.length < 2 && previous) keywords = [...new Set([...keywords, ...questionKeywords(previous)])].slice(0, 5);

  const countries = mentionedCountries(question).length ? mentionedCountries(question) : mentionedCountries(previous);
  const [headlines, lenses] = await Promise.all([
    gatherHeadlines(keywords, searchHistory).catch(() => null),
    Promise.all(countries.map((c) => lensFor(c).catch(() => null))).then((l) => l.filter((x): x is CountryLens => x !== null)),
  ]);

  const base: AskJoshuaResponse = {
    answer: null,
    sources: [],
    countries: countries.map((c) => ({ iso3: c.iso3, name: c.name })),
    headlinesShown: headlines === null ? null : headlines.length,
    model: null,
    error: null,
  };
  try {
    const result = await callLlm({
      messages: buildJoshuaMessages(question, history, headlines, lenses, Date.now(), pillarNamesForTitle),
      temperature: 0.3,
      maxTokens: 700,
      timeoutMs: LLM_TIMEOUT_MS,
      stage: 'ask-joshua',
      validate: (content) => cleanAnswer(content).length > 0,
    });
    if (!result) {
      return { ...base, error: 'Joshua did not answer in time. Ask again; the first question after a pause can be slow while the model loads.' };
    }
    const text = cleanAnswer(result.content);
    const list = headlines ?? [];
    const sources = citedNumbers(text, list.length).map((n) => ({ n, ...list[n - 1]! }));
    return { ...base, answer: text, sources, model: result.model };
  } catch (err) {
    return { ...base, error: `AI call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
  }
}

export default async function handler(req: Request): Promise<Response> {
  const cors = getCorsHeaders(req) as Record<string, string>;
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, { ...cors, Allow: 'POST, OPTIONS' });
  }
  // Only the dashboard itself may ask: another site's page must not drive the local GPU.
  if (req.headers.get('sec-fetch-site') === 'cross-site') {
    return jsonResponse({ error: 'Cross-site requests are not allowed' }, 403, cors);
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Send JSON: {"question": "..."}' }, 400, cors);
  }
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (question.length < 2 || question.length > ASK_JOSHUA_MAX_QUESTION) {
    return jsonResponse({ error: `Ask a question of 2 to ${ASK_JOSHUA_MAX_QUESTION} characters.` }, 400, cors);
  }
  const history = readTurns(body.history);

  // One question at a time: a local GPU answers faster serially than in parallel.
  const run = queue.then(() => answer(question, history));
  queue = run.catch(() => undefined);
  const value = await run;
  return jsonResponse(value, 200, { ...cors, 'Cache-Control': 'no-store' });
}
