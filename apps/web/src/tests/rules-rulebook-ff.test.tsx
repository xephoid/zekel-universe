// Fractured Fist's rulebook on the rules page: shown from whole data, and the
// plain text when anything the page draws is missing.

import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import fracturedFist from '@zekel/fractured-fist';
import { RULEBOOKS } from '../glue';
import { loadEveryGame } from './games';

await loadEveryGame();

const entry = RULEBOOKS['fractured-fist']!;
const gameData = () => structuredClone(fracturedFist.getReferenceData()) as Record<string, any>;
const reference = (referenceData: unknown) =>
  ({ gameId: 'fractured-fist', rules: '', referenceData, moveSchema: null, optionsSchema: null }) as never;

describe('Fractured Fist\'s rulebook', () => {
  it('draws from the installed game\'s own data', () => {
    const ref = reference(gameData());
    expect(entry.ready(ref)).toBe(true);
    const { container } = render(<entry.Page reference={ref} />);
    expect(container.querySelector('.ff-rulebook')).not.toBeNull();
    cleanup();
  });

  it.each<[string, (d: Record<string, any>) => void]>([
    ['no rulebook', (d) => { delete d.rulebook; }],
    ['no card list', (d) => { d.cards = []; }],
    ['one card gone from the list', (d) => { d.cards.pop(); }],
    ['one card gone from its group', (d) => { d.rulebook.cards.groups[0].cards.pop(); }],
    ['a card with no cost', (d) => { delete d.cards[0].cost; }],
    ['a missing section', (d) => { delete d.rulebook.strike; }],
    ['an effect with no explanation', (d) => { d.rulebook.effects.list.shift(); }],
    ['an example step missing a counter', (d) => { d.rulebook.technique.example.steps[0].after = {}; }],
  ])('refuses %s', (_name, breakIt) => {
    const d = gameData();
    breakIt(d);
    expect(entry.ready(reference(d))).toBe(false);
  });
});
