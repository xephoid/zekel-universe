// A whole game of Word Debauchee at 390 x 844 with touch, against a real
// engine: a guest and three AI seats, to the end screen, every move a tap.
// On the way it checks what a phone got wrong (T64): a clue or a word card
// never breaks in the middle of a word, and the gap between two placed tiles
// can be hit by a thumb that lands beside it.

import { test, expect, type Page } from '@playwright/test';
import { expectNoSideways, expectThumbSized, playToTheEnd, tapIf } from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** Words of these that are drawn on more than one line. */
function brokenWords(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((els) => els.flatMap((el) => {
    const broken: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      for (const m of n.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) broken.push(m[0]);
      }
    }
    return broken;
  }));
}

/** How far a tap may land from the middle of a gap, left and right, and still be on it. */
function reach(page: Page, row: number, gap: number): Promise<{ left: number; right: number }> {
  return page.locator(`.wd-build .wd-row[data-row="${row}"] .wd-gap:not(:disabled)`).nth(gap).evaluate((el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const go = (dir: number) => { let d = 0; while (d < 40 && document.elementFromPoint(x + dir * (d + 1), y) === el) d++; return d; };
    return { left: go(-1), right: go(1) };
  });
}

test('a guest plays a whole game of Word Debauchee on a phone', async ({ page }) => {
  test.setTimeout(30 * 60_000);
  await page.goto('/games/word-debauchee');
  await page.getByRole('link', { name: 'Play now' }).tap();
  const more = page.getByRole('button', { name: 'More players' });
  while ((await page.locator('.seat-card').count()) < 4) await more.tap();
  for (const [group, answer] of [['The House', 'Off'], ['Who goes first', 'You'], ['Bribe', 'On'], ['Open hand', 'Off']] as const) {
    await page.getByRole('group', { name: group }).getByLabel(answer).check();
  }
  await page.getByRole('button', { name: /^Start/ }).tap();
  await expect(page.locator('.table-shell.phone .wd-screen')).toBeVisible({ timeout: 30_000 });

  const scr = page.locator('.wd-screen');
  const btn = (name: string | RegExp) => scr.getByRole('button', { name });
  const heading = (name: string) => scr.getByRole('heading', { name }).isVisible();
  let middles = 0;

  const did = await playToTheEnd(page, async (n) => {
    expect(await brokenWords(page, '.wd-clue-val, .wd-wordcard'), 'words broken across lines').toEqual([]);
    await expectNoSideways(page, 'the table');
    if (await heading('Keep one word')) return await tapIf(scr.locator('.wd-wordcard:not(:disabled)')) ? 'word' : null;
    if (await heading('Play three clues')) {
      await tapIf(scr.locator('.wd-pick:not(:disabled)').last());
      return await tapIf(btn('Play these three')) ? 'clues' : null;
    }
    if (await scr.getByLabel('Your answer').isVisible()) return await tapIf(btn(/Use the card's answer/)) ? 'answer' : null;
    if (await heading('Lay down one letter')) {
      return await tapIf(btn(/^From /)) || await tapIf(scr.locator('.wd-tile.pick:not(:disabled)')) ? 'reveal' : null;
    }
    const keys = scr.locator('.wd-key:not(:disabled)');
    if (!(await keys.count())) return null;
    await expectThumbSized(scr.locator('.wd-key, .wd-btn, .wd-newrow'), 'your turn');
    const common = scr.locator(`.wd-key[data-key="${'EARIOTNSLC'[n % 10]}"]:not(:disabled)`);
    if (!(await tapIf(await common.count() ? common : keys))) return null;
    // Two turns in three build on a row that stands: between its first two
    // tiles when it has two, with a tap that lands on the tile, not the gap.
    const rows = scr.locator('.wd-build .wd-row[data-row]');
    const count = await rows.count();
    let kind = 'place';
    if (count && n % 3 !== 0) {
      const at = n % count;
      const gaps = rows.nth(at).locator('.wd-gap:not(:disabled)');
      const between = (await gaps.count()) > 2;
      const gap = between ? 1 : 0;
      const r = await reach(page, at, gap);
      if (between) {
        expect(r.left + r.right + 1, 'the gap between two tiles, for a thumb').toBeGreaterThanOrEqual(43);
        const word = (await rows.nth(at).locator('.wd-tile').allTextContents()).join('');
        const box = (await gaps.nth(gap).boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2 + (middles % 2 ? 15 : -15), box.y + box.height / 2);
        const held = await scr.locator('.wd-tile.fresh').textContent();
        await expect(rows.nth(at).locator('.wd-tile')).toHaveText([word[0]!, held!, ...word.slice(1)]);
        middles += 1;
        kind = 'middle';
      } else await gaps.nth(gap).tap();
    }
    return await tapIf(btn('Place')) ? kind : null;
  });

  await expect(page.getByRole('dialog', { name: 'Game over' })).toBeVisible();
  for (const kind of ['word', 'clues', 'reveal', 'place', 'middle']) expect(did[kind] ?? 0, `${kind} in ${JSON.stringify(did)}`).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Look at the final table' }).tap();
  await expect(scr).toBeVisible();
  await expectNoSideways(page, 'the final table');
  // eslint-disable-next-line no-console
  console.log('presses', did);
});
