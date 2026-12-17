// A whole game of Cybernoir 2127 at 390 x 844 with touch, against a real
// engine: a guest as the Detective against the AI Hacker, to the end screen,
// every move a tap. Cards are tapped in the hand, the rest of the turn is
// taken from the buttons and the engine's numbered list.

import { test, expect } from '@playwright/test';
import { expectNoSideways, expectThumbSized, openMoveList, playToTheEnd, tapIf } from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test('a guest plays a whole game of Cybernoir on a phone', async ({ page }) => {
  test.setTimeout(30 * 60_000);
  await page.goto('/games/cybernoir-2127/setup');
  await page.getByRole('group', { name: 'Your role' }).getByRole('radio', { name: 'Detective' }).check();
  await page.getByRole('group', { name: /Overclock/ }).getByRole('radio').first().check();
  await page.getByRole('button', { name: 'Start the game' }).tap();
  await expect(page.locator('.table-shell.phone')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.turn-pill.mine')).toBeVisible({ timeout: 30_000 });

  // Its own count: a row that only opens a form would otherwise be tried for ever.
  let listed = 0;
  const did = await playToTheEnd(page, async (n) => {
    await expectNoSideways(page, `press ${n}`);
    const dialog = page.getByRole('dialog').last();
    if (await dialog.isVisible()) {
      const send = dialog.locator('button:enabled:not(.close):not([aria-label="Close"]):not(:text-is("Close"))').last();
      const inputs = dialog.locator('input[type="radio"], input[type="checkbox"]');
      if (await inputs.count()) {
        const asked = new Set<string>();
        for (const input of await inputs.all()) {
          if (await send.isVisible()) break;
          const { type, name } = await input.evaluate((el: HTMLInputElement) => ({ type: el.type, name: el.name }));
          if (type === 'radio' && asked.has(name)) continue;
          asked.add(name);
          await input.check();
        }
        return await tapIf(send) ? 'form' : null;
      }
      return await tapIf(dialog.locator('button:enabled:not(.close):not(:text-is("Close"))')) || await tapIf(dialog.getByRole('button', { name: 'Close' })) ? 'dialog' : null;
    }
    await expectThumbSized(page.locator('.action-bar button'), 'the turn buttons');
    const lit = page.locator('.table-board .zk-card.zk-lit');
    if (n % 3 !== 2 && await tapIf(lit)) return 'card';
    const rows = await openMoveList(page);
    const count = await rows.count();
    if (count) {
      await expectThumbSized(rows, 'the move list');
      if (await tapIf(rows.nth(listed++ % count))) return 'list';
    }
    return await tapIf(lit) ? 'card' : await tapIf(page.locator('.action-bar button:enabled')) ? 'button' : null;
  });

  await expect(page.getByRole('dialog', { name: 'Game over' })).toBeVisible();
  for (const kind of ['card', 'list']) expect(did[kind] ?? 0, `${kind} in ${JSON.stringify(did)}`).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Look at the final table' }).tap();
  await expect(page.locator('.table-board')).toBeVisible();
  await expectNoSideways(page, 'the final table');
  // eslint-disable-next-line no-console
  console.log('presses', did);
});
