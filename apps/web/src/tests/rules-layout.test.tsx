// Parts of the rules laid out with spaces keep them on the rules page:
// Adventurer Olympics' tile, drawn in text, and Neither Guts nor Gears'
// treaty table. The text is the installed packages' own.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { adventurerOlympics } from '@zekel/adventurer-olympics';
import neitherGutsNorGears from '@zekel/neither-guts-nor-gears';
import { SessionProvider } from '../session';
import { isLaidOut, RulesPage } from '../pages/Rules';

const json = (body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));

async function openRules(gameId: string, rules: string) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/me') return json({ user: null, guest: null });
    if (url.endsWith('/reference')) return json({ gameId, rules, referenceData: null, moveSchema: null, optionsSchema: null });
    return json({ game: { id: gameId, name: 'A Game', rulesUrl: null } });
  }));
  const { container } = render(
    <SessionProvider>
      <MemoryRouter initialEntries={[`/games/${gameId}/rules`]}>
        <Routes><Route path="/games/:id/rules" element={<RulesPage />} /></Routes>
      </MemoryRouter>
    </SessionProvider>,
  );
  await waitFor(() => expect(container.querySelector('.rules-text')).not.toBeNull());
  return container;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('rules laid out with spaces', () => {
  it('draws the Adventurer Olympics tile as the engine lays it out, and nothing else that way', async () => {
    const page = await openRules('adventurer-olympics', adventurerOlympics.getRulesText!());
    const blocks = [...page.querySelectorAll('pre.rules-layout')];
    expect(blocks.map((b) => b.textContent)).toEqual([
      ['          N', '    NW         NE', '        centre', '    SW         SE', '          S'].join('\n'),
    ]);
    expect(blocks[0]!.closest('section')!.querySelector('h2')!.textContent).toBe('Hexes and tiles at a glance');
  });

  it('keeps the columns of the Neither Guts nor Gears treaty table', async () => {
    const page = await openRules('neither-guts-nor-gears', neitherGutsNorGears.getRulesText!());
    const tables = [...page.querySelectorAll('pre.rules-layout')].map((b) => b.textContent!);
    expect(tables.some((t) => t.includes('Open Borders      | Yes '))).toBe(true);
  });

  it('leaves ordinary text and lists as paragraphs', () => {
    expect(isLaidOut('Draw a card.  Then play it.\n- one\n  - two')).toBe(false);
  });
});
