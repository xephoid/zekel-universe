// A whole game of Word Debauchee at 390 x 844 with touch, against a real
// engine: a guest and three AI seats, to the end screen, every move a tap.
// On the way it checks what a phone got wrong (T64): a clue or a word card
// never breaks in the middle of a word, and the gap between two placed tiles
// can be hit by a thumb that lands beside it. A second, short game has the
// person type clue answers with words far longer than any card's.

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

/** Start a table as a guest, first to be the debauchee, with three AI seats. */
async function start(page: Page, openHand: 'On' | 'Off'): Promise<void> {
  await page.goto('/games/word-debauchee');
  await page.getByRole('link', { name: 'Play now' }).tap();
  const more = page.getByRole('button', { name: 'More players' });
  while ((await page.locator('.seat-card').count()) < 4) await more.tap();
  for (const [group, answer] of [['The House', 'Off'], ['Who goes first', 'You'], ['Bribe', 'On'], ['Open hand', openHand]] as const) {
    await page.getByRole('group', { name: group }).getByLabel(answer).check();
  }
  await page.getByRole('button', { name: /^Start/ }).tap();
  await expect(page.locator('.table-shell.phone .wd-screen')).toBeVisible({ timeout: 30_000 });
}

// The longest word in English dictionaries; sixty letters, the most the field
// takes; a long word in capitals among others; and one a little too long for a
// third of the row.
const SIXTY = 'abcdefghij'.repeat(6);
for (const answers of [
  ['Pneumonoultramicroscopicsilicovolcanoconiosis', SIXTY],
  ['an INTERNATIONALIZATION thing', 'incomprehensible'],
]) {
  test(`long answers a person types stay whole on their clue cards: ${answers.join(', ')}`, async ({ page }, info) => {
    test.setTimeout(5 * 60_000);
    await start(page, 'On');
    const scr = page.locator('.wd-screen');
    await scr.locator('.wd-wordcard:not(:disabled)').first().tap();
    // With an open hand any three clues may be played, one of them a number:
    // the other two are ones a person answers in their own words.
    for (const name of ['Letters', 'Rhymes with', 'Opposite']) {
      await scr.locator('.wd-pick').filter({ has: page.getByText(name, { exact: true }) }).tap();
    }
    await scr.getByRole('button', { name: 'Play these three' }).tap();
    const values = scr.locator('.wd-clue-val:not(.waiting)');
    for (const answer of answers) {
      await scr.getByLabel('Your answer').fill(answer);
      await scr.getByRole('button', { name: 'Say this' }).tap();
      await expect(values.filter({ hasText: answer })).toBeVisible();
    }
    await expect(values).toHaveCount(3);

    expect(await brokenWords(page, '.wd-clue-val'), 'words broken across lines').toEqual([]);
    await expectNoSideways(page, 'the table with long clues');
    const drawn = await values.evaluateAll((els) => els.map((el) => {
      const card = el.closest('.wd-clue')!.getBoundingClientRect();
      return { text: el.textContent!, font: parseFloat(getComputedStyle(el).fontSize), left: card.left, right: card.right, hidden: el.scrollWidth - el.clientWidth };
    }));
    // eslint-disable-next-line no-console
    console.log('long clues', drawn);
    await scr.locator('.wd-clues').screenshot({ path: info.outputPath('clues.png') });
    for (const d of drawn) {
      expect(d.font, `text size of ${d.text}`).toBeGreaterThanOrEqual(11);
      expect(d.left, d.text).toBeGreaterThanOrEqual(0);
      expect(d.right, d.text).toBeLessThanOrEqual(390);
      // A card takes a whole row only for a word that needs it.
      const whole = answers.includes(d.text);
      expect(d.right - d.left > 200, `${d.text}: ${whole ? 'a whole row' : 'a third of the row'}`).toBe(whole);
      // Real words show in full; only the sixty letters may slide in their card.
      if (d.text !== SIXTY) expect(d.hidden, `pixels of ${d.text} out of sight`).toBeLessThanOrEqual(0);
    }
  });
}

test('a guest plays a whole game of Word Debauchee on a phone', async ({ page }) => {
  test.setTimeout(30 * 60_000);
  await start(page, 'Off');

  const scr = page.locator('.wd-screen');
  const btn = (name: string | RegExp) => scr.getByRole('button', { name });
  const heading = (name: string) => scr.getByRole('heading', { name }).isVisible();
  let middles = 0;

  const did = await playToTheEnd(page, async (n) => {
    expect(await brokenWords(page, '.wd-clue-val, .wd-wordcard'), 'words broken across lines').toEqual([]);
    // The cards' own answers are short enough for three clues side by side.
    const tops = await page.locator('.wd-clue:has(.wd-clue-val)').evaluateAll((els) => els.slice(0, 3).map((el) => (el as HTMLElement).offsetTop));
    expect(new Set(tops).size, 'rows the first three clues take').toBeLessThanOrEqual(1);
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
      if (between) {
        // A tile on its way (a third of a second) covers part of the gap it
        // lands beside, and this presses faster than a person: let it land.
        await expect.poll(() => scr.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length),
          { message: 'every tile has landed', timeout: 5_000 }).toBe(0);
        const r = await reach(page, at, gap);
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
