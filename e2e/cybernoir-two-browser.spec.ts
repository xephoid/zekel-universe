// M2 acceptance: two browsers, two signed-in humans, one Cybernoir 2127
// table, live. The seat that is not to move never receives the other seat's
// private view, asserted against each browser's events feed (which carries
// exactly what the socket sends) and against the rendered table.
// Needs the full stack: engine + server on BASE_URL with E2E_TEST_OUTBOX=1.

import { test, expect, type Page } from '@playwright/test';
import { signIn } from './helpers';

/** The event feed as this browser sees it: the same per-seat filtering the
 *  socket applies, so a leak here or on the socket is one bug. */
async function visibleEvents(page: Page): Promise<{ text: string; events: Array<Record<string, unknown>> }> {
  const id = new URL(page.url()).pathname.split('/').filter(Boolean).pop();
  const res = await page.request.get(`/api/tables/${id}/events?after=0`);
  expect(res.ok()).toBeTruthy();
  const text = await res.text();
  return { text, events: (JSON.parse(text) as { events: Array<Record<string, unknown>> }).events };
}

test('two signed-in humans at one Cybernoir table, each seeing only their own private state', async ({ browser, baseURL }) => {
  const a = await signIn(browser, 'm2-host@example.com', baseURL!);
  const b = await signIn(browser, 'm2-guest@example.com', baseURL!);

  // Host sets up a two-human live table (Cybernoir has exactly two seats).
  await a.goto('/games/cybernoir-2127/setup');
  await expect(a.getByRole('heading', { name: 'Set up the table' })).toBeVisible();
  // Seat 2 defaults to an AI; make it an open seat for a friend.
  await a.getByRole('group', { name: 'Seat 2' }).getByRole('button', { name: 'Friend' }).click();
  await a.getByRole('radio', { name: /^Live/ }).click();
  await a.getByRole('group', { name: 'Your role' }).getByRole('radio', { name: 'Hacker' }).check();
  await a.getByRole('group', { name: /Overclock/ }).getByRole('radio', { name: 'Immediate' }).check();
  await a.getByRole('button', { name: 'Open the lobby' }).click();
  await expect(a).toHaveURL(/\/table\/[^/]+\/lobby/, { timeout: 20_000 });
  const lobbyPath = new URL(a.url()).pathname;
  const tableId = lobbyPath.split('/')[2]!;

  // The friend arrives by the link; the lobby seats them automatically.
  await b.goto(lobbyPath);
  await expect(b.getByRole('heading', { name: 'Seats' })).toBeVisible();
  await expect(b.getByText('m2-host')).toBeVisible();

  // The host's seat is ready from the start; the friend readies up and the
  // host starts once everyone is.
  await b.getByRole('button', { name: "I'm ready" }).click();
  const start = a.getByRole('button', { name: /Everyone is ready: start/ });
  await expect(start).toBeVisible({ timeout: 15_000 });
  await start.click();
  await expect(a).toHaveURL(/\/table\/[^/]+$/, { timeout: 20_000 });
  await expect(b).toHaveURL(/\/table\/[^/]+$/, { timeout: 20_000 });

  // Setup: the Hacker names the hideout before the Detective's first turn.
  // The host took the Hacker seat above, so the prompt is theirs. It must be
  // asked: a hideout picked for the player breaks player agency.
  await expect(a.locator('.action-bar .title', { hasText: 'Choose your hideout' })).toBeVisible({ timeout: 30_000 });
  // While the Hacker chooses, the friend is offered nothing.
  await expect(b.locator('.action-bar .title', { hasText: 'Choose your hideout' })).toHaveCount(0);
  await expect(b.locator('.zk-map .zk-lit[role="button"]')).toHaveCount(0);
  // A lit place on the city map: a station on the subway map, a pill on the plain one.
  await a.locator('.zk-map .zk-lit[role="button"]').first().click();
  const sheet = a.getByRole('dialog', { name: /^Hide in .+\?$/ });
  const title = (await sheet.getByRole('heading').first().textContent()) ?? '';
  const chosen = /^Hide in (.+)\?$/.exec(title.trim())?.[1];
  expect(chosen, `a place named in "${title}"`).toBeTruthy();
  await sheet.getByRole('button', { name: 'Hide here' }).click();

  await expect(b.locator('.turn-pill')).toHaveText(/^Your move/, { timeout: 30_000 });
  await expect(a.locator('.turn-pill')).toHaveText(/^Waiting on/, { timeout: 30_000 });

  // The M2 check: neither browser's feed carries the other's private view.
  // The detective holds location_hand; the hacker holds hand and hideout.
  // Match JSON keys, not substrings: the public block has location_hand_size.
  const aFeed = await visibleEvents(a);
  const bFeed = await visibleEvents(b);
  const aView = aFeed.events[aFeed.events.length - 1]!['view'] as Record<string, unknown>;
  const bView = bFeed.events[bFeed.events.length - 1]!['view'] as Record<string, unknown>;
  // The host chose the Hacker at setup, so the friend is the Detective and
  // goes first.
  expect(aView['role']).toBe('hacker');
  expect(bView['role']).toBe('detective');
  expect(Array.isArray(aView['hand'])).toBe(true);
  expect(Array.isArray(bView['location_hand'])).toBe(true);
  expect(bFeed.text).not.toContain('"hand":');
  expect(bFeed.text).not.toContain('"hideout":');
  expect(aFeed.text).not.toContain('"location_hand":');
  // Card names are looked for outside the rules briefing: its worked examples
  // name real places and people whether or not anyone holds them.
  const dealt = (feed: typeof aFeed) => JSON.stringify(feed.events.map((e) => ({ ...e, briefing: undefined })));
  for (const card of bView['location_hand'] as string[]) expect(dealt(aFeed)).not.toContain(card);
  for (const card of aView['hand'] as string[]) expect(dealt(bFeed)).not.toContain(card);
  // The hideout the Hacker picked is in none of the words the friend is sent
  // about it. (The place names themselves are public: they are on the map.)
  const hideout = (aView['hideout'] as { location_name: string }).location_name;
  expect(hideout).toBeTruthy();
  // It is the place the Hacker chose, not one chosen for them.
  expect(hideout).toBe(chosen);
  for (const e of bFeed.events) {
    expect(JSON.stringify([e['summary'], e['log'], e['engineMove']])).not.toContain(hideout);
  }
  // Only the seat to move holds legal moves: the Detective's.
  expect((bFeed.events[bFeed.events.length - 1]!['legalMoves'] as unknown[]).length).toBeGreaterThan(0);
  expect(aFeed.events[aFeed.events.length - 1]!['legalMoves']).toEqual([]);

  // And on screen: each table shows its owner's role.
  await expect(a.getByText(/Hacker \(you\)/)).toBeVisible();
  await expect(b.getByText(/Detective \(you\)/)).toBeVisible();

  // A stranger's browser gets nothing from the feed at all.
  const stranger = await signIn(browser, 'm2-outside@example.com', baseURL!);
  const res = await stranger.request.get(`/api/tables/${tableId}/events?after=0`);
  expect(res.status()).toBe(403);
});
