// Prints a weekly report of how many people visited and played, read from
// PostHog. It only reads, and only prints: nothing is saved or sent.
//
//   node scripts/analytics-digest.mjs [--end YYYY-MM-DD] [--key-file <path>]
//                                     [--include-audit]
//
//   --end            the last day to count (default: yesterday). Days are UTC.
//   --key-file       a file holding the read key, instead of POSTHOG_READ_KEY
//   --include-audit  also count our own tagged test visits
//
// Environment: POSTHOG_PROJECT_ID, POSTHOG_READ_KEY (a personal key, phx_...;
// the site's own phc_... key cannot read) and, optionally, POSTHOG_HOST.
//
// What the words in the report mean (launch task T55):
//   completed game   one table id with at least one game_finished. Each open
//                    browser sends its own, so events are never counted.
//   multiplayer      a completed game with game_finished from two or more
//                    different visitor ids
//   return player    a visitor id that completes another game (a different
//                    table id) seven or more days after its first one
//   unattributed     a visit with no utm_source, always on its own lines

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** The PostHog project is shared, so every other host is left out. */
export const SITE_HOST = 'zekel.games';
/** The utm_source on our own test visits. */
export const AUDIT_SOURCE = 't55-audit';
/** Before the site sent its first event; where the game history starts. */
export const HISTORY_START = Date.parse('2026-11-01T00:00:00Z');

const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 100;
const MAX_PAGES = 1000;
const MAX_ROWS = 10;

/**
 * Text from an event, made safe to print. The site's sending key is public,
 * so anyone can put anything in an event; keep only plain name characters.
 */
export function clean(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/[^\p{L}\p{N} ._:/-]/gu, '?').trim();
  if (!text) return null;
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

const isAudit = (e) => [e.props.utm_source, e.props.$session_entry_utm_source].includes(AUDIT_SOURCE);
const idOf = (value) => (typeof value === 'string' && value ? value : null);

/** Raw PostHog events to the few fields used here, this site only, oldest first. */
export function siteEvents(raw) {
  const byId = new Map();
  for (const r of raw) {
    const props = r?.properties ?? {};
    const at = Date.parse(r?.timestamp);
    if (props.$host !== SITE_HOST || !Number.isFinite(at)) continue;
    byId.set(r.id, {
      name: r.event,
      at,
      who: idOf(r.distinct_id),
      session: idOf(props.$session_id),
      table: idOf(props.table_id),
      props,
    });
  }
  return [...byId.values()].sort((a, b) => a.at - b.at);
}

/**
 * Leaves out our own test visits: every tagged event, the rest of those
 * visits, and the tables they played at (whoever else sat there).
 */
export function withoutAudit(events) {
  // Every tagged visit first, then every table those visits touched: a game
  // event can lack the tag that an earlier or later event of its visit has.
  const sessions = new Set(events.filter((e) => e.session && isAudit(e)).map((e) => e.session));
  const ours = (e) => isAudit(e) || sessions.has(e.session);
  const tables = new Set(events.filter((e) => e.table && ours(e)).map((e) => e.table));
  return events.filter((e) => !ours(e) && !tables.has(e.table));
}

function sourceOf(props) {
  const source = clean(props.$session_entry_utm_source);
  if (source) return source;
  const from = props.$session_entry_referring_domain;
  if (from === '$direct') return 'unattributed, direct';
  const domain = clean(from);
  return domain ? `unattributed, from ${domain}` : 'unattributed, origin not recorded';
}

/** Counts by label, biggest first, with the long tail folded into one row. */
function tally(labels) {
  const counts = new Map();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  const rows = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (rows.length <= MAX_ROWS) return rows;
  const rest = rows.slice(MAX_ROWS).reduce((n, [, c]) => n + c, 0);
  return [...rows.slice(0, MAX_ROWS), [`${rows.length - MAX_ROWS} others`, rest]];
}

const distinct = (values) => new Set(values.filter(Boolean)).size;

/**
 * The numbers for start <= time < end. `events` must hold every game_finished
 * since the site began, so a table counts once, in the week it first ended,
 * and return players can be told from new ones. Later events are ignored, so
 * a week's numbers do not change when it becomes the week before.
 */
export function summarize(events, start, end) {
  const week = events.filter((e) => e.at >= start && e.at < end);
  const named = (name) => week.filter((e) => e.name === name);

  const finished = events.filter((e) => e.name === 'game_finished' && e.table && e.at < end);
  const tables = new Map();
  const firstByPerson = new Map();
  const returning = new Set();
  for (const e of finished) {
    if (!tables.has(e.table)) tables.set(e.table, { first: e, people: new Set() });
    const { people } = tables.get(e.table);
    // One visitor can send the same table's finish again after a reload; only
    // the first is a game they completed.
    if (!e.who || people.has(e.who)) continue;
    people.add(e.who);
    if (!firstByPerson.has(e.who)) firstByPerson.set(e.who, e.at);
    else if (e.at >= start && e.at - firstByPerson.get(e.who) >= 7 * DAY) returning.add(e.who);
  }
  const completed = [...tables.values()].filter((t) => t.first.at >= start);

  // A visit's source is the one on its first event of the week.
  const visits = new Map();
  for (const e of week) if (e.session && !visits.has(e.session)) visits.set(e.session, sourceOf(e.props));

  return {
    visits: visits.size,
    visitors: distinct(week.map((e) => e.who)),
    pageviews: named('$pageview').length,
    visitsThatStarted: distinct(named('game_started').map((e) => e.session)),
    visitsThatFinished: distinct(named('game_finished').map((e) => e.session)),
    started: distinct(named('game_started').map((e) => e.table)),
    completed: completed.length,
    multiplayer: completed.filter((t) => t.people.size >= 2).length,
    returning: returning.size,
    finishedWithoutTable: named('game_finished').filter((e) => !e.table).length,
    completedByGame: tally(completed.map((t) => clean(t.first.props.game) ?? 'not recorded')),
    completedBySource: tally(completed.map((t) => sourceOf(t.first.props))),
    visitsBySource: tally(visits.values()),
  };
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

export function report(now, before, { start, end, includeAudit }) {
  const row = (label, key) => `| ${label} | ${now[key]} | ${before[key]} |`;
  const list = (rows) => (rows.length ? rows.map(([label, n]) => `- ${label}: ${n}`) : ['- none']);
  const lines = [
    `# ${SITE_HOST}, ${day(start)} to ${day(end - DAY)}`,
    '',
    `**Completed games: ${now.completed}** (week before: ${before.completed})`,
    '',
    '| | This week | Week before |',
    '| --- | ---: | ---: |',
    row('Visits', 'visits'),
    row('Visits that started a game', 'visitsThatStarted'),
    row('Visits that finished a game', 'visitsThatFinished'),
    row('Visitors', 'visitors'),
    row('Pageviews', 'pageviews'),
    row('Games started', 'started'),
    row('Games completed', 'completed'),
    row('Completed with two or more people', 'multiplayer'),
    row('Return players', 'returning'),
    '',
    '## Completed games by game',
    '',
    ...list(now.completedByGame),
    '',
    '## Completed games by source',
    '',
    ...list(now.completedBySource),
    '',
    '## Visits by source',
    '',
    ...list(now.visitsBySource),
    '',
    '## Reading these numbers',
    '',
    '- Days are UTC.',
    '- A game that ends while nobody has its page open is not counted.',
    '- Visitors who block analytics or ask not to be tracked are not counted.',
    '- A completed game belongs to the source of the first player whose page saw it end.',
    '- A guest who signs in can count as two visitors.',
    `- Our own test visits (utm_source ${AUDIT_SOURCE}) are ${includeAudit ? 'INCLUDED' : 'left out'}.`,
  ];
  if (now.finishedWithoutTable) {
    lines.push(`- ${now.finishedWithoutTable} game_finished events had no table id and are not counted as completed games.`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Every event in start <= time < end, or only those named `event`. Fails
 * rather than return part of the answer.
 */
export async function fetchEvents({ host, projectId, key, event, start, end, fetchFn = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const found = new Map();
  let before = end;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Always our own address: the reply's `next` link is never followed, so
    // the key cannot be sent anywhere else. `after` is required in practice:
    // without it PostHog has returned only the newest few events.
    const url = new URL(`/api/projects/${projectId}/events/`, host);
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('after', new Date(start - 1).toISOString());
    url.searchParams.set('before', new Date(before).toISOString());
    if (event) url.searchParams.set('event', event);

    let res;
    for (let attempt = 0; ; attempt += 1) {
      res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${key}` },
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status !== 429 || attempt === 3) break;
      await wait(30_000);
    }
    if (!res.ok) throw new Error(`PostHog answered ${res.status} to a read of events`);
    const body = await res.json();
    if (!Array.isArray(body?.results)) throw new Error('PostHog sent a reply with no list of events');

    const had = found.size;
    let oldest = Infinity;
    for (const r of body.results) {
      const at = Date.parse(r.timestamp);
      if (!r.id || !Number.isFinite(at)) throw new Error('PostHog sent an event with no id or time');
      oldest = Math.min(oldest, at);
      if (at >= start && at < end) found.set(r.id, r);
    }
    if (!body.next) return [...found.values()];
    // Newest first. Ask again from just after the oldest one seen, so events
    // that share its time are not skipped; repeats drop out by id.
    if (found.size === had) throw new Error('PostHog kept sending the same page; stopping');
    before = oldest + 1;
  }
  throw new Error(`More than ${MAX_PAGES * PAGE_SIZE} events; stopping`);
}

/** The day after `--end`, at midnight UTC; with no date, today's midnight. */
export function endOfDay(date, now = Date.now()) {
  if (date === undefined) return Math.floor(now / DAY) * DAY;
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if (!Number.isFinite(at) || day(at) !== date) throw new Error('--end must be a date like 2026-12-31');
  if (at + DAY > now) throw new Error('--end must be a day that is over (UTC)');
  return at + DAY;
}

export function settings(values, env) {
  const projectId = env.POSTHOG_PROJECT_ID ?? '';
  if (!/^\d+$/.test(projectId)) throw new Error('Set POSTHOG_PROJECT_ID to the project number');
  const key = (values['key-file'] ? readFileSync(values['key-file'], 'utf8') : env.POSTHOG_READ_KEY ?? '').trim();
  // The message never repeats the value: it may be a real key.
  if (!/^phx_\w+$/.test(key)) throw new Error('Give a personal read key (phx_...) in POSTHOG_READ_KEY or --key-file');
  const host = new URL(env.POSTHOG_HOST || 'https://us.i.posthog.com');
  if (host.protocol !== 'https:') throw new Error('POSTHOG_HOST must start with https://');
  return { projectId, key, host: host.origin };
}

export async function digest({ argv, env, now = Date.now(), fetchFn, wait }) {
  const { values } = parseArgs({
    args: argv,
    options: {
      end: { type: 'string' },
      'key-file': { type: 'string' },
      'include-audit': { type: 'boolean', default: false },
    },
  });
  const end = endOfDay(values.end, now);
  const start = end - 7 * DAY;
  const includeAudit = values['include-audit'];
  const from = { ...settings(values, env), fetchFn, wait, end };

  const recent = await fetchEvents({ ...from, start: start - 7 * DAY });
  const finishes = await fetchEvents({ ...from, start: HISTORY_START, event: 'game_finished' });
  const all = siteEvents([...recent, ...finishes]);
  const events = includeAudit ? all : withoutAudit(all);
  return report(summarize(events, start, end), summarize(events, start - 7 * DAY, start), { start, end, includeAudit });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(await digest({ argv: process.argv.slice(2), env: process.env }));
  } catch (e) {
    process.stderr.write(`No report: ${e.message}\n`);
    process.exitCode = 1;
  }
}
