// A game's code is fetched when a page needs it (glue/index.ts). Until it is
// here nothing may be drawn or started without it: setup would open a table
// without asking the game's own choices, and a table would show raw data and
// skip the strike. When it cannot be fetched the page says so. Two games are
// held back here until the test lets them go, and one never arrives.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import type { GameCatalogEntry } from '@universe/shared';
import { useFakeSocket } from '../socket';
import { SessionProvider } from '../session';
import { GAME_LOAD_FAILED, glueFor, loadGame } from '../glue';
import { HomePage } from '../pages/Home';
import { LoadFailedPage } from '../pages/LoadFailed';
import { RulesPage } from '../pages/Rules';
import { SetupPage } from '../pages/Setup';
import { TablePage } from '../pages/Table';
import { WatchPage } from '../pages/Watch';
import { CN_REFERENCE } from './fixtures/installed/cybernoir-2127';
import { ev } from './fixtures';

const held = vi.hoisted(() => {
  const gate = () => { let open = () => {}; const opened = new Promise<void>((r) => { open = r; }); return { opened, open: () => open() }; };
  return { ff: gate(), cn: gate(), fetched: { cn: 0 } };
});
vi.mock('@zekel/fractured-fist/glue', async (original) => { await held.ff.opened; return await original(); });
vi.mock('@zekel/cybernoir-2127/glue', async (original) => { held.fetched.cn++; await held.cn.opened; return await original(); });
vi.mock('@zekel/word-debauchee/glue', () => { throw new Error('no connection'); });

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const game = (id: string, name: string): GameCatalogEntry => ({
  engineGameId: id, name, designerName: 'Zekel Games', playerCount: '2', minPlayers: 2, maxPlayers: 2, supportsAi: true,
  playTime: '', tags: [], coverImage: null, coverFocus: null, description: '', rulesUrl: null, visibility: 'public',
  designerSlug: 'zekel-games', screenshots: [], featuredRank: null,
});
const NAMES: Record<string, string> = { 'fractured-fist': 'Fractured Fist', 'cybernoir-2127': 'Cybernoir 2127', 'word-debauchee': 'Word Debauchee' };
const VIEW = { secret_marker: 'raw data' };

/** The server, with table t-<game id> for each game. */
function fakeFetch(url: string): Promise<Response> {
  if (url === '/api/me') return json({ user: null, guest: { id: 'g', displayName: 'Guest', upgradedToUserId: null } });
  const reference = /^\/api\/games\/([^/]+)\/reference$/.exec(url)?.[1];
  if (reference === 'cybernoir-2127') return json(CN_REFERENCE);
  if (reference) return json({ gameId: reference, rules: 'The plain rules.', moveSchema: {}, optionsSchema: {}, referenceData: {} });
  const one = /^\/api\/games\/([^/]+)$/.exec(url)?.[1];
  if (one) return json({ game: game(one, NAMES[one]!) });
  const at = /^\/api\/tables\/t-([^/]+?)(\/watch|\/events.*|\/history)?$/.exec(url);
  if (at) {
    const table = { id: `t-${at[1]}`, gameId: at[1], gameName: NAMES[at[1]!], mode: 'live', status: 'playing', createdAt: '', finishedAt: null, hostIsMe: true, nextActorPosition: 0, waitingOnMe: true, result: null };
    const seats = [{ position: 0, kind: 'human', aiDifficulty: null, ready: true, mine: true, taken: true, displayName: 'Guest' }];
    if (at[2] === '/watch') return json({ table, seats, view: VIEW, seq: 1, log: [] });
    if (at[2]) return json({ events: [ev(1, 'The table is set.', { view: VIEW })] });
    return json({ table, seats, mySeats: [0] });
  }
  return json({ error: 'not_found' }, 404);
}

class FakeSocket {
  connected = true;
  joined = 0;
  on() { return this; }
  off() { return this; }
  timeout() { return this; }
  emit(event: string, _payload: unknown, ack?: (...a: unknown[]) => void) {
    if (event === 'join_table') { this.joined++; ack?.({ ok: true, seats: [0], status: 'playing' }); }
    return this;
  }
}

function open(path: string) {
  return render(
    <SessionProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/games/:id/setup" element={<SetupPage />} />
          <Route path="/games/:id/rules" element={<RulesPage />} />
          <Route path="/table/:id" element={<TablePage />} />
          <Route path="/table/:id/watch" element={<WatchPage />} />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
}

let socket: FakeSocket;
beforeEach(() => {
  socket = new FakeSocket();
  useFakeSocket(socket as never);
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => fakeFetch(String(input))));
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); useFakeSocket(null); });

/** Long enough for every answer the page asked for to arrive and be drawn. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

describe('while a game\'s code is on its way', () => {
  it('setup cannot start the game until it is here', async () => {
    open('/games/cybernoir-2127/setup');
    await screen.findAllByText('Cybernoir 2127', { exact: false });
    await settle();
    const start = screen.getByRole('button', { name: 'Start the game' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(screen.getByText('Loading the game…')).toBeDefined();

    await act(async () => { held.cn.open(); await loadGame('cybernoir-2127'); });
    await waitFor(() => expect(start.disabled).toBe(false)); // it has no choices of its own to ask
    // The page and the test both asked for it; it was fetched once.
    expect(held.fetched.cn).toBe(1);
  });

  it('the table plays nothing and shows no raw data, then joins once it is here', async () => {
    const { container } = open('/table/t-fractured-fist');
    await waitFor(() => expect(container.querySelector('.title')?.textContent).toBe('Fractured Fist'));
    await settle();
    expect(socket.joined).toBe(0);
    expect(container.textContent).not.toContain('secret_marker');
    expect(container.textContent).not.toContain('The table is set.');

    await act(async () => { held.ff.open(); await loadGame('fractured-fist'); });
    await waitFor(() => expect(socket.joined).toBe(1));
    expect(glueFor('fractured-fist')).not.toBeNull();
  });
});

describe('when a game\'s code cannot be fetched', () => {
  it('setup says so and cannot start', async () => {
    open('/games/word-debauchee/setup');
    expect((await screen.findByRole('alert')).textContent).toBe(GAME_LOAD_FAILED);
    expect((screen.getByRole('button', { name: 'Start the game' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(['/table/t-word-debauchee', '/table/t-word-debauchee/watch'])('%s says so and shows no raw data', async (path) => {
    const { container } = open(path);
    expect((await screen.findByRole('alert')).textContent).toBe(GAME_LOAD_FAILED);
    expect(container.textContent).not.toContain('secret_marker');
    expect(socket.joined).toBe(0);
  });

  it('the rules page shows the plain rules', async () => {
    open('/games/word-debauchee/rules');
    await screen.findByText('The plain rules.');
  });

  it('a later ask tries again', async () => {
    await expect(loadGame('word-debauchee')).rejects.toThrow();
    await expect(loadGame('word-debauchee')).rejects.toThrow();
    expect(glueFor('word-debauchee')).toBeNull();
  });
});

describe('the rest', () => {
  it('a game with no screen here has nothing to fetch, whatever its name', async () => {
    for (const id of ['no-such-game', 'constructor', 'toString']) {
      await loadGame(id);
      expect(glueFor(id)).toBeNull();
    }
  });

  it('a page that cannot be fetched offers a reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The router builds a Request, and Node's refuses jsdom's AbortSignal.
    vi.stubGlobal('Request', class { method = 'GET'; signal: unknown; constructor(public url: string, init?: { signal?: unknown }) { this.signal = init?.signal; } });
    const router = createMemoryRouter([
      { errorElement: <LoadFailedPage />, children: [{ path: '/', lazy: () => Promise.reject(new Error('gone after an update')) }] },
    ]);
    render(<RouterProvider router={router} />);
    await screen.findByRole('heading', { name: 'This page did not load' });
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeDefined();
  });

  it('home says it is loading, not that there are no games, until the server answers', async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => (String(input) === '/api/games' ? new Promise<Response>((r) => { answer = r; }) : fakeFetch(String(input)))));
    render(<SessionProvider><MemoryRouter><HomePage /></MemoryRouter></SessionProvider>);
    await settle();
    expect(screen.getByText('Loading…')).toBeDefined();
    expect(screen.queryByText('No games yet.')).toBeNull();
    await act(async () => { answer(await json({ games: [] })); });
    await screen.findByText('No games yet.');
    expect(screen.queryByText('Loading…')).toBeNull();
  });
});
