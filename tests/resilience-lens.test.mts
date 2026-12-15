import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INDICATORS,
  fetchCountrySeries,
  parseWorldBankSeries,
  scorePillars,
  toSignal,
  worldBankUrl,
} from '../server/resilience-lens/indicators.ts';
import { buildLensMessages, extractJsonObject, parseLensBrief } from '../server/resilience-lens/prompt.ts';
import { findLensCountry } from '../shared/resilience-lens.ts';

const wb = (rows: Array<[string, number | null]>) => [
  { page: 1, pages: 1, per_page: 15, total: rows.length },
  rows.map(([date, value]) => ({ date, value, indicator: { id: 'X' }, countryiso3code: 'USA' })),
];

test('parseWorldBankSeries keeps non-null readings newest first and tolerates junk', () => {
  const series = parseWorldBankSeries(wb([['2013', 1.9], ['2023', 1.6], ['2022', null]]));
  assert.deepEqual(series, [{ year: 2023, value: 1.6 }, { year: 2013, value: 1.9 }]);
  assert.deepEqual(parseWorldBankSeries([{ message: 'Invalid value' }]), []);
  assert.deepEqual(parseWorldBankSeries(null), []);
});

test('toSignal reports the change against the reading nearest ten years back', () => {
  const def = INDICATORS.find((d) => d.code === 'SP.DYN.TFRT.IN')!;
  const s = toSignal(def, parseWorldBankSeries(wb([['2023', 1.62], ['2018', 1.73], ['2013', 1.86], ['2012', 1.88]])));
  assert.equal(s.value, 1.62);
  assert.equal(s.year, 2023);
  assert.equal(s.change, -0.24);
  // Under six years of history: no change claimed.
  const short = toSignal(def, parseWorldBankSeries(wb([['2023', 1.6], ['2020', 1.7]])));
  assert.equal(short.change, null);
});

test('scorePillars bands values, leaves missing pillars unscored and derives needs', () => {
  const s = (v: number) => [{ year: 2023, value: v }];
  const out = scorePillars({
    'SP.DYN.TFRT.IN': s(2.1), // family 100
    'SL.TLF.CACT.ZS': s(60), // 50
    'SL.UEM.NEET.ZS': s(10), // 70 → roles 60
    'NY.GDP.PCAP.KD': s(10 ** 4.8), // 100
    'FP.CPI.TOTL.ZG': s(2), // 100 → material 100
    'SH.STA.SUIC.P5': s(25), // despair 0
  });
  const byId = Object.fromEntries(out.pillars.map((p) => [p.id, p.score]));
  assert.equal(byId.family, 100);
  assert.equal(byId.roles, 60);
  assert.equal(byId.material, 100);
  assert.equal(byId.despair, 0);
  assert.equal(byId.connection, null);
  assert.equal(byId.institutions, null);
  assert.equal(out.needs.competence, 80);
  assert.equal(out.needs.relatedness, 100);
  assert.equal(out.needs.autonomy, 0);
  assert.equal(out.withdrawalIndex, 20); // 100 - mean(roles 60, family 100)
});

test('fetchCountrySeries fills Connection from the bundled World Happiness Report data', async () => {
  const fake = (async () => new Response(JSON.stringify(wb([])), { status: 200 })) as typeof fetch;
  const series = await fetchCountrySeries('USA', fake, 1000, 3, 0);
  assert.ok(series['WHR.SOCIAL']!.length >= 5, 'social support years');
  assert.equal(series['WHR.SOCIAL']![0]!.year, 2025);
  assert.ok(series['WHR.GENEROSITY']!.length >= 5, 'generosity years');
  // Bundled series are never requested from the World Bank.
  const asked: string[] = [];
  await fetchCountrySeries('USA', (async (u: RequestInfo | URL) => { asked.push(String(u)); return new Response('[]'); }) as typeof fetch, 1000, 3, 0);
  assert.ok(!asked.some((u) => u.includes('WHR.')));
  const { pillars } = scorePillars(series);
  assert.equal(pillars.find((p) => p.id === 'connection')!.score, Math.round(series['WHR.SOCIAL']![0]!.value));
});

test('worldBankUrl adds the WGI source only where needed', () => {
  const ge = INDICATORS.find((d) => d.code === 'GOV_WGI_GE.EST')!;
  const tfr = INDICATORS.find((d) => d.code === 'SP.DYN.TFRT.IN')!;
  assert.match(worldBankUrl('USA', ge), /indicator\/GOV_WGI_GE\.EST\?format=json&mrv=15&per_page=15&source=3$/);
  assert.doesNotMatch(worldBankUrl('USA', tfr), /source=/);
});

test('fetchCountrySeries turns failures into empty series', async () => {
  const fake = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('SP.DYN.TFRT.IN')) return new Response(JSON.stringify(wb([['2023', 1.6]])), { status: 200 });
    if (url.includes('GE.EST') || url.includes('GE_EST')) throw new Error('network down');
    // Primary rule-of-law code is empty; the alternative (main database, no source) has data.
    if (url.includes('/GOV_WGI_RL.EST?')) return new Response(JSON.stringify(wb([])), { status: 200 });
    if (url.includes('/GOV_WGI_RL_EST?')) {
      assert.doesNotMatch(url, /source=/);
      return new Response(JSON.stringify(wb([['2024', 1.33]])), { status: 200 });
    }
    return new Response('nope', { status: 500 });
  }) as typeof fetch;
  const series = await fetchCountrySeries('USA', fake, 1000, 3, 0);
  assert.deepEqual(series['SP.DYN.TFRT.IN'], [{ year: 2023, value: 1.6 }]);
  assert.deepEqual(series['GOV_WGI_GE.EST'], []);
  assert.deepEqual(series['GOV_WGI_RL.EST'], [{ year: 2024, value: 1.33 }]);
  assert.deepEqual(series['FP.CPI.TOTL.ZG'], []);
});

test('fetchCountrySeries retries a refused request once and limits parallel requests', async () => {
  let active = 0;
  let peak = 0;
  const calls = new Map<string, number>();
  const fake = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const code = url.split('/indicator/')[1]!.split('?')[0]!;
    calls.set(code, (calls.get(code) ?? 0) + 1);
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (code === 'FP.CPI.TOTL.ZG' && calls.get(code) === 1) return new Response('slow down', { status: 429 });
    return new Response(JSON.stringify(wb([['2023', 3]])), { status: 200 });
  }) as typeof fetch;
  const series = await fetchCountrySeries('USA', fake, 1000, 3, 0);
  assert.equal(calls.get('FP.CPI.TOTL.ZG'), 2);
  assert.deepEqual(series['FP.CPI.TOTL.ZG'], [{ year: 2023, value: 3 }]);
  assert.ok(peak <= 3, `peak parallel requests ${peak}`);
});

test('extractJsonObject finds JSON inside prose and fences, braces in strings included', () => {
  assert.deepEqual(extractJsonObject('Sure!\n```json\n{"a":"x}y","b":{"c":1}}\n```'), { a: 'x}y', b: { c: 1 } });
  assert.equal(extractJsonObject('no json here'), null);
  assert.equal(extractJsonObject('{"broken": '), null);
});

test('parseLensBrief validates, trims and defaults unknown enums', () => {
  const reply = JSON.stringify({
    finding: 'Ties are thinning.',
    connectionNote: 'No data.',
    advocate: 'A',
    skeptic: 'S',
    verdict: 'STRONG',
    verdictReason: 'R',
    brightSpots: [{ name: 'Repair cafes', what: 'Fix things', anchor: 'Friction' }, { what: 'no name' }],
    plan: [{ step: 'One', why: 'w', need: 'competence' }, { step: 'Two', why: 'w', need: 'bogus' }, { step: 'Three', need: 'autonomy' }, { step: 'Four' }],
  });
  const brief = parseLensBrief(reply)!;
  assert.equal(brief.verdict, 'strong');
  assert.equal(brief.brightSpots.length, 1);
  assert.equal(brief.brightSpots[0]!.anchor, 'friction');
  assert.equal(brief.plan.length, 3);
  assert.equal(brief.plan[1]!.need, 'relatedness');
  assert.equal(parseLensBrief('{"finding":"x"}'), null);
});

test('buildLensMessages includes the numbers and never offers missing data as values', () => {
  const s = (v: number) => [{ year: 2023, value: v }, { year: 2013, value: v + 0.3 }];
  const { pillars, needs, withdrawalIndex } = scorePillars({ 'SP.DYN.TFRT.IN': s(1.6) });
  const [system, user] = buildLensMessages(findLensCountry('usa')!, pillars, needs, withdrawalIndex);
  assert.equal(system!.role, 'system');
  assert.match(user!.content, /Country: United States/);
  assert.match(user!.content, /Births per woman: 1\.6 \(2023\), change over ~10 years: -0\.3/);
  assert.match(user!.content, /Social support \(vs other countries, 0–100\): no data/);
  assert.match(user!.content, /Rule of law \(−2\.5 to 2\.5\): no data/);
});

test('get_resilience_lens MCP tool resolves names and codes, and scores without an LLM', async () => {
  const { RESILIENCE_LENS_TOOLS, __testing } = await import('../api/mcp/registry/resilience-lens-tool.ts');
  assert.equal(__testing.resolveCountry('JPN')?.iso3, 'JPN');
  assert.equal(__testing.resolveCountry('japan')?.iso3, 'JPN');
  assert.equal(__testing.resolveCountry(' United States ')?.iso3, 'USA');
  assert.equal(__testing.resolveCountry('Atlantis'), undefined);
  assert.equal(__testing.resolveCountry(42), undefined);

  const tool = RESILIENCE_LENS_TOOLS[0]!;
  const execute = (tool as { _execute: (p: Record<string, unknown>, ...rest: unknown[]) => Promise<any> })._execute;
  await assert.rejects(() => execute({ country: 'Atlantis' }, '', {} as never), /get_resilience_lens HTTP 400/);

  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return Response.json([{ page: 1 }, [{ date: '2023', value: 1.3 }, { date: '2013', value: 1.4 }]]);
  }) as typeof fetch;
  try {
    const out = await execute({ country: 'Japan' }, '', {} as never);
    assert.equal(out.country.iso3, 'JPN');
    assert.equal(out.pillars.length, 6);
    assert.ok(out.pillars.some((p: { score: number | null }) => p.score != null));
    assert.ok(urls.every((u) => u.includes('api.worldbank.org')), 'only World Bank is fetched; no LLM call');
    const again = await execute({ country: 'JPN' }, '', {} as never);
    assert.equal(again.generatedAt, out.generatedAt, 'second call is served from cache');
    assert.ok('newsThisWeek' in out, 'headline pulse field is always present (null when the archive is unreadable)');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('pillar news: whole-word matching, grouping, country first, unreadable archive', async () => {
  const { pillarTermsForTitle, pillarNamesForTitle, gatherPillarPulse, formatPulseForPrompt } = await import('../server/resilience-lens/pillar-news.ts');
  assert.deepEqual(pillarTermsForTitle('Current account surplus widens'), [], '"rent" must not match "current"');
  assert.deepEqual(pillarTermsForTitle('Rents climb again in Tokyo').map((t) => t.term), ['rents']);
  assert.deepEqual(pillarNamesForTitle('Japan birth rate hits record low as childcare costs rise'), ['Family and demography']);
  assert.deepEqual(pillarNamesForTitle('Layoffs spark protests over cost-of-living'), ['Roles and purpose', 'Material pressure', 'Institutional cohesion']);

  const now = Date.now();
  const H = (title: string, link: string, ageH: number) => ({ title, source: 'Wire', link, publishedAt: now - ageH * 3_600_000 });
  const archive = [
    H('Japan birth rate hits record low', 'https://e.x/1', 5),
    H('Korea birth rate rebounds slightly', 'https://e.x/2', 1),
    H('Birth rates fall across Europe', 'https://e.x/3', 2),
    H('Volunteers clear storm debris in Ohio', 'https://e.x/4', 3),
    H('Current account surplus widens', 'https://e.x/5', 1),
  ];
  const searched: string[] = [];
  const search = async (words: string[]) => {
    searched.push(words.join(' '));
    return archive.filter((h) => words.every((w) => h.title.toLowerCase().includes(w)));
  };
  const japan = { iso3: 'JPN', name: 'Japan' };
  const pulse = await gatherPillarPulse(search, 168, japan);
  assert.ok(pulse);
  const family = pulse.pillars.find((p) => p.id === 'family')!;
  assert.equal(family.count, 3);
  assert.equal(family.countryCount, 1);
  assert.equal(family.headlines[0]!.title, 'Japan birth rate hits record low', 'country headlines first');
  assert.equal(family.headlines[1]!.title, 'Korea birth rate rebounds slightly', 'then newest');
  assert.equal(pulse.pillars.find((p) => p.id === 'connection')!.count, 1);
  assert.equal(pulse.pillars.find((p) => p.id === 'material')!.count, 0, 'substring hit on "current" is dropped');
  assert.ok(searched.includes('birth rate') && searched.includes('rent'));

  const text = formatPulseForPrompt(pulse, japan);
  assert.match(text, /last 7 days/);
  assert.match(text, /Family and demography: 3 headlines, 1 naming Japan/);
  assert.match(text, /"Japan birth rate hits record low" \(Wire\)/);

  assert.equal(await gatherPillarPulse(async () => null, 168, japan), null);
  assert.match(formatPulseForPrompt(null, japan), /could not be read/);
});

test('Lens brief prompt carries the news pulse and parses newsNote', () => {
  const japan = findLensCountry('JPN')!;
  const msgs = buildLensMessages(japan, [], { competence: 50, relatedness: 50, autonomy: 50 }, 40, 'PULSE BLOCK');
  assert.match(msgs[1]!.content, /PULSE BLOCK/);
  assert.match(msgs[0]!.content, /"newsNote"/);
  const brief = parseLensBrief(JSON.stringify({
    finding: 'f', newsNote: 'Family headlines dominate.', connectionNote: 'c', advocate: 'a', skeptic: 's',
    verdict: 'mixed', verdictReason: 'r', brightSpots: [], plan: [],
  }));
  assert.equal(brief?.newsNote, 'Family headlines dominate.');
});
