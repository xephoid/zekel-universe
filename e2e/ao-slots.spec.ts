// The slot check itself, on a drawn page: no server or engine needed. It must
// catch a slot that is partly covered while its centre is clear, and must not
// count slots that it could not look at.

import { test, expect, type Page } from '@playwright/test';
import { checkSlots } from './ao-slots';

// One 60x52 slot in a 400x300 map, at 100,100 to 160,152 in the window.
async function draw(page: Page, over = '', slotAt = 'left:100px;top:100px') {
  await page.setContent(`
    <style>
      body { margin: 0; }
      .zk-hexmap { position: absolute; left: 0; top: 0; width: 400px; height: 300px; overflow: auto; }
      .zk-hex { position: absolute; width: 60px; height: 52px; clip-path: polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%); background: orange; }
      .over { position: absolute; background: white; }
    </style>
    <div class="zk-hexmap"><div class="zk-hex ghost zk-lit" style="${slotAt}"></div></div>${over}`);
  return checkSlots(page);
}

test('a clear slot passes', async ({ page }) => {
  expect(await draw(page)).toEqual({ sampled: 1, covered: [] });
});

test('a panel over part of a slot is caught, with the centre still clear', async ({ page }) => {
  const { sampled, covered } = await draw(page, '<div class="over" style="left:140px;top:90px;width:200px;height:200px"></div>');
  expect(await page.evaluate(() => document.elementFromPoint(130, 126)!.className)).toContain('ghost');
  expect(sampled).toBe(1);
  expect(covered).toHaveLength(1);
  expect(covered[0]).toContain('by over');
});

test('a panel over a slot\'s bottom edge only is caught', async ({ page }) => {
  const { covered } = await draw(page, '<div class="over" style="left:0;top:147px;width:400px;height:150px"></div>');
  expect(covered).toHaveLength(1);
});

test('a panel beside the hex, over the empty corner of its box, is not a covered slot', async ({ page }) => {
  const { covered } = await draw(page, '<div class="over" style="left:156px;top:100px;width:100px;height:8px"></div>');
  expect(covered).toEqual([]);
});

test('a slot scrolled out of view is not counted as looked at', async ({ page }) => {
  expect(await draw(page, '', 'left:100px;top:600px')).toEqual({ sampled: 0, covered: [] });
});
