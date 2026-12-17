// Featured games (T47): home shows only the games with a featured place,
// lowest first, and draws no Featured row when none has one; the admin page
// takes a game's place away at once (the Unfeature button, or an emptied
// field) without saving the rest of the form.

import { describe, expect, it, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { GameCatalogEntry } from '@universe/shared';
import { SessionProvider } from '../session';
import { HomePage, featuredGames } from '../pages/Home';
import { AdminPage } from '../pages/Admin';

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const GUEST = { user: null, guest: { id: 'g', displayName: 'Guest', upgradedToUserId: null } };

const game = (id: string, name: string, featuredRank: number | null, over: Partial<GameCatalogEntry> = {}): GameCatalogEntry => ({
  engineGameId: id, name, designerName: 'Zekel Games', playerCount: '2', minPlayers: 2, maxPlayers: 2, supportsAi: true,
  playTime: '', tags: [], coverImage: null, coverFocus: null, description: '', rulesUrl: null, visibility: 'public',
  designerSlug: 'zekel-games', screenshots: [], featuredRank, ...over,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('featuredGames', () => {
  it('lists only games with a place, lowest first, and keeps the order when a place in the middle is gone', () => {
    const games = [game('a', 'Alpha', 3), game('b', 'Bravo', null), game('c', 'Charlie', 1), game('d', 'Delta', 5)];
    expect(featuredGames(games).map((g) => g.engineGameId)).toEqual(['c', 'a', 'd']);
    // Unfeature the one in place 3: the others keep their order, places 1 and 5.
    games[0] = { ...games[0]!, featuredRank: null };
    expect(featuredGames(games).map((g) => g.engineGameId)).toEqual(['c', 'd']);
  });

  it('breaks a tie by name', () => {
    expect(featuredGames([game('z', 'Zed', 1), game('y', 'Yak', 1)]).map((g) => g.name)).toEqual(['Yak', 'Zed']);
  });
});

function renderHome(games: GameCatalogEntry[]) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/me') return json(GUEST);
    if (url === '/api/games') return json({ games });
    if (url.startsWith('/api/updates')) return json({ updates: [] });
    if (url === '/api/my-tables') return json({ tables: [] });
    return json({ error: 'not_found' }, 404);
  }));
  return render(<SessionProvider><MemoryRouter><HomePage /></MemoryRouter></SessionProvider>);
}

describe('home', () => {
  it('shows only the featured games in the Featured row, in their order', async () => {
    const { container } = renderHome([game('ff', 'Fractured Fist', 2), game('cn', 'Cybernoir 2127', null), game('ww', 'Warble Way Galaxy', 1)]);
    await screen.findByRole('heading', { name: 'Featured' });
    const row = container.querySelector('.featured-grid') as HTMLElement;
    expect([...row.querySelectorAll('.card-title')].map((t) => t.textContent)).toEqual(['Warble Way Galaxy', 'Fractured Fist']);
    expect(within(row).queryByText('Cybernoir 2127')).toBeNull();
  });

  it('draws no Featured row once the last featured game is unfeatured, and no stand-ins', async () => {
    renderHome([game('ff', 'Fractured Fist', null), game('cn', 'Cybernoir 2127', null)]);
    await screen.findByRole('heading', { name: 'Newest' });
    await screen.findAllByText('Fractured Fist');
    expect(screen.queryByRole('heading', { name: 'Featured' })).toBeNull();
  });
});

describe('the admin page', () => {
  type Call = { method: string; url: string; body?: { featuredRank: number | null; name: string } };
  function renderAdmin(calls: Call[], opts: { failClear?: boolean; hold?: (what: 'PUT' | 'DELETE' | 'read') => Promise<void> } = {}) {
    const hold = opts.hold ?? (() => Promise.resolve());
    let games = [game('ff', 'Fractured Fist', 1), game('cn', 'Cybernoir 2127', 2)];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/me') return json({ user: { id: 'u', displayName: 'Boss', avatarUrl: null, bio: null, createdAt: '' }, guest: null, isAdmin: true });
      if (url === '/api/admin/content') { await hold('read'); return json({ games, designers: [{ slug: 'zekel-games', name: 'Zekel Games', bio: '', avatarImage: null }], updates: [] }); }
      const featured = /^\/api\/admin\/games\/([^/]+)\/featured$/.exec(url);
      if (featured && method === 'DELETE') {
        calls.push({ method, url });
        await hold('DELETE');
        if (opts.failClear) return json({ error: 'server_error', message: 'Something went wrong on the server.' }, 500);
        games = games.map((g) => (g.engineGameId === featured[1] ? { ...g, featuredRank: null } : g));
        return json({ ok: true });
      }
      if (url.startsWith('/api/admin/games/') && method === 'PUT') {
        const body = JSON.parse(String(init!.body));
        calls.push({ method, url, body });
        await hold('PUT');
        const id = decodeURIComponent(url.split('/').pop()!);
        games = games.map((g) => (g.engineGameId === id ? { ...g, name: body.name, featuredRank: body.featuredRank } : g));
        return json({ ok: true });
      }
      return json({ error: 'not_found' }, 404);
    }));
    return render(<SessionProvider><MemoryRouter><AdminPage /></MemoryRouter></SessionProvider>);
  }
  const listRow = (name: string) => screen.getAllByRole('button').find((b) => b.textContent?.startsWith(name))!;

  it('Unfeature saves at once, sends only the place, and leaves other edits unsaved', async () => {
    const calls: Call[] = [];
    renderAdmin(calls);
    const field = (await screen.findByLabelText(/Featured place/)) as HTMLInputElement;
    expect(field.value).toBe('1');
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Half-typed name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unfeature' }));
    await screen.findByText(/^Unfeatured\./);
    // One DELETE of the place; no Save of the form.
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/admin/games/ff/featured' }]);
    expect(field.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Unfeature' })).toBeNull();
    // The list reads the cleared row back; the half-typed name stays in the form, unsaved.
    await waitFor(() => expect(listRow('Fractured Fist').textContent).toContain('Not featured'));
    expect(listRow('Cybernoir 2127').textContent).toContain('Featured 2');
    expect(name.value).toBe('Half-typed name');
  });

  it('emptying the field saves the clear at once too', async () => {
    const calls: Call[] = [];
    renderAdmin(calls);
    const field = (await screen.findByLabelText(/Featured place/)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '' } });
    await screen.findByText(/^Unfeatured\./);
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/admin/games/ff/featured' }]);
    await waitFor(() => expect(listRow('Fractured Fist').textContent).toContain('Not featured'));
  });

  it('a failed clear says so and keeps the place', async () => {
    const calls: Call[] = [];
    renderAdmin(calls, { failClear: true });
    const field = (await screen.findByLabelText(/Featured place/)) as HTMLInputElement;
    fireEvent.click(screen.getByRole('button', { name: 'Unfeature' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Not unfeatured/);
    expect(field.value).toBe('1');
    expect(screen.getByRole('button', { name: 'Unfeature' })).toBeTruthy();
    expect(screen.queryByText(/^Unfeatured\./)).toBeNull();
    expect(listRow('Fractured Fist').textContent).toContain('Featured 1');
  });

  it('Save still sends the whole form, with the place typed', async () => {
    const calls: Call[] = [];
    renderAdmin(calls);
    const field = (await screen.findByLabelText(/Featured place/)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Fractured Fist' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.body!.featuredRank).toBe(4);
    await waitFor(() => expect(listRow('Fractured Fist').textContent).toContain('Featured 4'));
  });

  // Save and Unfeature both write the place, so one must wait for the other:
  // for its answer, and for the page to read the games again (T47).
  function gates() {
    const waiting: Array<{ what: string; open: () => void }> = [];
    let holding = false;
    return {
      start: () => { holding = true; },
      hold: (what: string) => (holding ? new Promise<void>((open) => { waiting.push({ what, open }); }) : Promise.resolve()),
      /** Wait until the next held request is `what`, then let it answer. */
      release: async (what: string) => {
        await waitFor(() => expect(waiting[0]?.what).toBe(what));
        waiting.shift()!.open();
      },
      waitingFor: (what: string) => waitFor(() => expect(waiting[0]?.what).toBe(what)),
    };
  }
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  it('a running Save blocks Unfeature until the games are read again; the clear then reaches the server', async () => {
    const calls: Call[] = [];
    const g = gates();
    renderAdmin(calls, { hold: g.hold });
    await screen.findByLabelText(/Featured place/);
    // Start from a game with no place, so a clear with old data would send nothing.
    fireEvent.click(button('Unfeature'));
    await waitFor(() => expect(listRow('Fractured Fist').textContent).toContain('Not featured'));
    await waitFor(() => expect(button('Save Fractured Fist').disabled).toBe(false));
    calls.length = 0;

    const field = screen.getByLabelText(/Featured place/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '4' } });
    g.start();
    fireEvent.click(button('Save Fractured Fist'));
    const tryToClear = () => {
      expect(button('Unfeature').disabled).toBe(true);
      expect(field.readOnly).toBe(true);
      fireEvent.click(button('Unfeature'));
      fireEvent.change(field, { target: { value: '' } });
      expect(field.value).toBe('4');
      // Leaving the form and coming back would start it from the old place.
      expect((listRow('Cybernoir 2127') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole('tab', { name: /Designers/ }) as HTMLButtonElement).disabled).toBe(true);
    };
    await g.waitingFor('PUT');
    tryToClear();
    await g.release('PUT');
    await g.waitingFor('read');
    tryToClear();
    expect(calls.map((c) => c.method)).toEqual(['PUT']);
    await g.release('read');

    await waitFor(() => expect(button('Unfeature').disabled).toBe(false));
    fireEvent.click(button('Unfeature'));
    await g.release('DELETE');
    await g.release('read');
    await waitFor(() => expect(listRow('Fractured Fist').textContent).toContain('Not featured'));
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'DELETE']);
    expect(field.value).toBe('');
  });

  it('a running Unfeature blocks Save until the games are read again; a later Save keeps the game unfeatured', async () => {
    const calls: Call[] = [];
    const g = gates();
    renderAdmin(calls, { hold: g.hold });
    const field = (await screen.findByLabelText(/Featured place/)) as HTMLInputElement;
    g.start();
    fireEvent.click(button('Unfeature'));
    const tryToSave = () => {
      expect(button('Save Fractured Fist').disabled).toBe(true);
      fireEvent.submit(field.form!); // past the disabled button
    };
    await g.waitingFor('DELETE');
    tryToSave();
    await g.release('DELETE');
    await g.waitingFor('read');
    tryToSave();
    expect(calls.map((c) => c.method)).toEqual(['DELETE']);
    await g.release('read');

    await waitFor(() => expect(button('Save Fractured Fist').disabled).toBe(false));
    fireEvent.click(button('Save Fractured Fist'));
    await g.release('PUT');
    await g.release('read');
    await waitFor(() => expect(button('Save Fractured Fist').disabled).toBe(false));
    expect(calls.map((c) => c.method)).toEqual(['DELETE', 'PUT']);
    expect(calls[1]!.body!.featuredRank).toBeNull();
    expect(listRow('Fractured Fist').textContent).toContain('Not featured');
  });

  it('a failed Save gives the controls back', async () => {
    const calls: Call[] = [];
    renderAdmin(calls, { hold: (what) => (what === 'PUT' ? Promise.reject(new Error('offline')) : Promise.resolve()) });
    await screen.findByLabelText(/Featured place/);
    fireEvent.click(button('Save Fractured Fist'));
    expect((await screen.findByRole('alert')).textContent).toContain('offline');
    await waitFor(() => expect(button('Save Fractured Fist').disabled).toBe(false));
    expect(button('Unfeature').disabled).toBe(false);
  });
});
