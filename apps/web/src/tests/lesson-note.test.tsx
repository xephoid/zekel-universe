// The rules lesson on the table: every word of it can be read. A phone holds
// the closed lesson to two lines, so a long single sentence needs "More" as
// much as a lesson with a second sentence does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LessonNote, type Lesson } from '../table/parts';

/** jsdom lays nothing out: closed words longer than this count as cut. */
const FITS = 100;
const closed = (el: Element) => el.classList.contains('lesson-gist') && !el.classList.contains('open');

beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return closed(this) ? 35 : 100; });
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return closed(this) && (this.textContent ?? '').length <= FITS ? 35 : 100;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const lesson = (text: string, id = 'a'): Lesson => ({ id, title: 'A rule', text });
const LONG = `A player who ${'holds one more card and '.repeat(8)}then stops`;
const more = () => screen.queryByRole('button', { name: 'More' });

describe('LessonNote', () => {
  it('offers More for one long sentence that is cut, and Less closes it again', () => {
    const { container } = render(<LessonNote lessons={[lesson(LONG)]} onDismiss={() => {}} />);
    fireEvent.click(more()!);
    expect(container.querySelector('.lesson-gist.open')!.textContent).toBe(LONG);
    fireEvent.click(screen.getByRole('button', { name: 'Less' }));
    expect(container.querySelector('.lesson-gist.open')).toBeNull();
    expect(more()).not.toBeNull();
  });

  it('offers no More when the whole lesson already shows', () => {
    render(<LessonNote lessons={[lesson('Draw one card.')]} onDismiss={() => {}} />);
    expect(more()).toBeNull();
    expect(screen.getByRole('button', { name: 'Got it' })).toBeTruthy();
  });

  it('still offers More for a second sentence', () => {
    render(<LessonNote lessons={[lesson('Draw one card. Then stop.')]} onDismiss={() => {}} />);
    expect(screen.getByText('Draw one card.')).toBeTruthy();
    fireEvent.click(more()!);
    expect(screen.getByText('Draw one card. Then stop.')).toBeTruthy();
  });

  it('asks again for the next lesson, which starts closed', () => {
    const { container, rerender } = render(<LessonNote lessons={[lesson(LONG)]} onDismiss={() => {}} />);
    fireEvent.click(more()!);
    rerender(<LessonNote lessons={[lesson('Draw one card.', 'b')]} onDismiss={() => {}} />);
    expect(container.querySelector('.lesson-gist.open')).toBeNull();
    expect(more()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Less' })).toBeNull();
  });
});
