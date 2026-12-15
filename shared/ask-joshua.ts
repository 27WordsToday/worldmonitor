/** Ask Joshua (LifeTrackLab fork) — request and response shapes shared by the panel and the API. */

export const ASK_JOSHUA_MAX_QUESTION = 500;
export const ASK_JOSHUA_MAX_HISTORY = 3;

export interface AskJoshuaTurn {
  q: string;
  a: string;
}

export interface AskJoshuaRequest {
  question: string;
  /** Earlier turns, oldest first, for follow-up questions. */
  history?: AskJoshuaTurn[];
}

export interface AskJoshuaSource {
  /** The number the answer cites, e.g. 3 for [3]. */
  n: number;
  title: string;
  source: string;
  link: string;
  publishedAt: number;
}

export interface AskJoshuaResponse {
  answer: string | null;
  /** Only the headlines the answer cites. */
  sources: AskJoshuaSource[];
  /** Countries whose Resilience Lens scores were given to Joshua. */
  countries: Array<{ iso3: string; name: string }>;
  /** How many headlines Joshua was shown; null when the headline history was unreadable. */
  headlinesShown: number | null;
  model: string | null;
  error: string | null;
}
