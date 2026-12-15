// LifeTrackLab fork: the floating analyst dock (bottom right) is "ASK JOSHUA".
// Clicking Open shows the Ask Joshua chat in the floating window, even when the
// panel is not enabled in the grid, and a question is answered there.
import { seedProfile, waitForBoot } from './_profile.mjs';

export default async function ({ page, shot, log, expectVisible, base }) {
  await page.route('**/api/ask-joshua', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      answer: 'Greetings. Talks in Sudan resumed in Jeddah [1].',
      sources: [{ n: 1, title: 'Sudan talks resume in Jeddah', source: 'Reuters', link: 'https://example.com/a', publishedAt: Date.now() - 3_600_000 }],
      countries: [], headlinesShown: 30, model: 'qwen3.5:9b', error: null,
    }),
  }));

  await seedProfile(page);
  await page.goto(`${base}/dashboard`, { waitUntil: 'domcontentloaded' });
  await waitForBoot(page, { data: false });

  const dock = page.locator('.analyst-hud-dock');
  await dock.waitFor({ state: 'visible', timeout: 30_000 });
  const name = ((await dock.locator('.analyst-hud-name').textContent()) ?? '').trim();
  if (name !== 'ASK JOSHUA') throw new Error(`dock says "${name}"`);
  if ((await dock.textContent())?.includes('WM ANALYST')) throw new Error('dock still mentions WM ANALYST');
  await shot('dock');

  await dock.locator('.analyst-hud-open').click();
  const win = page.locator('.analyst-floating-window');
  await expectVisible('.analyst-floating-window .aj-chip');
  const title = ((await win.locator('.analyst-floating-title').textContent()) ?? '').trim();
  if (title !== 'ASK JOSHUA') throw new Error(`window title "${title}"`);
  await shot('open');

  await win.locator('.aj-input').fill("What's happening in Sudan?");
  await page.keyboard.press('Enter');
  await expectVisible('.analyst-floating-window .aj-sources a');
  await shot('answer');

  await win.locator('.analyst-floating-close').click();
  await page.waitForTimeout(400);
  if (await win.isVisible()) throw new Error('window did not close');
  log('dock', name, 'title', title);
}
