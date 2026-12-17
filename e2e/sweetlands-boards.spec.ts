// The Sweetlands design boards (docs/design/sweetlands-candy/) open straight
// from a checkout: no server, no design canvas, only the files in the
// repository. Each phone board is checked at 390 x 844 for what the mobile
// audit of 2026-11-12 found wrong: the board covered, the page past the right
// edge, the top bar on more than one line.
// Set SHOTS_DIR to keep a screenshot of each board.

import { test, expect, type Page } from '@playwright/test';

const BOARDS = new URL('../docs/design/sweetlands-candy/', import.meta.url);

/** Opens a board and returns the problems the page reports from then on. */
async function open(page: Page, name: string): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    const { url } = m.location();
    if (m.type() !== 'error') return;
    if (url.includes('fonts.g')) return; // the fonts come from Google; a board must still work without them
    if (url.includes('%7B%7B')) return; // the browser looked ahead at the raw file; expectDrawn checks the real pictures
    problems.push(`${m.text()} ${url}`);
  });
  await page.goto(new URL(`${name}.dc.html`, BOARDS).href);
  await page.evaluate(() => document.fonts.ready);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
  return problems;
}

/** Every value is filled in, and every picture is there. */
async function expectDrawn(page: Page): Promise<void> {
  const left = await page.evaluate(() => ({
    holes: document.body.querySelectorAll('x-dc, sc-if, sc-for, helmet').length
      + [...document.body.children].filter((el) => el.tagName !== 'SCRIPT' && el.outerHTML.includes('{{')).length,
    brokenPictures: [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src),
  }));
  expect(left).toEqual({ holes: 0, brokenPictures: [] });
}

async function expectPhoneLayout(page: Page): Promise<void> {
  const m = await page.evaluate(() => {
    const frame = document.querySelector('[data-board-frame]')!;
    const b = frame.getBoundingClientRect();
    const spots = [[0.5, 0.5], [0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]];
    const bar = document.querySelector('[data-topbar]')!;
    const barBox = bar.getBoundingClientRect();
    return {
      board: [b.width, b.height],
      boardInside: b.left >= 0 && b.top >= barBox.bottom && b.right <= 390 && b.bottom <= 844,
      boardUncovered: spots.filter(([x, y]) => frame.contains(document.elementFromPoint(b.left + b.width * x!, b.top + b.height * y!))).length,
      pageTooWide: document.documentElement.scrollWidth - innerWidth,
      pageTooTall: document.documentElement.scrollHeight - innerHeight,
      // The zoomed board is meant to run on past its own window.
      pastEdge: [...document.body.querySelectorAll('*')].filter((el) => {
        const r = el.getBoundingClientRect();
        return !(el !== frame && frame.contains(el)) && r.width > 0 && (r.right > 390.5 || r.left < -0.5);
      }).length,
      // One line each, nothing cut off, all inside the bar.
      topBarWrong: [...bar.querySelectorAll('[data-oneline]')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.height > 32 || r.top < barBox.top || r.bottom > barBox.bottom || el.scrollWidth > el.clientWidth + 1;
      }).length,
    };
  });
  expect(m).toEqual({
    board: [364, 286], boardInside: true, boardUncovered: 5,
    pageTooWide: 0, pageTooTall: 0, pastEdge: 0, topBarWrong: 0,
  });
}

test.describe('phone boards', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const MOMENTS: Record<string, (page: Page) => Promise<void>> = {
    'Phone-Table': (page) => expect(page.getByText('Play one card', { exact: true })).toBeVisible(),
    'Phone-Choose': (page) => expect(page.getByText('Pick a number here or on the board.')).toBeVisible(),
    'Phone-Zoom': (page) => expect(page.getByRole('button', { name: 'Just move' })).toBeVisible(),
    'Phone-Battle': (page) => expect(page.getByRole('button', { name: 'Roll', exact: true })).toBeVisible(),
    'Phone-Menu': (page) => expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible(),
  };

  for (const [name, expectMoment] of Object.entries(MOMENTS)) {
    test(name, async ({ page }) => {
      const problems = await open(page, name);
      await expectMoment(page);
      await expectDrawn(page);
      await expectPhoneLayout(page);
      expect(problems).toEqual([]);
    });
  }

  test('a turn can be tapped through on Phone-Table', async ({ page }) => {
    const problems = await open(page, 'Phone-Table');
    await page.getByRole('button', { name: /^Menu:/ }).tap();
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
    await page.getByRole('button', { name: 'How to play', exact: true }).tap();
    await expect(page.getByText('first to 5 points.')).toBeVisible();
    await page.getByRole('button', { name: 'Close the menu' }).tap();

    await page.getByRole('button', { name: /Battle/ }).first().tap();
    await page.getByRole('button', { name: /^\d+: Knight .*Battle Fudge/ }).first().tap();
    await expectPhoneLayout(page);
    await page.getByRole('button', { name: 'Move and battle' }).tap();
    await page.getByRole('button', { name: 'Roll', exact: true }).tap();
    await page.getByRole('button', { name: 'Continue to step 4' }).tap();
    await page.getByRole('button', { name: 'End turn' }).tap();
    await expect(page.getByText('Play one card', { exact: true })).toBeVisible();
    await expectPhoneLayout(page);
    expect(problems).toEqual([]);
  });
});

for (const name of ['Table', 'First-Game']) {
  test(`${name} (desktop)`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    const problems = await open(page, name);
    await expectDrawn(page);
    expect(problems).toEqual([]);
  });
}
