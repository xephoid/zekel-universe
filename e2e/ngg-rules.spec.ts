// The Neither Guts nor Gears rulebook page, on a desktop and two phone widths:
// for every player count the map, the treaty chart and the unit lists are
// drawn whole, with nothing hidden below the edge of their boxes; the icons
// sit in the middle of their pieces; the page never scrolls sideways.
// Needs the full stack (engine + server on BASE_URL). Reads only.

import { test, expect } from '@playwright/test';

for (const [width, height] of [[1440, 900], [390, 844], [320, 700]] as const) {
  test(`the rulebook is drawn whole at ${width} px`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width, height });
    await page.goto('/games/neither-guts-nor-gears/rules');
    await expect(page.locator('.rules-book .ngg-rulebook')).toBeVisible();

    const counts = page.getByRole('group', { name: 'Number of players' }).getByRole('button');
    await expect(counts).toHaveCount(5);
    const tiles: number[] = [];
    for (const button of await counts.all()) {
      await button.click();
      const players = await button.innerText();
      const seen = await page.evaluate(() => {
        const book = document.querySelector('.rules-book')!;
        const middle = (el: Element) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] as const; };
        return {
          boxes: [...book.querySelectorAll('.ngr-scroll')].map((b) => b.scrollHeight - b.clientHeight),
          offCentre: [...book.querySelectorAll('.ngr-token')].filter((t) => t.querySelector('svg')).map((t) => {
            const [a, b] = [middle(t), middle(t.querySelector('svg')!)];
            return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
          }),
          tiles: Math.max(...[...book.querySelectorAll('svg[role="img"]')].map((s) => s.querySelectorAll('polygon').length)),
          pageWidth: document.documentElement.scrollWidth,
        };
      });
      expect(seen.boxes.length, 'the map, the treaty chart and the unit lists').toBeGreaterThan(3);
      expect(Math.max(...seen.boxes), `${players} players: pixels hidden below a box's edge`).toBeLessThanOrEqual(1);
      expect(seen.offCentre.length).toBeGreaterThan(0);
      expect(Math.max(...seen.offCentre), `${players} players: an icon is off the middle of its piece`).toBeLessThanOrEqual(1);
      expect(seen.pageWidth, `${players} players: the page is wider than the screen`).toBeLessThanOrEqual(width);
      tiles.push(seen.tiles);
    }
    expect(tiles.at(-1), 'more players, a bigger map').toBeGreaterThan(tiles[0]!);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath(`rulebook-${width}.png`), fullPage: true });
  });
}
