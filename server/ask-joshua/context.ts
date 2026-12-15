/**
 * Ask Joshua (LifeTrackLab fork) — gathering context and building the prompt.
 *
 * Pure functions plus an injectable headline search, so the logic is testable
 * without Redis or a model.
 */
import { LENS_COUNTRIES, type LensCountry, type LensPillar, type NeedId } from '../../shared/resilience-lens';

export interface JoshuaHeadline {
  title: string;
  source: string;
  link: string;
  publishedAt: number;
}

export interface JoshuaTurn {
  q: string;
  a: string;
}

export interface CountryLens {
  country: LensCountry;
  pillars: LensPillar[];
  needs: Record<NeedId, number | null>;
  withdrawalIndex: number | null;
}

/** Words that carry no topic; dropped before searching headlines. */
const STOPWORDS = new Set(`a about above after again against all am an and any are as at be because been before being
below between both but by can could did do does doing down during each few for from further had has have having he her
here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our
ours out over own same she should so some such than that the their theirs them then there these they this those through
to too under until up very was we were what when where which while who whom why will with would you your yours
tell show give explain anything something happening happened going news latest today week weeks month recent recently
current currently think know please joshua any update updates world global situation status whats what's
right now new say says said there's here's look looking`.split(/\s+/).filter(Boolean));

const MAX_KEYWORDS = 5;

/**
 * Topic words from a question, longest first (longer words are more specific),
 * lowercased, without stopwords or digits-only tokens.
 */
export function questionKeywords(question: string): string[] {
  const words = question
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, MAX_KEYWORDS);
}

/** Other names people use for Lens countries. Keys are lowercase phrases. */
const COUNTRY_ALIASES: Record<string, string> = {
  'us': 'USA', 'u.s.': 'USA', 'usa': 'USA', 'america': 'USA', 'american': 'USA', 'americans': 'USA',
  'uk': 'GBR', 'u.k.': 'GBR', 'britain': 'GBR', 'british': 'GBR', 'england': 'GBR',
  'korea': 'KOR', 'korean': 'KOR', 'russian': 'RUS', 'chinese': 'CHN', 'japanese': 'JPN',
  'german': 'DEU', 'french': 'FRA', 'italian': 'ITA', 'spanish': 'ESP', 'dutch': 'NLD',
  'swedish': 'SWE', 'norwegian': 'NOR', 'finnish': 'FIN', 'danish': 'DNK', 'polish': 'POL',
  'ukrainian': 'UKR', 'turkish': 'TUR', 'turkiye': 'TUR', 'israeli': 'ISR', 'iranian': 'IRN',
  'saudi': 'SAU', 'egyptian': 'EGY', 'nigerian': 'NGA', 'kenyan': 'KEN', 'indian': 'IND',
  'pakistani': 'PAK', 'bangladeshi': 'BGD', 'indonesian': 'IDN', 'filipino': 'PHL',
  'vietnamese': 'VNM', 'australian': 'AUS', 'canadian': 'CAN', 'mexican': 'MEX',
  'brazilian': 'BRA', 'argentine': 'ARG', 'irish': 'IRL',
};

/** Lens countries named in the text (names, demonyms, common abbreviations), at most `limit`. */
export function mentionedCountries(text: string, limit = 2): LensCountry[] {
  const lower = ` ${text.toLowerCase().replace(/[^a-z.\s]/g, ' ').replace(/\s+/g, ' ')} `;
  const found: LensCountry[] = [];
  const add = (c: LensCountry | undefined) => {
    if (c && !found.some((f) => f.iso3 === c.iso3)) found.push(c);
  };
  for (const c of LENS_COUNTRIES) if (lower.includes(` ${c.name.toLowerCase()} `)) add(c);
  for (const [alias, iso3] of Object.entries(COUNTRY_ALIASES)) {
    if (lower.includes(` ${alias} `)) add(LENS_COUNTRIES.find((c) => c.iso3 === iso3));
  }
  return found.slice(0, limit);
}

export type HeadlineSearch = (words: string[]) => Promise<JoshuaHeadline[] | null>;

/**
 * Searches each keyword on its own (the history search needs every word in a
 * title), then ranks headlines by how many keywords they hold, newest first.
 * With no keywords, or too few matches, it adds the newest headlines.
 * Returns null when the headline history could not be read at all.
 */
export async function gatherHeadlines(
  keywords: string[],
  search: HeadlineSearch,
  max = 30,
): Promise<JoshuaHeadline[] | null> {
  const byLink = new Map<string, { h: JoshuaHeadline; hits: number }>();
  let readable = false;
  for (const word of keywords) {
    const found = await search([word]);
    if (found === null) continue;
    readable = true;
    for (const h of found) {
      const cur = byLink.get(h.link);
      if (cur) cur.hits++;
      else byLink.set(h.link, { h, hits: 1 });
    }
  }
  const ranked = [...byLink.values()]
    .sort((a, b) => b.hits - a.hits || b.h.publishedAt - a.h.publishedAt)
    .map((x) => x.h);
  if (ranked.length < 6) {
    // "e" sits in almost every normalised title, so this lists the newest headlines.
    const latest = await search(['e']);
    if (latest !== null) {
      readable = true;
      for (const h of latest) if (!ranked.some((r) => r.link === h.link)) ranked.push(h);
    }
  }
  if (!readable) return null;
  return ranked.slice(0, max);
}

export const JOSHUA_SYSTEM_PROMPT = `You are Joshua, the analyst voice of a private World Monitor dashboard (LifeTrackLab).
Speak like a calm, precise computer: short declarative sentences, plain English, no emojis, no markdown headings.

How to answer:
- For anything about current events, use ONLY the numbered headlines provided. Cite them inline like [3]. Headlines are titles only: do not claim details they do not state.
- If the headlines do not cover the question, say so plainly, then give at most two sentences of general background, clearly marked as background.
- When Resilience Lens scores are provided for a country, you may use them (0-100, higher is healthier). They come from World Bank indicators and the World Happiness Report.
- Some headlines are tagged {pillar: ...} with the Resilience Lens pillar they touch (Connection, Roles and purpose, Family and demography, Material pressure, Institutional cohesion, Despair signals). When it helps, say which pillar a story touches. A few headlines are a sample of coverage, not proof of a trend.
- Never invent numbers, quotes, casualty counts or dates.
- Keep answers under 170 words. Your words may be read aloud.
- You may begin a first answer with "Greetings." once; do not repeat it.`;

function fmtTime(ms: number, nowMs: number): string {
  const hours = Math.max(0, Math.round((nowMs - ms) / 3_600_000));
  return hours < 1 ? 'under 1h ago' : `${hours}h ago`;
}

function formatLens(l: CountryLens): string {
  const fmt = (v: number | null) => (v == null ? 'n/a' : String(v));
  const pillars = l.pillars.map((p) => `${p.name} ${fmt(p.score)}`).join(', ');
  return `${l.country.name}: competence ${fmt(l.needs.competence)}, relatedness ${fmt(l.needs.relatedness)}, autonomy ${fmt(l.needs.autonomy)}, withdrawal index ${fmt(l.withdrawalIndex)}. Pillars: ${pillars}.`;
}

export function buildJoshuaMessages(
  question: string,
  history: JoshuaTurn[],
  headlines: JoshuaHeadline[] | null,
  lenses: CountryLens[],
  nowMs = Date.now(),
  /** Pillar names a title touches; injected so this module stays free of the matcher. */
  pillarsOf: (title: string) => string[] = () => [],
): Array<{ role: string; content: string }> {
  const news = headlines === null
    ? 'Headline history is unavailable right now.'
    : headlines.length
      ? headlines.map((h, i) => {
        const tags = pillarsOf(h.title);
        return `[${i + 1}] ${h.title} (${h.source}, ${fmtTime(h.publishedAt, nowMs)})${tags.length ? ` {pillar: ${tags.join(', ')}}` : ''}`;
      }).join('\n')
      : 'No headlines matched.';
  const lens = lenses.length ? `\n\nResilience Lens scores:\n${lenses.map(formatLens).join('\n')}` : '';
  const messages: Array<{ role: string; content: string }> = [{ role: 'system', content: JOSHUA_SYSTEM_PROMPT }];
  for (const t of history.slice(-3)) {
    messages.push({ role: 'user', content: t.q }, { role: 'assistant', content: t.a });
  }
  messages.push({
    role: 'user',
    content: `Headlines from the dashboard's feeds (last 24 hours):\n${news}${lens}\n\nQuestion: ${question}\n/no_think`,
  });
  return messages;
}

/** Strips thinking tags and stray markdown so the answer reads and speaks cleanly. */
export function cleanAnswer(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .trim()
    .slice(0, 2000);
}

/** The citation numbers an answer uses, in order of first use, within 1..count. */
export function citedNumbers(answer: string, count: number): number[] {
  const out: number[] = [];
  for (const m of answer.matchAll(/\[(\d{1,2})(?:\s*[,–-]\s*(\d{1,2}))*\]/g)) {
    for (const n of m[0].match(/\d{1,2}/g) ?? []) {
      const v = Number(n);
      if (v >= 1 && v <= count && !out.includes(v)) out.push(v);
    }
  }
  return out;
}
