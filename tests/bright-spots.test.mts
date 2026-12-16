import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRIGHT_KINDS, buildOverpassQuery, countByCategory, parseNominatim, parseOverpass } from '../server/bright-spots/osm.ts';
import { gatherGoodNews, localMatcher } from '../server/bright-spots/good-news.ts';
import handler, { buildBrightSpots } from '../api/bright-spots.ts';

const overpass = {
  elements: [
    { type: 'node', id: 1, lat: 44.88, lon: -91.93, tags: { repair: 'assisted_self_service', name: 'Fix-It Café', website: 'fixit.example.org', opening_hours: 'Sa 10:00-13:00' } },
    { type: 'way', id: 2, center: { lat: 44.90, lon: -91.90 }, tags: { leisure: 'garden', 'garden:type': 'community', name: 'Riverside Garden' } },
    { type: 'node', id: 3, lat: 44.876, lon: -91.929, tags: { amenity: 'townhall', name: 'City Hall', website: 'javascript:alert(1)' } },
    { type: 'node', id: 4, lat: 44.95, lon: -91.80, tags: { amenity: 'place_of_worship' } },
    { type: 'node', id: 1, lat: 44.88, lon: -91.93, tags: { repair: 'assisted_self_service', name: 'Fix-It Café' } },
    { type: 'node', id: 5, lat: 44.87, lon: -91.92, tags: { amenity: 'cafe', name: 'Not a bright spot' } },
    { type: 'node', id: 6, tags: { amenity: 'library', name: 'No coordinates' } },
  ],
};

test('Overpass query asks for every kind around the point', () => {
  const q = buildOverpassQuery(44.8755, -91.9193, 16000);
  assert.match(q, /^\[out:json\]\[timeout:25\];/);
  assert.match(q, /nwr\(around:16000,44\.87550,-91\.91930\)\["repair"="assisted_self_service"\];/);
  assert.match(q, /\["leisure"="garden"\]\["garden:type"="community"\]/);
  for (const k of BRIGHT_KINDS) for (const f of k.filters) assert.ok(q.includes(f), f);
  assert.match(q, /out center tags \d+;$/);
});

test('parseOverpass sorts places into the three needs, nearest first, and keeps links safe', () => {
  const spots = parseOverpass(overpass, 44.8755, -91.9193);
  assert.deepEqual(spots.map((s) => s.id), ['node/3', 'node/1', 'way/2', 'node/4'], 'deduped, non-matching and coordinate-less dropped, nearest first');
  const cafe = spots.find((s) => s.id === 'node/1')!;
  assert.equal(cafe.category, 'useful');
  assert.equal(cafe.kindLabel, 'Repair café');
  assert.equal(cafe.website, 'https://fixit.example.org');
  assert.equal(cafe.openingHours, 'Sa 10:00-13:00');
  assert.equal(cafe.osmUrl, 'https://www.openstreetmap.org/node/1');
  assert.equal(spots.find((s) => s.id === 'way/2')!.category, 'belong');
  assert.equal(spots.find((s) => s.id === 'node/3')!.website, null, 'a javascript: link is dropped');
  const unnamed = spots.find((s) => s.id === 'node/4')!;
  assert.equal(unnamed.named, false);
  assert.equal(unnamed.name, 'Place of worship');
  assert.deepEqual(countByCategory(spots), { useful: 1, belong: 2, say: 1 });
  assert.deepEqual(parseOverpass(null, 0, 0), []);
});

test('parseNominatim reads the first match with town and region', () => {
  const place = parseNominatim([{ lat: '44.8755', lon: '-91.9193', display_name: 'Menomonie, Dunn County, Wisconsin, United States', address: { city: 'Menomonie', state: 'Wisconsin' } }]);
  assert.deepEqual(place, { name: 'Menomonie, Dunn County, Wisconsin', lat: 44.8755, lon: -91.9193, town: 'Menomonie', region: 'Wisconsin' });
  assert.equal(parseNominatim([]), null);
  assert.equal(parseNominatim([{ lat: 'x', lon: '1' }]), null);
});

test('good news is matched to pillars with local stories first', async () => {
  const local = localMatcher({ town: 'Menomonie', region: 'Wisconsin' });
  assert.equal(local('Menomonie volunteers rebuild playground'), true);
  assert.equal(local('Wisconsin food banks restocked'), true);
  assert.equal(local('Menomoniefalls is not a word'), false);
  assert.equal(localMatcher({ town: null, region: null })('anything'), false);

  const now = Date.now();
  const archive = [
    { title: 'Volunteers plant 1,000 trees in Oregon', source: 'Good News Network', link: 'https://e.x/1', publishedAt: now - 3_600_000 },
    { title: 'Menomonie volunteers rebuild playground', source: 'Positive News', link: 'https://e.x/2', publishedAt: now - 7_200_000 },
    { title: 'Teen mentoring program doubles in size', source: 'Upworthy', link: 'https://e.x/3', publishedAt: now - 1_000 },
  ];
  const search = async (words: string[]) => archive.filter((h) => words.every((w) => h.title.toLowerCase().includes(w)));
  const pulse = await gatherGoodNews(search, 168, { name: 'Menomonie', lat: 0, lon: 0, town: 'Menomonie', region: 'Wisconsin' });
  assert.ok(pulse);
  const connection = pulse.pillars.find((p) => p.id === 'connection')!;
  assert.equal(connection.count, 2);
  assert.equal(connection.countryCount, 1);
  assert.equal(connection.headlines[0]!.title, 'Menomonie volunteers rebuild playground', 'local first');
  assert.equal(pulse.pillars.find((p) => p.id === 'roles')!.headlines[0]!.title, 'Teen mentoring program doubles in size');
});

test('buildBrightSpots geocodes, queries Overpass once and caches', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    assert.match(String((init?.headers as Record<string, string>)['User-Agent']), /WorldMonitor-LifeTrackLab/);
    if (u.startsWith('https://nominatim.openstreetmap.org/')) {
      return Response.json([{ lat: '44.8755', lon: '-91.9193', display_name: 'Menomonie, Dunn County, Wisconsin, USA', address: { city: 'Menomonie', state: 'Wisconsin' } }]);
    }
    assert.equal(init?.method, 'POST');
    assert.match(String(init?.body), /^data=/);
    return Response.json(overpass);
  }) as typeof fetch;
  const first = await buildBrightSpots('Menomonie, WI', 16, fakeFetch);
  assert.ok(first);
  assert.equal(first.place.town, 'Menomonie');
  assert.equal(first.spots.length, 4);
  assert.deepEqual(first.counts, { useful: 1, belong: 2, say: 1 });
  assert.equal(first.spotsError, null);
  assert.ok('goodNews' in first);
  const again = await buildBrightSpots('menomonie, wi', 16, fakeFetch);
  assert.equal(again!.spots.length, 4);
  assert.equal(calls.length, 2, 'second call is served from the place and spot caches');
});

test('buildBrightSpots reports an unreachable Overpass instead of an empty town', async () => {
  const fakeFetch = (async (url: string | URL) => {
    if (String(url).startsWith('https://nominatim')) {
      return Response.json([{ lat: '10', lon: '20', display_name: 'Elsewhere', address: { town: 'Elsewhere' } }]);
    }
    return new Response('busy', { status: 429 });
  }) as typeof fetch;
  const out = await buildBrightSpots('Elsewhere', 8, fakeFetch);
  assert.equal(out!.spots.length, 0);
  assert.match(out!.spotsError ?? '', /HTTP 429/);
});

test('handler refuses cross-site requests and empty places', async () => {
  const cross = await handler(new Request('http://localhost/api/bright-spots?place=Menomonie', { headers: { 'sec-fetch-site': 'cross-site' } }));
  assert.equal(cross.status, 403);
  const empty = await handler(new Request('http://localhost/api/bright-spots?place=%20'));
  assert.equal(empty.status, 400);
  const post = await handler(new Request('http://localhost/api/bright-spots?place=x', { method: 'POST' }));
  assert.equal(post.status, 405);
});
