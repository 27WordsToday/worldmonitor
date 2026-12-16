/**
 * Resilience Lens news pulse (LifeTrackLab fork): this week's headlines matched
 * to the six pillars by plain term lists, so the slow yearly indicators can be
 * read next to what the news is saying now. Deterministic, no LLM.
 *
 * Terms are matched as whole words or phrases in the title. The headline
 * archive itself matches substrings, so every result is re-checked here
 * ("rent" must not match "current").
 */
import type { LensCountry, LensPulse, LensPulseHeadline, PillarId } from '../../shared/resilience-lens';
import { mentionedCountries } from '../ask-joshua/context';
import { PILLARS } from './indicators';

export const PILLAR_TERMS: Readonly<Record<PillarId, readonly string[]>> = {
  connection: ['loneliness', 'lonely', 'social isolation', 'volunteer', 'volunteers', 'volunteering', 'community centre', 'community center', 'civic', 'mutual aid', 'neighbours', 'neighbors'],
  roles: ['layoffs', 'laid off', 'job cuts', 'unemployment', 'jobless', 'apprenticeship', 'apprenticeships', 'labour shortage', 'labor shortage', 'hiring freeze', 'young men'],
  family: ['birth rate', 'birthrate', 'birth rates', 'fertility rate', 'marriage', 'marriages', 'divorce', 'childcare', 'child care', 'parental leave', 'ageing population', 'aging population'],
  material: ['inflation', 'cost of living', 'housing crisis', 'house prices', 'home prices', 'rent', 'rents', 'wages', 'food prices', 'poverty', 'homelessness', 'homeless', 'recession'],
  institutions: ['corruption', 'bribery', 'rule of law', 'judiciary', 'protest', 'protests', 'protesters', 'coup', 'disinformation', 'misinformation', 'polarisation', 'polarization', 'public trust'],
  despair: ['overdose', 'overdoses', 'opioid', 'opioids', 'fentanyl', 'suicide', 'suicides', 'mental health', 'addiction', 'life expectancy', 'deaths of despair'],
};

/**
 * Good-news terms (Bright Spots), searched in the Good News edition, whose
 * feeds are already chosen for positive stories, together with PILLAR_TERMS
 * (there "inflation" is usually "inflation falls").
 */
export const BRIGHT_TERMS: Readonly<Record<PillarId, readonly string[]>> = {
  connection: ['kindness', 'neighbours', 'neighbors', 'community garden', 'repair cafe', 'repair café', 'reunited', 'friendship', 'choir'],
  roles: ['mentor', 'mentors', 'mentoring', 'mentorship', 'apprentice', 'job training', 'new jobs', 'veterans'],
  family: ['adoption', 'foster', 'grandparents', 'free childcare', 'school meals', 'babies'],
  material: ['affordable housing', 'food bank', 'food banks', 'free meals', 'debt relief', 'pay rise', 'minimum wage'],
  institutions: ['turnout', 'citizens assembly', 'town hall', 'transparency', 'acquitted', 'reform'],
  despair: ['recovery', 'sober', 'lives saved', 'mental health', 'overdose deaths fall', 'suicide prevention'],
};

/** Result cap of one archive search (HEADLINE_SEARCH_MAX_RESULTS). */
const SEARCH_CAP = 20;
const PER_PILLAR = 3;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
type TermTable = Readonly<Record<PillarId, readonly string[]>>;
type CompiledTerm = { pillar: PillarId; term: string; re: RegExp };
const compileTerms = (table: TermTable): CompiledTerm[] => (Object.keys(table) as PillarId[])
  .flatMap((pillar) => [...new Set(table[pillar])].map((term) => ({
    pillar, term, re: new RegExp(`(^|[^a-z0-9])${escape(term).replace(/ /g, '[\\s-]+')}($|[^a-z0-9])`, 'i'),
  })));
const TERM_RES = compileTerms(PILLAR_TERMS);

/** PILLAR_TERMS and BRIGHT_TERMS together, per pillar. */
export const GOOD_NEWS_TERMS: TermTable = Object.fromEntries(
  (Object.keys(PILLAR_TERMS) as PillarId[]).map((p) => [p, [...PILLAR_TERMS[p], ...BRIGHT_TERMS[p]]]),
) as unknown as TermTable;

/** The pillars (and the terms) a headline title touches. */
export function pillarTermsForTitle(title: string): Array<{ pillar: PillarId; term: string }> {
  return TERM_RES.filter((t) => t.re.test(title)).map(({ pillar, term }) => ({ pillar, term }));
}

/** Pillar names a title touches, in pillar order, for tagging headlines given to Joshua. */
export function pillarNamesForTitle(title: string): string[] {
  const hit = new Set(pillarTermsForTitle(title).map((t) => t.pillar));
  return PILLARS.filter((p) => hit.has(p.id)).map((p) => p.name);
}

export interface PulseHeadline {
  title: string;
  source: string;
  link: string;
  publishedAt: number;
}

/** One archive search; null when the archive could not be read. */
export type PulseSearch = (words: string[]) => Promise<PulseHeadline[] | null>;

/**
 * Searches every pillar term once and groups the matching headlines by pillar.
 * A headline can count for several pillars. Returns null when the archive
 * could not be read at all.
 */
export async function gatherPillarPulse(
  search: PulseSearch,
  windowHours: number,
  country: LensCountry | null,
  concurrency = 6,
  options: {
    /** Term lists to use; PILLAR_TERMS by default. */
    terms?: TermTable;
    /** Marks a headline as local (field mentionsCountry); by default, naming the country. */
    isLocal?: (title: string) => boolean;
  } = {},
): Promise<LensPulse | null> {
  const compiled = options.terms ? compileTerms(options.terms) : TERM_RES;
  const isLocal = options.isLocal
    ?? ((title: string) => (country ? mentionedCountries(title, 5).some((c) => c.iso3 === country.iso3) : false));
  const results: Array<{ pillar: PillarId; term: string; found: PulseHeadline[] | null }> = [];
  const jobs = compiled.map(({ pillar, term }) => async () => {
    results.push({ pillar, term, found: await search(term.split(' ')) });
  });
  for (let i = 0; i < jobs.length; i += concurrency) {
    await Promise.all(jobs.slice(i, i + concurrency).map((job) => job()));
  }
  if (results.every((r) => r.found === null)) return null;

  const byPillar = new Map<PillarId, { capped: boolean; items: Map<string, LensPulseHeadline> }>();
  for (const { pillar, term, found } of results) {
    if (!found) continue;
    const slot = byPillar.get(pillar) ?? { capped: false, items: new Map() };
    byPillar.set(pillar, slot);
    if (found.length >= SEARCH_CAP) slot.capped = true;
    const re = compiled.find((t) => t.pillar === pillar && t.term === term)!.re;
    for (const h of found) {
      if (!h.link || !re.test(h.title)) continue;
      const cur = slot.items.get(h.link);
      if (cur) {
        if (!cur.terms.includes(term)) cur.terms.push(term);
        continue;
      }
      const mentionsCountry = isLocal(h.title);
      slot.items.set(h.link, { title: h.title, source: h.source, link: h.link, publishedAt: h.publishedAt, terms: [term], mentionsCountry });
    }
  }

  return {
    windowHours,
    generatedAt: new Date().toISOString(),
    pillars: PILLARS.map((p) => {
      const slot = byPillar.get(p.id);
      const items = [...(slot?.items.values() ?? [])];
      items.sort((a, b) => Number(b.mentionsCountry) - Number(a.mentionsCountry) || b.publishedAt - a.publishedAt);
      return {
        id: p.id,
        name: p.name,
        count: items.length,
        capped: slot?.capped ?? false,
        countryCount: items.filter((i) => i.mentionsCountry).length,
        headlines: items.slice(0, PER_PILLAR),
      };
    }),
  };
}

/** Compact text block of the pulse for a prompt. */
export function formatPulseForPrompt(pulse: LensPulse | null, country: LensCountry): string {
  if (!pulse) return 'This week\'s headlines: the headline archive could not be read.';
  const days = Math.round(pulse.windowHours / 24);
  const rows = pulse.pillars.map((p) => {
    const count = `${p.count}${p.capped ? '+' : ''} headlines, ${p.countryCount} naming ${country.name}`;
    const heads = p.headlines.map((h) => `    - "${h.title}" (${h.source})`).join('\n');
    return `${p.name}: ${count}${heads ? `\n${heads}` : ''}`;
  });
  return `Headlines from the last ${days} days of this dashboard's world news feeds that touch each pillar (a sample of coverage, not a measure of the trend; counts are worldwide unless stated):\n${rows.join('\n')}`;
}

const PULSE_TTL_MS = 30 * 60 * 1000;
const pulseCache = new Map<string, { at: number; value: LensPulse }>();
const pulseInFlight = new Map<string, Promise<LensPulse | null>>();

/**
 * The pulse for one country over the archive's English week, from this
 * deployment's headline history. Cached 30 minutes per country; concurrent
 * callers share one read.
 */
export async function loadPillarPulse(country: LensCountry | null): Promise<LensPulse | null> {
  const { HEADLINE_HISTORY_PRO_HOURS, searchHeadlineHistory } = await import('../worldmonitor/news/v1/_headline-history');
  const key = country?.iso3 ?? '*';
  const hit = pulseCache.get(key);
  if (hit && Date.now() - hit.at < PULSE_TTL_MS) return hit.value;
  let pending = pulseInFlight.get(key);
  if (!pending) {
    const search: PulseSearch = async (words) => {
      const r = await searchHeadlineHistory(words, 'full', 'en', HEADLINE_HISTORY_PRO_HOURS, 'local:resilience-lens');
      return r.state === 'complete' ? r.headlines : null;
    };
    pending = gatherPillarPulse(search, HEADLINE_HISTORY_PRO_HOURS, country)
      .then((value) => {
        if (value) pulseCache.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => pulseInFlight.delete(key));
    pulseInFlight.set(key, pending);
  }
  return pending;
}
