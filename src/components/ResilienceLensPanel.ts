import { Panel } from './Panel';
import { h } from '@/utils/dom-utils';
import { safeStorageGet, safeStorageSet } from '@/utils/safe-storage';
import { fetchResilienceLens } from '@/services/resilience-lens';
import {
  LENS_COUNTRIES,
  findLensCountry,
  type LensPillar,
  type LensResponse,
  type LensSignal,
  type NeedId,
} from '../../shared/resilience-lens';
import '../styles/resilience-lens.css';

const STORAGE_KEY = 'wm-resilience-lens-country';

const NEED_LABEL: Record<NeedId, string> = {
  competence: 'Competence',
  relatedness: 'Relatedness',
  autonomy: 'Autonomy',
};
const NEED_HINT: Record<NeedId, string> = {
  competence: 'Meaningful challenge — purposeful friction',
  relatedness: 'Real ties to others — micro-cultures',
  autonomy: 'Agency and purpose — duty beyond self',
};

function readSavedCountry(): string {
  const saved = safeStorageGet(STORAGE_KEY);
  return saved && findLensCountry(saved) ? saved : 'USA';
}

function formatValue(s: LensSignal): string {
  if (s.value == null) return 'no data';
  if (s.unit === '$') return `$${Math.round(s.value).toLocaleString()}`;
  return `${s.value}${s.unit === '%' ? '%' : ''}`;
}

function changeNode(s: LensSignal): HTMLElement | null {
  if (s.change == null) return null;
  const tone = s.neutral || s.change === 0 ? 'flat' : (s.change > 0) === s.higherIsWorse ? 'bad' : 'good';
  const unit = s.unit === '%' ? ' pts' : '';
  const value = s.unit === '$' ? Math.round(s.change).toLocaleString() : String(s.change);
  return h('span', { className: `rl-chg rl-${tone}` }, `${s.change > 0 ? '+' : ''}${value}${unit}`);
}

function bar(score: number | null): HTMLElement {
  const fill = h('i', { className: score != null && score < 50 ? 'rl-low' : '' });
  fill.style.width = `${score ?? 0}%`;
  return h('div', { className: 'rl-bar', role: 'presentation' }, fill);
}

export class ResilienceLensPanel extends Panel {
  private country = readSavedCountry();
  private _hasData = false;
  private requestId = 0;
  private abort: AbortController | null = null;

  constructor() {
    super({
      id: 'resilience-lens',
      title: 'Resilience Lens',
      defaultRowSpan: 2,
      infoTooltip: 'Social resilience through Self-Determination Theory: six pillars scored from public World Bank data, with a brief written by your own AI model (an Advocate, a Skeptic and a verdict).',
    });
  }

  public async fetchData(refresh = false): Promise<void> {
    const id = ++this.requestId;
    this.abort?.abort();
    this.abort = new AbortController();
    const name = findLensCountry(this.country)?.name ?? this.country;
    this.setContentNodes(
      this.controls(),
      h('div', { className: 'rl-wait' },
        h('b', null, `Reading ${name}…`),
        h('span', null, 'Fetching public indicators and asking your local AI. The first brief can take a minute while the model loads.'),
      ),
    );
    try {
      const data = await fetchResilienceLens(this.country, refresh, this.abort.signal);
      if (id !== this.requestId || !this.element?.isConnected) return;
      this._hasData = true;
      this.render(data);
    } catch (err) {
      if (id !== this.requestId || this.isAbortError(err) || !this.element?.isConnected) return;
      const message = err instanceof Error ? err.message : 'Could not load the Resilience Lens.';
      if (this._hasData) {
        this.setContentNodes(this.controls(), h('p', { className: 'rl-note rl-bad' }, message));
      } else {
        this.showError(message, () => void this.fetchData());
      }
    }
  }

  private controls(): HTMLElement {
    const select = h('select', { className: 'rl-select', 'aria-label': 'Country' },
      ...LENS_COUNTRIES.map((c) => {
        const opt = h('option', { value: c.iso3 }, c.name) as HTMLOptionElement;
        if (c.iso3 === this.country) opt.selected = true;
        return opt;
      }),
    ) as HTMLSelectElement;
    select.addEventListener('change', () => {
      this.country = select.value;
      safeStorageSet(STORAGE_KEY, this.country);
      void this.fetchData();
    });
    const refresh = h('button', { className: 'rl-btn', type: 'button', title: 'Ask the AI again' }, 'Refresh');
    refresh.addEventListener('click', () => void this.fetchData(true));
    return h('div', { className: 'rl-controls' }, select, refresh);
  }

  /** This week's headlines matched to each pillar, with Joshua's note linking them to the scores. */
  private newsSection(d: LensResponse): HTMLElement {
    const pulse = d.pulse;
    const note = d.brief?.newsNote ? h('p', { className: 'rl-news-note' }, d.brief.newsNote) : null;
    if (!pulse) {
      return h('div', { className: 'rl-section' }, h('h3', null, 'In the news this week'), note,
        h('p', { className: 'rl-note rl-muted' }, 'The headline archive could not be read.'));
    }
    const days = Math.round(pulse.windowHours / 24);
    const rows = pulse.pillars.map((p) => {
      const count = `${p.count}${p.capped ? '+' : ''}`;
      const local = p.countryCount ? ` · ${p.countryCount} name ${d.country.name}` : '';
      const links = p.headlines.slice(0, 2).map((x) => {
        const safe = /^https?:\/\//i.test(x.link);
        return h('li', null,
          safe ? h('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer' }, x.title) : h('span', null, x.title),
          h('small', null, ` · ${x.source}${x.mentionsCountry ? '' : ' · elsewhere'}`));
      });
      return h('div', { className: 'rl-news-row' },
        h('div', { className: 'rl-row' }, h('b', null, p.name), h('span', { className: 'rl-muted' }, `${count} headlines${local}`)),
        links.length ? h('ul', { className: 'rl-news-list' }, ...links) : h('small', { className: 'rl-muted' }, 'None this week.'),
      );
    });
    return h('div', { className: 'rl-section' },
      h('h3', null, 'In the news this week'),
      note,
      h('small', { className: 'rl-muted' }, `Headlines from the last ${days} days of the world feeds that touch each pillar, matched by word lists. A sample of coverage, not a trend.`),
      h('div', { className: 'rl-news' }, ...rows),
    );
  }

  private render(d: LensResponse): void {
    const b = d.brief;
    const finding = b?.finding || `${d.country.name}: indicator scores below.`;

    const needs = (['competence', 'relatedness', 'autonomy'] as NeedId[]).map((n) =>
      h('div', { className: 'rl-need' },
        h('div', { className: 'rl-row' }, h('b', null, NEED_LABEL[n]), h('span', { className: 'rl-num' }, d.needs[n] == null ? '—' : String(d.needs[n]))),
        h('small', null, NEED_HINT[n]),
        bar(d.needs[n]),
      ));

    const pillars = d.pillars.map((p: LensPillar) =>
      h('div', { className: 'rl-pillar' },
        h('div', { className: 'rl-row' }, h('b', null, p.name), h('span', { className: 'rl-num' }, p.score == null ? '—' : String(p.score))),
        h('small', null, NEED_LABEL[p.need]),
        bar(p.score),
        ...(p.signals.length
          ? p.signals.map((s) => h('div', { className: 'rl-sig' },
              h('span', null, s.label),
              h('span', { className: 'rl-val' }, formatValue(s), s.year ? h('small', null, ` ${s.year}`) : null, ' ', changeNode(s)),
            ))
          : [h('div', { className: 'rl-sig rl-muted' }, 'No data')]),
        p.id === 'connection' && b?.connectionNote ? h('p', { className: 'rl-note rl-muted' }, b.connectionNote) : null,
      ));

    const news = this.newsSection(d);

    const voices = b
      ? h('div', { className: 'rl-section' },
          h('h3', null, 'Two voices'),
          h('div', { className: 'rl-voices' },
            h('div', { className: 'rl-voice rl-adv' }, h('b', null, 'Advocate · the erosion case'), h('p', null, b.advocate)),
            h('div', { className: 'rl-voice rl-skp' }, h('b', null, 'Skeptic · the counter-evidence'), h('p', null, b.skeptic)),
          ),
          h('div', { className: 'rl-verdict' },
            h('span', null, 'Strength of evidence'),
            h('span', { className: `rl-pill rl-${b.verdict}` }, b.verdict),
            h('span', { className: 'rl-muted' }, b.verdictReason),
          ),
        )
      : h('p', { className: 'rl-note rl-bad' }, d.briefError || 'No AI brief this time.');

    const spots = b?.brightSpots.length
      ? h('div', { className: 'rl-section' },
          h('h3', null, 'Bright spots'),
          h('small', { className: 'rl-muted' }, 'AI-suggested kinds of micro-culture — check before relying on any named group.'),
          ...b.brightSpots.map((s) => h('div', { className: 'rl-spot' },
            h('div', null, h('b', null, s.name), h('span', null, s.what)),
            h('span', { className: 'rl-tag' }, s.anchor),
          )),
        )
      : null;

    const plan = b?.plan.length
      ? h('div', { className: 'rl-section' },
          h('h3', null, 'Starter plan for a neighbourhood'),
          h('ol', { className: 'rl-plan' }, ...b.plan.map((s) =>
            h('li', null, h('b', null, s.step), h('span', null, `${s.why} · ${NEED_LABEL[s.need]}`)))),
        )
      : null;

    const generated = new Date(d.generatedAt);
    this.setContentNodes(
      this.controls(),
      h('div', { className: 'rl-wrap' },
        h('p', { className: 'rl-finding' }, finding),
        h('div', { className: 'rl-top' },
          h('div', { className: 'rl-wi' },
            h('span', { className: 'rl-wi-n' }, d.withdrawalIndex == null ? '—' : String(d.withdrawalIndex)),
            h('span', null, h('b', null, 'Withdrawal index'), ' — how far people are pulling back from roles and ties (0 none, 100 severe). Derived from the roles, family and connection pillars.'),
          ),
          h('div', { className: 'rl-needs' }, ...needs),
        ),
        h('div', { className: 'rl-section' }, h('h3', null, 'Six pillars'), h('div', { className: 'rl-pillars' }, ...pillars)),
        news,
        voices,
        spots,
        plan,
        h('p', { className: 'rl-foot' },
          `Scores: public World Bank indicators (0–100, higher is healthier). Brief: ${d.model ?? 'no model'} · ${generated.toLocaleString()}. Lens: Self-Determination Theory; Malthus, Calhoun, Glubb and Turchin treated as hypotheses.`),
      ),
    );
  }
}
