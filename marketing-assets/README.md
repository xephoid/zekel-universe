# Marketing pictures

Pictures of the games for posts, listings and the press. The site does not
serve this folder; it serves a JPEG copy of each share card from
`apps/web/public/art/share/`, which link previews of the game's page show.

| File | What it is |
| --- | --- |
| `hero.png` | The launch picture, 1270 x 760 |
| `<game>/<game>-loop.gif` | 20 seconds of a real game against the AI, 960 wide |
| `<game>/live-desktop-1..3.png` | The table on zekel.games at 1440 x 900, early to later in one game |
| `<game>/live-phone-1.png`, `live-phone-2.png` | The same table, then the game's page, on a phone (1170 x 2532) |
| `<game>/og-card.png` | Share card, 1200 x 630: cover and title |
| `<game>/board-1..4.webp` | Copies of the site's own screenshots (`apps/web/public/art/screenshots/`) |
| `<game>/<game>-board.png` | One of those as a PNG |

Neither Guts nor Gears and Sweetlands Imperium have board pictures only. Do not
use them in marketing yet: each waits on a fix.

To make them again (Playwright's Chromium, and ffmpeg on PATH):

    node scripts/marketing/capture.mjs            # or name one or more games
    node scripts/marketing/cards.mjs

The capture plays on the live site as a guest. It fails when a loop stands
still for more than 6 seconds. Look at every picture before using it: the script
checks that the screen moves, not that it looks good.

The covers and portraits in these pictures are credited in `ATTRIBUTIONS.md`.
