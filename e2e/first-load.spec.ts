// What a first visit downloads, in a real browser on the built site: home
// fetches no game's code and no table page; a game's code comes when its
// setup page opens, and its stylesheet, which then stays, leaves the site's
// own pages looking as they did. If a game's code cannot be fetched, the
// page says so and cannot start the game.
// Needs the full stack (engine + built server on BASE_URL; the Vite dev
// server splits files differently).

import { test, expect } from '@playwright/test';

const muted = (page: import('@playwright/test').Page) =>
  page.locator('.newest-card .muted').first().evaluate((el) => getComputedStyle(el).color);

test('home downloads no game; a game fetched later does not restyle the site', async ({ page }) => {
  const scripts: string[] = [];
  page.on('response', (r) => { if (/\/assets\/.*\.js$/.test(r.url())) scripts.push(r.url()); });
  await page.goto('/');
  await expect(page.locator('.newest-card').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  // The site's own script, and nothing else (analytics is off here).
  expect(scripts).toHaveLength(1);
  const before = await muted(page);

  // Found by search: home draws only the eight newest games, and which those
  // are depends on the catalogue.
  await page.getByRole('searchbox', { name: 'Search games' }).fill('Neither Guts nor Gears');
  await page.locator('.newest-card', { hasText: 'Neither Guts nor Gears' }).click();
  await page.getByRole('link', { name: 'Play now' }).click();
  await expect(page.getByRole('heading', { name: "The game's own choices" })).toBeVisible();
  expect(scripts.length).toBeGreaterThan(1);
  // Back by links, so the page is never reloaded and the game's styles stay.
  await page.getByRole('link', { name: '‹ Neither Guts nor Gears' }).click();
  await page.getByRole('link', { name: '‹ Browse' }).click();
  await expect(page.locator('.newest-card').first()).toBeVisible();
  expect(await muted(page)).toBe(before);
});

test('when a game\'s code cannot be fetched, setup says so and cannot start', async ({ page }) => {
  await page.goto('/games/sweetlands-imperium');
  await expect(page.getByRole('link', { name: 'Play now' })).toBeVisible();
  await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
  await page.getByRole('link', { name: 'Play now' }).click();
  await expect(page.getByRole('alert')).toContainText('The game did not load');
  await expect(page.getByRole('button', { name: 'Start the game' })).toBeDisabled();
});
