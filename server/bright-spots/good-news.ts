/**
 * Good news by pillar (Bright Spots, LifeTrackLab fork): the Resilience Lens
 * news pulse run over the Good News edition's archived headlines, with the
 * good-news term lists. Headlines naming the selected town or region come
 * first. Deterministic, no LLM; cached 30 minutes per place.
 */
import type { GeocodedPlace } from '../../shared/bright-spots';
import type { LensPulse } from '../../shared/resilience-lens';
import { GOOD_NEWS_TERMS, gatherPillarPulse, type PulseSearch } from '../resilience-lens/pillar-news';

/** The Good News edition ("happy" in the news catalog). */
export const GOOD_NEWS_EDITION = 'happy';
const TTL_MS = 30 * 60 * 1000;
const cache = new Map<string, { at: number; value: LensPulse }>();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when a title names the town or the region as a whole word. */
export function localMatcher(place: Pick<GeocodedPlace, 'town' | 'region'>): (title: string) => boolean {
  const names = [place.town, place.region].filter((n): n is string => !!n && n.length >= 3);
  if (!names.length) return () => false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${names.map(escape).join('|')})($|[^\\p{L}\\p{N}])`, 'iu');
  return (title) => re.test(title);
}

export async function gatherGoodNews(search: PulseSearch, windowHours: number, place: GeocodedPlace): Promise<LensPulse | null> {
  return gatherPillarPulse(search, windowHours, null, 6, { terms: GOOD_NEWS_TERMS, isLocal: localMatcher(place) });
}

export async function loadGoodNews(place: GeocodedPlace): Promise<LensPulse | null> {
  const key = `${place.town ?? ''}|${place.region ?? ''}`.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const { HEADLINE_HISTORY_PRO_HOURS, searchHeadlineHistory } = await import('../worldmonitor/news/v1/_headline-history');
  const search: PulseSearch = async (words) => {
    const r = await searchHeadlineHistory(words, GOOD_NEWS_EDITION, 'en', HEADLINE_HISTORY_PRO_HOURS, 'local:bright-spots');
    return r.state === 'complete' ? r.headlines : null;
  };
  const value = await gatherGoodNews(search, HEADLINE_HISTORY_PRO_HOURS, place);
  if (value) cache.set(key, { at: Date.now(), value });
  return value;
}
