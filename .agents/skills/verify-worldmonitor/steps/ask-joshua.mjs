// Ask Joshua panel (LifeTrackLab fork): enable from search, ask an example
// question, render the answer with cited sources, follow up with history,
// and toggle the voice. /api/ask-joshua is controlled (no model in a worktree).
import { seedProfile, waitForBoot } from './_profile.mjs';

export default async function ({ page, shot, log, expectVisible, base }) {
  const bodies = [];
  await page.route('**/api/ask-joshua', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    bodies.push(body);
    const followUp = (body.history || []).length > 0;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        answer: followUp
          ? 'Japan scores 82 on social support relative to other countries. No Japanese headlines in the last day touch community life [1].'
          : 'Greetings. Talks between the warring parties in Sudan resumed in Jeddah [1]. Aid agencies warn of famine in Darfur [2]. The feeds do not report a ceasefire.',
        sources: [
          { n: 1, title: followUp ? 'Japan ages faster than forecast' : 'Sudan talks resume in Jeddah', source: 'Reuters', link: 'https://example.com/a', publishedAt: Date.now() - 3_600_000 },
          ...(followUp ? [] : [{ n: 2, title: 'Famine warning for Darfur', source: 'BBC', link: 'https://example.com/b', publishedAt: Date.now() - 7_200_000 }]),
        ],
        countries: followUp ? [{ iso3: 'JPN', name: 'Japan' }] : [],
        headlinesShown: 30,
        model: 'qwen3.5:9b',
        error: null,
      }),
    });
  });

  await seedProfile(page);
  await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await waitForBoot(page, { data: false });

  await page.locator('#searchBtn').click();
  await page.locator('.search-modal .search-input').fill('Ask Joshua');
  await page.locator('.search-result-item[data-index]').first().waitFor();
  await page.keyboard.press('Enter');

  const panel = page.locator('#panelsGrid .panel[data-panel="ask-joshua"]');
  await panel.scrollIntoViewIfNeeded();
  await expectVisible('#panelsGrid .panel[data-panel="ask-joshua"] .aj-chip');
  await shot('welcome');

  await panel.locator('.aj-chip').nth(1).click();
  await expectVisible('#panelsGrid .panel[data-panel="ask-joshua"] .aj-sources a');
  const first = (await panel.locator('.aj-log').textContent()) ?? '';
  for (const want of ["What's happening in Sudan?", 'Jeddah', 'Famine warning for Darfur', '30 headlines read', 'qwen3.5:9b']) {
    if (!first.includes(want)) throw new Error(`answer missing "${want}"`);
  }
  const href = await panel.locator('.aj-sources a').first().getAttribute('href');
  if (href !== 'https://example.com/a') throw new Error(`bad source link ${href}`);
  await shot('answer');

  await panel.locator('.aj-input').fill('And how resilient is Japan?');
  await page.keyboard.press('Enter');
  await expectVisible('#panelsGrid .panel[data-panel="ask-joshua"] .aj-meta >> text=Resilience Lens: Japan');
  if (!bodies[1] || bodies[1].history?.length !== 1 || !bodies[1].history[0].q.includes('Sudan')) {
    throw new Error(`follow-up did not carry history: ${JSON.stringify(bodies[1])}`);
  }

  const voice = panel.locator('.aj-controls .aj-btn').first();
  const before = await voice.getAttribute('aria-pressed');
  if (!(await voice.isDisabled())) {
    await voice.click();
    const after = await voice.getAttribute('aria-pressed');
    if (after === before) throw new Error('voice toggle did not change');
  }
  await shot('follow-up');

  await page.setViewportSize({ width: 390, height: 844 });
  await panel.locator('.aj-form').scrollIntoViewIfNeeded();
  await shot('phone');
  log('requests', bodies.length, 'voice', before, '->', await voice.getAttribute('aria-pressed'));
}
