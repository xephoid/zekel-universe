// Draws the share card of each game and the hero picture for launch posts.
//
//   node scripts/marketing/cards.mjs
//
// Writes marketing-assets/<game>/og-card.png (1200 x 630: the game's cover and
// its title), the same card as a lighter JPEG in apps/web/public/art/share/,
// which the page tags point link previews at (apps/server/src/seo.ts), and
// marketing-assets/hero.png (1270 x 760, the covers and the
// wordmark). It uses only files in this repository: the covers and fonts the
// site serves. Needs Playwright's Chromium.

import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const PUBLIC = resolve('apps/web/public');
const OUT = resolve('marketing-assets');
const SHARE = join(PUBLIC, 'art/share');
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(join(PUBLIC, file)).toString('base64')}`;
const font = (file) => dataUrl(`fonts/${file}`, 'font/woff2');

// The games that may appear in marketing now. Neither Guts nor Gears and
// Sweetlands Imperium join when their open fixes are confirmed.
const GAMES = [
  { id: 'word-debauchee', name: 'Word Debauchee', cover: 'word-debauchee.png', line: 'Party word game for 2–8 players' },
  { id: 'fractured-fist', name: 'Fractured Fist', cover: 'fractured-fist.webp', line: 'Deck-building card fight for 2' },
  { id: 'warble-way-galaxy', name: 'Warble Way Galaxy', cover: 'warble-way-galaxy.webp', line: 'Solo sci-fi RPG board game' },
  { id: 'cybernoir-2127', name: 'Cybernoir 2127', cover: 'cybernoir-2127.webp', line: 'Detective against Hacker, for 2' },
  { id: 'adventurer-olympics', name: 'Adventurer Olympics', cover: 'adventurer-olympics.webp', line: 'Hex-map quest race for 2–4' },
];
const cover = (g) => dataUrl(`art/covers/${g.cover}`, g.cover.endsWith('.png') ? 'image/png' : 'image/webp');

// The wordmark as docs/brand/wordmark.html draws it, at any size.
const css = `
  @font-face { font-family: Slackey; src: url(${font('slackey-400-latin.woff2')}); }
  @font-face { font-family: Bricolage; src: url(${font('bricolage-grotesque-600-latin.woff2')}); }
  @font-face { font-family: Plex; src: url(${font('ibm-plex-sans-400-latin.woff2')}); }
  * { box-sizing: border-box; margin: 0; }
  body { background: #f7f1e6; color: #1c1a17; font-family: Plex; overflow: hidden; }
  .wordmark { display: inline-flex; align-items: center; font: 400 1em Slackey; letter-spacing: -.02em; color: #1f4d3a; line-height: 1; }
  .meeple { width: .833em; height: .833em; position: relative; transform: rotate(-90deg); margin: 0 .08em; }
  .meeple span { position: absolute; background: #e0762b; }
  .hd { left: 50%; top: 0; width: 34%; height: 34%; transform: translateX(-50%); border-radius: 50%; }
  .sh { left: 0; top: 28%; width: 100%; height: 24%; border-radius: 999px; }
  .bd { left: 50%; top: 40%; width: 48%; height: 36%; transform: translateX(-50%); border-radius: .125em .125em .04em .04em; }
  .l1 { left: 14%; bottom: 0; width: 32%; height: 38%; border-radius: .125em; transform: rotate(14deg); transform-origin: top center; }
  .l2 { right: 14%; bottom: 0; width: 32%; height: 38%; border-radius: .125em; transform: rotate(-14deg); transform-origin: top center; }
  h1 { font: 600 76px/1.02 Bricolage; letter-spacing: -.02em; }
  .card { width: 1200px; height: 630px; display: flex; }
  .card img { width: 630px; height: 630px; object-fit: cover; }
  .card .text { flex: 1; padding: 56px 44px; display: flex; flex-direction: column; }
  .card p { font-size: 30px; line-height: 1.3; margin-top: 24px; }
  .card .foot { margin-top: auto; font-size: 46px; }
  .card .foot p { font-size: 24px; margin-top: 14px; }
  .hero { width: 1270px; height: 760px; padding: 64px 60px; display: flex; flex-direction: column; align-items: center; text-align: center; }
  .hero .wordmark { font-size: 120px; }
  .hero p { font-size: 34px; margin-top: 30px; }
  .hero .covers { display: grid; grid-template-columns: repeat(5, 1fr); gap: 18px; margin-top: auto; width: 100%; }
  .hero img { width: 100%; border-radius: 16px; display: block; }
  .hero .covers div { font: 600 20px/1.2 Bricolage; }
  .hero .covers img { margin-bottom: 12px; }
`;
const mark = '<span class="wordmark">ze<span class="meeple"><span class="hd"></span><span class="sh"></span><span class="bd"></span><span class="l1"></span><span class="l2"></span></span>el</span>';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const draw = async (body, width, height, file) => {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}</style>${body}`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode()));
      const over = [...document.querySelectorAll('.text, .hero')].filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight);
      if (over.length) throw new Error('The text does not fit the card');
    });
    await page.screenshot({ path: file });
  };
  for (const g of GAMES) {
    mkdirSync(join(OUT, g.id), { recursive: true });
    await draw(`<div class="card"><img src="${cover(g)}" alt=""><div class="text"><h1>${g.name}</h1><p>${g.line}</p><div class="foot">${mark}<p>Play free in your browser</p></div></div></div>`,
      1200, 630, join(OUT, g.id, 'og-card.png'));
    await page.screenshot({ path: join(SHARE, `${g.id}.jpg`), type: 'jpeg', quality: 82 });
  }
  await draw(`<div class="hero">${mark}<p>Original board games in your browser, against AI or friends</p><div class="covers">${GAMES.map((g) => `<div><img src="${cover(g)}" alt="">${g.name}</div>`).join('')}</div></div>`,
    1270, 760, join(OUT, 'hero.png'));
} finally {
  await browser.close();
}
