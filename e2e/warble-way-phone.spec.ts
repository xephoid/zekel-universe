// A whole season of Warble Way Galaxy at 390 x 844 with touch, against a real
// engine, to the end screen (a win or a loss), every move a tap. On every
// screen it comes to, each of the game's own buttons must be 44 px tall
// (T64). The squares of the ruin map are not counted: the whole map has to
// fit the phone's width.

import { test, expect, type Locator } from '@playwright/test';
import { expectNoSideways, expectThumbSized, openMoveList, playToTheEnd, tapIf } from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** A form the engine asks for: the first answer of each question, then boxes
 *  ticked one at a time until its own button can be pressed. */
async function answerForm(dialog: Locator): Promise<boolean> {
  const send = dialog.locator('button:enabled:not(.close):not([aria-label="Close"])').last();
  const asked = new Set<string>();
  for (const input of await dialog.locator('input[type="radio"], input[type="checkbox"]').all()) {
    if (await send.isVisible()) break;
    const { type, name } = await input.evaluate((el: HTMLInputElement) => ({ type: el.type, name: el.name }));
    if (type === 'radio' && asked.has(name)) continue;
    asked.add(name);
    await input.check();
  }
  return tapIf(send);
}

test('a guest plays a whole season of Warble Way on a phone', async ({ page }) => {
  test.setTimeout(30 * 60_000);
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
  await page.getByRole('button', { name: /^Start/ }).tap();
  const scr = page.locator('.table-shell.phone .ww-screen.ww-phone');
  await expect(scr).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.turn-pill.mine')).toBeVisible({ timeout: 30_000 });

  const own = scr.locator('button:not(.ww-cell)');
  const measured = async (where: string) => { await expectThumbSized(own, where); await expectNoSideways(page, where); };

  // The habitat's small row of buttons, and a dialog's Close, were 40 px.
  const small = scr.locator('.ww-visit-small > button');
  await expect(small).toHaveCount(3);
  await measured('the habitat');
  await small.filter({ hasText: /^Workshop/ }).tap();
  const close = scr.locator('.ww-modal-close');
  await expect(close).toBeVisible();
  await measured('the workshop');
  expect(Math.round((await close.boundingBox())!.width)).toBeGreaterThanOrEqual(44);
  await close.tap();
  await expect(close).toBeHidden();
  // Every section of the bar at the bottom.
  for (const section of ['Sheet', 'Ship', 'Journey', 'Now']) {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: section, exact: true }).tap();
    await measured(section);
  }

  const exact = (name: string) => page.getByRole('button', { name, exact: true });
  // Its own count: a row that only opens a form would otherwise be tried for ever.
  let listed = 0;
  const did = await playToTheEnd(page, async (n) => {
    await measured(`press ${n}`);
    const dialog = page.getByRole('dialog').last();
    if (await dialog.isVisible()) {
      if (await dialog.getAttribute('aria-label') === 'Level up') return await tapIf(dialog.locator('button:enabled')) ? 'level-up' : null;
      if (await dialog.locator('input[type="radio"], input[type="checkbox"]').count()) return await answerForm(dialog) ? 'form' : null;
      return await tapIf(dialog.locator('.chooser button')) || await tapIf(dialog.getByRole('button', { name: 'Close' })) ? 'dialog' : null;
    }
    if (await tapIf(exact('Draw'))) return 'draw';
    if (await tapIf(exact('Roll'))) return 'roll';
    if (await tapIf(exact('TAKE IT AND LEAVE'))) return 'leave';
    // A mission that is one check, not a ruin: the first tap only opens it.
    if (await tapIf(page.getByRole('region', { name: 'Missions' }).locator('button.ww-mrow:not(.idle):not(.done):not(.sel)').filter({ has: page.locator('.ww-chance') }))) return 'mission';
    const rows = await openMoveList(page);
    const count = await rows.count();
    return count && await tapIf(rows.nth(listed++ % count)) ? 'list' : null;
  });

  await expect(page.getByRole('dialog', { name: 'Game over' })).toBeVisible();
  for (const kind of ['mission', 'leave', 'draw', 'roll']) expect(did[kind] ?? 0, `${kind} in ${JSON.stringify(did)}`).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Look at the final table' }).tap();
  await expect(scr).toBeVisible();
  await expectNoSideways(page, 'the final table');
  // eslint-disable-next-line no-console
  console.log('presses', did);
});
