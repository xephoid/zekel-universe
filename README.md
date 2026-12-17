# Zekel Universe

A website where people play board games in the browser against AI opponents or with friends, and where independent game designers share their games so people will play them.

The games are run by a separate rules engine, zekel. Universe draws the table, moves the pieces, and talks to the player. It never decides a rule.

## What works today (v0, milestones M0 to M5)

The home page has featured and newest games, the designers' updates in one
feed, and browsing by player count, play time and tag with search. A game
page carries the designer's devlog and a link to the rules as the engine
states them; each designer has a profile. Any table has a share link that
lets anyone watch it: the engine's public view, whose turn it is, and the
log, with no seat and no way to act. My tables lists every table of yours,
and a table you host alone can be deleted there. The setup screen asks
every one of the game's own choices the host may make, factions and foe
and character included, before the table starts.

A guest opens a game page, presses Play now, makes the game's own setup
choices, and plays a complete game of Fractured Fist against the AI in the
browser: legal moves light up the parts they touch, the numbered move menu is
always there as a fallback, AI turns play back as a paced slideshow with
replay and undo, rules lessons appear the first time a rule matters, and the
end screen shows the result over the final table. Sweetlands Imperium plays
on its 80-space board with the faction portraits and treat art, and Warble
Way Galaxy runs its season solo: every setup choice is asked in a form, a
tap that could mean several moves asks which, and every die and every card
waits for the Roll or Draw button. Neither Guts nor Gears draws its own
table: a hex map, the action stack and each seat's faction board, with one
screen per decision the rules give a player, from the Leader draft through
purchases, secret battle cards and treaties. Signed-in players open
tables with friends by link, invite, or friends list, and play live with
each browser receiving only its own seat's private state, or by turns: the
table starts itself when its seats fill, a player who is away when their
turn comes gets one email, My tables on the home page brings them back, and
a table picks up where it was after a reload or a server restart. See [the
implementation plan](docs/implementation-plan.md) for the milestones and
[the implementation issues](implementation-issues.md) for the review that
drove the first pass.

## Getting started

The code is one pnpm workspace: `apps/server` (the API and websockets, the
engine's only client), `apps/web` (React + Vite), and `packages/` (shared
types, the engine client, and the four packages published on npm under the
`@zekel` scope for game authors: the game wire types, the design tokens, the
eight primitives, and the rules a game's drawing code follows).

You need Node 22 or newer, pnpm 10, and a checkout of the zekel engine next
to this repository:

```text
code/
  zekel/            <- the engine (build it: pnpm install && pnpm build)
  zekel-universe/   <- this repo
```

Run the engine in HTTP mode with its SQLite session store from the engine
checkout (pick any long random string as the token):

```sh
SESSION_STORE=sqlite MCP_TRANSPORT=http PORT=8787 MCP_BEARER_TOKEN=<token> node dist/index.js
```

Then, in this repository:

```sh
pnpm install
cp .env.example .env     # set ENGINE_TOKEN to the same token; any random SECRET_KEY
pnpm dev                 # builds the packages, then runs the server and the web app
```

Open http://localhost:5173. The server listens on the `PORT` from `.env`
(8788 by default) on 127.0.0.1 only (set `HOST` to change that) with a local SQLite file, prints sign-in links to its log
instead of emailing them, and the Vite dev server proxies `/api` and the
socket to it. The primitives gallery is at `/gallery`.

Useful commands:

```sh
pnpm typecheck           # every package
pnpm test                # unit and integration tests against a scripted fake engine
pnpm build               # packages, the server, and the web app
pnpm start               # the built server, which also serves the built web app
pnpm test:e2e            # the browser specs against a running server (BASE_URL, default :8788)
```

The engine-client contract tests run against a live engine when `ENGINE_URL`
and `ENGINE_TOKEN` are set; the Postgres schema test runs when
`TEST_DATABASE_URL` points at a Postgres database. The browser specs that
sign in read the console mailer's outbox, so start the server they run
against with `E2E_TEST_OUTBOX=1` (never in production; the server refuses).
The by-turns spec waits for the nudge email, so that server also needs
`TURN_NUDGE_DELAY_MS=0` and `TURN_NUDGE_SWEEP_MS=1000`, as CI sets them.

The engine listens on every network interface. To keep a test engine on this
machine only, load `e2e/loopback-only.cjs` from this repository first. With
the games in a [zekel-games](https://github.com/xephoid/zekel-games) checkout,
run there, after `pnpm install && pnpm build`:

```sh
SESSION_STORE=memory MCP_TRANSPORT=http PORT=8787 MCP_BEARER_TOKEN=<token> \
  node --require <path to zekel-universe>/e2e/loopback-only.cjs examples/serve.mjs
```

Start it before the server, which reads the list of games once, as it starts.
Its log line still says `0.0.0.0`; that text is fixed. `netstat -an` shows the
real address, `127.0.0.1:8787`.

## The full stack in Docker

With the engine checkout beside this repository and Docker running:

```sh
cp .env.example .env     # fill in ENGINE_TOKEN, SECRET_KEY, POSTGRES_PASSWORD
docker compose -f infra/docker-compose.yml up --build
```

- Engine: http://localhost:8787, health at `/healthz`
- Server (site and API, production build, Postgres): http://localhost:8788

## Production

The server is a plain Node process (`node apps/server/dist/index.js`) that
serves the built web app and refuses to start without `SECRET_KEY`,
`ENGINE_TOKEN`, `ENGINE_URL`, `APP_ORIGIN`, and a Postgres `DATABASE_URL`.
Set `RESEND_API_KEY` to send sign-in links by email. Staging is the existing
ngrok deployment. Render is for production only, created at launch from
[`render.yaml`](render.yaml) once the staging checks pass; the steps are in
[docs/deploy-render.md](docs/deploy-render.md). The server can also take the
engine as `ENGINE_HOSTPORT` (host:port) instead of `ENGINE_URL`, and behind
Render reads the client address from `CLIENT_IP_HEADER=cf-connecting-ip`.

## Security during development

Use [the security check playbook](security-check-playbook.md) for checks on each
development change, weekly development reviews, milestone reviews, and release
checks. It gives an LLM concrete test procedures, expected outcomes, and a report
format. See [implementation issues](implementation-issues.md) for the initial
implementation review; recheck each finding against current code. Reports
live in `docs/security-reviews/`.

## Design documents

This repository also holds the design work:

- `docs/design-brief.md` — the design brief and the decisions made so far
- `docs/implementation-plan.md` — the build plan, milestones, and the decisions made while building
- `docs/games/` — a designer's reference for each of the first four games
- `docs/design/` — the design canvas working files
- `docs/brand/` — the wordmark

Licensed under Apache 2.0. See `LICENSE`.
