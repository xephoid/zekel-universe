// The winner's row sits on the theme's --you-bg, so its text colors belong to
// the style sheet. A color set on the element itself beats the sheet, and on a
// theme whose accent is also its --you-bg it makes the score invisible.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { GameOverResult } from '@universe/shared';
import { EndPanel } from '../table/parts';

afterEach(cleanup);

const result: GameOverResult = { winners: ['p2'], scores: { p1: 3, p2: 5 }, summary: '' };

const draw = (stat: { label: string; values: Record<string, string> } | null) => render(
  <MemoryRouter>
    <EndPanel result={result} stat={stat} seats={[]} myPlayerId="p1" gameId="sweetlands-imperium" onPlayAgain={() => {}} playAgainBusy={false} />
  </MemoryRouter>,
).container;

describe('the game-over panel', () => {
  for (const stat of [null, { label: 'Points', values: { p1: '3', p2: '5' } }]) {
    it(`puts the winner first and leaves every color to the style sheet, ${stat ? 'with' : 'without'} a deciding stat`, () => {
      const rows = [...draw(stat).querySelectorAll('.result')];
      expect(rows).toHaveLength(2);
      expect(rows[0]!.classList.contains('first')).toBe(true);
      expect(rows[0]!.querySelector('.pts')!.textContent).toBe(stat ? 'Points5' : '5');
      for (const el of rows[0]!.querySelectorAll<HTMLElement>('.place, .name, .sub, .pts, .pts-label')) expect(el.style.color, el.className).toBe('');
    });
  }
});
