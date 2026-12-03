# SPEC — T50: SEO and social shareability foundation for zekel.games

You are implementing T50 from the openclaw-vault ("Universe Launch/Tasks/T50 - SEO and social shareability foundation.md"). The live site https://zekel.games is a Vite SPA (apps/web) served by a Node server (apps/server), deployed via Render (render.yaml, Procfile). Read `CLAUDE.md` and `AGENTS.md` for repo conventions and follow them.

## Problem (verified against the live site, 2026-11-20)
- No `<meta name="description">` anywhere.
- No Open Graph / Twitter card tags on any page.
- No `sitemap.xml`, no `robots.txt` — both paths currently return the SPA fallback HTML.
- No JSON-LD structured data.
- Every shared link renders as a bare URL with no title, description, or art.

## Scope (implement all)
1. **Per-route `<title>` + meta description** for the home page and all 7 game pages. The game roster (route slugs to confirm in the code): fractured-fist (2P card duel), neither-guts-nor-gears (2–6P wizard/robot hex strategy), word-debauchee (2–8P party word game), warble-way-galaxy (1P solo), sweetlands-imperium (2–5P), cybernoir-2127 (2P cyberpunk duel), adventurer-olympics (2–4P light). Pull player counts / play times from the game data already in the codebase — do not hardcode duplicates where data exists.
2. **Crawler visibility (hard requirement):** meta must be visible to a plain HTTP client (curl must return the final HTML with the tags). Client-side-only meta swapping does NOT count. Prefer server-rendered route HTML or static/prerendered pages served by apps/server. Choose the approach that fits this repo's architecture; if the SPA fallback is served by apps/server, that server is the natural place to add per-route meta.
3. **Open Graph + Twitter cards** (home + each game page): og:title, og:description, og:type (website / game where valid), og:url, og:image; twitter:card=summary_large_image. Use absolute URLs (https://zekel.games/...). Cover art lives in `apps/web/public/art/covers/` — 6 of 7 games have `<slug>.webp` there; **word-debauchee has no cover webp in that directory — find its actual art in the codebase/assets and use it; if none exists, generate a placeholder from the site's palette and note it in your final message.**
4. **`sitemap.xml`** with the 8 URLs (home + 7 games), with `<lastmod>` and absolute URLs. **`robots.txt`** allowing crawling, pointing to the sitemap. Neither may be shadowed by the SPA fallback.
5. **JSON-LD** `schema.org/VideoGame` (or `Game`) per game page: name, url, image, playMode="MultiPlayer"/"SinglePlayer", playerMinimum/playerMaximum, gameplayTime, genre, description. Home page: `ItemList` of the 7 games.
6. **Lighthouse mobile** run on the home page (and one game page) — record scores in your final message. Target: performance ≥ 80 on mobile; if the site is already there, confirm; do not introduce a regression (no heavy third-party scripts added by this change).

## Constraints
- Do NOT commit, push, open PRs, or deploy. The orchestrator handles git and cross-vendor review. Leave all changes uncommitted in this worktree.
- Do NOT touch anything beyond what this spec requires. There is other in-flight work in sibling worktrees; keep this branch surgical (meta/SEO files, the route-serving code, nothing else).
- No new runtime dependencies unless unavoidable (prerender tooling is a last resort; server-side meta injection is preferred).
- No secrets in code. No changes to analytics or tracking scripts.
- Verify with curl (plain HTTP) that each route returns crawler-visible meta, before reporting done.

## Definition of Done (verify each and report evidence)
- [ ] `curl -s https://localhost:<port>/` (local dev server) returns `<title>` + meta description + OG tags for home.
- [ ] Same for all 7 game routes.
- [ ] `curl -s .../sitemap.xml` returns XML with 8 `<url>` entries.
- [ ] `curl -s .../robots.txt` returns plain text with a Sitemap directive.
- [ ] JSON-LD present on home + each game page (parseable JSON).
- [ ] Lighthouse mobile scores recorded (home + one game), performance ≥ 80 or existing score documented with no regression.
- [ ] `git diff --stat` shows a small, surgical change set.
