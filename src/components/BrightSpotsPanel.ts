import { Panel } from './Panel';
import { h } from '@/utils/dom-utils';
import { safeStorageGet, safeStorageSet } from '@/utils/safe-storage';
import { fetchBrightSpots, warmGoodNewsDigest } from '@/services/bright-spots';
import { getMapProvider, getMapTheme } from '@/config/basemap';
import { getStyleForProvider } from '@/config/basemap-styles';
import {
  BRIGHT_CATEGORY_LABEL,
  BRIGHT_RADIUS_KM,
  type BrightCategory,
  type BrightSpot,
  type BrightSpotsResponse,
} from '../../shared/bright-spots';
import type { Map as MapLibreMap, GeoJSONSource } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import '../styles/bright-spots.css';

const PLACE_KEY = 'wm-bright-spots-place';
const RADIUS_KEY = 'wm-bright-spots-radius';
const CATEGORIES: BrightCategory[] = ['useful', 'belong', 'say'];
const NEED: Record<BrightCategory, string> = { useful: 'Competence', belong: 'Relatedness', say: 'Autonomy' };
// Map paint cannot read CSS variables; these match the panel's need colours.
const DOT: Record<BrightCategory, string> = { useful: '#f5b84a', belong: '#5ee08a', say: '#7cb4ff' };
const ZOOM_FOR_KM: Record<number, number> = { 8: 11.6, 16: 10.6, 40: 9.2 };
const MILES: Record<number, string> = { 8: '5 miles', 16: '10 miles', 40: '25 miles' };
const NEAREST = 8;

const safeLink = (href: string, text: string): HTMLElement =>
  /^https?:\/\//i.test(href) ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text) : h('span', null, text);

export class BrightSpotsPanel extends Panel {
  private place = safeStorageGet(PLACE_KEY) ?? '';
  private radiusKm = Number(safeStorageGet(RADIUS_KEY)) || 16;
  private readonly input: HTMLInputElement;
  private readonly radius: HTMLSelectElement;
  private readonly status: HTMLElement;
  private readonly mapEl: HTMLElement;
  private readonly body: HTMLElement;
  private map: MapLibreMap | null = null;
  private mapReady: Promise<MapLibreMap | null> | null = null;
  private data: BrightSpotsResponse | null = null;
  private shown = new Set<BrightCategory>(CATEGORIES);
  private requestId = 0;
  private abort: AbortController | null = null;

  constructor() {
    super({
      id: 'bright-spots',
      title: 'Bright Spots',
      defaultRowSpan: 2,
      infoTooltip: 'The other half of the Resilience Lens: community places near you from OpenStreetMap (places to be useful, to belong and to have a say), and this week\'s Good News headlines matched to the six pillars.',
    });
    if (!(BRIGHT_RADIUS_KM as readonly number[]).includes(this.radiusKm)) this.radiusKm = 16;

    this.input = h('input', {
      className: 'bs-input', type: 'text', maxLength: 120, value: this.place,
      placeholder: 'Town, e.g. Menomonie, WI', 'aria-label': 'Your town or address',
    }) as HTMLInputElement;
    this.radius = h('select', { className: 'bs-select', 'aria-label': 'Distance' },
      ...BRIGHT_RADIUS_KM.map((km) => {
        const opt = h('option', { value: String(km) }, `within ${MILES[km]}`) as HTMLOptionElement;
        if (km === this.radiusKm) opt.selected = true;
        return opt;
      })) as HTMLSelectElement;
    const find = h('button', { className: 'bs-btn bs-primary', type: 'submit' }, 'Find');
    const form = h('form', { className: 'bs-form' }, this.input, this.radius, find) as HTMLFormElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.place = this.input.value.trim();
      this.radiusKm = Number(this.radius.value) || 16;
      safeStorageSet(PLACE_KEY, this.place);
      safeStorageSet(RADIUS_KEY, String(this.radiusKm));
      void this.fetchData();
    });
    this.status = h('p', { className: 'bs-status', 'aria-live': 'polite' });
    this.mapEl = h('div', { className: 'bs-map', role: 'region', 'aria-label': 'Map of bright spots' });
    this.body = h('div', { className: 'bs-body' });
    this.setContentNodes(h('div', { className: 'bs-wrap' }, form, this.status, this.mapEl, this.body));
    this.renderIntro();
  }

  public async fetchData(): Promise<void> {
    if (!this.place) {
      this.renderIntro();
      return;
    }
    void warmGoodNewsDigest();
    const id = ++this.requestId;
    this.abort?.abort();
    this.abort = new AbortController();
    this.status.textContent = `Looking around ${this.place}… OpenStreetMap can take up to half a minute.`;
    try {
      const data = await fetchBrightSpots(this.place, this.radiusKm, this.abort.signal);
      if (id !== this.requestId || !this.element?.isConnected) return;
      this.data = data;
      this.status.textContent = '';
      // The lists never wait on the map: tiles can be slow or blocked.
      this.renderBody(data);
      void this.drawMap(data);
    } catch (err) {
      if (id !== this.requestId || this.isAbortError(err)) return;
      this.status.textContent = err instanceof Error ? err.message : 'Could not load Bright Spots.';
    }
  }

  private renderIntro(): void {
    this.mapEl.hidden = !this.data;
    if (this.data) return;
    this.body.replaceChildren(h('div', { className: 'bs-intro' },
      h('b', null, 'Where do people still show up for each other near you?'),
      h('span', null, 'Type your town and press Find. You get repair cafés, gardens, clubs, libraries, town halls and more from OpenStreetMap, plus this week\'s good news by pillar.'),
    ));
  }

  private ensureMap(): Promise<MapLibreMap | null> {
    this.mapReady ??= (async () => {
      try {
        const [maplibregl] = await Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl.css')]);
        // Same worker set-up as the main map; without it MapLibre never loads the dots.
        maplibregl.setWorkerUrl(maplibreWorkerUrl);
        const provider = getMapProvider();
        const style = await getStyleForProvider(provider, getMapTheme(provider));
        const map = new maplibregl.Map({ container: this.mapEl, style, center: [0, 20], zoom: 1, attributionControl: { compact: true } });
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        const loaded = await Promise.race([
          new Promise<boolean>((resolve) => map.once('load', () => resolve(true))),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000)),
        ]);
        if (!loaded) {
          map.remove();
          this.mapReady = null;
          throw new Error('map style did not load within 20 s');
        }
        map.addSource('bright-spots', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({
          id: 'bright-spots-dots',
          type: 'circle',
          source: 'bright-spots',
          paint: {
            'circle-radius': ['case', ['get', 'named'], 6, 4],
            'circle-color': ['match', ['get', 'category'], 'useful', DOT.useful, 'belong', DOT.belong, DOT.say],
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#0b0d0c',
          },
        });
        map.on('click', 'bright-spots-dots', (e) => {
          const i = Number(e.features?.[0]?.properties?.i);
          const spot = this.data?.spots[i];
          if (spot) this.openPopup(maplibregl, spot);
        });
        map.on('mouseenter', 'bright-spots-dots', () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', 'bright-spots-dots', () => { map.getCanvas().style.cursor = ''; });
        this.map = map;
        this.popupFactory = maplibregl;
        return map;
      } catch (err) {
        console.warn('[bright-spots] map unavailable:', (err as Error).message);
        return null;
      }
    })();
    return this.mapReady;
  }

  private popupFactory: typeof import('maplibre-gl') | null = null;
  private popup: import('maplibre-gl').Popup | null = null;

  private openPopup(maplibregl: typeof import('maplibre-gl'), spot: BrightSpot): void {
    if (!this.map) return;
    this.popup?.remove();
    const node = h('div', { className: 'bs-pop' },
      h('div', { className: `bs-pop-kind bs-c-${spot.category}` }, `${NEED[spot.category]} · ${spot.kindLabel}`),
      h('b', null, spot.name),
      spot.openingHours ? h('div', null, spot.openingHours) : null,
      h('div', { className: 'bs-pop-links' },
        spot.website ? safeLink(spot.website, 'Website') : null,
        safeLink(spot.osmUrl, 'On OpenStreetMap'),
      ),
    );
    this.popup = new maplibregl.Popup({ closeButton: true, maxWidth: '260px', className: 'bs-popup' }).setLngLat([spot.lon, spot.lat]).setDOMContent(node).addTo(this.map);
  }

  private async drawMap(d: BrightSpotsResponse): Promise<void> {
    this.mapEl.hidden = false;
    const map = await this.ensureMap();
    if (!map) {
      this.mapEl.hidden = true;
      this.status.textContent = 'The map could not load (map tiles did not answer); the lists below still work.';
      return;
    }
    if (this.data !== d) return;
    map.resize();
    const features = d.spots.map((s, i) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
      properties: { i, category: s.category, named: s.named },
    }));
    (map.getSource('bright-spots') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    this.applyFilter();
    map.jumpTo({ center: [d.place.lon, d.place.lat], zoom: ZOOM_FOR_KM[d.radiusKm] ?? 10.6 });
  }

  private applyFilter(): void {
    this.map?.setFilter('bright-spots-dots', ['in', ['get', 'category'], ['literal', [...this.shown]]]);
  }

  private toggleCategory(c: BrightCategory): void {
    if (this.shown.has(c) && this.shown.size > 1) this.shown.delete(c);
    else this.shown.add(c);
    this.applyFilter();
    if (this.data) this.renderBody(this.data);
  }

  private renderBody(d: BrightSpotsResponse): void {
    const needs = h('div', { className: 'bs-needs' }, ...CATEGORIES.map((c) => {
      const btn = h('button', {
        className: `bs-need bs-c-${c}`, type: 'button', 'aria-pressed': String(this.shown.has(c)),
        title: this.shown.has(c) ? 'Hide on the map' : 'Show on the map',
      },
        h('span', { className: 'bs-need-top' }, h('span', { className: 'bs-dot' }), NEED[c].toUpperCase(), h('span', { className: 'bs-num' }, String(d.counts[c]))),
        h('span', { className: 'bs-need-label' }, BRIGHT_CATEGORY_LABEL[c]),
      );
      btn.addEventListener('click', () => this.toggleCategory(c));
      return btn;
    }));

    const nearest = d.spots.filter((s) => s.named && this.shown.has(s.category)).slice(0, NEAREST);
    const list = nearest.length
      ? h('ul', { className: 'bs-list' }, ...nearest.map((s) => {
          const btn = h('button', { className: 'bs-link', type: 'button' }, s.name);
          btn.addEventListener('click', () => {
            this.map?.flyTo({ center: [s.lon, s.lat], zoom: 15 });
            if (this.popupFactory) this.openPopup(this.popupFactory, s);
          });
          return h('li', null, h('span', { className: `bs-dot bs-c-${s.category}` }), btn, h('small', null, ` · ${s.kindLabel}`));
        }))
      : null;

    const spotsNote = d.spotsError
      ? h('p', { className: 'bs-note bs-bad' }, d.spotsError)
      : d.spots.length === 0
        ? h('p', { className: 'bs-note' }, 'Nothing is mapped here yet. OpenStreetMap is filled in by volunteers, so an empty map means "not mapped", not "not there". You can add places at openstreetmap.org.')
        : null;

    const parts: Array<HTMLElement | null> = [
      h('p', { className: 'bs-place' }, `${d.place.name} · within ${MILES[d.radiusKm] ?? `${d.radiusKm} km`}`),
      needs,
      spotsNote,
      list ? h('div', { className: 'bs-section' }, h('h3', null, 'Nearest named places'), list) : null,
      this.goodNews(d),
      h('p', { className: 'bs-foot' }, 'Places © OpenStreetMap contributors. A bright spot is a place to start, not proof a place is healthy: check before relying on any named group.'),
    ];
    this.body.replaceChildren(...parts.filter((n): n is HTMLElement => n !== null));
  }

  private goodNews(d: BrightSpotsResponse): HTMLElement {
    const head = h('h3', null, 'Good news this week, by pillar');
    const g = d.goodNews;
    if (!g) return h('div', { className: 'bs-section' }, head, h('p', { className: 'bs-note' }, 'The headline archive could not be read.'));
    const local = d.place.town ?? d.place.region ?? 'your area';
    const total = g.pillars.reduce((n, p) => n + p.count, 0);
    if (total === 0) {
      return h('div', { className: 'bs-section' }, head,
        h('p', { className: 'bs-note' }, 'No Good News headlines matched yet. The Good News feed fills the archive as the dashboard runs; check back in a while.'));
    }
    const rows = g.pillars.map((p) => {
      const links = p.headlines.slice(0, 2).map((x) => h('li', null, safeLink(x.link, x.title),
        h('small', null, ` · ${x.source}${x.mentionsCountry ? ` · ${local}` : ''}`)));
      return h('div', { className: 'bs-news-row' },
        h('div', { className: 'bs-row' }, h('b', null, p.name),
          h('span', { className: 'bs-muted' }, `${p.count}${p.capped ? '+' : ''}${p.countryCount ? ` · ${p.countryCount} in ${local}` : ''}`)),
        links.length ? h('ul', { className: 'bs-news-list' }, ...links) : h('small', { className: 'bs-muted' }, 'None this week.'),
      );
    });
    return h('div', { className: 'bs-section' }, head,
      h('small', { className: 'bs-muted' }, `From the Good News feed, last ${Math.round(g.windowHours / 24)} days, matched by word lists. Stories naming ${local} come first.`),
      h('div', { className: 'bs-news' }, ...rows));
  }

  public override destroy(): void {
    this.abort?.abort();
    this.popup?.remove();
    this.map?.remove();
    this.map = null;
    super.destroy();
  }
}
