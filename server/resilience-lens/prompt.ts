/**
 * Resilience Lens — LLM prompt and response parsing (pure).
 */
import type { LensBrief, LensCountry, LensPillar, NeedId, Verdict } from '../../shared/resilience-lens';

export const LENS_SYSTEM_PROMPT = `You are Joshua, an analyst for a private community-resilience dashboard.

Lens: Self-Determination Theory. People and communities do well when three needs are met:
- competence: meaningful challenge and skill ("purposeful friction")
- relatedness: real ties to other people ("micro-cultures", family, neighbours)
- autonomy: agency and a purpose beyond oneself ("transcendent duty")

Social support and generosity are positions relative to other countries in the same year (World Happiness Report, Gallup), not percentages; their change means the country rose or fell against others.

Older theories are HYPOTHESES to test, never assumptions: Malthus (resource pressure), Calhoun's "Beautiful Ones" (withdrawal under comfort), Glubb and Turchin (institutional decline). All are debated; Calhoun's mouse results do not transfer cleanly to people.

Rules:
- Use only the numbers you are given. Never invent statistics, survey results or dates.
- The Advocate makes the strongest honest case that ties and roles are eroding. The Skeptic gives the strongest counter-evidence and alternative explanations (measurement changes, economics, short time windows). Both must cite the given numbers where they can.
- verdict is the strength of evidence for erosion: "strong", "mixed" or "weak".
- Bright spots: kinds of community institutions known to be active in this country that build friction, roles or duty (for example repair cafes, men's sheds, apprenticeships, choirs, volunteer fire brigades, mutual-aid groups). Name a real, well-known organisation only if you are confident it exists; otherwise describe the kind.
- The starter plan has exactly 3 concrete first moves a neighbourhood could make, each tied to one need.
- This week's headlines are a sample of world news coverage, not a measure of the country's trend. In newsNote you may quote a headline briefly; prefer ones naming the country. Never treat a headline count as a statistic about the country.
- Plain, direct English. No emojis.

Reply with ONE JSON object and nothing else, in exactly this shape:
{"finding":"one sentence headline","newsNote":"1-2 sentences linking this week's headlines to the pillars: which pillars the news is touching and whether it fits or cuts against the yearly numbers; say plainly if the headlines do not touch them","connectionNote":"1-2 sentences on social connection: what the social support and generosity positions suggest, and what local checks (trust in neighbours, membership, loneliness) would add","advocate":"2-3 sentences","skeptic":"2-3 sentences","verdict":"strong|mixed|weak","verdictReason":"one sentence","brightSpots":[{"name":"...","what":"one sentence","anchor":"friction|roles|duty|boundaries"}],"plan":[{"step":"...","why":"one sentence","need":"competence|relatedness|autonomy"}]}`;

function formatSignal(s: LensPillar['signals'][number]): string {
  if (s.value == null) return `  - ${s.label}: no data`;
  const unit = s.unit === '%' ? '%' : s.unit === '$' ? ' US$' : '';
  const change = s.change == null ? '' : `, change over ~10 years: ${s.change > 0 ? '+' : ''}${s.change}${unit}`;
  return `  - ${s.label}: ${s.value}${unit} (${s.year})${change}`;
}

export function buildLensMessages(
  country: LensCountry,
  pillars: LensPillar[],
  needs: Record<NeedId, number | null>,
  withdrawalIndex: number | null,
  pulseText = '',
): Array<{ role: string; content: string }> {
  const lines = pillars.map((p) => {
    const score = p.score == null ? 'not scored (no hard data)' : `${p.score}/100`;
    const signals = p.signals.length ? p.signals.map(formatSignal).join('\n') : '  - no indicators in this dashboard yet';
    return `${p.name} [need: ${p.need}] score ${score}\n${signals}`;
  });
  const fmt = (v: number | null) => (v == null ? 'unknown' : `${v}/100`);
  const user = `Country: ${country.name}

Pillar scores (0-100, higher is healthier) and their public indicators:
${lines.join('\n\n')}

Needs: competence ${fmt(needs.competence)}, relatedness ${fmt(needs.relatedness)}, autonomy ${fmt(needs.autonomy)}.
Withdrawal ("Beautiful Ones") index: ${fmt(withdrawalIndex)} (higher means more withdrawal from roles and ties).
${pulseText ? `\n${pulseText}\n` : ''}
Write the brief as the JSON object described. /no_think`;
  return [
    { role: 'system', content: LENS_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

const NEEDS: readonly NeedId[] = ['competence', 'relatedness', 'autonomy'];
const VERDICTS: readonly Verdict[] = ['strong', 'mixed', 'weak'];

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Pulls the first balanced {...} block out of a model reply (models often wrap JSON in prose or fences). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/** Validates and trims a model reply into a LensBrief; null when it is unusable. */
export function parseLensBrief(text: string): LensBrief | null {
  const raw = extractJsonObject(text);
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const verdict = str(o.verdict, 10).toLowerCase() as Verdict;
  const brief: LensBrief = {
    finding: str(o.finding, 300),
    connectionNote: str(o.connectionNote, 500),
    newsNote: str(o.newsNote, 500),
    advocate: str(o.advocate, 900),
    skeptic: str(o.skeptic, 900),
    verdict: VERDICTS.includes(verdict) ? verdict : 'mixed',
    verdictReason: str(o.verdictReason, 300),
    brightSpots: (Array.isArray(o.brightSpots) ? o.brightSpots : []).slice(0, 4).flatMap((b) => {
      if (!b || typeof b !== 'object') return [];
      const r = b as Record<string, unknown>;
      const name = str(r.name, 120);
      return name ? [{ name, what: str(r.what, 300), anchor: str(r.anchor, 20).toLowerCase() || 'roles' }] : [];
    }),
    plan: (Array.isArray(o.plan) ? o.plan : []).slice(0, 3).flatMap((s) => {
      if (!s || typeof s !== 'object') return [];
      const r = s as Record<string, unknown>;
      const step = str(r.step, 160);
      const need = str(r.need, 20).toLowerCase() as NeedId;
      return step ? [{ step, why: str(r.why, 300), need: NEEDS.includes(need) ? need : 'relatedness' }] : [];
    }),
  };
  if (!brief.finding || !brief.advocate || !brief.skeptic) return null;
  return brief;
}
