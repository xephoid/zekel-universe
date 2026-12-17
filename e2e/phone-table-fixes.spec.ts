// T40: three things the table shell gets wrong on a phone (390 x 844), found
// by the phone audit of the launch games. Each holds for every game with a
// phone layout; Word Debauchee and Cybernoir show them.
// - The rules lesson keeps its buttons on the title's row, 44 px tall, and
//   its sentence to two lines, so the board keeps the room.
// - The turn pill says the whole instruction, on two lines if it must.
// - The engine's move list is pressed with a thumb: every row 44 px tall.
// Later additions: a long one-sentence lesson can be opened, forms and the
// pace buttons are thumb-sized, and an empty bench leaves no strip.

import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** To a hundredth of a pixel: the browser works boxes out in floating point,
 *  and a 44 px button can come back as 43.99994. */
const px = (n: number): number => Math.round(n * 100) / 100;

async function startWordDebauchee(page: Page): Promise<void> {
  await page.goto('/games/word-debauchee');
  await page.getByRole('link', { name: 'Play now' }).click();
  const more = page.getByRole('button', { name: 'More players' });
  while ((await page.locator('.seat-card').count()) < 4) await more.click();
  await page.getByRole('group', { name: 'The House' }).getByLabel('Off').check();
  await page.getByRole('group', { name: 'Who goes first' }).getByLabel('You').check();
  await page.getByRole('group', { name: 'Bribe' }).getByLabel('On').check();
  await page.getByRole('group', { name: 'Open hand' }).getByLabel('Off').check();
  await page.getByRole('button', { name: /^Start/ }).click();
  await expect(page).toHaveURL(/\/table\//);
  await expect(page.locator('.table-shell.phone .wd-screen')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.turn-pill.mine')).toBeVisible({ timeout: 30_000 });
}

test('the lesson and the turn pill leave the board its room on a phone', async ({ page }) => {
  await startWordDebauchee(page);
  // The first lesson arrives with the clues, after a word is kept.
  await expect(page.getByRole('heading', { name: 'Keep one word' })).toBeVisible();
  await page.locator('.wd-screen .wd-wordcard:not(:disabled)').first().click();
  await expect(page.getByRole('heading', { name: 'Play three clues' })).toBeVisible({ timeout: 30_000 });

  const note = page.getByRole('note', { name: /^Rule: / });
  await expect(note).toBeVisible();
  const box = await note.boundingBox();
  const head = await note.locator('.lesson-head').boundingBox();
  for (const name of ['More', 'Got it']) {
    const b = await note.getByRole('button', { name, exact: true }).boundingBox();
    expect(px(b!.height), `${name} is thumb-sized`).toBeGreaterThanOrEqual(44);
    // on the title's row, not a row of its own under the sentence
    expect(Math.abs(b!.y + b!.height / 2 - (head!.y + head!.height / 2)), `${name} beside the title`).toBeLessThan(24);
  }
  expect(box!.height, 'the lesson stays short').toBeLessThanOrEqual(100);
  // More opens the whole text; Less closes it again.
  await note.getByRole('button', { name: 'More', exact: true }).click();
  expect((await note.boundingBox())!.height).toBeGreaterThan(box!.height);
  await note.getByRole('button', { name: 'Less', exact: true }).click();

  // The whole turn instruction is on screen, inside the bar.
  const pill = page.locator('.turn-pill');
  const words = pill.locator('.turn-text');
  const cut = await words.evaluate((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
  expect(cut, `the turn reads in full: "${await words.textContent()}"`).toBe(false);
  const bar = await page.locator('.table-topbar').boundingBox();
  const p = await pill.boundingBox();
  expect(p!.y).toBeGreaterThanOrEqual(bar!.y);
  expect(p!.y + p!.height).toBeLessThanOrEqual(bar!.y + bar!.height);
  expect(p!.x + p!.width).toBeLessThanOrEqual(390);
});

/** Rewrites every rules lesson the server sends to one long sentence. */
async function oneLongSentence(page: Page, text: string): Promise<void> {
  const rewrite = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(rewrite); return; }
    if (!v || typeof v !== 'object') return;
    for (const [key, child] of Object.entries(v)) {
      const sections = key === 'briefing' && child && typeof child === 'object' ? (child as { sections?: Array<{ text: string }> }).sections : undefined;
      if (Array.isArray(sections)) for (const s of sections) s.text = text;
      else rewrite(child);
    }
  };
  await page.routeWebSocket(/socket\.io/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const m = typeof message === 'string' ? /^(\d+)([[{].*)$/s.exec(message) : null;
      if (!m) { ws.send(message); return; }
      const body: unknown = JSON.parse(m[2]!);
      rewrite(body);
      ws.send(m[1]! + JSON.stringify(body));
    });
  });
}

test('a long one-sentence lesson can be read to its end on a phone', async ({ page }) => {
  const text = 'A guesser who has already laid down a letter this lap keeps the rest of the pool in view and waits for every other guesser to lay down a letter before the debauchee answers the next clue';
  await oneLongSentence(page, text);
  await startWordDebauchee(page);
  await page.locator('.wd-screen .wd-wordcard:not(:disabled)').first().click();
  const note = page.getByRole('note', { name: /^Rule: / });
  await expect(note).toBeVisible({ timeout: 30_000 });
  const words = note.locator('.lesson-gist');
  await expect(words).toHaveText(text);
  const cut = () => words.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  expect(await cut(), 'closed, the sentence runs past its two lines').toBe(true);
  await note.getByRole('button', { name: 'More', exact: true }).click();
  expect(await cut(), 'open, all of it shows').toBe(false);
  await note.getByRole('button', { name: 'Less', exact: true }).click();
  await expect(note.getByRole('button', { name: 'More', exact: true })).toBeVisible();
});

async function thumbSized(page: Page, selector: string): Promise<void> {
  const parts = page.locator(selector);
  await expect(parts.first()).toBeVisible();
  for (let i = 0; i < await parts.count(); i++) {
    const b = await parts.nth(i).boundingBox();
    expect(px(b!.height), `${selector}: ${await parts.nth(i).textContent()}`).toBeGreaterThanOrEqual(44);
    expect(px(b!.x + b!.width), 'inside the screen').toBeLessThanOrEqual(390);
  }
}

async function startCybernoir(page: Page): Promise<void> {
  await page.goto('/games/cybernoir-2127/setup');
  await page.getByRole('group', { name: 'Your role' }).getByRole('radio', { name: 'Detective' }).check();
  await page.getByRole('group', { name: /Overclock/ }).getByRole('radio').first().check();
  await page.getByRole('button', { name: 'Start the game' }).click();
  await expect(page).toHaveURL(/\/table\//);
  await expect(page.locator('.table-shell.phone')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.turn-pill.mine')).toBeVisible({ timeout: 30_000 });
}

test('the engine move list is thumb-sized on a phone', async ({ page }) => {
  await startCybernoir(page);

  const menu = page.locator('.move-menu');
  await expect(menu).toBeVisible();
  if (!(await menu.evaluate((d) => (d as HTMLDetailsElement).open))) await menu.locator('summary').click();
  const rows = menu.locator('ol button');
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const b = await rows.nth(i).boundingBox();
    expect(px(b!.height), `row ${i + 1}: ${await rows.nth(i).textContent()}`).toBeGreaterThanOrEqual(44);
  }
  expect(px((await menu.locator('summary').boundingBox())!.height)).toBeGreaterThanOrEqual(44);

  // The hand is in the column here, so the bench is empty and takes no room.
  await expect(page.locator('.table-bench')).toBeHidden();
  const bar = await page.locator('.action-bar').boundingBox();
  expect(bar!.y + bar!.height, 'the turn buttons sit at the bottom edge').toBeGreaterThan(844 - 24);

  // A form's answers, and the pace and replay buttons in the menu. The form
  // asks which three Locations to discard only when you hold more than three,
  // so: play the required one, draw an extra (which ends the turn), and play
  // the next turn's required one. The Hacker may have pulled Locations from
  // your hand by then, and nothing is asked: deal a new game.
  const actions = page.locator('.action-bar');
  const playFirst = async () => {
    await expect(actions.getByRole('button', { name: /^Play a Location/ })).toBeEnabled({ timeout: 60_000 });
    if (!(await menu.evaluate((d) => (d as HTMLDetailsElement).open))) await menu.locator('summary').click();
    await rows.filter({ hasText: /^Play .* to the board/ }).first().click();
  };
  const answers = page.locator('.move-form .radio-row label');
  let asked = false;
  for (let game = 0; game < 5 && !asked; game++) {
    if (game > 0) await startCybernoir(page);
    await playFirst();
    await actions.getByRole('button', { name: /^Draw a Location/ }).click();
    await page.getByRole('button', { name: 'Draw it' }).click();
    await playFirst();
    await actions.getByRole('button', { name: /^Buy a clue/ }).click({ timeout: 5_000 }).catch(() => {});
    asked = await answers.first().waitFor({ timeout: 5_000 }).then(() => true, () => false);
  }
  expect(asked, 'a game where the form asks which Locations to discard').toBe(true);
  await thumbSized(page, '.move-form .radio-row label');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.locator('.table-menu-btn').click();
  await thumbSized(page, '.menu-sheet .caption-controls button');
});

test('the Warble Way pace buttons are thumb-sized on the table itself', async ({ page }) => {
  await page.goto('/games/warble-way-galaxy/setup');
  const pick = (group: string | RegExp, label: string) => page.getByRole('group', { name: group }).getByLabel(label, { exact: true }).check();
  await page.getByLabel("Your character's name").fill('Zara');
  await pick('Race', 'Grull');
  await page.getByLabel("Your ship's name").fill('Wandering Star');
  await pick('Ability scores', 'One 3, one 2, one 1');
  await page.getByLabel(/Swashbuckling/).fill('3');
  await page.getByLabel(/Hacking/).fill('2');
  await page.getByLabel(/Sneaking/).fill('1');
  await pick(/Disposition/, 'Brash');
  await page.getByRole('button', { name: /^Start/ }).click();
  await expect(page.locator('.table-shell.phone .ww-screen')).toBeVisible({ timeout: 30_000 });
  await thumbSized(page, '.ww-screen .caption-controls button');
});

test('the Fractured Fist setup shortcuts are thumb-sized on a phone', async ({ page }) => {
  await page.goto('/games/fractured-fist/setup');
  await expect(page.getByRole('button', { name: 'Use the default seven' })).toBeVisible({ timeout: 30_000 });
  await thumbSized(page, '.page .chip-btn');
});
