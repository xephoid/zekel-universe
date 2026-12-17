// Captures the marketing pictures of each game from the live site, by playing it.
//
//   node scripts/marketing/capture.mjs [game ...]
//
// A guest opens the game in a real browser, sets up a table against the AI and
// plays. The script saves, in marketing-assets/<game>/:
//   live-desktop-1..3.png   1440 x 900, at different points of the game
//   live-phone-1..2.png     the same table at 390 x 844, at 3x (1170 x 2532)
//   <game>-loop.gif         about 20 seconds of that play, as it happened
//
// Needs ffmpeg on PATH and Playwright's Chromium. BASE_URL picks another site,
// KEEP_FRAMES=<dir> keeps the raw frames. One game at a time, and the browser
// closes after each, so it fits a machine with little memory. Requests to the
// analytics service are blocked, so a capture run is not counted as visitors.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'https://zekel.games';
const LOOP_SECONDS = 20;
const MIN_PICTURES = 12; // fewer different pictures than this is not "real play"
const MAX_STILL = 6; // seconds the loop may go without anything moving
const OUT = resolve('marketing-assets');

const pause = (page, ms) => page.waitForTimeout(ms);
const visible = (locator) => locator.first().isVisible().catch(() => false);

/** Click the first thing in the list that is there and enabled. */
async function clickFirst(...locators) {
  for (const l of locators) {
    const one = l.first();
    if (await visible(l) && await one.isEnabled().catch(() => false)) {
      await one.click({ timeout: 5000 });
      return true;
    }
  }
  return false;
}

const menuRow = (page, re) => page.locator('.move-menu ol button').filter({ hasText: re });

/** Open the numbered move list when the screen has one and it is folded. */
async function openMenu(page) {
  const menu = page.locator('details.move-menu');
  if (await visible(menu) && !(await menu.first().evaluate((el) => el.open))) await menu.first().locator('summary').click();
}

// Each game: how to fill in the setup screen, and one move. `warmup` is how
// many moves to play before recording, so the loop opens on a game in progress.
const GAMES = {
  'word-debauchee': {
    warmup: 6,
    async setup(page) {
      const more = page.getByRole('button', { name: 'More players' });
      while ((await page.locator('.seat-card').count()) < 3) await more.click();
      await page.getByRole('group', { name: 'The House' }).getByLabel('On').check();
      for (const name of ['Who goes first', 'Bribe', 'Open hand']) {
        const g = page.getByRole('group', { name });
        if (await visible(g)) await g.getByRole('radio').last().check();
      }
    },
    async move(page, n) {
      const scr = page.locator('.wd-screen');
      const keys = scr.locator('.wd-key:not(:disabled)');
      if (!(await keys.count())) return false;
      const letter = 'STARLINEOC'[n % 10];
      const key = scr.locator(`.wd-key[data-key="${letter}"]:not(:disabled)`);
      await (await key.count() ? key : keys).first().click();
      await pause(page, 500);
      const rows = scr.locator('.wd-build .wd-row[data-row]');
      if (await rows.count()) await clickFirst(rows.last().locator('.wd-gap:not(:disabled)').last());
      await pause(page, 500);
      return clickFirst(scr.getByRole('button', { name: 'Place', exact: true }));
    },
  },
  'fractured-fist': {
    warmup: 32,
    async setup(page) {
      for (let i = 0; i < 7; i++) await page.getByRole('button', { name: /^Add / }).first().click();
    },
    async move(page) {
      // The buttons and the supply, as a person would use them: the numbered
      // move list opens over the hand, so it is only the last resort.
      const b = (name) => page.locator('.ff-screen').getByRole('button', { name });
      if (await clickFirst(page.locator('.ff-bench .zk-card.zk-lit'))) return true;
      const supply = page.locator('.ff-supply .zk-lit');
      if (await clickFirst(...[/Attack/i, /Quicken/i, /Momentum/i, /Block/i].map((re) => supply.filter({ hasText: re })))) return true;
      if (await clickFirst(b(/^Advance to Channel/i), b(/^End turn/i))) return true;
      await openMenu(page);
      return clickFirst(...[/^Refine/i, /^Skip/i, /./].map((re) => menuRow(page, re)));
    },
  },
  'warble-way-galaxy': {
    warmup: 1,
    async setup(page) {
      await page.getByLabel("Your character's name").fill('Zara');
      await page.getByRole('group', { name: 'Race' }).getByRole('radio', { name: 'Grull' }).check();
      await page.getByLabel("Your ship's name").fill('Wandering Star');
      await page.getByRole('group', { name: 'Ability scores' }).getByRole('radio', { name: 'One 3, one 2, one 1' }).check();
      await page.getByLabel(/Swashbuckling/).fill('3');
      await page.getByLabel(/Hacking/).fill('2');
      await page.getByLabel(/Sneaking/).fill('1');
      await page.getByRole('group', { name: /Disposition/ }).getByRole('radio', { name: 'Brash' }).check();
    },
    async move(page) {
      const b = (name) => page.getByRole('button', { name, exact: true });
      if (await clickFirst(b('OK'), b('Roll'), b('Draw'), b('TAKE IT AND LEAVE'))) return true;
      const chooser = page.getByRole('dialog').locator('.chooser button');
      if (await clickFirst(chooser)) return true;
      if (await clickFirst(page.getByRole('dialog').getByRole('button', { name: 'Close' }))) return true;
      const mission = page.getByRole('region', { name: 'Missions' })
        .locator('button.ww-mrow:not(.idle):not(.done)').filter({ has: page.locator('.ww-chance') });
      if (await clickFirst(mission)) return true;
      await openMenu(page);
      return clickFirst(...[/^Decline/i, /^Pass the ruins/i, /^Leave/i, /^Continue|^End/i, /^Depart/i, /^Evade|^Flee/i, /./].map((re) => menuRow(page, re)));
    },
  },
  'cybernoir-2127': {
    warmup: 4,
    async setup(page) {
      await page.getByRole('group', { name: 'Your role' }).getByRole('radio', { name: 'Detective' }).check();
      const over = page.getByRole('group', { name: /Overclock/ });
      if (await visible(over)) await over.getByRole('radio', { name: 'Immediate' }).check();
    },
    async move(page) {
      await openMenu(page);
      return clickFirst(page.getByRole('button', { name: 'Hide here' }), page.locator('.action-bar button.primary'), menuRow(page, /./), page.locator('.zk-lit'));
    },
  },
  'adventurer-olympics': {
    warmup: 22,
    async setup(page) {
      await page.getByRole('group', { name: 'Your adventurer' }).getByLabel('Wizard').check();
      await page.getByRole('group', { name: 'Your colour' }).getByLabel('Blue').check();
    },
    async move(page, n) {
      const b = (name) => page.locator('.ao-screen').getByRole('button', { name, exact: typeof name === 'string' });
      if (await clickFirst(b(/^Draw a card$/), b(/^Turn over a tile$/), b(/^Roll \d (die|dice)$/), b('Place tile'))) return true;
      if (await clickFirst(page.locator('.zk-hex.ghost.zk-lit'), page.locator('.ao-option'), b(/^Explore/), b(/^Stay and try again$/))) return true;
      const hexes = page.locator('.zk-hex.zk-lit:not(.ghost)');
      const count = await hexes.count();
      if (count) { await hexes.nth(n % count).click(); return true; }
      return clickFirst(b(/^End turn$/), b(/^Do nothing this turn$/), b(/^No thanks, draw again$/));
    },
  },
};

/** Records what the browser draws, with the time of each picture. */
async function startRecording(page, dir) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ file, at: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1440, maxHeight: 900 });
  return async () => { await cdp.send('Page.stopScreencast'); return frames; };
}

/** Turns timed pictures into a GIF that runs at the speed the game did. */
function writeGif(frames, dir, file) {
  const start = frames[0].at;
  const used = frames.filter((f) => f.at - start < LOOP_SECONDS);
  const lines = used.flatMap((f, i) => {
    const until = i + 1 < used.length ? used[i + 1].at : start + LOOP_SECONDS;
    return [`file '${f.file.replaceAll('\\', '/')}'`, `duration ${Math.max(until - f.at, 0.001).toFixed(3)}`];
  });
  // The concat reader ignores the last duration unless the picture is repeated.
  lines.push(`file '${used.at(-1).file.replaceAll('\\', '/')}'`);
  const list = join(dir, 'frames.txt');
  writeFileSync(list, lines.join('\n'));
  const filter = 'fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle';
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-t', String(LOOP_SECONDS), '-vf', filter, '-loop', '0', file]);
  // mpdecimate drops repeated pictures; what is left is how much really moved.
  const log = execFileSync('ffprobe', ['-v', 'error', '-f', 'lavfi', '-i', `movie='${file.replaceAll('\\', '/').replace(':', '\\:')}',mpdecimate`, '-show_entries', 'frame=pts_time', '-of', 'csv=p=0']).toString();
  const times = log.trim().split(/\r?\n/).map(Number);
  const longestStill = Math.max(...times.map((t, i) => (times[i + 1] ?? LOOP_SECONDS) - t));
  return { pictures: times.length, longestStill };
}

async function capture(id) {
  const game = GAMES[id];
  const out = join(OUT, id);
  mkdirSync(out, { recursive: true });
  const dir = process.env.KEEP_FRAMES ? join(resolve(process.env.KEEP_FRAMES), id) : mkdtempSync(join(tmpdir(), 'zekel-capture-'));
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
    await context.route(/posthog/i, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(`/games/${id}/setup`);
    await game.setup(page);
    await page.getByRole('button', { name: /^Start/ }).click();
    await page.waitForURL(/\/table\/[^/]+$/, { timeout: 30_000 });
    const mine = page.getByText(/^Your (move|turn)/);

    // Plays `count` moves, waiting for the AI in between.
    let n = 0;
    const play = async (done) => {
      let idle = 0;
      while (!done() && idle < 120) {
        if (await visible(page.getByRole('dialog', { name: 'Game over' }))) return;
        // The short teaching notes and refusals, read and put away.
        await clickFirst(page.getByRole('button', { name: /^(Got it.*|OK)$/ })).catch(() => false);
        const did = await visible(mine) && await game.move(page, n).catch((e) => { console.log(`  move ${n}: ${e.message.split('\n')[0]}`); return false; });
        if (did) { n += 1; idle = 0; await pause(page, 900); } else { idle += 1; await pause(page, 250); }
      }
      if (idle >= 120) throw new Error(`${id}: no move could be made for 30 seconds (${await page.title()}, ${page.url()})`);
    };

    // A still waits for the player's turn, with the last animation finished,
    // the connection up and the teaching notes put away.
    const still = async (name) => {
      for (let i = 0; i < 60; i++) {
        await mine.first().waitFor({ timeout: 60_000 });
        await clickFirst(page.getByRole('button', { name: /^(Got it.*|OK)$/ })).catch(() => false);
        await pause(page, 2000);
        if (await visible(mine) && !(await visible(page.getByText(/reconnecting/i)))) break;
        if (i === 59) throw new Error(`${id}: the table never settled for ${name}`);
      }
      await page.screenshot({ path: join(out, name) });
    };
    await still('live-desktop-1.png');
    await play(() => n >= game.warmup);
    await still('live-desktop-2.png');

    const stop = await startRecording(page, dir);
    const until = Date.now() + (LOOP_SECONDS + 1) * 1000;
    await play(() => Date.now() > until);
    const frames = await stop();
    await still('live-desktop-3.png');
    const gif = join(out, `${id}-loop.gif`);
    const { pictures, longestStill } = writeGif(frames, dir, gif);
    console.log(`${id}: ${n} moves, ${pictures} different pictures in the loop, longest still ${longestStill.toFixed(1)} s`);

    // The same table on a phone, as the same guest.
    const table = page.url();
    const phone = await browser.newContext({
      baseURL: BASE, storageState: await context.storageState(), viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true,
    });
    await context.close();
    await phone.route(/posthog/i, (route) => route.abort());
    const small = await phone.newPage();
    await small.goto(table);
    await small.locator('.table-shell').waitFor({ timeout: 30_000 });
    await pause(small, 4000);
    await clickFirst(small.getByRole('button', { name: /^(Got it.*|OK)$/ }));
    await pause(small, 500);
    await small.screenshot({ path: join(out, 'live-phone-1.png') });
    await small.goto(`/games/${id}`);
    await pause(small, 3000);
    await small.screenshot({ path: join(out, 'live-phone-2.png') });

    if (!(pictures >= MIN_PICTURES && longestStill <= MAX_STILL)) throw new Error(`the loop stands still too long (${pictures} pictures, ${longestStill} s); run it again`);
  } finally {
    await browser.close();
    if (!process.env.KEEP_FRAMES) rmSync(dir, { recursive: true, force: true });
  }
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(GAMES);
for (const id of wanted) if (!GAMES[id]) throw new Error(`Unknown game ${id}. Known: ${Object.keys(GAMES).join(', ')}`);
let failed = 0;
for (const id of wanted) {
  try { await capture(id); } catch (e) { failed += 1; console.error(`${id} FAILED: ${e.message}`); }
}
process.exitCode = failed ? 1 : 0;
