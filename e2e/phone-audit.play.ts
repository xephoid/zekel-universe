// The phone audit: every game's table at 390 x 844 with touch, measured the
// same way, so two audits can be compared. Each test starts a guest table
// against the AI, plays some of it by pressing what the phone shows, and at
// each new kind of screen records (never hides) what a thumb or an eye would
// trip on. What must hold for a game to be playable at all is asserted; the
// rest is written to <AUDIT_DIR>/<game>.json beside a screenshot of each
// screen, for a person to judge.
//
// Run it with e2e/phone-audit.config.ts, against any server:
//   BASE_URL=https://zekel.games AUDIT_DIR=<folder> \
//     pnpm exec playwright test -c e2e/phone-audit.config.ts phone-audit.play
// AUDIT_PRESSES sets how many presses each game gets (default 60).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { pickSeven } from './helpers';

const WIDTH = 390;
const THUMB = 44;
const OUT = process.env.AUDIT_DIR ?? 'e2e/results-phone-audit-screens';
const PRESSES = Number(process.env.AUDIT_PRESSES ?? 60);

test.use({ viewport: { width: WIDTH, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

interface Screen {
  name: string;
  /** how much wider than the phone the page is, px */
  across: number;
  /** things drawn past the right edge that no scroller or clip holds */
  pastEdge: string[];
  /** controls less than 44 px tall (map and board spaces are not counted) */
  small: string[];
  /** controls on screen whose middle is under something else */
  covered: string[];
  /** parts of the table's frame that hold nothing yet keep their room */
  blank: string[];
  /** words cut short: an ellipsis or a line clamp */
  cut: string[];
  /** the smallest text on screen, px */
  smallestText: number;
}

/** Runs in the page: one set of measurements for whatever is on screen. */
function measure({ width, thumb }: { width: number; thumb: number }): Omit<Screen, 'name'> {
  const shell = document.querySelector('.table-shell') ?? document.body;
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const name = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? el.className.toString()).trim().replace(/\s+/g, ' ').slice(0, 60);
  /** Inside something that clips or scrolls sideways, and that itself fits. */
  const held = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== 'visible' && p.getBoundingClientRect().right <= width + 1) return true;
    }
    return false;
  };
  /** Scrolled out of its own scroller: not on screen, so not judged as covered. */
  const inView = (el: Element, x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= innerHeight) return false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflow === 'visible') continue;
      const r = p.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    }
    return true;
  };
  const all = [...shell.querySelectorAll('*')].filter(seen);
  const controls = all.filter((el) => el.matches('button, a[href], summary, select, input, [role="tab"], [role="button"]'));
  const onBoard = (el: Element) => !!el.closest('.zk-hexmap, .ngg-map, .sl-board-fit, .cn-metro, svg');
  const small: string[] = [];
  const covered: string[] = [];
  // An open dialog covers the table on purpose: judge only what is in it.
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(seen);
  const top = dialogs[dialogs.length - 1];
  const scrollers = all.filter((el) => el.scrollTop > 0 || el.scrollHeight > el.clientHeight).map((el) => [el, el.scrollTop, el.scrollLeft] as const);
  for (const control of controls) {
    if (top && !top.contains(control)) continue;
    // A radio or a tick box is pressed through its label.
    const el = control.matches('input') ? control.closest('label') ?? control : control;
    // What sits under a fixed bar only until it is scrolled clear is not covered.
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (!onBoard(el) && r.height < thumb - 0.5) small.push(`${name(el)} (${Math.round(r.width)} x ${Math.round(r.height)})`);
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if ((control as HTMLButtonElement).disabled || !inView(el, x, y)) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit && !el.contains(hit) && !hit.contains(el)) covered.push(`${name(el)} under ${name(hit)}`);
  }
  for (const [el, y, x] of scrollers) el.scrollTo({ top: y, left: x, behavior: 'instant' });
  const leaves = all.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !el.closest('svg'));
  /** Words for a screen reader only: in a box a pixel or so wide. */
  const spoken = (el: Element) => {
    for (let p: Element | null = el; p && p !== shell; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if ((r.width <= 2 || r.height <= 2) && getComputedStyle(p).overflow !== 'visible') return true;
    }
    return false;
  };
  const cut = leaves.filter((el) => {
    if (spoken(el)) return false;
    const s = getComputedStyle(el);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') return false;
    if (/auto|scroll/.test(s.overflowX + s.overflowY)) return false;
    return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2;
  }).map(name);
  return {
    across: Math.max(0, document.documentElement.scrollWidth - width),
    pastEdge: [...new Set(all.filter((el) => el.getBoundingClientRect().right > width + 1 && !held(el)).map(name))].slice(0, 20),
    small: [...new Set(small)],
    covered: [...new Set(covered)],
    blank: all.filter((el) => el.matches('.table-bench, .table-side, .table-board') && !el.textContent!.trim() && !el.querySelector('*') && el.getBoundingClientRect().height > 8)
      .map((el) => `${el.className} (${Math.round(el.getBoundingClientRect().height)} px)`),
    cut: [...new Set(cut)],
    smallestText: Math.min(...leaves.map((el) => parseFloat(getComputedStyle(el).fontSize)).filter((px) => px > 0)),
  };
}

class Audit {
  readonly screens: Screen[] = [];
  readonly errors: string[] = [];
  presses = 0;
  /** lines in the table's log at the end: what the server took, not what was pressed */
  logLines: number | null = null;
  ended = false;

  constructor(readonly page: Page, readonly game: string) {
    mkdirSync(OUT, { recursive: true });
    page.on('pageerror', (e) => this.errors.push(e.message));
  }

  /** Measure and photograph a kind of screen the first time it comes up. */
  async look(name: string): Promise<void> {
    if (this.screens.some((s) => s.name === name)) return;
    await this.page.waitForTimeout(600); // a sheet rising, a card landing
    this.screens.push({ name, ...(await this.page.evaluate(measure, { width: WIDTH, thumb: THUMB })) });
    const n = String(this.screens.length).padStart(2, '0');
    await this.page.screenshot({ path: join(OUT, `${this.game}-${n}-${name}.jpg`), type: 'jpeg', quality: 70, scale: 'css' });
  }

  async press(target: Locator): Promise<boolean> {
    try {
      await target.click({ timeout: 5_000 });
    } catch {
      return false; // it went away, or something covers it: the caller tries again
    }
    this.presses += 1;
    return true;
  }

  write(build: Record<string, string>): void {
    const { game, screens, errors, presses, logLines, ended } = this;
    writeFileSync(join(OUT, `${game}.json`), `${JSON.stringify({ game, ...build, presses, logLines, ended, errors, screens }, null, 2)}\n`);
  }
}

const mine = (page: Page) => page.locator('.turn-pill.mine');

/** The table's menu: opens, holds the four buttons and the log, closes. Returns the number of log lines. */
async function menu(a: Audit, name: string): Promise<number> {
  const { page } = a;
  await page.getByRole('button', { name: /^Menu/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Menu' });
  await expect(sheet).toBeVisible();
  for (const b of ['Undo', 'Rules', 'Settings', 'Share']) await expect(sheet.getByRole('button', { name: b, exact: true })).toBeVisible();
  await a.look(name);
  const lines = await sheet.locator('.log > li:not(.log-round)').count();
  await sheet.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(sheet).toBeHidden();
  return lines;
}

/** One press, as a person would make it. Names the kind of screen it was made on, or null when nothing is offered. */
type Step = (a: Audit) => Promise<string | null>;
interface Game { id: string; board: string; start: (page: Page) => Promise<void>; step: Step; extra?: (a: Audit) => Promise<void> }

const start = (page: Page) => page.getByRole('button', { name: /^Start/ });
const pick = (page: Page, group: string | RegExp, option: string | RegExp) =>
  page.getByRole('group', { name: group }).getByRole('radio', { name: option }).first().check();

/** The first of these that is on screen and can be pressed. */
async function firstOf(...choices: Array<[string, Locator]>): Promise<[string, Locator] | null> {
  for (const [name, l] of choices) {
    const b = l.first();
    if (await b.isVisible() && await b.isEnabled()) return [name, b];
  }
  return null;
}

async function pressFirst(a: Audit, ...choices: Array<[string, Locator]>): Promise<string | null> {
  const found = await firstOf(...choices);
  if (!found) return null;
  await a.look(found[0]);
  return (await a.press(found[1])) ? found[0] : null;
}

/**
 * A form the engine asks for: the first answer in each group of radios, then
 * boxes ticked one at a time until the form's own button can be pressed.
 * Null when the dialog on screen is not such a form or cannot be answered.
 */
async function answerForm(a: Audit, dialog: Locator, name: string): Promise<string | null> {
  const inputs = dialog.locator('input[type="radio"], input[type="checkbox"]');
  if (!(await inputs.count())) return null;
  await a.look(name);
  const groups = new Set<string>();
  const send = dialog.locator('button:enabled:not(.close):not([aria-label="Close"])').last();
  for (const input of await inputs.all()) {
    if (await send.isVisible()) break;
    const { type, group } = await input.evaluate((el) => ({ type: (el as HTMLInputElement).type, group: (el as HTMLInputElement).name }));
    if (type === 'radio' && groups.has(group)) continue;
    groups.add(group);
    await input.check();
  }
  return pressFirst(a, [name, send]);
}

const GAMES: Game[] = [
  {
    id: 'fractured-fist', board: '.ff-screen.phone',
    start: async (page) => { await pickSeven(page); },
    step: async (a) => {
      const { page } = a;
      const card = page.locator('.ff-card-sheet');
      if (await card.isVisible()) {
        return pressFirst(a, ['card-up-close', card.getByRole('button', { name: /^(Play|Remove) / })],
          ['card-up-close', card.getByRole('button', { name: 'Close', exact: true })]);
      }
      // The supply covers the table: put it away if it is open.
      const supply = page.getByRole('dialog', { name: 'Supply', exact: true });
      if (await supply.isVisible()) return pressFirst(a, ['supply', supply.getByRole('button', { name: 'Close', exact: true })]);
      const skip = page.locator('.strike-scrim').getByRole('button', { name: 'Skip to the end' });
      if (await skip.isVisible()) return pressFirst(a, ['strike', skip]);
      return pressFirst(a, ['hand', page.locator('.ff-hand .zk-card.zk-lit')],
        ['technique-step', page.getByRole('button', { name: /^Advance/ })], ['channel-step', page.getByRole('button', { name: 'End turn' })],
        ['other-choice', page.locator('.ff-actionbar button:not(.ff-supply-btn)')]);
    },
  },
  {
    id: 'cybernoir-2127', board: '.table-board',
    start: async (page) => { await pick(page, 'Your role', 'Detective'); await page.getByRole('group', { name: /Overclock/ }).getByRole('radio').first().check(); },
    step: async (a) => {
      const { page } = a;
      const dialog = page.getByRole('dialog').last();
      if (await dialog.isVisible()) {
        const sent = await answerForm(a, dialog, 'form');
        if (sent) return sent;
        return pressFirst(a, ['dialog', dialog.locator('button:not(.close):not(:text-is("Close"))')], ['dialog', dialog.getByRole('button', { name: 'Close' })]);
      }
      // Every third press takes the engine's list, the rest what is lit on the table.
      const list = page.locator('.move-menu');
      // The hand is in the one scrolling column on a phone, not in the bench.
      const lit = page.locator('.table-board .zk-card.zk-lit');
      if (a.presses % 3 !== 2 && await lit.count()) return pressFirst(a, ['hand', lit]);
      if (await list.isVisible()) {
        if (!(await list.evaluate((d) => (d as HTMLDetailsElement).open))) await list.locator('summary').click();
        const rows = list.locator('ol button');
        const n = await rows.count();
        if (n) return pressFirst(a, ['move-list', rows.nth(a.presses % n)]);
      }
      return pressFirst(a, ['hand', lit], ['action-bar', page.locator('.action-bar button')]);
    },
  },
  {
    id: 'warble-way-galaxy', board: '.ww-screen.ww-phone',
    start: async (page) => {
      await page.getByLabel("Your character's name").fill('Zara');
      await pick(page, 'Race', 'Grull');
      await page.getByLabel("Your ship's name").fill('Wandering Star');
      await pick(page, 'Ability scores', 'One 3, one 2, one 1');
      await page.getByLabel(/Swashbuckling/).fill('3');
      await page.getByLabel(/Hacking/).fill('2');
      await page.getByLabel(/Sneaking/).fill('1');
      await pick(page, /Disposition/, 'Brash');
    },
    extra: async (a) => {
      const tabs = a.page.getByRole('navigation', { name: 'Sections' });
      for (const t of ['Sheet', 'Ship', 'Journey', 'Now']) {
        await tabs.getByRole('button', { name: t, exact: true }).click();
        await a.look(`tab-${t.toLowerCase()}`);
      }
    },
    step: async (a) => {
      const { page } = a;
      const exact = (name: string) => page.getByRole('button', { name, exact: true });
      const dialog = page.getByRole('dialog').last();
      if (await dialog.isVisible()) {
        const kind = ((await dialog.getAttribute('aria-label')) ?? 'dialog').toLowerCase().replace(/\W+/g, '-').slice(0, 40);
        if (kind === 'level-up') return pressFirst(a, [kind, dialog.locator('button:enabled')]);
        const sent = await answerForm(a, dialog, 'form');
        if (sent) return sent;
        return pressFirst(a, ['dialog', dialog.locator('.chooser button')], ['dialog', dialog.getByRole('button', { name: 'Close' })]);
      }
      const now = await pressFirst(a, ['draw', exact('Draw')], ['roll', exact('Roll')], ['mission', exact('TAKE IT AND LEAVE')],
        ['habitat', page.getByRole('region', { name: 'Missions' }).locator('button.ww-mrow:not(.idle):not(.done)').filter({ has: page.locator('.ww-chance') })]);
      if (now) return now;
      const list = page.locator('.move-menu');
      if (!(await list.isVisible())) return null;
      if (!(await list.evaluate((d) => (d as HTMLDetailsElement).open))) await list.locator('summary').click();
      const rows = list.locator('ol button');
      const n = await rows.count();
      return n ? pressFirst(a, ['move-list', rows.nth(a.presses % n)]) : null;
    },
  },
  {
    id: 'word-debauchee', board: '.wd-screen',
    start: async (page) => {
      const more = page.getByRole('button', { name: 'More players' });
      while ((await page.locator('.seat-card').count()) < 4) await more.click();
      await pick(page, 'The House', 'Off');
      await pick(page, 'Who goes first', 'You');
      await pick(page, 'Bribe', 'On');
      await pick(page, 'Open hand', 'Off');
    },
    step: async (a) => {
      const scr = a.page.locator('.wd-screen');
      const btn = (name: string | RegExp) => scr.getByRole('button', { name });
      const heading = (name: string) => scr.getByRole('heading', { name }).isVisible();
      if (await heading('Keep one word')) return pressFirst(a, ['keep-a-word', scr.locator('.wd-wordcard:not(:disabled)')]);
      if (await heading('Play three clues')) {
        await a.look('play-clues');
        await a.press(scr.locator('.wd-pick:not(:disabled)').last());
        return pressFirst(a, ['play-clues', btn('Play these three')]);
      }
      if (await scr.getByLabel('Your answer').isVisible()) return pressFirst(a, ['answer', btn(/Use the card's answer/)]);
      if (await heading('Lay down one letter')) {
        const from = await firstOf(['lay-down-from', btn(/^From /)]);
        return from ? pressFirst(a, from) : pressFirst(a, ['lay-down', scr.locator('.wd-tile.pick:not(:disabled)')]);
      }
      const keys = scr.locator('.wd-key:not(:disabled)');
      if (!(await keys.count())) return null;
      await a.look('guess');
      const letter = scr.locator(`.wd-key[data-key="${'EARIOTNSLC'[a.presses % 10]}"]:not(:disabled)`);
      await a.press((await letter.count()) ? letter : keys.first());
      return pressFirst(a, ['guess-holding', btn('Place')]);
    },
  },
  {
    id: 'adventurer-olympics', board: '.ao-screen.phone .zk-hexmap',
    start: async (page) => { await pick(page, 'Your adventurer', 'Fighter'); await pick(page, 'Your colour', 'Red'); },
    step: async (a) => {
      const { page } = a;
      const scr = page.locator('.ao-screen.phone');
      const btn = (name: RegExp) => scr.getByRole('button', { name });
      return pressFirst(a, ['roll', btn(/^Roll \d (die|dice)$/)], ['draw', btn(/^(Draw a card|Turn over a tile)$/)],
        ['place-tile', btn(/^Place tile$/)], ['explore-slot', page.locator('.zk-hex.ghost.zk-lit')], ['any-rune', page.locator('.ao-option')],
        ['turn', btn(/^(Explore|Stay and try again)/)], ['turn', page.locator('.zk-hex.zk-lit:not(.ghost)')],
        ['turn', btn(/^(End turn|Do nothing this turn|No thanks, draw again)$/)]);
    },
  },
  {
    id: 'neither-guts-nor-gears', board: '.ngg-root.phone .ngg-map',
    start: async (page) => { await pick(page, 'Your faction', /^The Covenant/); await pick(page, /Seat 2's faction/, /^The Foundry/); },
    extra: async (a) => {
      const { page } = a;
      await page.getByRole('button', { name: 'Seats and culture: open' }).click();
      const seats = page.getByRole('dialog', { name: 'Seats and culture' });
      await a.look('seats');
      await seats.getByRole('button', { name: 'Open your faction board' }).click();
      const board = page.getByRole('dialog', { name: 'Your faction board' });
      for (const tab of await board.getByRole('tab').all()) {
        await tab.click();
        await a.look(`faction-${((await tab.textContent()) ?? '').trim().toLowerCase().replace(/\W+/g, '-')}`);
      }
      await board.getByRole('button', { name: 'Close the faction board' }).click();
      if (await seats.isVisible()) await seats.getByRole('button', { name: 'Close the seats sheet' }).click();
    },
    step: async (a) => {
      const { page } = a;
      const panel = page.getByRole('region', { name: 'The decision' });
      const title = ((await panel.locator('.ngg-panel-title').first().textContent({ timeout: 1_000 }).catch(() => null)) ?? 'decision')
        .trim().toLowerCase().replace(/\W+/g, '-').slice(0, 40);
      const layer = page.locator('.ngg-interrupt');
      if (await layer.isVisible()) return pressFirst(a, ['interrupt', layer.locator('.ngg-btn:enabled').last()]);
      const ok = page.getByRole('alertdialog').getByRole('button', { name: 'OK' });
      if (await ok.isVisible()) return pressFirst(a, ['what-happened', ok]);
      // Planning cards and payments first, then the screen's own main button
      // once an option is chosen, then a lit hex (every other hex only reads its tile).
      const held = await page.locator('.ngg-eco-take.held').isVisible();
      const hex: [string, Locator] = [title, page.locator('button.ngg-hex:enabled:not([aria-label^="Read tile"])')];
      return pressFirst(a, [title, panel.getByRole('button', { name: 'Draw', exact: true })], [title, panel.locator('button.ngr-plan-card:enabled:not(.played):not(.grey)')],
        ...(held ? [hex] : []), [title, panel.locator('button.ngg-eco-take:enabled:not(.held)')],
        [title, panel.locator('.ngg-btn.primary:enabled')], [title, panel.locator('button.ngg-option:enabled:not(.selected)')],
        [title, panel.getByRole('button', { name: 'Use the engine’s proposal' })], hex, [title, panel.locator('.ngg-btn.secondary:enabled')]);
    },
  },
  {
    id: 'sweetlands-imperium', board: '.sl-board-fit',
    start: async (page) => {
      await pick(page, 'Your faction', 'Grand Vizier Cheesecake');
      await pick(page, /Seat 2's faction/, 'Princess Jellybean');
      await pick(page, 'The castle foe', 'Orc');
    },
    step: async (a) => {
      const { page } = a;
      const howTo = page.getByRole('button', { name: 'Got it, let’s play' });
      if (await howTo.isVisible()) return pressFirst(a, ['how-to-play', howTo]);
      const form = page.getByRole('dialog').last();
      if (await form.isVisible()) return pressFirst(a, ['form', form.locator('button:enabled:not([aria-label="Close"])').first()]);
      const now = page.getByRole('region', { name: 'What to do now' });
      const title = ((await now.locator('h2').first().textContent({ timeout: 1_000 }).catch(() => null)) ?? 'now')
        .trim().toLowerCase().replace(/\W+/g, '-').slice(0, 40);
      const picked = await page.locator('.sl-card[aria-pressed="true"]').count();
      const chosen = await page.locator('.sl-mark.chosen').count();
      if (chosen) return pressFirst(a, [`${title}-chosen`, now.locator('.sl-main-btn:enabled')]);
      if (picked) return pressFirst(a, [`${title}-picked`, now.locator('.sl-option:enabled')]);
      return pressFirst(a, [title, now.getByRole('button', { name: 'Draw', exact: true })], [title, now.getByRole('button', { name: /^(Roll|Skip)/ })],
        [title, page.locator('.sl-card.playable')], [title, now.locator('.sl-main-btn:enabled')], [title, now.locator('button:enabled')]);
    },
  },
];

for (const game of GAMES) {
  test(`phone audit: ${game.id}`, async ({ page, baseURL }) => {
    test.setTimeout(10 * 60_000);
    const a = new Audit(page, game.id);
    // Which build this was: the hashed names of the files the page loads.
    await page.goto(`/games/${game.id}/setup`);
    await expect(page.getByRole('heading', { name: 'Set up the table' })).toBeVisible();
    const build = {
      server: baseURL!,
      script: await page.locator('script[type="module"]').first().evaluate((s) => (s as HTMLScriptElement).src),
      when: new Date().toISOString(),
    };
    try {
      await a.look('setup');
      await game.start(page);
      await start(page).click();
      await expect(page).toHaveURL(/\/table\//, { timeout: 30_000 });
      await expect(page.locator('.table-shell.phone'), 'the game has a phone layout').toBeVisible({ timeout: 30_000 });
      await expect(page.locator(game.board).first(), 'its board is drawn').toBeVisible({ timeout: 30_000 });
      await expect(mine(page)).toBeVisible({ timeout: 90_000 });
      await a.look('table');

      let idle = 0;
      while (a.presses < PRESSES && idle < 120) {
        if (await page.getByRole('dialog', { name: 'Game over' }).isVisible()) { a.ended = true; await a.look('game-over'); break; }
        // A refused move shows a notice; read it and go on.
        const ok = page.locator('.toast').getByRole('button', { name: 'OK' });
        if (await ok.isVisible()) { await a.look('notice'); await ok.click(); }
        const strike = await page.locator('.strike-scrim').isVisible();
        const did = strike || await mine(page).isVisible() ? await game.step(a) : null;
        idle = did ? 0 : idle + 1;
        await page.waitForTimeout(did ? 250 : 500);
      }
      if (!a.ended) {
        // The last press, or the AI's answer to it, may have ended the game.
        const over = page.getByRole('dialog', { name: 'Game over' });
        await expect(mine(page).or(over).first()).toBeVisible({ timeout: 90_000 });
        if (await over.isVisible()) { a.ended = true; await a.look('game-over'); }
      }
      if (!a.ended) {
        // Anything the last press left open is put away before the menu.
        await page.keyboard.press('Escape');
        a.logLines = await menu(a, 'menu');
        expect(a.logLines, 'moves pressed on the phone reached the log').toBeGreaterThanOrEqual(Math.min(PRESSES / 4, 10));
        await game.extra?.(a);
      }
    } finally {
      a.write(build);
    }
    expect(a.presses, 'the game could be played by pressing what the phone shows').toBeGreaterThanOrEqual(Math.min(PRESSES, 10));
    expect(a.errors, 'no script errors').toEqual([]);
    for (const s of a.screens) {
      expect.soft(s.across, `${s.name} is wider than the phone`).toBe(0);
      expect.soft(s.pastEdge, `${s.name}: past the right edge`).toEqual([]);
    }
  });
}
