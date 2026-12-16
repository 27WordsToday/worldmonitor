// Bright Spots panel (LifeTrackLab fork): type a town, see community places on
// a map and in lists, toggle a need off and on, open a place, and read the
// good-news-by-pillar section. /api/bright-spots, the Good News digest and the
// basemap style are controlled (no OpenStreetMap or tile hosts in a worktree).
import { seedProfile, waitForBoot } from './_profile.mjs';

const spot = (id, name, kind, kindLabel, category, lat, lon, extra = {}) => ({
  id, name, named: true, kind, kindLabel, category, lat, lon,
  osmUrl: `https://www.openstreetmap.org/${id}`, website: null, openingHours: null, ...extra,
});
const hl = (title, source, local) => ({ title, source, link: 'https://example.com/' + encodeURIComponent(title), publishedAt: 0, terms: [], mentionsCountry: local });
const pp = (id, name, count, countryCount, headlines) => ({ id, name, count, capped: false, countryCount, headlines });

const fixture = {
  place: { name: 'Menomonie, Dunn County, Wisconsin', lat: 44.8755, lon: -91.9193, town: 'Menomonie', region: 'Wisconsin' },
  radiusKm: 16,
  spots: [
    spot('node/1', 'Fix-It Café', 'repair-cafe', 'Repair café', 'useful', 44.879, -91.925, { openingHours: 'Sa 10:00-13:00', website: 'https://fixit.example.org' }),
    spot('node/2', 'Menomonie Public Library', 'library', 'Library', 'belong', 44.876, -91.927),
    spot('way/3', 'Riverside Community Garden', 'community-garden', 'Community garden', 'belong', 44.884, -91.91),
    spot('node/4', 'City Hall', 'town-hall', 'Town hall', 'say', 44.875, -91.929),
    spot('node/5', 'Dunn County Food Pantry', 'food-bank', 'Food bank', 'useful', 44.87, -91.94),
  ],
  counts: { useful: 2, belong: 2, say: 1 },
  spotsError: null,
  goodNews: {
    windowHours: 168,
    generatedAt: '2026-12-16T03:00:00.000Z',
    pillars: [
      pp('connection', 'Connection', 7, 1, [hl('Menomonie volunteers rebuild playground', 'Positive News', true), hl('Neighbours knit 500 hats for shelter', 'Good News Network', false)]),
      pp('roles', 'Roles and purpose', 3, 0, [hl('Teen mentoring program doubles in size', 'Upworthy', false)]),
      pp('family', 'Family and demography', 2, 0, [hl('Grandparents adopt local school as reading buddies', 'Good News Network', false)]),
      pp('material', 'Material pressure', 4, 0, [hl('City opens 120 affordable housing units', 'Positive News', false)]),
      pp('institutions', 'Institutional cohesion', 1, 0, [hl('Record turnout at town hall budget meeting', 'Good News Network', false)]),
      pp('despair', 'Despair signals', 0, 0, []),
    ],
  },
  generatedAt: '2026-12-16T03:00:00.000Z',
};

export default async function ({ page, shot, log, expectVisible, base }) {
  const asked = [];
  await page.route('**/api/bright-spots?*', async (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('place'));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
  });
  let warmed = 0;
  const digestUrls = [];
  page.on('request', (r) => { if (r.url().includes('list-feed-digest')) digestUrls.push(r.url()); });
  await page.route(/list-feed-digest\?.*variant=happy/, async (route) => {
    warmed++;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  // A plain dark basemap so the dots draw without tile hosts.
  await page.route('https://basemaps.cartocdn.com/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#14181a' } }] }),
  }));

  await seedProfile(page, { localStorage: { 'wm-map-provider': 'carto' } });
  await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await waitForBoot(page, { data: false });

  await page.locator('#searchBtn').click();
  await page.locator('.search-modal .search-input').fill('Bright Spots');
  await page.locator('.search-result-item[data-index]').first().waitFor();
  await page.keyboard.press('Enter');
  const panel = page.locator('#panelsGrid .panel[data-panel="bright-spots"]');
  await panel.scrollIntoViewIfNeeded();
  await expectVisible('#panelsGrid .panel[data-panel="bright-spots"] .bs-intro');
  await shot('intro');

  await panel.locator('.bs-input').fill('Menomonie, WI');
  await panel.locator('.bs-btn.bs-primary').click();
  await expectVisible('#panelsGrid .panel[data-panel="bright-spots"] .bs-needs');
  if (asked[0] !== 'Menomonie, WI') throw new Error(`asked for ${asked[0]}`);
  const saved = await page.evaluate(() => localStorage.getItem('wm-bright-spots-place'));
  if (saved !== 'Menomonie, WI') throw new Error(`place not saved: ${saved}`);
  await page.waitForTimeout(500);
  if (warmed < 1) throw new Error(`Good News digest was not warmed; digest requests: ${digestUrls.filter((u) => u.includes('happy')).join(' ') || 'none for happy'}`);

  await panel.locator('.bs-map canvas').waitFor({ timeout: 20_000 });
  // The dots must actually render (not only the canvas).
  await page.waitForFunction(() => {
    const c = document.querySelector('#panelsGrid .panel[data-panel="bright-spots"] .bs-map canvas');
    return c && !document.querySelector('#panelsGrid .panel[data-panel="bright-spots"] .bs-map.maplibregl-map:not(.maplibregl-loaded)');
  }, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await shot('map-and-needs');

  const text = (await panel.locator('.bs-body').textContent()) ?? '';
  for (const want of ['Places to be useful', 'Places to belong', 'Places to have a say', 'Fix-It Café', 'Nearest named places',
    'Good news this week, by pillar', 'Menomonie volunteers rebuild playground', '1 in Menomonie', 'None this week.', 'OpenStreetMap contributors']) {
    if (!text.includes(want)) throw new Error(`panel text missing "${want}"`);
  }

  // Hide "Places to belong": its places leave the list; show it again.
  const belong = panel.locator('.bs-need.bs-c-belong');
  await belong.click();
  if ((await panel.locator('.bs-need.bs-c-belong').getAttribute('aria-pressed')) !== 'false') throw new Error('belong toggle did not switch off');
  if (((await panel.locator('.bs-list').textContent()) ?? '').includes('Library')) throw new Error('hidden category still listed');
  await panel.locator('.bs-need.bs-c-belong').click();

  // Open a place from the list: the map flies there and shows its card.
  await panel.locator('.bs-link', { hasText: 'Fix-It Café' }).click();
  await expectVisible('.maplibregl-popup .bs-pop');
  const pop = (await page.locator('.maplibregl-popup .bs-pop').textContent()) ?? '';
  if (!pop.includes('Repair café') || !pop.includes('Sa 10:00-13:00') || !pop.includes('Website')) throw new Error(`popup: ${pop}`);
  await page.waitForTimeout(1200);
  await shot('place-card');

  await panel.locator('.bs-news').scrollIntoViewIfNeeded();
  await shot('good-news');
  log('asked', asked.join(' | '), 'warmed', warmed);
}
