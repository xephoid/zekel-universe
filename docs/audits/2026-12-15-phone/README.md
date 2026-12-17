# Phone audit of the seven games, 2026-12-15

Can a person play each game on a phone, on the live site, and what gets in
the way? Every table was opened and played at 390 x 844 with touch. This
replaces the audit of 2026-11-12, which did not keep its scripts or results.

**Answer: all seven games have a phone layout on the live site and can be
played with a thumb.** No table is wider than the phone and nothing runs off
the right edge. What is left is small; the one that costs the most room is
Cybernoir's empty strip.

## What was tested

- **Site:** `https://zekel.games`, 2026-12-16 00:50 to 01:16 UTC.
- **Build:** commit `81a2fae`, deployed 2026-11-18 19:16 UTC. This is what
  GitHub's public deployment list for this repository says; the page loaded
  `index-CtT0NV0i.js`, last modified the same day. Each game's JSON names the
  script it loaded. The live site is five commits behind `main` (`7a829a3`);
  none of those five changes a table's phone layout.
- **Engine:** the build of the separate engine service is not shown anywhere
  a visitor can see, so it is not recorded here.
- **Browser:** Chromium 153 pretending to be a phone, not a real phone.

## Per game

| Game | Played | To fix |
|---|---|---|
| Fractured Fist | 60 presses, both steps, cards, a strike, menu; its own phone spec passes | Setup: "Use the default seven" and "Clear" are 32 px tall |
| Cybernoir 2127 | A whole game to the end screen as the Detective: hand, forms, move list, menu | **1.** An empty strip 176 px tall (a fifth of the screen) at the bottom of every turn. **2.** Forms (which Location, keep or release): radio rows are 20 px tall, and a long Location name is cut. **3.** The card-picking rows are 38 px |
| Warble Way Galaxy | A whole game to the end screen: missions, draws, rolls, a ruin, its set-up form; menu and all four tabs | **1.** Forms: radio rows are 20 px tall. **2.** Pace, Replay and Read it all are 30 to 32 px. **3.** Equip, Release, Fly on, Enter and others are 40 px |
| Word Debauchee | 60 presses, keeping a word, clues, an answer, laying down, guessing, menu | The gap between two placed tiles is 8 px wide, so putting a letter in the middle of a word is hard to hit; placed tiles are 36 x 40 |
| Adventurer Olympics | A whole game to the end screen; its own phone spec passes | The zoom buttons can cover part of a glowing slot at the top right of a big map (`adventurer-olympics-zoom-over-slot.jpg`). The slot's other hexes still work |
| Neither Guts nor Gears | 60 presses, through the first planning phase and into the action phase (research, moves, a purchase), menu, seats, the faction board's four tabs | **1.** With a rules tip open, a payment's text is squeezed and cut under the buttons. **2.** Log lines that open are 16 to 18 px tall. **3.** The fold handle is 28 px and a collector to pay with is 30 px |
| Sweetlands Imperium | 60 presses, four colours, treats, a battle, menu; its own phone spec passes | A choice's second line is cut ("move leader and take the…"). "Click the card" should say tap |

A thumb target is 44 px tall, the size this project uses.

**The cause of Cybernoir's empty strip.** On a phone the game puts the hand
in the one scrolling column and leaves the bench empty. `.table-bench` in
`apps/web/src/app.css` keeps `min-height: 176px`, and only a game-drawn
screen's bench (`.table-bench.slot:empty`) is hidden when it is empty.

## Not tested

- A real phone, a phone held sideways, iPhone Safari, a screen reader.
- Two people at one table; signed-in play; the site pages (they have
  `e2e/pages-phone.spec.ts`, which needs a test mailbox and cannot run on the
  live site); `/admin`.
- Cybernoir as the Hacker past the first screen.
- Neither Guts nor Gears when another player's answer interrupts a turn: no
  interrupt came up.
- Fractured Fist, Word Debauchee, Neither Guts nor Gears and Sweetlands were
  played for 60 presses, not to the end.

## Results

The last full run was 11 of 12. The one that stopped was the audit of
Adventurer Olympics: the game ended on the script's last press and the script
waited for a turn that was never coming. The script now handles that, and that
game was run again alone and passed. Warble Way and Cybernoir passed but were
run again too: the script could not fill in their forms, and Warble Way spent
most of its presses opening and closing one. It now answers forms, and both
games played to the end. The files here are from those second runs; the
`-first-run` files hold the menu and tabs, which a finished game skips.

The two older specs that fail now and then, seen in an earlier full run the
same day, then 3 of 3 each when repeated and passing in the last run:

- `adventurer-olympics-phone.spec.ts` needs the player to meet a test, and the
  AI won first.
- `fractured-fist-phone.spec.ts` pressed Skip as the strike was ending by
  itself. This is the likely reading, not proven: a card was over the button
  for a moment, then the strike was gone.

**After this run (2026-12-16).** Run against a staging copy, the audit of
Fractured Fist stopped at its 10-minute limit. The script had opened the
supply itself and had no step to close it, so it pressed buttons the supply
covered. The script now leaves the supply button alone and closes the supply
if it is open. This was a fault in the script, not the table; the results here
are from before that change.

Each `<game>.json` holds, for every kind of screen met: how far it is past the
phone's width, what is past the edge, controls under 44 px, controls covered
by something else, empty parts of the frame, words cut short, and the smallest
text. The `.jpg` files are those screens. `logLines` is how many lines the
table's log held at the end (some games' logs show 40 at most), so
presses that did nothing cannot pass for play. It is empty for a game played
to the end.

## Run it again

```
BASE_URL=https://zekel.games AUDIT_DIR=docs/audits/<date>-phone \
  pnpm exec playwright test -c e2e/phone-audit.config.ts
```

It starts about a dozen ordinary guest tables and keeps itself out of the
site's analytics. It is not part of `pnpm test:e2e`.
