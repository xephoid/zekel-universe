// What a search engine or a link preview reads before any script runs: the
// page title, the description, the Open Graph and Twitter card tags, the
// schema.org data, the sitemap and robots.txt. The server writes these into
// the page it sends, so a plain HTTP client sees them; the app's own scripts
// never need to. Every game fact comes from the catalog (the database, whose
// player counts follow the engine); nothing here repeats a game's data.

/** The public address every shared link and sitemap entry points at. */
export const SITE_ORIGIN = 'https://zekel.games';
export const SITE_NAME = 'Zekel Games';
const HOME_TITLE = 'Zekel Games: board games in your browser, against AI or friends';
const HOME_DESCRIPTION =
  'Play Zekel Games\u2019 board games in your browser: card duels, a detective chase, a solo space season, a candy kingdom and more. Play the AI with no account, or open a table for friends.';
/** The wordmark card shown when the home page is shared. */
export const HOME_IMAGE = '/art/share/home.png';
/** The size scripts/marketing/cards.mjs draws every game's share card at. */
export const SHARE_CARD = { width: 1200, height: 630 };

export interface SeoGame {
  id: string;
  name: string;
  description: string;
  minPlayers: number;
  maxPlayers: number;
  playTime: string;
  tags: string[];
  /** absolute path on this site (/art/...) or null */
  image: string | null;
  /** the game's share card (cover and title, SHARE_CARD in size), or null
   *  when it has none; link previews then show `image` */
  shareCard: string | null;
  designerName: string;
  /** public: on the home page, in the sitemap, and with page tags of its own */
  listed: boolean;
  /** YYYY-MM-DD */
  lastmod: string;
}

interface PageMeta {
  title: string;
  description: string;
  /** path on the site, for og:url and the canonical link; null for pages
   *  that are not meant to be found by search (a table, the profile) */
  path: string | null;
  image: string;
  imageAlt: string;
  /** given only when known, so a preview can lay the picture out at once */
  imageSize?: { width: number; height: number };
  jsonLd: unknown | null;
}

export function playersText(min: number, max: number): string {
  if (min === max) return `${min} player${min === 1 ? '' : 's'}`;
  return `${min}\u2013${max} players`;
}

/** Cut to at most `max` characters on a word boundary. */
function clip(text: string, max = 160): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[\s,;:.\u2013-]+$/, '')}\u2026`;
}

function absolute(p: string): string {
  return /^https?:\/\//.test(p) ? p : `${SITE_ORIGIN}${p.startsWith('/') ? '' : '/'}${p}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeXml(s: string): string {
  return escapeHtml(s).replace(/'/g, '&apos;');
}

/** JSON inside a <script> block: no `</script>` or `<!--` can close it. */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function gamePath(id: string): string {
  return `/games/${encodeURIComponent(id)}`;
}

function homeMeta(games: SeoGame[]): PageMeta {
  const listed = games.filter((g) => g.listed);
  return {
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    path: '/',
    image: HOME_IMAGE,
    imageAlt: 'The zekel wordmark: the word zekel with the k drawn as an orange meeple on its back.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: `${SITE_NAME}: games to play in your browser`,
      url: `${SITE_ORIGIN}/`,
      numberOfItems: listed.length,
      itemListElement: listed.map((g, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: g.name,
        url: absolute(gamePath(g.id)),
      })),
    },
  };
}

function gameMeta(g: SeoGame): PageMeta {
  const players = playersText(g.minPlayers, g.maxPlayers);
  const facts = [players, g.playTime].filter(Boolean).join(', ');
  const image = g.image ?? HOME_IMAGE;
  // schema.org's GamePlayMode values are addresses, not bare words.
  const SINGLE = 'https://schema.org/SinglePlayer';
  const MULTI = 'https://schema.org/MultiPlayer';
  const playMode = g.maxPlayers <= 1 ? SINGLE : g.minPlayers <= 1 ? [SINGLE, MULTI] : MULTI;
  return {
    title: `${g.name} (${facts}) | ${SITE_NAME}`,
    description: clip(`${facts}. ${g.description} Play it in your browser.`),
    path: gamePath(g.id),
    image: g.shareCard ?? image,
    imageAlt: g.shareCard ? `${g.name}: the cover art beside the title` : `${g.name} cover art`,
    ...(g.shareCard ? { imageSize: SHARE_CARD } : {}),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'VideoGame',
      name: g.name,
      url: absolute(gamePath(g.id)),
      image: absolute(image),
      description: g.description,
      genre: g.tags,
      playMode,
      numberOfPlayers: { '@type': 'QuantitativeValue', minValue: g.minPlayers, maxValue: g.maxPlayers },
      gamePlatform: 'Web browser',
      applicationCategory: 'Game',
      operatingSystem: 'Any',
      ...(g.designerName ? { author: { '@type': 'Organization', name: g.designerName } } : {}),
    },
  };
}

/** The meta for one request path. The home page and each listed game's page
 *  get their own; every other app page gets the site's title and description
 *  only. An unlisted game's page is one of those: it reads the same as a game
 *  that does not exist, so a crawler or a link preview learns nothing. */
export function pageMeta(pathname: string, games: SeoGame[]): PageMeta {
  const p = pathname.split('?', 1)[0]!.replace(/\/+$/, '') || '/';
  if (p === '/') return homeMeta(games);
  const m = /^\/games\/([^/]+)$/.exec(p);
  if (m) {
    let id: string;
    try { id = decodeURIComponent(m[1]!); } catch { id = ''; }
    const game = games.find((g) => g.id === id && g.listed);
    if (game) return gameMeta(game);
  }
  return { ...homeMeta(games), title: SITE_NAME, path: null, jsonLd: null };
}

function headTags(meta: PageMeta): string {
  const url = meta.path ? absolute(meta.path) : null;
  const image = absolute(meta.image);
  const tags = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    url ? `<link rel="canonical" href="${escapeHtml(url)}" />` : '',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    url ? `<meta property="og:url" content="${escapeHtml(url)}" />` : '',
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    meta.imageSize ? `<meta property="og:image:width" content="${meta.imageSize.width}" />` : '',
    meta.imageSize ? `<meta property="og:image:height" content="${meta.imageSize.height}" />` : '',
    `<meta property="og:image:alt" content="${escapeHtml(meta.imageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(meta.imageAlt)}" />`,
    meta.jsonLd ? `<script type="application/ld+json">${jsonForScript(meta.jsonLd)}</script>` : '',
  ];
  return tags.filter(Boolean).join('\n    ');
}

/** The built index.html with the page's own tags in place of its <title>. */
export function renderIndexHtml(indexHtml: string, pathname: string, games: SeoGame[]): string {
  const tags = headTags(pageMeta(pathname, games));
  if (/<title>[\s\S]*?<\/title>/.test(indexHtml)) {
    return indexHtml.replace(/<title>[\s\S]*?<\/title>/, () => tags);
  }
  return indexHtml.replace('</head>', () => `  ${tags}\n  </head>`);
}

export function sitemapXml(games: SeoGame[]): string {
  const listed = games.filter((g) => g.listed);
  const newest = listed.map((g) => g.lastmod).sort().at(-1);
  const entries = [
    { loc: `${SITE_ORIGIN}/`, lastmod: newest },
    ...listed.map((g) => ({ loc: absolute(gamePath(g.id)), lastmod: g.lastmod })),
  ];
  const urls = entries.map((e) =>
    `  <url>\n    <loc>${escapeXml(e.loc)}</loc>${e.lastmod ? `\n    <lastmod>${e.lastmod}</lastmod>` : ''}\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function robotsTxt(): string {
  return `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`;
}
