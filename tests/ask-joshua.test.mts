import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildJoshuaMessages,
  citedNumbers,
  cleanAnswer,
  gatherHeadlines,
  mentionedCountries,
  questionKeywords,
  type JoshuaHeadline,
} from '../server/ask-joshua/context.ts';
import handler from '../api/ask-joshua.ts';

const h = (title: string, link: string, publishedAt: number): JoshuaHeadline => ({ title, source: 'Wire', link, publishedAt });

test('questionKeywords keeps topic words, longest first, without stopwords', () => {
  assert.deepEqual(questionKeywords("What's happening in Sudan with the ceasefire talks this week?"), ['ceasefire', 'sudan', 'talks']);
  assert.deepEqual(questionKeywords('Any news today?'), []);
  assert.deepEqual(questionKeywords('Türkiye earthquake 2026'), ['earthquake', 'turkiye']);
});

test('mentionedCountries finds names, demonyms and abbreviations', () => {
  assert.deepEqual(mentionedCountries('How resilient is the US compared with Japan?').map((c) => c.iso3), ['JPN', 'USA']);
  assert.deepEqual(mentionedCountries('Turkish inflation').map((c) => c.iso3), ['TUR']);
  assert.deepEqual(mentionedCountries('nothing here, bus stop'), []);
});

test('gatherHeadlines ranks by keywords matched, newest first, and tops up with the latest', async () => {
  const db: Record<string, JoshuaHeadline[]> = {
    sudan: [h('Sudan talks resume', 'a', 10), h('Sudan floods', 'b', 30)],
    talks: [h('Sudan talks resume', 'a', 10), h('Trade talks stall', 'c', 20)],
    e: [h('Latest one', 'z', 99), h('Sudan floods', 'b', 30)],
  };
  const out = await gatherHeadlines(['sudan', 'talks'], async ([w]) => db[w!] ?? [], 30);
  assert.deepEqual(out!.map((x) => x.link), ['a', 'b', 'c', 'z']);
});

test('gatherHeadlines returns null only when the history cannot be read', async () => {
  assert.equal(await gatherHeadlines(['x'], async () => null), null);
  assert.deepEqual(await gatherHeadlines([], async () => []), []);
});

test('buildJoshuaMessages numbers headlines, adds lens scores and keeps three turns', () => {
  const history = [1, 2, 3, 4].map((i) => ({ q: `q${i}`, a: `a${i}` }));
  const msgs = buildJoshuaMessages('Q?', history, [h('One', 'a', 0), h('Two', 'b', 0)], [], 3_600_000 * 5);
  assert.equal(msgs[0]!.role, 'system');
  assert.equal(msgs.length, 1 + 6 + 1);
  assert.equal(msgs[1]!.content, 'q2');
  const last = msgs[msgs.length - 1]!.content;
  assert.match(last, /\[1\] One \(Wire, 5h ago\)\n\[2\] Two/);
  assert.match(last, /Question: Q\?/);
  assert.match(buildJoshuaMessages('Q', [], null, [])[1]!.content, /Headline history is unavailable/);
});

test('cleanAnswer strips thinking and markdown; citedNumbers keeps valid citations in order', () => {
  assert.equal(cleanAnswer('<think>hmm</think>\n## Answer\n**Calm.** Talks resumed [2].'), 'Answer\nCalm. Talks resumed [2].');
  assert.deepEqual(citedNumbers('A [3]. B [1, 2]. C [9]. D [3].', 4), [3, 1, 2]);
});

test('handler rejects bad requests before touching the model', async () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    handler(new Request('http://localhost/api/ask-joshua', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } }));
  assert.equal((await handler(new Request('http://localhost/api/ask-joshua'))).status, 405);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post(JSON.stringify({ question: 'x' }))).status, 400);
  assert.equal((await post(JSON.stringify({ question: 'Hello there' }), { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
});

test('buildJoshuaMessages tags headlines with Resilience Lens pillars', async () => {
  const { pillarNamesForTitle } = await import('../server/resilience-lens/pillar-news.ts');
  const heads = [
    { title: 'Japan birth rate hits record low', source: 'NHK', link: 'https://e.x/1', publishedAt: 0 },
    { title: 'Ceasefire talks resume', source: 'Reuters', link: 'https://e.x/2', publishedAt: 0 },
  ];
  const msgs = buildJoshuaMessages('Q?', [], heads, [], 0, pillarNamesForTitle);
  const user = msgs[msgs.length - 1]!.content;
  assert.match(user, /\[1\] Japan birth rate hits record low \(NHK, under 1h ago\) \{pillar: Family and demography\}/);
  assert.match(user, /\[2\] Ceasefire talks resume \(Reuters, under 1h ago\)\n/);
  assert.match(msgs[0]!.content, /tagged \{pillar: \.\.\.\}/);
});
