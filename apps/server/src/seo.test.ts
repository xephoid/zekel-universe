import { describe, expect, it } from 'vitest';
import { pageMeta, playersText, renderIndexHtml, robotsTxt, sitemapXml, type SeoGame } from './seo.js';

const game = (over: Partial<SeoGame> = {}): SeoGame => ({
  id: 'fractured-fist', name: 'Fractured Fist', description: 'A two-player card fight.',
  minPlayers: 2, maxPlayers: 2, playTime: '10–20 min', tags: ['duel'],
  image: '/art/covers/fractured-fist.webp', designerName: 'Zekel Games', listed: true, lastmod: '2026-09-16',
  ...over,
});
const INDEX = '<!doctype html><html><head><title>Zekel Universe</title></head><body></body></html>';

describe('seo', () => {
  it('writes a game page its own title, description, cards and VideoGame data', () => {
    const html = renderIndexHtml(INDEX, '/games/fractured-fist', [game()]);
    expect(html).toContain('<title>Fractured Fist (2 players, 10–20 min) | Zekel Games</title>');
    expect(html).toContain('<meta name="description" content="2 players, 10–20 min. A two-player card fight.');
    expect(html).toContain('<meta property="og:url" content="https://zekel.games/games/fractured-fist" />');
    expect(html).toContain('<meta property="og:image" content="https://zekel.games/art/covers/fractured-fist.webp" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).not.toContain('Zekel Universe');
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!);
    expect(ld).toMatchObject({
      '@type': 'VideoGame', name: 'Fractured Fist', description: 'A two-player card fight.',
      url: 'https://zekel.games/games/fractured-fist', image: 'https://zekel.games/art/covers/fractured-fist.webp',
      playMode: 'https://schema.org/MultiPlayer',
      numberOfPlayers: { '@type': 'QuantitativeValue', minValue: 2, maxValue: 2 },
    });
    // not VideoGame properties in schema.org
    for (const key of ['playerMinimum', 'playerMaximum', 'gameplayTime']) expect(ld).not.toHaveProperty(key);
  });

  it('lists the public games on the home page and in the sitemap', () => {
    const games = [game(), game({ id: 'warble-way-galaxy', name: 'Warble Way Galaxy', minPlayers: 1, maxPlayers: 1, lastmod: '2026-09-17' }),
      game({ id: 'hidden', listed: false })];
    const home = pageMeta('/', games);
    expect((home.jsonLd as { itemListElement: unknown[] }).itemListElement).toHaveLength(2);
    expect((pageMeta('/games/warble-way-galaxy', games).jsonLd as { playMode: string }).playMode).toBe('https://schema.org/SinglePlayer');
    const xml = sitemapXml(games);
    expect(xml.match(/<url>/g)).toHaveLength(3);
    expect(xml).toContain('<loc>https://zekel.games/</loc>\n    <lastmod>2026-09-17</lastmod>');
    expect(robotsTxt()).toContain('Sitemap: https://zekel.games/sitemap.xml');
  });

  it('gives an unlisted game no tags of its own, only what an unknown game gets', () => {
    const games = [game(), game({ id: 'hidden', name: 'Secret Game', description: 'Not yet.', image: '/art/covers/hidden.webp', listed: false })];
    const html = renderIndexHtml(INDEX, '/games/hidden', games);
    expect(html).toBe(renderIndexHtml(INDEX, '/games/no-such-game', games));
    expect(html).toContain('<title>Zekel Games</title>');
    for (const leak of ['Secret Game', 'Not yet.', 'hidden', 'rel="canonical"', 'application/ld+json']) expect(html).not.toContain(leak);
    // the same game, once listed, has them
    expect(renderIndexHtml(INDEX, '/games/hidden', [game({ id: 'hidden', name: 'Secret Game' })])).toContain('<title>Secret Game (');
  });

  it('escapes catalog text so it cannot leave its tag or script block', () => {
    const html = renderIndexHtml(INDEX, '/games/x', [game({ id: 'x', name: 'A "</script><b>', description: '</script>&' })]);
    expect(html).not.toContain('<b>');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });

  it('gives other app pages the site title and no canonical link', () => {
    const html = renderIndexHtml(INDEX, '/table/abc', [game()]);
    expect(html).toContain('<title>Zekel Games</title>');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain('application/ld+json');
  });

  it('counts players', () => {
    expect(playersText(1, 1)).toBe('1 player');
    expect(playersText(2, 6)).toBe('2–6 players');
  });
});
