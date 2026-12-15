// Resilience Lens panel (LifeTrackLab fork): renders indicator pillars and the
// AI brief, and switching country refetches and persists the choice.
// The /api/resilience-lens response is controlled (no backend or LLM in a worktree).
import { seedProfile, waitForBoot } from './_profile.mjs';

const sig = (label, value, unit, change, higherIsWorse = false, neutral = false) =>
  ({ label, value, unit, year: 2023, change, higherIsWorse, neutral, source: 'World Bank' });

const hl = (title, source, mentionsCountry) => ({ title, source, link: 'https://example.com/' + encodeURIComponent(title), publishedAt: 0, terms: [], mentionsCountry });
const pp = (id, name, count, countryCount, headlines, capped = false) => ({ id, name, count, capped, countryCount, headlines });

function fixture(iso3, name) {
  return {
    country: { iso3, name },
    pillars: [
      { id: 'connection', name: 'Connection', need: 'relatedness', score: null, signals: [] },
      { id: 'roles', name: 'Roles and purpose', need: 'competence', score: 64, signals: [sig('Labour-force participation (15+)', 62.4, '%', -0.9), sig('Youth not in work, school or training', 11.2, '%', -1.6, true)] },
      { id: 'family', name: 'Family and demography', need: 'relatedness', score: 56, signals: [sig('Births per woman', 1.62, '', -0.24), sig('Population aged 65+', 17.7, '%', 3.6, false, true)] },
      { id: 'material', name: 'Material pressure', need: 'competence', score: 84, signals: [sig('GDP per person (2015 US$)', 65020, '$', 7300), sig('Inflation, consumer prices', 4.1, '%', 2.6, true)] },
      { id: 'institutions', name: 'Institutional cohesion', need: 'autonomy', score: 76, signals: [sig('Government effectiveness (−2.5 to 2.5)', 1.21, '', -0.29), sig('Rule of law (−2.5 to 2.5)', 1.33, '', -0.26)] },
      { id: 'despair', name: 'Despair signals', need: 'autonomy', score: 42, signals: [sig('Suicide rate per 100,000', 14.5, '', 1.9, true)] },
    ],
    needs: { competence: 74, relatedness: 56, autonomy: 59 },
    withdrawalIndex: 40,
    brief: {
      finding: `${name} is materially strong while family formation and some roles thin.`,
      connectionNote: 'No public loneliness or membership series here; check national time-use and social-capital surveys.',
      newsNote: `This week's coverage leans on family and material pressure; one headline names ${name}'s record-low births, which fits the falling fertility score.`,
      advocate: 'Births per woman fell 0.24 in a decade and the suicide rate rose 1.9 per 100,000 while income grew. That is comfort rising as ties and roles weaken.',
      skeptic: 'Labour-force participation is nearly flat and youth NEET fell 1.6 points, so roles are not collapsing. Lower fertility also tracks housing costs and later education.',
      verdict: 'mixed',
      verdictReason: 'Real pressure on family and despair signals; roles hold up.',
      brightSpots: [
        { name: 'Repair cafes', what: 'Volunteers fix household items alongside neighbours.', anchor: 'friction' },
        { name: 'Volunteer fire departments', what: 'Demanding training and shared duty in small towns.', anchor: 'duty' },
      ],
      plan: [
        { step: 'Monthly repair cafe at the library', why: 'Hands-on problems solved together.', need: 'competence' },
        { step: 'Retiree and teen mentor table', why: 'Gives both groups a real role.', need: 'relatedness' },
        { step: 'Neighbourhood stewardship day', why: 'A shared duty the street owns.', need: 'autonomy' },
      ],
    },
    briefError: null,
    model: 'qwen3.5:9b',
    generatedAt: '2026-12-14T23:50:00.000Z',
    pulse: {
      windowHours: 168,
      generatedAt: '2026-12-15T23:00:00.000Z',
      pillars: [
        pp('connection', 'Connection', 2, 0, [hl('Volunteers clear storm debris in Ohio', 'AP', false)]),
        pp('roles', 'Roles and purpose', 9, 1, [hl(`${name} factory layoffs deepen`, 'Reuters', true), hl('Tech job cuts spread to Europe', 'BBC', false)]),
        pp('family', 'Family and demography', 6, 1, [hl(`${name} birth rate hits record low`, 'NHK', true), hl('Birth rates fall across Europe', 'Guardian', false)]),
        pp('material', 'Material pressure', 20, 0, [hl('Inflation cools in eurozone', 'FT', false)], true),
        pp('institutions', 'Institutional cohesion', 14, 0, [hl('Protests over corruption spread in capital', 'Al Jazeera', false)]),
        pp('despair', 'Despair signals', 0, 0, []),
      ],
    },
  };
}

export default async function ({ page, shot, log, expectVisible, base }) {
  const asked = [];
  await page.route('**/api/resilience-lens?*', async (route) => {
    const url = new URL(route.request().url());
    const iso3 = url.searchParams.get('country');
    asked.push(iso3);
    const name = iso3 === 'JPN' ? 'Japan' : 'United States';
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture(iso3, name)) });
  });

  await seedProfile(page);
  await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await waitForBoot(page, { data: false });

  // Off by default: turn it on the way a user does, from search.
  await page.locator('#searchBtn').click();
  await page.locator('.search-modal .search-input').fill('Resilience Lens');
  await page.locator('.search-result-item[data-index]').first().waitFor();
  await shot('search');
  await page.keyboard.press('Enter');
  const panel = page.locator('#panelsGrid .panel[data-panel="resilience-lens"]');
  await panel.scrollIntoViewIfNeeded();
  await expectVisible('#panelsGrid .panel[data-panel="resilience-lens"] .rl-finding');
  await shot('lens-usa');

  const text = (await panel.locator('.rl-wrap').textContent()) ?? '';
  for (const want of ['In the news this week', 'record-low births', '20+ headlines', '1 name United States', 'None this week.', 'Withdrawal index', 'Six pillars', 'Advocate', 'Skeptic', 'mixed', 'Starter plan', 'qwen3.5:9b', '$65,020']) {
    if (!text.includes(want)) throw new Error(`panel text missing "${want}"`);
  }

  await panel.locator('select.rl-select').selectOption('JPN');
  await expectVisible('#panelsGrid .panel[data-panel="resilience-lens"] .rl-finding >> text=Japan');
  const saved = await page.evaluate(() => localStorage.getItem('wm-resilience-lens-country'));
  if (saved !== 'JPN') throw new Error(`country not persisted: ${saved}`);
  await shot('lens-japan');
  await panel.locator('.rl-news').scrollIntoViewIfNeeded();
  await shot('news-this-week');
  await panel.locator('.rl-voices').scrollIntoViewIfNeeded();
  await shot('lens-voices');
  await panel.locator('.rl-plan').scrollIntoViewIfNeeded();
  await shot('lens-plan');
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.locator('.rl-finding').scrollIntoViewIfNeeded();
  await shot('lens-phone');
  log('requests', asked.join(','), 'saved', saved);
}
