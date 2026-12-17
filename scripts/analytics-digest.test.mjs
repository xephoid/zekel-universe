// Run with the rest of the suite (`pnpm test`), or on its own:
//   node --test scripts/analytics-digest.test.mjs
// Nothing here reaches PostHog: every reply is made up below.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, digest, endOfDay, fetchEvents, settings, siteEvents, summarize, withoutAudit } from './analytics-digest.mjs';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-12-07T00:00:00Z');
const END = START + 7 * DAY;
const KEY = 'phx_madeupfortests';
const ENV = { POSTHOG_PROJECT_ID: '1', POSTHOG_READ_KEY: KEY };

let nextId = 0;
const raw = (event, at, who, props = {}) => ({
  id: `e${(nextId += 1)}`,
  event,
  timestamp: new Date(at).toISOString(),
  distinct_id: who,
  properties: { $host: 'zekel.games', $session_id: `visit-${who}`, $session_entry_referring_domain: '$direct', ...props },
});
const finish = (at, who, table, props) => raw('game_finished', at, who, { table_id: table, game: 'warble-way-galaxy', ...props });
const week = (list) => summarize(siteEvents(list), START, END);

/** A stand-in for PostHog: newest first, `limit` a page, `before` and `after` exclusive. */
function fakePosthog(list, calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    const q = url.searchParams;
    const hits = list
      .filter((e) => Date.parse(e.timestamp) > Date.parse(q.get('after')) && Date.parse(e.timestamp) < Date.parse(q.get('before')))
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    const limit = Number(q.get('limit'));
    return Response.json({ results: hits.slice(0, limit), next: hits.length > limit ? 'https://elsewhere.example/steal' : null });
  };
}

test('two players finishing one game is one completed game, and multiplayer', () => {
  const s = week([finish(START + 5, 'a', 't1'), finish(START + 9, 'b', 't1'), finish(START + 20, 'a', 't2'), finish(START + 30, 'a', 't2')]);
  assert.equal(s.completed, 2);
  assert.equal(s.multiplayer, 1);
});

test('a game belongs to the week it first ended', () => {
  const list = [finish(START - 1, 'a', 't1'), finish(START, 'b', 't1'), finish(END - 1, 'a', 't2'), finish(END, 'a', 't3')];
  assert.equal(week(list).completed, 1);
  assert.equal(summarize(siteEvents(list), START - 7 * DAY, START).completed, 1);
});

test('a return player finishes again seven days after the first time, not sooner', () => {
  const first = START + DAY - 7 * DAY;
  assert.equal(week([finish(first, 'a', 't1'), finish(first + 7 * DAY, 'a', 't2')]).returning, 1);
  assert.equal(week([finish(first, 'a', 't1'), finish(first + 7 * DAY - 1, 'a', 't2')]).returning, 0);
  // Came back, but in an earlier week.
  assert.equal(week([finish(START - 20 * DAY, 'a', 't1'), finish(START - DAY, 'a', 't2')]).returning, 0);
});

test('the same game finished again after a reload does not make a return player', () => {
  const first = START + DAY - 7 * DAY;
  const again = [finish(first, 'a', 't1'), finish(first + 7 * DAY, 'a', 't1')];
  assert.equal(week(again).returning, 0);
  assert.equal(week(again).completed, 0);
  // A different game after that still counts.
  assert.equal(week([...again, finish(first + 8 * DAY, 'a', 't2')]).returning, 1);
});

test('other sites in the shared project are left out', () => {
  const s = week([finish(START, 'a', 't1', { $host: undefined }), finish(START, 'a', 't2', { $host: 'localhost:5173' })]);
  assert.equal(s.completed, 0);
  assert.equal(s.visits, 0);
});

test('visits with no utm_source stay on their own lines, split by where they came from', () => {
  const s = week([
    raw('$pageview', START, 'a', { $session_entry_utm_source: 'newsletter' }),
    raw('$pageview', START, 'b'),
    raw('$pageview', START, 'c', { $session_entry_referring_domain: 'itch.io' }),
    raw('$pageview', START, 'd', { $session_entry_referring_domain: undefined }),
  ]);
  assert.deepEqual(new Map(s.visitsBySource), new Map([
    ['newsletter', 1], ['unattributed, direct', 1], ['unattributed, from itch.io', 1], ['unattributed, origin not recorded', 1],
  ]));
});

test('a long list of sources is folded, and still adds up', () => {
  const s = week(Array.from({ length: 25 }, (_, i) => raw('$pageview', START, `p${i}`, { $session_entry_utm_source: `s${i}` })));
  assert.equal(s.visitsBySource.length, 11);
  assert.equal(s.visitsBySource.reduce((n, [, c]) => n + c, 0), 25);
});

test('a finish with no table id is reported, not counted', () => {
  const s = week([finish(START, 'a', undefined)]);
  assert.equal(s.completed, 0);
  assert.equal(s.finishedWithoutTable, 1);
});

test('our tagged test visits go, with their whole visit and table', () => {
  const kept = withoutAudit(siteEvents([
    raw('$pageview', START, 'us', { utm_source: 't55-audit' }),
    raw('guest_started', START + 1, 'us'),
    finish(START + 2, 'us2', 't1', { $session_entry_utm_source: 't55-audit' }),
    finish(START + 3, 'other', 't1'),
    finish(START + 4, 'real', 't2'),
  ]));
  assert.deepEqual(kept.map((e) => e.who), ['real']);
});

test('a table is ours when only another event of the visit has the tag', () => {
  const tagged = raw('$pageview', START + 5, 'us', { utm_source: 't55-audit' });
  const others = [finish(START + 8, 'other', 't1'), finish(START + 9, 'other', 't2'), finish(START + 10, 'real', 't3')];
  const kept = withoutAudit(siteEvents([
    // One untagged event before the tagged one, one after it.
    raw('game_started', START + 1, 'us', { table_id: 't1' }),
    tagged,
    finish(START + 7, 'us', 't2'),
    ...others,
  ]));
  assert.deepEqual(kept.map((e) => e.table), ['t3']);
});

test('tagged events with no visit or table id do not take others with them', () => {
  const kept = withoutAudit(siteEvents([
    raw('$pageview', START, 'us', { utm_source: 't55-audit', $session_id: undefined }),
    raw('$pageview', START + 1, 'real', { $session_id: undefined }),
    finish(START + 2, 'real', 't1', { $session_id: undefined }),
  ]));
  assert.deepEqual(kept.map((e) => e.who), ['real', 'real']);
});

test('text from events cannot carry markup, links or control characters', () => {
  assert.equal(clean('a\n# b [x](y) `z` \u001b[31m|<b>'), 'a?? b ?x??y? ?z? ??31m??b?');
  assert.equal(clean('x'.repeat(500)).length, 40);
  assert.equal(clean({}), null);
});

test('reads every page, keeps events that share a time, and never follows the next link', async () => {
  const list = Array.from({ length: 250 }, (_, i) => raw('$pageview', START + Math.floor(i / 7), 'a'));
  const calls = [];
  const got = await fetchEvents({ host: 'https://ph.example', projectId: '1', key: KEY, start: START, end: END, fetchFn: fakePosthog(list, calls) });
  assert.equal(got.length, 250);
  assert.ok(calls.length >= 3);
  for (const { url, init } of calls) {
    assert.equal(url.origin, 'https://ph.example');
    assert.ok(url.searchParams.get('after'));
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, undefined);
    assert.ok(!url.href.includes(KEY));
  }
});

test('stops with an error instead of reporting part of the data', async () => {
  const base = { host: 'https://ph.example', projectId: '1', key: KEY, start: START, end: END };
  await assert.rejects(fetchEvents({ ...base, fetchFn: async () => new Response('no', { status: 401 }) }), /401/);
  await assert.rejects(fetchEvents({ ...base, fetchFn: async () => Response.json({}) }), /no list/);
  const same = { results: [raw('$pageview', START, 'a')], next: 'more' };
  await assert.rejects(fetchEvents({ ...base, fetchFn: async () => Response.json(same) }), /same page/);
});

test('waits and tries again when PostHog says to slow down, but not for ever', async () => {
  const waits = [];
  let n = 0;
  const base = { host: 'https://ph.example', projectId: '1', key: KEY, start: START, end: END, wait: async (ms) => { waits.push(ms); } };
  await fetchEvents({ ...base, fetchFn: async () => ((n += 1) === 1 ? new Response('', { status: 429 }) : Response.json({ results: [], next: null })) });
  assert.equal(waits.length, 1);
  await assert.rejects(fetchEvents({ ...base, fetchFn: async () => new Response('', { status: 429 }) }), /429/);
});

test('settings: refuses the sending key, plain http and a missing project, without repeating the key', () => {
  assert.throws(() => settings({}, { ...ENV, POSTHOG_READ_KEY: 'phc_sendingkey' }), (e) => /phx_/.test(e.message) && !e.message.includes('sendingkey'));
  assert.throws(() => settings({}, { ...ENV, POSTHOG_HOST: 'http://ph.example' }), /https/);
  assert.throws(() => settings({}, { POSTHOG_READ_KEY: KEY }), /POSTHOG_PROJECT_ID/);
  assert.equal(settings({}, ENV).host, 'https://us.i.posthog.com');
});

test('--end takes a real day that is over', () => {
  assert.equal(endOfDay('2026-12-13', END), END);
  assert.equal(endOfDay(undefined, END + 5), END);
  assert.throws(() => endOfDay('2026-02-30', END), /date/);
  assert.throws(() => endOfDay('2026-12-14', END + 5), /over/);
});

test('the whole report, from replies to text', async () => {
  const list = [
    raw('$pageview', START + 1, 'a'),
    raw('game_started', START + 2, 'a', { table_id: 't1' }),
    finish(START + 3, 'a', 't1'),
    finish(START - 30 * DAY, 'a', 't0'),
    finish(START + 4, 'us', 't9', { utm_source: 't55-audit', $session_entry_utm_source: 't55-audit' }),
  ];
  const run = (...argv) => digest({ argv, env: ENV, now: END + 5, fetchFn: fakePosthog(list) });
  const text = await run();
  assert.match(text, /^# zekel\.games, 2026-12-07 to 2026-12-13\n/);
  assert.match(text, /\*\*Completed games: 1\*\* \(week before: 0\)/);
  assert.match(text, /\| Return players \| 1 \| 0 \|/);
  assert.match(text, /- warble-way-galaxy: 1/);
  assert.match(text, /are left out/);
  const withAudit = await run('--include-audit');
  assert.match(withAudit, /\*\*Completed games: 2\*\*/);
  assert.match(withAudit, /- t55-audit: 1/);
});

test('an old test visit, tagged only on its pageview, cannot make a return player', async () => {
  const old = START - 30 * DAY;
  const list = [
    raw('$pageview', old, 'us', { utm_source: 't55-audit' }),
    // Same visit, no tag; and someone else at the same table.
    finish(old + 1, 'us', 't0'),
    finish(old + 2, 'other', 't0'),
    finish(old + 3, 'real', 't1'),
    // All three complete another game this week, in new visits.
    finish(START + 1, 'us', 't2', { $session_id: 'later-us' }),
    finish(START + 2, 'other', 't3', { $session_id: 'later-other' }),
    finish(START + 3, 'real', 't4', { $session_id: 'later-real' }),
  ];
  const run = (...argv) => digest({ argv, env: ENV, now: END + 5, fetchFn: fakePosthog(list) });
  const text = await run();
  assert.match(text, /\| Return players \| 1 \| 0 \|/);
  assert.match(text, /\*\*Completed games: 3\*\*/);
  assert.match(await run('--include-audit'), /\| Return players \| 3 \| 0 \|/);
});
