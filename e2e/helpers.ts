// Shared helpers for the browser specs. Not a spec file: Playwright refuses
// imports between spec files.

import { expect, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';

export interface Mail { to: string; subject: string; text: string }

/** Every mail the test outbox holds for an address, oldest first. */
export async function readMails(request: APIRequestContext, email: string): Promise<Mail[]> {
  const res = await request.get('/api/test/outbox');
  expect(res.ok()).toBeTruthy();
  const { mails } = (await res.json()) as { mails: Mail[] };
  return mails.filter((m) => m.to === email);
}

/** The most recent sign-in link mailed to an address, from the test outbox. */
export async function readSignInLink(request: APIRequestContext, email: string): Promise<string> {
  let link = '';
  await expect(async () => {
    // Only sign-in mails: a by-turns nudge to the same address carries a link too.
    const mail = (await readMails(request, email)).filter((m) => /sign-in/i.test(m.subject)).pop();
    expect(mail, `a sign-in mail for ${email}`).toBeTruthy();
    const match = /https?:\/\/\S+/.exec(mail!.text);
    expect(match).toBeTruthy();
    link = match![0];
  }).toPass({ timeout: 10_000 });
  return link;
}

/** A fresh browser context signed in by email link, landed on the home page. */
export async function signIn(browser: Browser, email: string, baseURL: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/Link sent to/)).toBeVisible();
  const link = toBase(await readSignInLink(page.request, email), baseURL);
  await page.goto(link);
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  await expect(page.locator('.topnav a[href="/profile"]')).toBeVisible();
  return page;
}

/** The emailed URL points at APP_ORIGIN, which may differ from BASE_URL in
 *  a test rig; keep the path and the fragment, rewrite the origin. */
export function toBase(link: string, base: string): string {
  const url = new URL(link);
  const b = new URL(base);
  return `${b.origin}${url.pathname}${url.search}${url.hash}`;
}

/**
 * The Fractured Fist loadout on the setup screen: thirty technique cards
 * grouped by school, nothing preselected, seven to add. Picks the first
 * seven cards, one press each, and checks the slots fill up.
 */
export async function pickSeven(page: Page): Promise<void> {
  await expect(page.getByText(/Choose the 7 techniques in play/)).toBeVisible();
  const cards = page.getByRole('button', { name: /^Add / });
  await expect(cards.first()).toBeVisible();
  expect(await page.getByRole('button', { name: /^Remove / }).count()).toBe(0);
  for (let i = 0; i < 7; i++) await page.getByRole('button', { name: /^Add / }).first().click();
  await expect(page.getByText('7/7')).toBeVisible();
}

/** Tap a lit card in the bench when there is one; else pick from the menu. */
export async function makeMove(page: Page): Promise<'tap' | 'menu' | null> {
  // The bench, or a game-drawn screen's own bench (Fractured Fist's hand).
  const lit = page.locator('.table-bench .zk-card.zk-lit, .ff-bench .zk-card.zk-lit');
  if (await lit.count()) {
    await lit.first().click();
    return 'tap';
  }
  const menu = page.locator('.move-menu');
  if (!(await menu.isVisible())) return null;
  if (!(await menu.evaluate((el) => (el as HTMLDetailsElement).open))) await menu.locator('summary').click();
  const buttons = menu.locator('ol button');
  const labels = await buttons.allTextContents();
  // Prefer buying, then moving the turn along, so the game advances and the
  // deck grows; card plays are taken by tap above.
  const order = [/^Buy /i, /^Refine/i, /^Skip/i, /^Advance/i, /^End turn/i];
  for (const re of order) {
    const i = labels.findIndex((l) => re.test(l));
    if (i >= 0) {
      await buttons.nth(i).click();
      return 'menu';
    }
  }
  if (labels.length > 0) {
    await buttons.first().click();
    return 'menu';
  }
  return null;
}

/** What a person reads to choose or press must be reachable with a thumb:
 *  every one of these that is on screen is at least 44 px tall and inside a
 *  390 px phone. To a hundredth of a pixel: 44 can come back as 43.99994. */
export async function expectThumbSized(buttons: Locator, where: string): Promise<void> {
  const small = await buttons.evaluateAll((els) => els.flatMap((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || !el.checkVisibility({ visibilityProperty: true })) return [];
    const ok = Math.round(r.height * 100) >= 4400 && r.left >= -1 && r.right <= 391;
    return ok ? [] : [`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50)}: ${r.height.toFixed(2)} px tall, ${r.left.toFixed(0)} to ${r.right.toFixed(0)}`];
  }));
  expect(small, `${where}: buttons too small for a thumb, or off the phone`).toEqual([]);
}

/** The page itself does not slide sideways on a phone. */
export async function expectNoSideways(page: Page, where: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${where}: page width`).toBeLessThanOrEqual(390);
}

/** Open the engine's numbered move list and return its rows. */
export async function openMoveList(page: Page): Promise<Locator> {
  const list = page.locator('.move-menu');
  if (await list.isVisible() && !(await list.evaluate((d) => (d as HTMLDetailsElement).open))) await list.locator('summary').tap();
  return list.locator('ol button');
}

/**
 * Play until the end screen: `step` makes one press and names the kind of
 * screen it was made on, or returns null when there is nothing to press.
 * Returns how many presses each kind got. Gives up after two minutes in
 * which the table took no move, whether or not something was pressed.
 */
export async function playToTheEnd(page: Page, step: (presses: number) => Promise<string | null>): Promise<Record<string, number>> {
  const did: Record<string, number> = {};
  const over = page.getByRole('dialog', { name: 'Game over' });
  let presses = 0;
  // The table's newest event: what the server took, not what was pressed.
  const id = new URL(page.url()).pathname.split('/').filter(Boolean).pop();
  let seq = 0;
  let last = Date.now();
  let checked = 0;
  while (!(await over.isVisible())) {
    if (Date.now() - checked > 10_000) {
      checked = Date.now();
      const res = await page.request.get(`/api/tables/${id}/events?after=${seq}`);
      const { events } = (await res.json()) as { events: Array<{ seq: number }> };
      if (events.length) { seq = events[events.length - 1]!.seq; last = Date.now(); }
      expect(Date.now() - last, `the table took a move in the last two minutes (event ${seq}, presses ${JSON.stringify(did)})`).toBeLessThan(120_000);
    }
    // A refused move shows a notice: read it and go on.
    const ok = page.locator('.toast').getByRole('button', { name: 'OK' });
    if (await ok.isVisible()) await ok.tap({ timeout: 2_000 }).catch(() => undefined);
    const kind = await page.locator('.turn-pill.mine').isVisible() ? await step(presses) : null;
    if (kind) { did[kind] = (did[kind] ?? 0) + 1; presses += 1; }
    await page.waitForTimeout(kind ? 150 : 250);
  }
  return did;
}

/** Tap it if it is there and can be pressed. False when it went away first. */
export async function tapIf(target: Locator): Promise<boolean> {
  const b = target.first();
  if (!(await b.isVisible()) || !(await b.isEnabled())) return false;
  return b.tap({ timeout: 5_000 }).then(() => true, () => false);
}
