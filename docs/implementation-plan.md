# Zekel Universe — implementation plan

Status 2026-09-17: M0 through M5 built and checked. M5 (storefront): home
with featured, newest, the updates feed, browse and search; game pages with
the devlog and the rules; the designer profile for Zekel Games; watch links
using the engine's public view. Its acceptance check (a stranger with a game
link is playing in under a minute with no account) runs in CI as
`e2e/storefront.spec.ts`. M4 (two more games):
Sweetlands Imperium and Warble Way Galaxy played through against the live
engine in CI (`e2e/sweetlands.spec.ts`, `e2e/warble-way.spec.ts`), the
Sweetlands board checked space for space against the reference document
(`apps/web/src/tests/glue.test.ts`), Roll and Draw buttons, choosers and
forms for moves the engine lists as templates, and the Sweetlands art in
place. M2 (friends, live):
sign-in by email link, friends and invites with tests, and the lobby; its
acceptance check (two signed-in browsers at one Cybernoir table, neither
receiving the other's view) runs in CI as
`e2e/cybernoir-two-browser.spec.ts`. M3 (by turns): the mode at setup,
self-starting tables, notifications with one email nudge, My tables, and
resuming a table after a reload or a server restart; the browser half runs
in CI as `e2e/by-turns.spec.ts` and the restart half as the server's
`by-turns.test.ts`. See section 15 for what was decided along the way and
what remains. The plan turns
the decisions in `docs/design-brief.md` and the engine's `docs/digital-mode.md`
into a build order with acceptance checks. It is written to be handed to
someone who has read those two documents and the four game references in
`docs/games/`.

Two rules run through every step. The engine decides every rule; Universe
never holds a second copy of one. And a decision the printed rules give to a
player is never made by Universe, not even to smooth a flow.

## 1. What already exists on the engine side

The engine (zekel) is a Node service speaking the Model Context Protocol over
HTTP. Everything Universe needs from it is in place today:

- Sixteen game-agnostic tools: list games, get rules, create a session, get a
  seat's view, get legal moves, apply a move, play an AI's whole turn, undo,
  check for game over, and a few more.
- **Digital seats.** A human seat created with `table: "digital"` holds no
  physical cards. The engine tracks its hand and deck, and the seat's own view
  shows them. Randomness for that seat resolves only through a no-payload
  move called `resolve_report`, offered as a legal move when a draw or roll is
  owed. That is the Roll and Draw button.
- **Per-seat snapshots.** Playing an AI turn returns an ordered list of moves.
  When digital seats are present, each move carries `player_views`, one view
  per digital human seat, keyed by player id, as it stood after that move.
  Measured at about 2 KB per seat per move.
- **Mode-aware guidance and teaching.** Each game returns different
  session-start text for digital sessions. Every response can carry a rules
  briefing the first time a rule matters, and a rejected move carries the
  reason and the lesson.
- **Numbered move menu.** Responses that end on a human's turn include the
  legal moves as a numbered list with descriptions. This is what voice reads.
- **Persistence.** Sessions persist in MongoDB by default, with a SQLite
  fallback, so a by-turns game survives an engine restart.

What the engine does not do, and Universe must: users, tables, friends,
notifications, realtime fan-out, playback pacing, and drawing anything.

Two engine limits shape the deployment. Tool results are JSON inside text
blocks with no output schema, so Universe parses and validates them. And the
engine keeps per-connection transports in memory, so Universe talks to one
engine process.

## 2. Shape of the code

One pnpm workspace, TypeScript throughout.

```
apps/
  server/        Node API + websockets; the engine's only client
  web/           React + Vite; the browser app
packages/
  engine-client/ typed wrapper over the engine's tools; the only MCP code
  shared/        types shared by server and web (people, tables, events)
  wire-types/    @zekel/wire-types: the three shapes a game's drawing code
                 reads (a legal move, an unavailable move, reference data)
  primitives/    @zekel/primitives: the eight board primitives as React components
  glue-kit/      @zekel/glue-kit: the rules a game's drawing code follows (the
                 glue module interface, the table plan, agency, forms, identity)
                 and the table furniture a game may draw (sheet, move form,
                 pace), with its own stylesheet
  tokens/        @zekel/tokens: design tokens as CSS variables and TypeScript
infra/
  docker-compose.yml   engine + server + web + postgres, one command
```

**apps/server.** Fastify. REST for everything a page loads, Socket.IO for
everything that changes while a page is open, one room per table. Postgres through Drizzle, with
SQLite for local development through the same schema. Passwordless sign-in
(Google, GitHub, Discord, and email links) through a self-hostable library.
Holds the engine's bearer token and every session's host token; the browser
never sees either.

**apps/web.** React with Vite. Routes for home, game page, table setup, lobby,
table, profile, sign-in. The table route hosts a game glue module that maps
the seat's view onto primitives. The games' glue sits under `src/glue/<game>`
behind a wall the test `glue-boundary.test.ts` keeps: a glue imports only
from its own folder, the workspace packages and React, and the rest of the
app reaches a game only through the list in `glue/index.ts`. Each game's
screen is its own download, fetched when a setup, rules, watch or table page
first needs it, and so are the pages that draw a table: the home page carries
none of them (`first-load.test.ts`). A table plays no event until its game's
code is there. The games are
moving to their own packages in the public zekel-games repository, one
`@zekel/<game>` package per game with the rules and the drawing code as two
halves that never import each other.

**packages/glue-kit.** What every glue is written against: `GlueModule`,
`GlueInput`, `TablePlan`, the setup fields, the agency rules (`submitMove`
and the five triggers), template forms, card identity across views, and the
zone renderer. A glue with a moment (Fractured Fist's strike) supplies its own
overlay component; the kit holds only the moment's key, title and whether the
game ended. The kit also holds the sheet (the table's one dialog), the move
form sheet and the pace control, the furniture a game's own screen may draw,
with their styles (`@zekel/glue-kit/css`). The rest of the table's furniture
stays in `apps/web/src/table/parts.tsx`.

**Published packages.** Four packages are public on npm under the `@zekel`
scope so that game authors can write a game's drawing code against them:
`wire-types`, `tokens`, `primitives` and `glue-kit`, in that dependency
order. Each has a `LICENSE`, a `README.md`, a `files` list and
`publishConfig.access: public`. Inside this workspace they link to each other
with `workspace:^`, which `pnpm publish` rewrites to the released version;
`npm publish` would ship the link unchanged, so always publish with pnpm.
The server, the web app, `engine-client` and `shared` stay private under
`@universe`; `shared` re-exports the three wire types so the apps keep one
import.

**packages/engine-client.** One class with one method per engine tool.
Connects with the official MCP client SDK over streamable HTTP with the
bearer token. Parses the text block as JSON, validates the fields Universe
depends on with zod, and turns engine error codes into typed errors. Nothing
outside this package imports the MCP SDK or knows a tool name.

**packages/primitives.** Card, card zone, tableau, bag, track, pool, grid,
map. Each takes the same data fields as the engine's web component of the
same name (`CardData`, `CardZoneData`, and so on), so a board description
written for the engine's debug client works here unchanged. Each emits one
select event with component, id, and label. Each accepts a previous value of
its data and animates the difference.

**packages/tokens.** The colors, fonts, radii, shadows, and motion durations
from the brief, published as CSS variables and as a TypeScript object. Both
apps and the primitives read from here and nowhere else.

## 3. Data model

Postgres tables, named for what they hold.

- **users** — id, display name, avatar, bio, created. No password column ever.
- **identities** — user id, provider, provider's subject id. One user, many.
- **auth_sessions** — cookie sessions for signed-in users.
- **guests** — id, cookie token hash, display name, created,
  `upgraded_to_user_id` nullable. A guest who signs in keeps their seats.
- **friendships** — requester, addressee, status (pending, accepted), created.
- **games** — the catalog as shown to players: engine game id, name, designer
  (by slug), player count, play time, tags, cover image and its focus,
  screenshots, place among the featured, description, rules link, visibility.
  The engine's list adds new games on startup and keeps the player counts and
  AI support current; everything else is edited on the admin page (§21).
- **designers** — slug, name, bio, portrait.
- **game_updates** — designer posts per game: game id, title, body, posted,
  removed (an admin's remove hides the row and keeps it).
- **media** — images uploaded on the admin page, served at `/media/<id>`.
- **tables** — id, game id, host (user id), mode (live, turns), status (lobby,
  playing, finished), engine session id, encrypted host token, created,
  finished.
- **seats** — table id, position, kind (human, ai), user id or guest id, AI
  difficulty, engine player id, setup choices as JSON, ready flag.
- **invites** — table id, from user, to user, status.
- **table_events** — table id, sequence number, kind (setup, move, ai_move,
  roll, draw, system), actor seat, engine summary, engine move, per-seat views
  as JSON keyed by seat position, created. This is the playback feed and the
  log. It is what a reloading browser resumes from.
- **notifications** — user id, kind (your turn, invite, table finished),
  table id, read flag, created.

Seat views are private. A row in `table_events` holds every seat's view, and
the server sends each connection only the view for the seat that connection
owns. Spectators get the engine's public view, fetched separately.

## 4. How a move flows

Universe is the only thing that talks to the engine, and every state change
becomes a table event. That single rule gives realtime and playback for free.

1. A browser sends a move over its table websocket: `{ seat, move }`.
2. The server checks the connection owns that seat and the table is playing.
3. The server calls the engine: apply the move as that seat, with the host
   token. On rejection it forwards the engine's reason and lesson to that
   browser only.
4. On success the server fetches each digital seat's view from the engine
   (one call per seat) and writes one `table_events` row holding the summary,
   the move, and the views.
5. The server pushes the event to every connection on the table, each with
   only its own seat's view, and the public view to spectators.
6. If the engine's `next_step` says an AI is up, the server calls "play the AI
   turn" once. The response is a list of moves with per-seat views already
   attached. The server writes one event per move and pushes them in order.
7. If the game is over, the server marks the table finished and writes a
   system event with the result.

The browser holds a playback queue. Events arrive as fast as the server
produces them; the table plays them one at a time at the pace the person has
chosen. A human's move and an AI's move go through the same queue and animate
the same way. Nothing skips to the end. Reloading the page fetches the events
after the last one the browser showed and resumes the queue.

Undo is one engine call. It produces a system event that tells every browser
to rewind its board to the previous view.

## 5. Taking a turn on screen

The engine's legal moves drive what lights up. The glue module for a game
maps each legal move onto the primitive it touches: a card that can be
played, a cell a piece can reach, a region a unit can enter. Tapping the lit
part submits that move, or advances a multi-step pick when the move needs a
target next. The numbered menu from the engine is always available as a list,
and is the whole interface for voice.

When the legal moves contain `resolve_report`, the table shows the Roll or
Draw button, sized as the brief says, and nothing else resolves it. The
engine's response to the press carries what was rolled or drawn, and the
event animates the dice or the card.

Every setup choice the engine lists in its setup checklist is a screen the
player fills in. Universe never defaults one.

## 6. Sign-in, guests, tables

- A guest is created on first visit with a cookie. Guests can play against AI
  and can take a seat at a friend's table by link. Guests cannot open a lobby.
- Sign-in is passwordless. On sign-in, a guest's id is attached to the new
  user and their seats and history move with them.
- Opening a table: pick a game, set seats and AI levels, choose live or by
  turns (by turns needs at least one friend seat), make the game's own setup
  choices. Against AI only, the engine session is created and play starts.
  With friends, the table enters the lobby.
- Lobby: invite link and friends list. Each arrival takes a seat and makes
  their setup choices. Live tables start when all are ready and the host
  starts. By-turns tables start themselves when the seats are full.
- The engine session is created with every human seat as `table: "digital"`.
  Universe holds the host token and acts for every seat. The engine's join
  codes are not used.

## 7. Live and by-turns

Live tables keep websockets open and play continuously. By-turns tables use
the same events and the same engine session; the difference is who is
connected. When a turn passes to a seat whose owner is not connected, the
server writes a notification and, after a delay, sends an email. The home
page's My tables block reads from notifications and tables. The engine
persists the session, so nothing is lost between visits. The server keeps no
game state of its own beyond the events.

## 8. Voice and listen mode — after v0

**DECIDED:** voice is out of v0. The listen-mode design in the brief stands,
and nothing in v0 may make it harder later, but no voice work happens until
the milestones below are done. Two things v0 keeps ready for it: the numbered
move menu from the engine is always available on the table as a list, and
every table event carries the engine's summary text, which is what will be
read aloud.

When voice comes, the shape is: the browser streams the microphone to a
speech-to-text provider using a short-lived token from the server; a matcher
on the server compares words against the numbered menu and printed names
first; a Claude fallback with no engine tools may only return one of the legal
moves or a question; text-to-speech reads the summaries in the game's own
voice. That design is recorded here so it is not re-invented, not so it is
started.

## 9. The primitives and the first glue modules

Build the primitives first, as a package with a storybook-style gallery page
showing every state in light and dark. Motion is the FLIP technique: measure
positions before and after a data change and animate the transform between
them, so a card leaving a pile and arriving in a fan is one movement. Dice
tumble and tokens drop as CSS keyframes. Reduced-motion turns movement into
fades and keeps the timing.

Then one glue module per game, in this order, each a small file that maps a
seat's view onto a primitive tree and maps legal moves onto lit parts:

1. **Fractured Fist.** Two tableaux, two hands, two decks, two discards, a
   played row. Simplest, and the only game with no report pendings at all.
2. **Warble Way Galaxy.** A tableau for the character, crew, and ship; tracks
   for level and damage; a pool for credits; a pile for the travel deck; a grid
   for the ruin. Roll and Draw buttons. Solo and with no hidden zones, so it is
   the simplest game with dice.
3. **Sweetlands Imperium.** The board as a map of 80 regions with the four
   junction roads, per the reference; tableaux per seat; the Intel piles; the
   points track; the token pool. Draw buttons and the Knight battle roll.
   Faction portraits and treat icons from `docs/design/assets`.
4. **Cybernoir 2127.** A map of 19 locations in three boroughs, two very
   different tableaux, the evidence row, the clue tokens. The first two-human
   game, so it exercises seat ownership and per-seat playback.

## 10. Milestones and acceptance checks

Each milestone ends with something a person can use.

**M0 — Skeleton.** Workspace, tokens package, engine client with contract
tests against a real engine process in compose, empty server and web apps,
CI running typecheck and tests. *Check:* `docker compose up` brings up the
engine in HTTP mode and the server can create a digital session and read a
view.

**M1 — Play now.** A guest opens the Fractured Fist page, presses Play now,
and plays a full game against the AI on desktop. Primitives package with its
gallery. Table screen in the bench layout with the top bar. Legal moves light
up parts. Slideshow playback of AI turns with pace control and replay. Undo.
Rules briefings. End-of-game screen. *Check:* a complete game start to finish
with no engine rule re-implemented in Universe and no step resolved without
the player.

**M2 — Friends, live.** Sign-in, profiles, friends, invites, lobby, live
multiplayer. Cybernoir with two signed-in humans on two browsers, each seeing
only their own hand and each getting the other's moves played back. Guest
joins by link. *Check:* a second browser never receives the first seat's view
over the websocket, verified by test.

**M3 — By turns.** Mode choice at setup, notifications table, email nudge, My
tables on home, resume from events after a reload days later. *Check:* close
every browser, restart the server, return, and the table resumes correctly.

**M4 — Two more games.** Warble Way Galaxy and Sweetlands Imperium glue, Roll
and Draw buttons, dice and card animations, Sweetlands art in place. *Check:*
the Sweetlands 80-space map matches the reference document space for space.

**M5 — Storefront.** Home with featured, newest, updates, browse and search.
Game pages with covers, screenshots, rules link, devlog. Designer profile
for Zekel Games. Spectator links using the public view. *Check:* a shared
game link lands a stranger in a playing game in under a minute with no
account.

**M6 — Phone.** The later pass from the brief: portrait layouts, the hand as
a drawer, pinch-zoom boards, thumb-sized targets, Sweetlands first because it
is hardest. *Check:* every game playable end to end at 390 pixels wide.

M0 through M6 is v0. Voice (section 8) comes after.

## 11. Testing

- **Engine client contract tests** run against a real engine in compose and
  fail if a response shape Universe depends on changes.
- **Server tests** cover seat ownership on every websocket message and REST
  route, the event writer, and the notification writer.
- **An agency check** in the glue tests: for every game, every move Universe
  ever submits without a person's tap or word must be a `resolve_report`
  pressed by that person, an undo, or a no-choice acknowledgement the engine
  itself offers as the only legal move. Anything else fails the test.
- **End-to-end** with a browser driver for the M1 flow, then M2 with two
  browsers.
- **Motion** is checked by eye in the primitives gallery, in both themes, with
  reduced motion on and off.

## 12. Deployment

**DECIDED:** the first public instance runs on Heroku. Locally, compose runs
the same pieces: the engine in HTTP mode with a bearer token, the server with
the web app built into it, and Postgres.

Heroku shapes three things:

- **Two apps, one dyno each.** The engine is its own Heroku app on a single
  dyno, because its per-connection transports live in memory and cannot be
  spread across dynos. The Universe server is a second app, also one dyno at
  first, serving the built web app as static files. Websockets work on Heroku
  without special configuration.
- **No disk.** Heroku's filesystem is wiped on every restart and dynos
  restart at least daily, so neither app may keep anything on disk. The
  engine's SQLite store is out; its session store must be a database. The
  engine supports MongoDB today, which means a MongoDB Atlas instance
  alongside Heroku Postgres, two databases for one product. The better path
  is a Postgres session store in the engine (section 13) so one Heroku
  Postgres add-on serves both apps.
- **Secrets are config vars.** The engine's bearer token, the sign-in
  provider keys, the email key, and the database URLs are Heroku config
  vars, never in the repository. The engine app's URL is private to the
  Universe app; nothing else needs to reach it.

When the public engine repository exists, the engine app deploys from it
directly.

## 13. Things the engine may still need

None of these block M1. Each is a small change on the engine side when the
milestone that wants it arrives.

- **A Postgres session store**, so the engine and Universe share one Heroku
  Postgres add-on instead of adding a MongoDB service. The engine already has
  a store interface with SQLite and MongoDB behind it, and its own guidance
  asks that SQL stay portable, so this is a third small file. Wanted by M0's
  first deploy, not by local development.
- A human move's response could carry per-seat views the way an AI turn does,
  saving Universe one call per seat per move. M2 decides whether it matters.
- The engine returns JSON in text blocks. A typed HTTP layer over the same
  functions would remove the parsing step. Worth it only if the contract tests
  turn out to be a maintenance burden.
- A per-game view schema would let a generic renderer replace hand-written
  glue for simple games. Not before four glue modules exist to learn from.
- **A faction choice per seat in Sweetlands** (and, generally, per-seat
  setup choices): today one `assign_setup_choices` move assigns every seat,
  so at a table with friends one player picks for all. Wanted before
  Sweetlands with friends; M4 records the limitation.
- **A draw step in Fractured Fist.** The engine resolves every draw inside
  the move that causes it (`play_card`, `end_turn`, `focus_reload`) and
  lists no `resolve_report`, so the table cannot put the draw behind a Draw
  button as the brief asks; the deck deals itself. A draw step of the same
  shape as the other games' reported randomness would let the deck light
  up and wait. Until then the Fractured Fist artboard is wrong on that one
  point, and the build notes say so.
- **The Focus reload cap in Fractured Fist's reference data.** The engine
  allows three reloads a turn but publishes the number nowhere, so the
  reload button says how many were used and not how many are left.

## 14. Decisions made and still open

**Realtime: a library. DECIDED.** Socket.IO. It gives rooms (one per table),
automatic reconnection with the client's last-seen sequence number so the
event queue resumes cleanly, and a fallback transport where websockets are
blocked. One dyno needs no extra adapter; if the server ever scales past
one, Socket.IO's Postgres or Redis adapter carries rooms across dynos. The
main alternative, a game-server framework with its own room and state model,
would duplicate what the engine and the events table already do.

**Email: sending goes through one thin interface; the provider is a config
choice.** Sign-in links and by-turns nudges are the only two emails in v0.
The server uses Nodemailer-style transport so any provider with SMTP or a
simple API works, which matters for people self-hosting an open-source
project. For the first instance, three reasonable providers:

- **Resend.** Simplest developer experience, a generous free tier, React
  email templates if wanted, a Heroku-friendly API. The default suggestion.
- **Postmark.** The strongest deliverability reputation for transactional
  mail, which sign-in links depend on. Slightly more setup, paid from the
  start beyond a small trial.
- **Amazon SES.** Cheapest at volume and no vendor lock, but the most setup
  and the worst first-day experience.

Start with Resend. Switching later is a config change, not a code change.

**Still open**

- Which hosted text-to-speech voice, when voice work begins after v0.

## 15. Decisions made while building (2026-09-16)

The first build pass took the plan to M0 and M1 and made the M2 backend
honest. Each item below was agreed before the work started.

- **Scope of the pass.** M0 and M1 complete and checked (a guest plays a
  full game of Fractured Fist against the AI in a browser test; the built
  server starts under Node; compose runs the stack), every privacy and
  security fix from the implementation review, and the M2 backend contracts
  (lobby, join, ready, two-human privacy with a passing test). M3 to M6
  follow in later passes.
- **Undo.** Only the seat that made the last human move may take it back,
  and only while nobody else has acted since. The engine reverts that move
  and the AI moves after it as one unit; the browsers receive a rewind
  event with the restored views.
- **Spectators.** Not in v0. Joining a table's socket room requires a seat;
  spectator links wait for M5, when the engine's public view (an MCP
  resource today, not a tool) gets a proper path.
- **Engine changes.** None in this pass. The server fetches each game's
  reference data from the engine once and serves it to the browser; a label
  drops any number the engine does not publish (Cybernoir's evidence
  thresholds, for one).
- **Database.** Kysely instead of Drizzle, because one schema has to run on
  SQLite locally and Postgres in production and Drizzle needs a schema per
  dialect. Booleans are integers and JSON is text so both agree. The
  engine's own Postgres session store stays engine-side work.
- **Sign-in.** Email links only for now, with tokens in the database, a
  short expiry, single use, a rate limit, secure cookies in production,
  session expiry and sign-out. The token travels in the URL fragment and is
  posted by the landing page. Google, GitHub and Discord wait for client
  ids. Resend is the mail provider by configuration; the console otherwise.
- **Primitive contract.** The engine's component interfaces (`CardData`,
  `CardZoneData`, `TableauData`, `BagData`, `TrackData`, `PoolData`,
  `GridData`, `MapData`) are the base; Universe adds only optional fields
  (a card's art and subtitle, a map node's roads, a tableau's active label).
- **Catalog.** No allowlist: every game the engine lists appears, with the
  designer of record and storefront copy set for the four Zekel Games titles.
- **Browser tests.** Playwright, with a CI job that plays a full game
  against the engine in Docker.
- **Motion.** One FLIP root for the whole table; identical cards get stable
  instance ids in the browser so the card that was tapped is the card that
  flies. Reduced motion becomes fades with the same timing.
- **Commits.** Small commits by area.

Decided in the M3 pass (2026-09-17):

- **The nudge.** One email per turn, sent only after the player has been
  away and up for a delay (ten minutes by default, `TURN_NUDGE_DELAY_MS`),
  and only if they are still away and still up when the server looks (every
  minute, `TURN_NUDGE_SWEEP_MS`). Coming back to the table answers the
  notification, so a quick return never draws an email. Guests have no
  address and get no email; they see My tables like everyone else.
- **Resume.** The server keeps no game state in memory that matters. On
  every table open it compares the last event with the engine's next step
  and writes whatever a restart lost: an AI turn that never ran, a move
  whose event was never written, or a finish. The browser resumes from the
  last event it saved and replays the rest.
- **Schema changes.** From version 3 on, the database migrates in place
  with one statement list per version; a database from a newer server is
  refused, never rewritten.

Decided in the M4 pass (2026-09-17):

- **Template moves become forms.** Some legal moves the engine lists are
  skeletons with blanks or with a convenience default ("edit to each
  human's choice"). The table never sends one as listed: a glue describes
  the questions (`formFor`), the table asks them with nothing preselected,
  and the completed move goes through the agency policy's `form` trigger,
  which checks that the answers changed only the asked-for keys of a listed
  template. A generic form covers blanks the glue does not describe.
- **A tap that could mean several moves asks which.** Sweetlands names
  moves by card id, and one card can mean many moves (unit, action, ring or
  road). The chooser shows the engine's own descriptions, one button each.
- **Battles on a digital seat.** The engine change of this pass: a digital
  human seat has no dice, so a knight's battle with the castle foe is rolled
  by the server when the player presses the move, as for an AI; physical
  seats keep declaring their roll. Sweetlands legal moves now carry ids, and
  Warble Way's reference data lists the races and archetype cards. All
  three are in the engine's commit "Digital seats: the server rolls a
  Sweetlands foe battle…".
- **Sugar dice are not d6.** Sweetlands battles report both totals in the
  log; the pip dice on the table are for Warble Way's d6.
- **Faction assignment at a multi-human table.** The engine offers one move
  that assigns every seat, so the seat that presses it picks for everyone.
  Against AI that is the host's decision to make; with friends it is not.
  An engine change (a faction choice per seat) is wanted before Sweetlands
  with friends leaves v0; recorded in section 13.

Decided in the M5 pass (2026-09-17):

- **Storefront content lives in the server.** The designer of record, the
  player-facing copy and the designer's updates are checked-in content
  (`apps/server/src/storefront.ts`), seeded into `games` and `game_updates`
  at startup and served by `/api/updates`, `/api/games/:id/updates` and
  `/api/designers/:slug`. A designer dashboard that edits them is later
  work; the navigation has its place ("Designers").
- **Browsing runs in the browser.** The catalog is small; search and the
  three filters (players, play time, tag) work over the list the server
  sent. Play-time buckets come from the catalog's own strings.
- **Watching is the engine's public view.** `GET /api/tables/:id/watch`
  needs no account and returns the engine's public view (its resource
  `game://{game}/sessions/{session}`, hidden information omitted by the
  engine), the seats by display name and the log of event summaries. It
  never reads a seat's payload. The page polls every three seconds and
  draws the board with the same glue and no seat of its own. The engine is
  asked at most once every two seconds per table. A watcher has no socket
  and no seat: the M2 rule stands.
- **Screenshots wait.** The brief's game page lists screenshots; none exist
  yet, and a placeholder image would be a fake. The layout takes them when
  the storefront gets real cover art.
- **Rules on their own page.** `/games/:id/rules` shows the engine's rules
  text, which is the rules the table enforces; a designer's printed rulebook
  link sits beside it when one is set.

Design pass (2026-09-17), after a review found the pages had drifted from
the canvas:

- **The canvas is the measure.** Every page now follows
  `docs/design/Zekel Pages.dc.html` in its own numbers: the 60px white bar
  with Browse, My tables (with the count of turns waiting), Designers, the
  search field and who you are; pages 40px in from the edge; home as My
  tables, then Featured and Newest with the filter chips beside the
  heading, and the updates feed in a 340px column; the game page's 420px
  cover with four screenshot slots, the chips, the two buttons and the
  devlog as a dated list; setup with seat rows, the player-count stepper,
  Live and By turns as cards and a sticky summary; the lobby with tagged
  seat rows and the invite cards; sign-in as a card over the page; the
  profile with the big avatar and the friends column; the end of the game
  as the results card. The table's bar carries the wordmark, the game, the
  round and the turn pill as `Sweetlands Table.dc.html` draws it.
- **Shared pieces.** The wordmark, the avatar circle and the cover
  placeholder live in `apps/web/src/ui.tsx`; the tokens gained the canvas's
  hairline, chip, badge and card-shadow values so no page needs a literal.
- **What still differs, on purpose.** The canvas draws the Sweetlands board
  as a grid of colored squares; the table draws it with the map primitive
  (blobs and roads), the composition the primitives sheet chose. The hand
  is a row of larger cards, not a rotated fan. The sign-in card offers email
  only, since v0 has no other provider.

Added on request (2026-09-21):

- **My tables has its own page** (`/tables`, where the bar's My tables
  points): every table of yours, grouped by your move, in progress, in the
  lobby and finished, and nothing else. A table you host alone (against
  the AI, or a lobby nobody joined) can be deleted there, with a confirm
  in the row; `DELETE /api/tables/:id` refuses any other case (403), and
  takes the table's events, seats, invites and notifications with it. The
  engine keeps its session.
- **Every setup choice on the setup screen.** Some games take their setup
  choices only as moves once the session exists (Sweetlands' factions and
  foe, Warble Way's character), so the setup screen asked for nothing and
  the table asked instead. Now a glue lists those choices as setup fields
  (choice, multi, text or number), turns the answers into `setupMoves`,
  and the server applies them by the host's seat right after the session
  is created and before the table opens; a refused one fails the start
  with the engine's reason (422) and leaves no table behind. Choices that
  belong to a friend who is not at the setup screen (their faction) stay
  at the table; a table against the AI has the host make them all. The
  Cybernoir rules choice the engine takes as an option (when Overclock
  grants the draws) is a setup field too, and so is which role the host
  plays, Detective or Hacker: it becomes the engine's `detective` option,
  the Detective's player id by seat position, and the other seat takes the
  other role. The table's own forms remain for tables that reach a choice
  unanswered.
- **The tab icon is the wordmark's meeple.** `apps/web/public/favicon.svg`
  redraws the five shapes of `docs/brand/wordmark.html` as vector art in
  the brand orange, lying on its back as it does in the logo so it reads as
  the k (the brief had suggested the upright meeple; the k was asked for).
  A 32 px PNG covers browsers without SVG icons and a 180 px PNG on the
  page background is the home-screen icon; both are rendered from the SVG.

Decided in the Fractured Fist pass (2026-09-21), after the three artboards
`Fractured Fist Loadout`, `Fractured Fist Table` and `Fractured Fist Strike`
and the build notes in `docs/games/fractured-fist-build.md`:

- **The draw stays automatic.** The engine has no draw step for this game
  (section 13), so the deck never lights up and nothing pretends to wait
  for a press. The Focus reload button is itself the press for that draw.
- **The gutter does not subtract.** Between rounds it shows what each
  player has queued against the other and the target's stamina, as two
  small pools read straight from the view. What gets through is the
  engine's to say, and it says it at the strike: the moment reads the
  stamina the engine took off, never `damage − defense` of its own.
- **Two counts on one card.** `CardData` gains an optional `counts` list
  (`label`, `value`, `own`), a Universe addition the engine ignores, so one
  shelf carries "you 4 · them 2" on every stack. `count` is unchanged.
- **The action bar is table chrome.** `TablePlan` gains `steps` (named
  steps, one current) and `prompt` (a title, a line of what you can do now,
  and buttons). Every button is bound to a move the engine listed, or to a
  batch; none appears otherwise. The numbered menu stays, collapsed when
  the bar has buttons. The other three glues are untouched this pass.
- **A batch is a fifth submission trigger.** "Play all resources" is one
  press that sends several listed plays one at a time; the table finds the
  move for the next card only among the legal moves the engine returned
  after the previous one landed, and stops the moment a card means nothing
  or several things. The agency policy records it as `batch`, with the
  same test as a tap at each send. The button says what the press spends
  when a Focus reload is still legal.
- **The strike is a moment that plays before its event lands.** A glue may
  answer `momentFor(before, after)`; the playback queue gained a gate that
  holds the next event until the table says so. The overlay plays four
  beats over the board as it still is (both hits at once, in the motion
  tokens: locked, travel, absorb, land), fades, and only then does the
  event land, so the played rows sweep to the discards as the FLIP already
  does. Pace is the queue's 0.5/1/2; Skip closes it; "Replay the strike" is
  `replayLast`, which runs through the gate again. A game ending on the
  strike lands on the existing end panel, which stays put. The build notes
  had the moment as a plan field; a plan is computed from the view on
  screen, and this one has to play before that view changes, so it is a
  hook instead.
- **Counters scoped to the step.** Actions during Technique, spirit and
  channels during Channel, refines while a refine is pending, and only for
  the player on turn; stamina and the misstep meter always. Two step chips,
  Technique and Channel, because those are the engine's phases; the
  artboard's Cleanup chip stood for the draw press that cannot exist.
- **A full-row zone.** A zone may carry `span: 'full'` and take a whole
  row of the board, which is how the two played rows and the shelf stack
  between the hand and the side column. The self tableau moved into the
  bench beside the hand, where the other games already put it.
- **The loadout is a grouped pick on the setup page.** A `multi` setup
  field may carry groups, a preset, a summary function and per-option
  chips, badges and tags; the setup page then draws sections by school,
  seven numbered slots in the summary column, "Use the default seven" from
  the engine's `starter_loadout` (a button, never a preselection), and the
  totals from the engine's per-card `effects`. An eighth pick says why
  instead of swapping. It stays on the setup page rather than becoming its
  own route.
- **Out of this pass.** The side column's round panel with the turn order
  (the turn pill and the tableau badge cover it), the Voice and Chat
  buttons, the opponent's turn (the slideshow already exists), card art,
  and the phone layout.

Still open:

- The engine's Postgres session store (section 13) before the first Heroku
  deploy.
- Cover art and screenshots for the four games (M5's layout is ready for
  them).
- Cybernoir 2127's glue compiles against the primitive contract and passes
  fixture tests and the two-human privacy spec, but a full game has not been
  played through in the browser. All eight items of the table's design pass
  have landed — printed names instead of ids, the clue rail both seats share,
  the case file as the points track, cards carrying their own facts, the turn
  as a row of verbs, who the Detective can reach, upkeep and the block as real
  panels, and a hand that folds into stacks as it grows. What each one did not
  manage is written up beside it in `docs/games/cybernoir-2127-build.md`; the
  late-game moments are still unseen, because no full game has been played
  end to end. Six library changes came with them,
  all general rather than game-shaped: a track space grows from a circle into
  a pill when it holds a word; a pool of one-offs leaves off a count of one; a
  card zone can draw empty slots after its cards, so a zone whose shape is
  part of the game says what is missing; a card zone can draw small, as name
  chips rather than faces; and a fan that outgrows what a fan can hold folds
  into stacks on a card's `groupKey`, with a Spread control that lays the
  whole hand out. `CardData` gained `cost`, drawn as a pip rather than one
  badge among many.
- **Every zone is a panel, and games colour their own parts.** A zone is now a
  white card on the paper with a header, the way the action bar already was
  and the way every table artboard draws it — one rule on `.zone` in the app's
  stylesheet, not in the library, since it is page chrome rather than a
  primitive's business. Cybernoir supplies its six faction colours, so
  affiliation reads as colour on every person, location and stack instead of
  as a grey pill. Checked on three games. The table still differs from the
  artboards in two ways that are not styling, both written up in
  `docs/games/cybernoir-2127-build.md`: the city and the verb bar. The city is
  now settled — see below. **DECIDED: the verb bar stays a strip.** The design
  has it as a column of rows feeding a detail panel; the cards themselves are
  the interface instead, and the effort went there. A card in hand now lights
  wherever it can be played — it was named rather than indexed, so the
  Detective could tap a region of the city to play a Location but not the card
  holding it — and a tap on a card means every move that names it. The strip
  stays as the way to reach a verb that is not a card.
- **A small card zone still says what its cards say.** `size: 'small'` was
  suppressing the subtitle and badges, so a chip was a bare name. It is about
  the shape of a row, not about withholding a card's facts. Cybernoir's case
  file now carries what is printed on each piece of Evidence — where that
  person lives, their faction, their cost — because Evidence is face up for
  good and for the Detective it is the case, not a score. The same fix made
  "Who you can reach" show where an unreachable person is.
- **A track's spaces can hold named cards.** Cybernoir's jail is "3 spaces in
  a line, each holding a stack of face-up POI cards; arrows between spaces",
  and it was drawn as anonymous dots with the names in tooltips.
  `pieceShape: 'named'` draws what stands on a space as named chips in a
  labelled slot, and `arrows` draws the line between them. Both default off.
- **DECIDED: Cybernoir's city is a map.** It was never the wrong primitive.
  The game reference maps it to Map and the Primitives component sheet says
  "Cybernoir's 19 locations are a map"; the table artboard draws the same map
  laid out in borough bands. What was missing was on the map itself, and two
  additive fields close it: `areas`, named parts of a board drawn as labelled
  bands behind the regions standing in them, and `nodeShape: 'pill'` for a
  board whose regions are places rather than spaces. Both default off, so
  Sweetlands' eighty-space board is unchanged. With bands each printed fact is
  said once and where it fits: the borough is the band, the faction is the
  region's colour, and how many live there is its one badge.
- **An action-bar button may stand for several moves.** `PromptAction` gained
  a `moves` variant: a verb with one listed move behind it sends on the press,
  and a verb with several opens the chooser that already existed for taps,
  showing the engine's own sentence for each. It is how a turn becomes eight
  verbs instead of nineteen sentences without anything being chosen for the
  player. When every move behind a verb answers one question the glue knows
  how to ask — upkeep's sixteen keep-and-release combinations — the verb asks
  that once instead of listing them.
- Two rules stayed in the engine rather than being copied here, both by adding
  a published fact: how many cards win the game (`reference_data.evidence`),
  and which location a Hacker hides in. Two more are open the same way —
  whether the table may count how many Locations a clue leaves standing (the
  engine's scoreboard already computes it), and a printed one-liner per Contact
  ability, which the engine publishes only as an id today.
- **Settled: Cybernoir's hideout is the Hacker's choice.** The engine used to
  pick it at session creation, because `createInitialState` auto-completed
  setup whenever both seats were *tracked* and Universe marks human seats
  `digital`, which the engine reads as tracked. Who holds the cards and who
  decides are different things. The engine now auto-completes only when the
  AI plays the Hacker, and names the chosen location in the Hacker's own view
  beside the three printed facts (the facts do not identify a place: Trailer
  Towers and Little Ghana share all three). Universe opens the setup phase
  with the whole city lit, names the tapped location back before anything is
  sent, marks the safehouse on the map for its owner, and tells the Detective
  to wait. This closes the "Settle this first" question in
  `docs/games/cybernoir-2127-build.md`; the engine naming it was that note's
  own recommendation, and Universe holds no second copy of the fact.
- The phone pass (M6).

## 16. Neither Guts nor Gears (decided 2026-09-23)

The design canvas is `docs/design/neither-guts-nor-gears/`; how its boards
become one client is `docs/design/SCREEN-ROUTING.md`. Decisions made before
building:

- **DECIDED: a bespoke screen inside the table.** The NGnG glue keeps a
  `plan()` for Watch and the move-menu fallback, and adds a React screen that
  replaces the board and bench: a pure `route(view, seat)`, client-side
  composer stages (Build → Payment → Place It), and an interrupt layer above
  them (access request, treaty response, battle defense). The top bar, log,
  playback, undo and the numbered move menu stay shared with every game.
- **DECIDED: Ink and Oil over Pressed.** Wizard seats read as inked pages,
  robot seats as machined parts, tokens follow their owner on every seat's
  screen, and the map stays one map. Done as tokens scoped to the NGnG table.
- **DECIDED: faction on the setup page; Leader draft and starting sites in
  the table.** The draft and the reverse-order starts are shared-pool picks
  in turn, so they are in-table pendings.
- **DECIDED: follow the engine where the canvas disagrees**
  (`DESIGN-ALIGNMENT.md` §3 in the engine): treaties break several at a time
  with a Done, one gate over a Shared Tactics partner's whole hand, no claim
  that a partner's commitment is visible, Detection as its own control beside
  the activation, and "request 1 of 2" on an access request.
- **DECIDED: what a screen may print.** State the client holds, printed card
  and rules text, the engine's reason an option is shut, and short how-to
  lines ("Click a hex to place it"). No design commentary, no strategy advice.
- **How the view's gaps are closed.** Pendings that publish `options` are read
  from them; pendings that publish only a `question` take their option set from
  the seat's legal moves. Map pieces come from `players[].units`, `heroes` and
  `committed_collectors` joined to `map.tiles` by coord, never from the
  `"Name (owner)"` strings. `active_action` is still the string
  `"kind by owner"`; one tested reader handles it until the engine publishes a
  structured field.

### Where NGnG stands (2026-09-23)

Built, in the build order of `SCREEN-ROUTING.md` §12:

1. **The shell.** The map (one map for every seat; pieces from the owners'
   own lists; tokens slide between hexes and fly in from their owner's
   supply), the action stack, the seats, the culture race, and the seat's
   faction board as a strip and a full sheet, in Ink or Oil.
2. **The router.** `route(view, seat, legalMoves)` is pure and tested
   against views the engine produced (`scripts/ngg-fixtures.mjs` plays seeded
   games and captures each decision; `scripts/ngg-fixtures-rare.mts` takes
   the rare ones from the engine's hand-built states). A route without a
   dedicated screen falls back to a chooser that lists the pending's options,
   shut ones struck through with the engine's reason.
3. **The purchase composer** (Build, Research, a second purchase, the
   economic spend): choose, pay, place; one move on the last press; the draft
   survives an interrupt. Access Request is the owner's interrupt, with the
   declared purchase and its queue position; the buyer sees the same terms.
4. **The battle**: Move Battle, Elara's spell, the secret commit and Shared
   Tactics, the Counter, the Extra, the activation ladder with Detection
   beside it, the Infiltrator, the defense (and the Spy Reveal) as an
   interrupt, Retreat, Rally.
5. **Everything else**: setup at the table, the Leader draft, starting
   sites, planning, Core reallocation, the draw (the Draw button sits in the
   decision that asks for it), the treaty offer as an interrupt, the
   break window, Diplomacy and the offer composer, hero claims, a reserved
   hero, the overlay, the spy, the end.

`/dev/ngg` (dev server only) draws any captured view as the deciding seat or
a watcher. `e2e/ngg.spec.ts` plays a live table through the screens alone.

The wizard seat's type, IM Fell English, is bundled (regular only; nothing
draws italic). Caveat, which the canvas uses only for margin notes, is not:
the screens draw no margin notes.

**Settled 2026-09-24, after play:** the seat's Ink or Oil covers the whole
table page below the top bar (the caption, log, sheets and buttons), not only the
NGnG panels; the top bar holds Zekel's own controls and keeps Zekel's look.
A glue may name a page theme (`themeFor`). The numbered move
list sits at the foot of the NGnG column instead of floating over the table.
The faction strip fills the page's bottom bar, so no empty bar is left. The
map has three zoom stops (Whole map, Board, Hex) and pans by dragging when
zoomed in; no free zoom. Each stop is a real step: Board is about twice the
whole map and Hex about four times.

**Settled 2026-09-24, second pass:** a map piece names itself on hover (what
it is, whose, its printed stats) and opens its details on a press wherever
its hex is not part of the current decision; on a lit hex a press is still
the decision. Pressing a seat in Seats opens that seat's faction board;
a rival's hand shows only card backs. The faction board counts each unit
type the seat owns. The strip shows Surfs and Subjects for a wizard seat
and free and used Cores for a robot seat. The Surf count and the Cores in
collectors need the engine's list of every owned collector (`collectors` in
the seat view), which is not on the engine's main yet; until it is, the
screen shows a dash, never a guessed number.

**Checked against engine 6864d16 (2026-09-24):** the engine's rules-recheck
fixes are on its main. What changed for the table: a seat's planned action
cards are face down to other seats (the view gives a count, and the seat's
own list apart, which the screen puts back on its own seat); every owned
collector is published, so Surf and Core counts are live; a robot collector
is an off-map piece that can hold a Core, and every robot seat is asked
about its Cores at each upkeep (the upkeep screen names collectors by type);
a tied initiative is its own move (`choose_initiative_order`); a Counter
target names who played the card and its batch. The engine now also gives
a reason for each blocked purchase in its grey list (`item`).

**Settled 2026-09-24: blocked purchases show with the engine's reason.** The
server keeps the engine's grey list on the deciding seat's payload
(`unavailable`: move type, optional item, reason; at most 100 entries of
bounded text, anything malformed dropped) and it reaches only that seat.
The Build, Research and second-purchase screens list what can be bought,
then every blocked unit, building, technology, battle card or Economic
victory struck through with the engine's own sentence. A struck line cannot
be picked. Nothing is worked out in Universe: a line appears only when the
engine names it.

**Settled 2026-09-24: a platform's Core is the buyer's choice.** When the
engine lists a platform both ways, with a Core from the reserve and with a
new Core bought with it (`core_pairing`), the Build screen asks which, under
the platform, with neither picked; the purchase cannot go on until the
person answers. With only one way listed there is nothing to ask. (A
platform always takes a Core when built, §7.7; only the Infiltrator needs
none.)

**Checked against engine b7cf17c (2026-09-25):** the culture target and
milestones now scale with the number of players (50 culture per player;
each two-player milestone times players ÷ 2, rounded up). The seat view
carries `culture_target`, and the catalogue gives both by player count; the
culture race reads them, falling back to an older engine's single values.
The engine's rebuilt AI plays the seeded capture games differently, so
views tests name heroes or items from are pinned. The engine's
new `random` AI level is not offered on the setup page.

**Settled 2026-09-25, after play:**
- The opening log entry lists what the engine logged while the table was
  set up (an AI seat drafting its Leader before any person moves), not only
  "The table is set." (at most 20 lines of bounded text; the engine's log is
  public by its contract).
- A game-drawn screen may put its standings in the side column above the log
  (`sideSlot`); NGnG puts Seats and the culture race there. The last move and
  the playback speed sit under them, just above the log. With
  the side column hidden, both return to where they were.
- When the engine says the resolving action is finished (`resolving_action.
  finished`, engine branch `claude/ngg-action-finished`), its owner sees
  "Your … action is done", any treaty offer, and End turn, not Skip.
- A treaty offer shows the proposer's faction mark and colour.
- An NGnG button's label wraps rather than spilling out of the button.
- Economic progress is tracked as collectors owned against the count the
  Economic spend takes (`economic_collectors`, 11): an ECON column in Seats
  for every seat, and on the seat's own strip (Surfs or Collectors, n/11).

**Settled 2026-09-25: the log shows key events in short lines.** The table's
log is the engine's own log, not one line per table event. The engine marks
the entries that matter at a glance with a short `headline` (purchases,
research, deaths and destruction, treaties, access answers, battles, battle
cards revealed, attacks, spells and saves, hero claims, setup picks, culture
income, action cards placed, played and skipped, the phase changes, the end)
and, for a line about one seat, that seat's reading (`subject_headline`,
"Your base at C4 was destroyed!") and whether it was a loss. Every move
returns the entries it produced (`log_entries`, engine branch
`claude/ngg-log-headlines`); the server keeps them with the event they belong
to (a public `log_entries` column, schema 5), so the log follows the replay
step by step. Each short line opens to the engine's full sentences for
everything that led up to it, payments included; the full summaries stay for
MCP play. A game whose engine marks no key entries keeps one line per event.

**Settled 2026-09-25: a battle card's price is shown, from the engine.** The
engine publishes what one battle card costs on a Research action and what
unlocks it (`battle_card_purchase`, engine branch `claude/ngg-battle-card-price`);
the faction board's Battle cards panel and the Research screen's battle card
line show it as resource chips ("+ either" ether or oil). Universe keeps no
copy of the price.

**Settled 2026-09-25: the faction board shows what is locked, and explains
each item.** The engine publishes, per seat, what it has not unlocked and what
it needs (`players[].locked`: units and technologies by printed name, treaty
formation, the battle-card purchase; engine branch `claude/ngg-locked-status`).
The board marks each unit and technology Locked (with the need) or Unlocked,
and says the same for treaties and battle cards. Pressing a unit, building,
technology or hero opens a card with everything the catalogue says about it
and where the seat stands. The payment stage's shortcut is "Choose for me".

**Checked against engine rulings #86–#97 (2026-09-25):**
- The Economic spend's collector count depends on the map (12 / 20 / 26 by
  layout, `economic_collectors_by_layout`); the ECON column, the strip and
  the Economic button read it for this table's layout.
- A technology may cost "+ either" one of two resources (the Extra action
  cards, ruling #86); the Research screen and the board show it as for a
  battle card.
- Action card copies are named by slot (base, hero extra, researched extra);
  the engine publishes each seat's copies (`action_card_slots`) and planning
  shows one card per copy and sends its slot. Technology types arrive named
  (`acquired_type_names`), the battle strategy card type included.
- The treaty income, tech targets, leader kills, unit stats and the smaller
  3-4 player map come from the engine's data and view as before.

**Settled 2026-09-25, after play:**
- The log drops the lines of moves an Undo took back (the undo event's
  rewind point), so it keeps its order.
- A finished action's button reads End action.
- Seats has a Treaties link: every standing treaty, who with whom, and its
  income.
- A seat that recruited a spy not yet publicly revealed or spent shows a
  spy mark (engine `unrevealed_spies`, branch `claude/ngg-spy-status`). A spy
  that ended with its hero's death still counts: that end is not announced,
  so the mark never names the hero.
- Movement lists one row per destination tile.
- Map pieces animate only when they move on the board: the motion root
  measures a piece inside a `data-flip-frame` (the NGnG map) in the frame's
  own units, so the map shifting or zooming on the page does not slide every
  piece, and a slide is the right length at any zoom.

**Settled 2026-09-26, after play:**
- An area attack names no target, so the attack screen offers it without a
  target row (it had shown an empty button).
- Seats has a Heroes link: every hero, one line of its ability (a click opens
  the rest), its battle stats (engine `heroes[].stats`; a held hero shows the
  stats the engine reads now, a Leader's bonus included), and who holds it.
- Seats shows each seat's leader kills as KILLS, against the kills a
  Military victory needs.
- A robot's Cores read fitted and spare everywhere, the faction board's
  numbers included.
- The Infiltrator Platform and the three Extra card researches use the marks
  of the piece and the action they give.
- An access request carries the asking seat's faction mark and colour, and
  every out-of-turn decision sits at the right of the table so the map (and
  the tile asked for) stays in view; on a narrow screen it centres.
- The game-over window shows the stat of the victory the engine names
  (leader kills, technology, collectors or culture) rather than always
  culture. A game without that hook keeps the engine's scores.
- A collector placed while paying is drawn dashed under its own id, so
  committing turns it solid where it stands. Before, the dashed marks
  vanished and every collector of the payment flew in again from the
  supply. (Collectors still leave the map at upkeep and fly in again when
  the next round's payment places them: that is the rule.)

**Checked against engine dd34645 (rulings #100-#107, 2026-09-26):**
- Dowser Wren Calloway gives a robot a free collector of its choice (#106):
  a new pending, `dowser_collector`, with its own screen (pick the type,
  then Take). Before, it fell through to a quiet table with nothing to press.
- Collector Optimizations (#102) lets two collectors share a tile: the map
  draws every collector on a tile, side by side.
- Haste (#101): the payment stage shows what the bank pays, and Commit
  follows the engine's answer, so a bank-only payment commits with nothing
  placed. A wizard's strip shows BANK while it holds anything.
- Core Integration (#103): the Build list prints the paired Core's price
  from the view (`paired_core_cost`); "+ Core, free" with the research.
- The engine's name Advanced Research Station maps to the designer's
  station mark.
- Engine changes for these, on branch `claude/ngg-haste-bank` (with the
  hero stats): the reach question counts a Haste Surf as two and adds the
  bank; the view carries `bank` and `paired_core_cost`; the Build menu
  prices the paired Core through one helper; and the view's technology
  target (26 wizard, 24 robot) and hero bonus (+3 each) match the victory
  check, which had said 22/18 and +1.
- Three starting Surfs, Envoy and the Wall's DEF 3 need nothing from
  Universe.

**Checked against engine 7c4f7d8 (rulings #108-#111, 2026-09-27):**
- Self Destruct (#111) is offered in the activation list by name, with the
  engine's sentence (which carries the damage) and a warning that it hits
  every side and loses the unit. A seat defending against the blast is told
  it is a Self Destruct (engine `self_destruct` in the defense context, on
  branch `claude/ngg-haste-bank`). Its research has a stand-in mark until
  the designer draws one.
- Culture back to 50 per player (#108), Enhance +2 (#109), bonus heroes +4
  (#110) and the robot target of 25 all come from the engine's data and
  view; nothing in Universe held those numbers.

**Settled 2026-09-29, after play:** every hero list says the same things.
The Leader draft, a milestone claim and the spy pick show a hero as the
Heroes list does: the recommended star, kind and species limit, battle
stats (the engine's live line for a held hero), and the ability on one
line; selecting a hero in a menu opens its whole ability, as a click does
in the list.

**Checked against engine 6307cd9 (rulings #112-#119, 2026-10-01):**
- The faction board's "up to N" reads each unit's limit from the view
  (`unit_limits`, engine branch `claude/ngg-view-limits`): robot collectors
  follow the map (#116), Surfs the spend (#115), the Core supply 15 plus the
  spend's extra, Subjects 10 (#118). It had printed the catalogue's fixed
  maximum (3 water collectors, 15 Cores), which the engine no longer enforces.
- Dowser now gives four free collectors (#117); a robot picks each in turn
  and the screen says how many are left (the pending's `remaining`).
- Treaty income per type (#112), bonus heroes +5 (#113), the Chronicler's +5
  (#114), the 3-4 player spend of 15 (#115) and culture 35 per player (#119)
  come from the engine's data and view; nothing in Universe held them.

**Settled 2026-10-01, after play:**
- A seat's supply (where its new pieces fly from) is marked once: the
  viewer's on their own strip, every other seat's in Seats. Both had carried
  it for the viewer, so the two slid toward each other on every move.
- A collector's motion id names its owner: two seats of one species each own
  a `surf-1` (or `water-collector-1`), and the shared id slid them between
  each other's tiles.
- The end-of-round treaty window's button reads Keep.
- A purchase draft belongs to one action (the round and the cards left on
  the stack), so a second Build in a round starts with nothing chosen.
- A hero's initials are the first letters of the last two words of its name,
  on the map and in the Heroes list alike; no two heroes share a pair (Envoy
  Sable Marrow is SM; Dr. Elayn Smyth stays ES).

**Checked against engine fd8fa28 (rulings #120-#121, 2026-10-01):** the
3-4 player Economic spend is 20 again (data). Detection is gone from both
species (#121): the battle screen's Detection panel and its routing are
removed; nothing else in Universe held it.

**Tech tree (2026-10-01).** Each faction board's header has a Tech tree link,
opening that seat's species tree as the canvas boards draw it (`Wizard Tech
Tree`, `Robot Tech Tree`): the base at the root, a trunk down the buildings,
and beside each building the units, research and abilities it opens, with
counts and the tech target at the top. It is built from the catalogue (a
unit's required building, a research's prerequisite, what unlocks treaties
and battle cards; a building that opens nothing else shows its own effect),
never from the boards' text, and ticks what the seat already has. An
opponent's board opens their tree.

**Checked against engine 632231e (2026-09-25):** Cultural victory is 25
culture per player (50 at two players to 150 at six) and the hero milestones
are shares of it. The culture race reads both from the engine, so nothing in
Universe changed; the test views are recaptured and the culture test reads
the target from the catalogue rather than a fixed 50 per player.

**Engine changes, on a branch not yet merged** (`claude/ngg-structured-view`
in the engine): `resolving_action { card_kind, owner }` beside the
`active_action` sentence; `battle.units[].ref`, the id battle moves name a
unit by; and build moves that name where the piece goes — one per owned base
for a unit, one per legal site for a new base, none at the base limit — so
the engine never picks the spawn for the player. Universe reads the new
fields first and falls back to what the current engine sends.

**Settled with the engine (2026-09-24), on the same engine branch:**

- **Collector reach.** The payment stage asks the engine a read-only
  question after every placement (`query_choice` "collector_reach", over the
  table socket, only for the seat's own purchase): where each collector in
  hand may go next, what the placements produce, whose consent they need,
  and whether they cover the purchase. The person places each collector;
  the engine's proposal is one press away, never pre-chosen; Commit opens
  only when the engine says the payment covers the cost.
- **Hero placement.** A claimed hero whose owner has two or more bases goes
  through the reserved-hero placement; with one base there is no choice.
- **Factions.** Each human picks their own at the table, in seat order; the
  setup page still assigns a host-and-AI table in one move.
- **New base sites** exclude any tile that already holds a base.
- **Pendings name what their screens show**: the treaty offer, the second
  purchase's kind, the spy's source (to its owner), the overlay's resources,
  the kind of win.
- **Engine bugs fixed**: a Counter with no target now resolves; a robot's
  Detection is listed when its carrier acts; finishing one seat's stack card
  no longer removes every seat's card of that kind (it had been silently
  skipping actions and turning face-down cards face up); the retreat menu now
  reads the retreat check instead of a copy of it.

- **A reserved hero** is placed as soon as its owner has a base: building a
  base asks where it goes, and the Build action resumes after (rules
  decision 2026-09-24; nothing is paid back for the rounds it waited).
- **Sentences a person reads name seats and tiles.** The engine's shut
  reasons and the move descriptions a screen prints use faction names and
  tile labels. Universe keeps its display swap (`ctx.say`) only as a
  fallback for older engine sentences.

## 17. Fractured Fist's arcade theme (decided 2026-09-29)

The design canvas is `docs/design/fractured-fist-arcade/`; what to build is
`docs/games/fractured-fist-arcade-build.md`.

- **The theme is the table's own.** The glue's `themeFor` returns
  `ff-theme` and `glue/ff/ff.css` scopes every rule under it. The stage is
  dark whatever the site's light or dark setting. Barlow Condensed is
  self-hosted beside the other fonts.
- **DECIDED: a game-drawn screen, not a new `TablePlan` field.** The owner
  chose this over the build notes' recommended `versus` field. `FfScreen`
  draws both fighters' plates at the top (stamina blocks and the misstep
  meter are the track primitive), the played rows, the strike gutter, the
  action bar and the bench; the cards are still the card and card-zone
  primitives, so every flight is the table's FLIP. `glue/ff/read.ts` is the
  one reading of the view that the screen and `plan()` share.
- **A screen can hand the table a batch.** `GameScreenProps` gains
  `onBatch`, so "Play all resources" goes through the table's own batch
  path (one tap per event, each only once the engine lists it).
- **The plan's side is empty.** The table draws a plan's side zones even
  beside a screen, so the supply is portalled into the side column by the
  screen itself, and drawn inline on the watch page, which has no slot.
- **The supply is a list.** `CardZoneData.mode` gains `list`, a Universe
  addition the engine ignores: each card drawn flat as one row (`CardRow`),
  the same part as the card, so a bought card still flies from its stack.
- **The card face.** `CardData` gains `value` (a resource's worth, opposite
  the cost). The glue sets `cost`, `value` and `artUrl` from the reference
  data and the card id; the 34 scenes are served from
  `public/cards/fractured-fist/<engine id>.svg`, and a test keeps them free
  of script, handlers and outside links. The corner colors are the glue's
  palette, which the table already publishes as CSS variables; the card
  primitive only gains a `data-color-key` attribute for the theme to read.
  The setup page's picker gains `art` and `corner` on an option.
- **The strike is an arena.** Both fighters face each other, both hits run
  at once, what got through is still `lane.through`; `STRIKE_BEATS`, the
  captions, pace, skip and replay are unchanged. Only Fractured Fist has a
  moment, so the overlay's old two-lane layout is gone rather than kept
  beside it.
- **A first-time rules lesson floats** over the right end of their row on
  this table, so the 1440 x 900 table never scrolls.
- **The watch page takes the game's theme too.** Without it the screen drew
  there unstyled. The watch page now applies `themeFor` for any game; a
  Neither Guts nor Gears watcher gets only the plain `ngg-theme` class,
  whose rules paint the same colors the page already had.

### The phone (build item 7, built 2026-10-02)

The boards are the six `Phone-*` files in the canvas folder. The acceptance
check is `e2e/fractured-fist-phone.spec.ts` at 390 x 844.

- **One test for "is this a phone", and only for a game that has a phone
  layout.** `table/phone.ts` answers it (narrower than 640 px). The glue opts
  in with `GlueModule.phone`; only Fractured Fist does. Every other game, and
  the watch page, keep the desktop table until the brief's phone pass.
- **The chrome stays the table's.** On a phone the top bar keeps the title,
  the round (`TablePlan.statusShort`, "R4") and the turn, and gains a menu
  button. The menu sheet holds what the top bar's buttons and the side
  column held: undo, rules, settings, share, the last move with pace and
  replay, the log, and leave. The side column is gone, so the screen gets no
  side slot and is told `phone`.
- **A tap on a card opens it up close; Play sends the listed move.**
  `CardZoneData.inspectable` (a Universe addition, like the map's) lets every
  face-up card report a tap, drawn as `zk-look`, not lit. The sheet's Play
  button is the move `moveForTap` finds, the same function a desktop tap
  uses; with no listed move there is no button. A refine says Remove. A lit
  supply row still buys on its tap.
- **The line under the card is the engine's own description** from the
  reference data. The board's sample sentence is not copied: it would be a
  rule written in Universe.
- **The Supply button is always in the phone's action bar,** in the
  Technique step and off turn too, so the supply is never out of reach.
  This is one more button than `Phone-Technique.dc.html` draws. The count
  ("7 to buy") shows only in your Channel step: the number of stacks the
  engine lists a `buy_card` for.
- **Short button words.** A prompt action may carry `short` ("To Channel",
  "All resources +3") for the phone's one row of buttons; the full label
  stays as the button's accessible name.
- **The numbered move menu is left off on a phone:** every listed move is a
  tap or a button there.
- **Sheets slide up from the bottom; only the dimming fades.** With reduced
  motion they fade. On a phone the strike draws above any open sheet, and a
  strike starting (or replayed) closes the menu.
- **The strike upright is styles only,** under `.table-shell.phone`:
  `StrikeOverlay`, `STRIKE_BEATS`, the captions, pace, skip and replay are
  the desktop's.
- **The hand fan** overlaps just enough to fit the bench's width, never
  showing less than 44 px of a card; past that the hand scrolls sideways.
  The board's slight rotation of the fan is not drawn.
- **Not covered:** a phone held sideways is wider than 640 px and gets the
  desktop table, which does not fit 844 x 390.
- **A sheet's ✕ sits in its corner on every Fractured Fist table.** The
  theme's buttons are positioned for their slanted box, which had pulled
  the ✕ into the flow over the title; one rule puts it back, desktop too.

## 18. Adventurer Olympics (decided 2026-09-30, not built)

The design canvas is `docs/design/adventurer-olympics/` (start with its
README); the rules are `docs/games/adventurer-olympics.md`. The engine game
is `src/games/adventurer-olympics/` in the engine repository, already
registered, with no hidden information.

- **The tile pattern is the engine's.** The tile across a side sits at
  `a + 2b` (`a`, `b` = the side's two hexes in the order N, NE, SE, S, SW,
  NW), so across SE–S it is `(1, 2)` in flat-top axial. The canvas drew the
  mirror; its two boards were moved to match. The client never computes a
  slot itself: it draws the placement options the engine lists.
- **Digital seats roll virtual dice with the Roll button; the rules doc is
  not changed for that.** Its §12 describes the physical table, and this
  plan's digital-seat rule (section 4, the Roll/Draw rule) already covers
  digital play.
- **Primitive-composed, with the game's theme.** Not a game-drawn screen.
  `themeFor` returns `ao-theme` (Fredoka inside the house frame, the canvas
  palette); the parts are primitives:

  | Part of the table | Primitive |
  | --- | --- |
  | The map: 7-hex tiles, lit hexes, standees, coins on hexes | `map`, in a new hex mode |
  | Companion, Dungeon, Little and Big decks; the tile stack | card zone, piles with counts only |
  | Face-up quests; the rune supply; the cards drawn in a test or Dungeon chain | card zone, rows |
  | A player's stats, companions, beaten monsters, runes | tableau (yours at the bottom, others on the bench) |
  | Coins left, steps left | pool |
  | Turn order 1–4 | track |
  | Dice | `Die` |

- **The map primitive gains a hex mode.** Flat-top hexes on axial
  coordinates, hexes grouped into tiles, lit and shut hexes, a standee
  sliding hex to hex, a coin dropping onto a hex, a tile flying in from the
  stack and turning in place. Two games now need hexes, so it lives in the
  primitive, taking the lessons of `glue/ngg/HexMap.tsx`. Converting an
  engine hex key to flat-top axial is `(q + r, -q)`: a change of drawing
  axes, not a rule.
- **One icon module**, generated from `AO-Icon.dc.html` by a script, the way
  `scripts/ngg-icons.mjs` generates the NGnG icons (into a zekel-games checkout, where the screen now lives; the script says how).
- **Exploring is one client stage.** Pick a lit slot, turn the tile, press
  Place: one `explore` move with a slot and a rotation, both always sent.

### Build order

Each step is done when its check passes.

1. **Engine changes** (below). Check: the engine's own tests.
2. **Icons, fixtures, `/dev/ao`.** Captured engine views for a turn, an
   explore, a Dungeon chain and the end; a dev page that draws any of them.
   Check: every fixture draws with no error.
3. **The hex mode.** Check: every hex the engine lists is drawn once, at the
   engine's position, for every fixture.
4. **The table from the view.** Decks, supply, quests, tableaux, bench, log.
   Check: the fixtures match the canvas's Main board.
5. **A turn.** Step, Draw, Roll, keep or return the card, stay and try again.
   Check: nothing is drawn or rolled until its button is pressed.
6. **Exploring,** a forced explore and the Dungeon Map card. Check: the
   placements offered are exactly the engine's.
7. **The Dungeon chain and "Any rune".** Which rune, from whom, or no.
   Check: declining draws again only when the player presses Draw.
8. **Turn order and the end.** The 2-dice roll and roll-offs, the AI
   slideshow, end-of-game quests and the result. Check: a full game against
   the AI in Playwright, and the agency test covers this game.

The phone pass (M6) must then include this table.

### What the engine needs to change or expose

1. **A Draw step the player presses.** Today, when the server owns the
   decks, the top card goes straight into the roll step as an icon triggers
   (`engine.ts` `openTestRoll`), each Dungeon "draw again" follows on its
   own, and a forced explore turns its tile over at the start of the turn.
   Each should wait on a pending that only `resolve_report` settles.
2. **Rotation required.** An omitted rotation is read as 0 (`index.ts`);
   it should be refused.
3. **The hexes of each placement option,** so the client draws the preview
   without working out the pattern.
4. **Reasons Explore is off** in `unavailable` (on a centre hex, no steps
   left, both slots taken, no tiles left).
5. **A headline on each log entry** for the AI slideshow's captions, and
   the individual dice rolled, not only the total.
6. **Running out of the 10 coins** is not handled. It needs the designer's
   ruling first.

### Still open

- The canvas has no setup screen (picking an adventurer and colour, the
  face-up quests) and no "last tile placed" banner.

### Where Adventurer Olympics stands (2026-09-30)

Built on branch `adventurer-olympics-table`; all eight steps have their
checks passing.

- **Engine.** Merged: the Draw step, required rotation, placement options,
  Explore reasons, dice and headlines (zekel #114); a digital seat offered
  only the Roll button (zekel #115); each player's stats and each tile's
  hexes in the view (zekel #116).
- **Decided while building.**
  - The map primitive's hex mode is shared (`MapData.hex`), with ghost and
    picked hexes and new hexes flying in from a named origin.
  - A choice the player puts together before sending (the slot and turn of a
    tile) lives in `GlueInput.ui`, changed only by `ui` action-bar buttons
    and `uiForSelect`; neither sends anything, and a new event clears it.
  - Draw and Roll stay the table's own button; in this theme it sticks to the
    foot of the board so it is never below the fold.
  - An AI seat the engine names only by its seat id is called by its colour.
  - Setup is the setup page (adventurer and colour) against the AI, and a
    form at the table when a friend is seated.
- **Checks.** `ao-glue.test.ts` on all 43 captured views (187 tests);
  `hexmap.test.tsx`; the web suite (576); `e2e/adventurer-olympics.spec.ts`,
  a full game against the AI in a browser.
- **Still open.**
  - The game is not on the storefront (`apps/server/src/storefront.ts`): a
    publishing decision.
  - The engine's first-encounter lesson "Real cards and dice: what the
    players report" appears at a digital table, where it does not apply.
  - Some engine summaries name the same seat two ways ("Ranger pressed
    Draw. Player 1 must recruit…").
  - Running out of the 10 coins still needs the designer's ruling.
  - Motion is the primitives' own (standees slide, coins drop, tiles fly from
    the stack); the canvas's per-beat captions for a test are not built.

### Adventurer Olympics becomes a game-drawn screen (decided 2026-09-30)

The table built from the generic layout had the canvas's colours but not its
layout, and the owner asked for it to match the design as closely as
possible. That reverses "primitive-composed, not a game-drawn screen" above,
the same call Fractured Fist's arcade theme made (§17).

- **`AoScreen` draws the table** (`glue/ao/`): the deck strip, the map with its
  legend and zoom, the test panel over the map, the seat's own board in the
  bench slot, and turn order, seats and quests in the side slot. The drawings
  stay the primitives' (the hex map, cards, dice), so every flight is still
  the table's FLIP.
- **`plan()` stays** for the title, the status line and the watch page.
- **Nothing about agency changes:** a tap sends a listed move through
  `onMove`, Draw and Roll are `onDraw`, and exploring is still put together
  on screen and sent with Place.
- **Coins left** needs the engine to publish the number of coins each colour
  has (a component count); asked for in the engine.
- **Built (2026-09-30).** `AoScreen` matches `Main.dc.html`'s layout: the deck
  strip, the map at the canvas's hex size with legend and zoom, the panels
  over the map (a test, exploring, "Any rune", turn order, setup), your
  board, and turn order, seats and quests in the side column. Shared
  additions: the map's `hex.maxRadius` and `hex.zoom`, a `has-art` mark on
  hexes, token pieces, and `GlueModule.placesCaption`. Checks:
  `ao-screen.test.tsx` and `ao-glue.test.ts` (196), the web suite, and the
  full-game browser spec against a live engine.
- **Closed the gaps (2026-09-30).** Seat rows carry the AI badge and what a
  seat stands on ("on the City"); quests show progress ("2 of 3 · closest:
  Blue") from the engine's `quests` (zekel #118), falling back to "Open"
  before it; hexes are drawn by hand (`MapData.hex.drawn`) with grass tufts;
  the top bar has the quest medal (`TablePlan.titleArt`) and "Your turn · 3
  steps left" (`GlueModule.yourTurnLabel`). By the owner's call the last
  move's card sits at the top of the side column, above turn order, instead
  of over the map; Stay, Explore and End turn share a grid so they always
  fit the board. The table tells a screen whether a seat is the AI
  (`GameScreenProps.seatKind`).

### The phone (built 2026-11-13, not yet reviewed or merged)

The boards are the eight `Phone-*` files in `docs/design/adventurer-olympics/`
(approved 2026-11-12); what to build is
`docs/games/adventurer-olympics-phone-build.md`. That guide was written
before the screen moved to zekel-games, so its paths under
`apps/web/src/glue/ao/` are now `packages/adventurer-olympics/src/glue/` in
zekel-games. The desktop table does not change.

- **Where the code is.** The phone layout is in zekel-games (`AoScreen.tsx`,
  `ao-screen.css`, `index.ts`). Universe changes three shared things:
  `GlueModule.captionInPhoneMenu` (glue-kit), the menu sheet honouring it
  (`Table.tsx`), and `MapData.hex.minRadius` (primitives). The Adventurer
  Olympics glue states `captionInPhoneMenu` and `minRadius` before the
  published `@zekel/glue-kit` and `@zekel/primitives` carry them; a table or
  primitives build without them ignores them. Both packages need a release
  before the glue can type them plainly.
- **The glue.** `phone: true`; `statusShort` is "R" and the round; on a phone
  `yourTurnLabel` is just "Your turn" (the steps are the pips).
- **The bottom of the screen.** The "You" row is one button ("Your
  adventurer, companions and quests") that opens the adventurer sheet: the
  table's `Sheet`, titled "Your adventurer", with tabs You, Everyone and
  Quests. You is your board's stats card and holdings, with "This turn": the
  step pips and your board's own hint, read from the view. The board's three
  lines about what a turn may do are left out: they restate rules, and the
  engine is their one source. Everyone and Quests are the side column's
  parts, drawn under `.ao-sheet-part` rather than `.ao-side`. The tabs follow
  the ARIA tabs pattern: one tab stop, the arrow keys, Home and End; all three
  panels are mounted and the two not shown are `hidden`. For that, the shared
  `Sheet` (glue-kit) now leaves controls with `tabindex="-1"` out of its focus
  trap and its first focus; before, Tab could leave the sheet past an
  unselected tab. Every game's sheets use the trap. The action row is the step pips,
  Explore and End turn; "Stay and try again" takes a row of its own above
  them when the engine lists it.
- **The opener is always there.** While a panel is up as a bottom sheet,
  the dock gives way, so the sheet's top carries a smaller "You" button that
  opens the adventurer sheet and holds your pile of kept cards. A watcher
  with no seat gets "Players and quests" (Everyone and Quests only), in the
  dock and at the sheet's top. Added after Codex's review: before, a watcher
  had no way to see the seats or the quests on a phone, and nobody could
  while a panel was up.
- **Hex size.** The boards' radius, 28 px (a hex 48 px tall), and never under
  26 px (45 px tall). The map primitive had a cap (`maxRadius`) but no
  floor, so a late-game map fitted into 390 px would have drawn hexes too
  small to tap. `hex.minRadius` is the floor: past it the map scrolls inside
  itself rather than shrink. The cost: Fit no longer fits a very large map
  whole.
- **The Key button** has the visible name "Key" (the spec asks for it) and
  "What the icons are" as its title; the board labelled it the other way.
- **The panels as bottom sheets.** A test or a roll (anyone's, as the desktop
  shows them) and your own exploring, "Any rune" and setup rise in the
  dock's place. The sheet rises by growing from about the dock's height to its
  own, so the map, which takes the height left, eases down with it; under
  reduced motion it fades instead. A test has the beats strip (Step,
  Draw, Roll, Result) and the tested icon picked out with a ring.
- **How a test went shows over the bottom of the map, with the dock back at
  once,** not in the sheet. On the real engine the roll and its result are one
  event, so this is the moment a kept card must fly; the "You" row carries a
  small pile with the flip ids of everything you keep (while the adventurer
  sheet is closed), and the card flies into it. The result's own copy of a
  card you keep has no flip id, so the card has one place to go; someone
  else's kept card has no pile on a phone, so it lands on the result's copy,
  as on a desktop. On a phone the result stays over the map even when the
  next panel is already up (a Dungeon's second fight, the roll for turn
  order), so that copy is always there. With Everyone or Quests showing in
  the adventurer sheet, your pile moves onto the You tab. The pile's marks are
  `data-flip-ghost`, and the motion root now flies such a mark over the
  table when it takes over a card's id, not only when it is new, so a sheet
  that scrolls cannot clip the flight (a change in Universe's primitives). A stat that
  changed glows in the row.
- **The caption** sits over the top of the map while the others play and
  gives way on your turn; the menu shows the last move whenever the game is
  on (`captionInPhoneMenu`).
- **The menu's log lines** are 44 px tall on this table only; the frame's log
  is shared, and the Fractured Fist and Cybernoir phone menus still have
  18 px lines.
- **A rules lesson** stays in the flow under the board (so it covers
  nothing), with 44 px buttons. It costs the map about 100 px until
  dismissed.
- **Changed in the spec.** `e2e/adventurer-olympics-phone.spec.ts` is the
  guide's spec with these changes. The game opens with the roll for turn
  order, in its own sheet, so the spec presses "Roll 2 dice" until the first
  turn with End turn before it checks the resting layout (the guide's spec
  checked it at the first "Your turn", which is that roll). On that first
  sheet it holds the sheet's animation at its start and end and checks the
  map is more than 40 px taller at the start. It steps onto a lit icon when
  there is one, else the first lit hex, instead of a random one. It checks
  touch targets and no scrolling in every state it meets (the turn-order
  sheet, each tab of the adventurer sheet, the menu, a test, both stages of
  exploring, "Any rune" if it comes up), the tabs from the keyboard (arrows,
  Home, Tab and Shift+Tab staying in the sheet), and that
  every glowing slot can be scrolled into the map and is 44 px tall. The
  engine still shuffles and rolls for real, so which states a game reaches
  varies; the unit tests cover every state on captured views. Not checked in
  a browser: the setup sheet (it appears at the table only with a friend
  seated), a forced explore, a Dungeon chain and the end screen.
- **Checks.** zekel-games: `ao-phone.test.tsx` (33) beside the existing AO
  tests, and its full suite. Universe: `table-phone-menu.test.tsx`, the new
  `minRadius` case in `hexmap.test.tsx`, the web suite, and the phone,
  desktop, Fractured Fist phone and Warble Way specs against a local engine
  serving zekel-games, with the local Adventurer Olympics build installed in
  place of the published one.
- **Release order (nothing is published yet).** Universe installs the
  published `@zekel/adventurer-olympics` 0.1.3, which has no phone layout, so
  the two halves reach production in this order:
  1. Merge the Universe half. With 0.1.3 installed nothing changes for this
     game (its glue does not say `phone`), and the new optional fields change
     nothing for the others.
  2. Merge the zekel-games half and publish `@zekel/adventurer-olympics`
     0.1.4 from it.
  3. In Universe, raise `apps/web`'s dependency to `^0.1.4`, refresh the
     lockfile, and run the phone and desktop specs on what is installed.

  Universe's own glue-kit and primitives ship inside Universe, so step 3
  needs no other release. glue-kit's next release (0.1.1) is shared with
  T44's frame changes; neither task bumps it alone. Publishing `@zekel/glue-kit` and
  `@zekel/primitives` is only so zekel-games can type the two new fields
  (and so its `/dev` pages honour `minRadius`). In the other order (0.1.4
  against a Universe without step 1) the phone layout works but the menu has
  no last move and hexes have no minimum size. Until step 3, the local check
  is: build zekel-games, and put that build of the package in place of the
  installed one in Universe's `node_modules` (renaming the original aside;
  pnpm's store links those files to other checkouts), then build the web app.
- **Still open.**
  - The engine's "Real cards and dice" lesson still appears at a digital
    table (above).
  - zekel-games' unit tests run against the published primitives, so they
    check the hex cap but not the floor; the floor is checked in Universe.


## 19. Sweetlands Imperium's candy theme (decided 2026-10-13)

The design canvas is `docs/design/sweetlands-candy/`; what to build is
`docs/games/sweetlands-candy-theme-build.md`.

- **The theme is the table's own.** `themeFor` returns `sl-theme` and
  `glue/sl/sl.css` scopes every rule under it. Sniglet is self-hosted. The
  wordmark keeps its green and its orange meeple.
- **DECIDED: a game-drawn screen.** The candy table's columns (players, board
  and hand, the turn panel) do not fit the bench layout, so `SlScreen` draws
  them, as Fractured Fist and Adventurer Olympics do. The board is drawn by
  hand on the printed 14 × 11 grid (`glue/sl/Board.tsx`); every piece carries
  a FLIP id, so moves are still the table's motion. The turn panel and the
  color guide sit in the side column, above the log; with the side column
  hidden they take a third column of the screen.
- **`plan()` stays** in the primitives' shape for the title, the status line,
  the watch page and the table-page tests. Its other seats, taxes and points
  ride on its board list, since the table draws a plan's side zones even
  beside a screen.
- **What the engine now publishes for the candy table** (zekel #131, merged
  2026-10-14): every listed play that moves a
  piece carries `landing` (`piece`, `from`, `to`, the `path` it passes, and
  both `stops` of a double card), the public view carries `last_battle` with
  each die's face, and the reference data carries `influence_cap`. The turn
  panel's numbered outlines, the battle dice and "N/5 influence" read these
  and show nothing in their place when they are absent; Universe never works
  a destination or a roll out for itself.
- **Battles.** A foe battle (the engine's description says the server rolls)
  asks for Roll with blank dice first; the Roll button sends the move. A
  knight battle starts with the action's own button, since the engine does
  not say beforehand whether one will happen. Either way the dice shown are
  the engine's, after the press.
- **How to play** (build item 8) is a sheet opened from a button at the top
  of the turn column (the table's top bar belongs to the table, not the
  game). It opens by itself the first time a seat sits at a Sweetlands table
  in a browser, remembered in that browser's localStorage only: a convenience,
  so a cleared or private browser shows it again. Its goals, points, points
  to win and die faces are the engine's reference data.
- **Motion** (build item 9). A piece hops space by space along the `landing`
  path of the move this seat chose, turning at the crossroads when the path
  does. Another seat's move, a capture sending a piece home and a treat card
  are one lifted arc from where the piece was to where it is, because the
  applied move the table receives does not carry its path; an engine field on
  the applied move would let those hop too. Your played card flies onto the
  discard pile; dealt cards fly from the deck; the dice tumble after Roll.
  Other seats' played cards are not shown, since the view does not say which
  card they played. Under reduced motion all of it becomes the table's fade.
- **Still open:** the Quiche (Nomads) pieces, home and off-board pool; the
  phone; dark mode. And an engine defect the panel cannot fix: when Red can
  capture, the engine picks the target itself (zekel `choices.ts`,
  "capture-target"), so the player is not asked which piece to take.

### The phone (T44, built 2026-11-15)

The boards are the five `Phone-*` files in `docs/design/sweetlands-candy/`;
what to build is `docs/games/sweetlands-phone-build.md`. The acceptance check
is `e2e/sweetlands-phone.spec.ts` at 390 x 844. The layout lives with the game
in zekel-games (`packages/sweetlands-imperium/src/glue/`) and ships as
`@zekel/sweetlands-imperium` 0.1.6; Universe uses it once that is published
and the lockfile moves to it.

- **The opt in and the top bar.** `sweetlandsGlue.phone` is set. The plan
  gives `titleShort` ("Sweetlands", a new optional `TablePlan` field) and
  `statusShort` ("R3", "Setup"). The turn pill stays the table's own label,
  on one line, giving way with an ellipsis.
- **A place in the menu for the screen.** `GameScreenProps.menuSlot` is a
  portal target at the top of the open phone menu, and `openMenu` opens it
  (glue-kit 0.1.1; both optional). The screen puts there what its side
  column holds on a desktop: a Players tab (each seat's card, the secret
  goals, each piece with a Find button that rings it and zooms to its land)
  and a How to play tab (moving by color, the six colors, how to win, and
  the whole page). The score chips open it on Players; the menu button on
  whichever tab was last open. Because the screen's part is portaled from
  the screen, React gives its key presses to the screen, not the Sheet; the
  table closes the menu on Escape from it with a native listener on the slot.
- **The board is never covered.** The menu sheet and the game's own choice
  sheets (the trade-in, a form such as the Cheesecake's "any treat") stop
  under the board (`--sl-under-board`, measured by the screen). The How to
  play page is the one full sheet, since nothing can be played while it is
  open. A battle takes the place of the turn panel and hand, never the board.
- **Zoom by land.** Five buttons: All, Yours and the other three lands. A
  land doubles the board on its middle and never shows past the board's
  edge; choosing a numbered option zooms to where the piece lands, the
  castle to All; putting the card back zooms out; a sent move keeps the zoom
  so the piece is seen landing.
- **A card's choices** are a two-column grid of 44 px buttons, each named by
  the engine's whole sentence, with the destination in a word; the board
  numbers the same options. The trade-in button moves from the hand's title
  row into the panel.
- **Still open:** an engine defect found by the acceptance run: the move list
  offers "Play green: move <piece> and take the green action", but the
  engine plays any green move with `takeAction` as "discard for unlimited
  plays, no move", so the player is told a piece moves and it does not. The
  spec avoids green cards until zekel-games fixes it.

## 20. Word Debauchee (decided 2026-11-09)

The design canvas is `docs/design/word-debauchee/` (start with its README). The
rules are the `@zekel/word-debauchee` package in zekel-games; the engine has
listed it since zekel #144 (merged 2026-11-09).

- **DECIDED: a game-drawn screen, one centered column.** `WdScreen`
  (`packages/word-debauchee/src/glue/` in zekel-games, installed here as `@zekel/word-debauchee/glue`) draws the seats, the clues, the letters laid down,
  the build area, the action row and the pool as a keyboard, in the brief's
  own look. There is no theme class and nothing in the side column; the
  table keeps its top bar, the caption, the log and playback. `plan()` still
  gives the title and the status line.
- **One screen per role, picked from the view.** The debauchee's seat gets
  the secret panel and its decisions (keep a word or draw three more, hide
  one clue, answer a judgment clue, lay down a letter); the guessers get the
  build area and the keyboard. Who is who comes from `round.debauchee`.
- **What Universe offers at setup.** The server always holds the tiles
  (`tiles: "server"`): players are in different places, and the engine needs
  it for AI guessers anyway. Letters come down every lap (`timer: "laps"`).
  The 30-second sand timer is not offered yet: under it the engine waits for
  someone to report `timer_out`, and the screen may only send a move a person
  pressed. The variants are Bribe, Open hand and, only when there is an AI
  seat, The House. The host names the first debauchee on the setup page when
  every seat is known; with a friend still to join, the table asks, as the
  engine's setup phase does. The number of rounds is the engine's.
- **Not offered: reporting a word said out loud.** Universe has no voice or
  chat at the table yet, so there is nothing to report. The burned words the
  view carries are still drawn under the build area.
- **Placing and moving.** A key picks a letter, a gap or "New row" picks
  where, and nothing is sent until Place or Move. A tile at the end of a row
  or in a new row is a listed move as it stands. A tile in the middle of a
  row, a move, and "Place and Check!" complete a listed move with the fields
  the engine's own moves name (`index`, `to_row`, `to_index`, `check`),
  through the table's form path, so agency holds. "Check!" is only ever sent
  with the tile that completes the row: the engine lists a later `check` to
  the player who just moved, but the table gives legal moves only to the seat
  whose turn it is.
- **No sum worked out here.** The engine publishes the scoring rule as a
  sentence, not a number, so the screen shows "A word pays its length − N"
  with N the view's `reveals_for_scoring`, and does not print what each row
  would pay. The canvas's per-row "pays 2" waits for the engine to publish it
  (see below).
- **Round end.** The engine starts the next round at once, so the result of
  the round just played (`last_round`: the word, who cracked it and with
  which word, each seat's payout) sits at the top of the screen until the
  next round's building starts. The game end is the table's end panel, with
  the per-round history on the screen behind it.
- **Motion.** A tile flies from its key to its spot, a returned tile flies
  back to its key, a letter the debauchee lays down flies from the pool to
  the row of letters, clue cards are dealt in, and the result card turns up.
  Under reduced motion each becomes the table's fade.
- **What the engine still needs to publish** (requests for zekel-games):
  what a row would pay if checked now (or the minimum payout as a number in
  the reference data), and the finished word's synonym list in `last_round`,
  which the canvas shows on the result card.
- **Still open:** the sand timer, the phone pass (the column already fits a
  phone, but the keys and gaps are under 44 px), dark mode, and whether
  Universe ever offers "use your own tiles". And answers to a judgment clue:
  Register takes only "formal", "everyday" or "slang", but the screen offers a
  free-text field and the engine refuses anything else with a notice. Buttons
  need the engine to list the allowed answers; reading them out of its prompt
  text would copy a rule.
- **Acceptance check.** A guest game against three AI seats at 1440 × 900,
  played through at least one round as a guesser and one as the debauchee,
  with the list of what each decision shows written down before the commit.

## 21. The admin page (decided 2026-10-16, built 2026-11-11)

A small internal page at `/admin` edits the storefront's database rows. The
choice between a headless CMS, a custom admin and plain row edits went to
plain row edits for launch; a CMS is the later step if designers ever edit
their own pages.

- **Who gets in.** A signed-in account whose sign-in email is listed in the
  server's `ADMIN_EMAILS` (comma-separated, set in the host's config). Empty
  means nobody. The server checks on every `/api/admin/*` request; the page
  only shows an Admin link in the navigation to those accounts.
- **What it edits.** A game's name, blurb, play time, tags, cover, cover
  focus, screenshots (in order, at most eight), designer, place among the
  featured, and public or unlisted. Designers' names, bios and portraits, and
  new designers. The updates that show on home and on each game's page:
  post, edit, remove.
- **What it does not edit.** Player counts and AI support come from the engine
  on every startup. No rule is ever edited here.
- **The database is the source.** The copy in `apps/server/src/storefront.ts`
  fills a row only when the row is new. An edit survives a restart and a
  deploy. A removed update keeps its row, marked removed, so the seed never
  posts it again.
- **Screenshots to start with.** Each Zekel game ships four, taken from real
  games against the AI at 1440 × 1080 and saved as 1200 × 900 WebP under
  `apps/web/public/art/screenshots/`. The seed puts them on a new row, and
  once on a row from before schema 8; after that the admin page owns them.
- **Images.** Uploaded from the page (PNG, JPEG or WebP, at most 1 MB, checked
  against the file's first bytes) and kept in the database, served at
  `/media/<id>`. An image field also takes a path under `/art/`. Links to
  other sites are refused: the page's security policy allows same-site
  images only, and the host's disk does not survive a deploy.
- **Featured.** Home shows the games with a featured place, lowest first;
  the places need not run 1, 2, 3. An empty place means not featured: the
  admin page's Unfeature button (or an emptied field) clears it at once,
  without Save, and writes only the place
  (`DELETE /api/admin/games/:id/featured`), so other edits in the form stay
  unsaved. Save and the clear never run at the same time: the page waits for
  the first to answer, and reads the games again, before it allows the
  other. With none set home draws no Featured row. A new database gives
  the first two games that have a designer places 1 and 2 when the catalog
  first fills, and schema 9 did the same once for a database with no place
  set; each runs in one transaction with the work around it, so a crash
  leaves no half-set places, and neither runs again after an admin has
  cleared the places (T47: home used to fall back to those two, which put
  an unfeatured game back).
- **News** is the designers' updates; there is no separate news table.
- **Every edit is logged** with the admin's account id and what changed.
- **Still open:** cleaning up uploaded images nothing points at any more.
  The navigation bar at phone width is fixed; see §22.

## 22. The site pages on a phone (built 2026-11-11)

The first piece of M6: every page outside a game's table fits 390 px wide.
The tables are not part of it; each game keeps its own phone layout (only
Fractured Fist has one) until its turn in M6. The canvas draws no phone
pages, so the layout below follows the brief's phone rules and the desktop
look. The check is `e2e/pages-phone.spec.ts` at 390 x 844.

- **One line for "phone": narrower than 640 px**, the same as
  `table/phone.ts`. All the rules are one block at the end of `app.css`,
  scoped to the bar and `.page`, so no table screen changes.
- **The bar takes three rows:** the wordmark and your avatar (or Sign in);
  Browse, My tables and Designers; then search across the full width. Your
  name is hidden on screen but kept for screen readers. Nothing goes behind
  a menu button.
- **Gutters are 16 px, columns stack:** featured, the designer's games, My
  tables and the profile's side column go to one column; newest stays two
  across; setup's option cards go two across; a devlog's date sits above
  its entry.
- **A thumb's targets are at least 44 px:** the bar's links, seat and level
  buttons, the player stepper, small buttons, fields and the back link.
  Links inside a sentence and the radio inside an option card (the card is
  the target) are left as they are. Fields use 16 px text so a phone does
  not zoom in on focus.
- **Not covered:** `/admin` was not checked on a phone; the `/gallery`
  parts sheet fits across but its parts keep their own sizes. A phone held
  sideways (wider than 640 px) gets the desktop pages.

**The table shell on a phone (2026-11-12).** A phone audit of the seven
launch games on production found three things the shell itself got wrong in
every game with a phone layout. All three are rules under
`.table-shell.phone`; the desktop table is unchanged. The check is
`e2e/phone-table-fixes.spec.ts`, which fails on the code before the change.

- **The turn pill says the whole instruction.** It was cut to one line with
  an ellipsis ("Your turn · play three c…"); it now takes up to two lines in
  smaller type inside the 54 px bar.
- **The rules lesson leaves the board its room.** More and Got it sit on the
  title's row at 44 px, and the first sentence keeps to two lines until More
  opens the rest. The lesson still shows its first sentence, as on desktop.
- **The engine's move list is thumb-sized:** every row and its summary at
  least 44 px tall (they were 24 px).

**Second pass (2026-12-16)**, from a review of the first and a new phone
audit. Same scope, same spec.

- **No lesson loses its end.** A long single sentence was cut at two lines
  with no More to open it. The lesson now measures its own words and offers
  More whenever they are cut, as well as when there is a second sentence.
- **An empty bench takes no room.** Cybernoir keeps the hand in the column on
  a phone, and the empty bench left a strip 176 px tall under the turn
  buttons.
- **More thumb-sized parts:** a form's answers (20 px before), the pace and
  replay buttons wherever a game puts the last move (30 to 32 px), rows of
  cards drawn as a list (38 px), and setup's shortcut buttons such as
  Fractured Fist's "Use the default seven" (32 px).
- **The turn pill still stops at two lines.** The games' own labels are
  short (about 30 characters at most); the spec measures one of them. "Waiting
  on" a player with a very long name may be cut.
- **In the game packages:** Warble Way's own 40 px buttons, and Word
  Debauchee's 8 px gap between placed tiles and its clue values that broke in
  the middle of a word, are fixed in `@zekel/warble-way-galaxy` 0.1.7 and
  `@zekel/word-debauchee` 0.1.2. A clue a person typed with a word too long for
  a third of the row gets a whole row, so the word is not cut; the Word
  Debauchee spec plays two short games with such answers.

**Whole games on a phone.** `e2e/word-debauchee-phone.spec.ts`,
`e2e/warble-way-phone.spec.ts` and `e2e/cybernoir-phone.spec.ts` each play one
game at 390 x 844 with touch, against a real engine, to the end screen. The
first two also check the fixes above, so they need those package versions and
fail on older ones. The squares of Warble Way's ruin map stay under 44 px: the
whole map has to fit the phone's width.

**The phone audit, run again (2026-12-15).** All seven games have a phone
layout on the live site and can be played there. The report, what is left to
fix per game, and the screenshots are in
`docs/audits/2026-12-15-phone/README.md`. To run it on any server, use
`e2e/phone-audit.config.ts`; it is not part of `pnpm test:e2e`.

## 23. Site analytics (decided 2026-10-16 and 2026-11-11, built 2026-11-11)

Launch task T07, first half. Decision D4 (2026-10-16): one PostHog project for
the whole site, with the game told apart by an event property.

- **Off unless the host turns it on.** `POSTHOG_KEY` (the project key,
  `phc_...`) in the host's config turns it on; `POSTHOG_HOST` is optional and
  defaults to `https://us.i.posthog.com`. The server checks both at startup
  and hands them to the page at `GET /api/config`. With no key the page never
  downloads PostHog. Local development leaves them empty.
- **Only what Universe sends by hand** (decided 2026-11-11). No click
  tracking, page-leave, heatmaps, session recordings, surveys, page
  performance or error reports, no feature-flag call, and no script from
  PostHog's servers. The page policy gains the PostHog host in `connect-src`
  only; `script-src` stays `'self'`.
- **What is sent.** A pageview per route change. The app's own events:
  `guest_started`, `sign_in_link_requested` (email), `sign_in_started`
  (Discord or Google), `signed_in` (email or oauth), `signed_out`,
  `table_created` and `game_started` (game, mode, seat counts, table id),
  `game_finished` (the same, counted once by the page that saw the game end),
  `invite_sent` (to an email or a friend, never the address),
  `invite_accepted`, `friend_request_sent`. Names and emails never.
- **Game-specific events wait for T02** (decided 2026-11-11): each game's own
  events come with its drawing code once that lives in zekel-games.
- **URLs lose their query and fragment** before an event leaves the browser
  (the sign-in link's token rides in the fragment), in event and person
  fields alike.
- **People.** A signed-in player is known by account id only; a guest stays
  anonymous (`person_profiles: identified_only`). Signing out starts a fresh
  anonymous visitor. Do Not Track is respected. PostHog keeps its visitor id
  in browser storage, not a cookie.
- **Still open:** a consent notice, if one is wanted, before any tracking
  beyond this; a same-site path for events so ad blockers do not drop them;
  the weekly digest (T08) once events have settled.
