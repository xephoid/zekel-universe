// The rules, as the engine states them, on their own page so a game page
// can link to them (and a designer may also link a rulebook elsewhere).
// A game that ships a rulebook page (glue/index.ts, RULEBOOKS) shows that
// instead, with the plain text still one click away below it.

import { Component, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { GameCatalogEntry, GameReferenceResponse } from '@universe/shared';
import { api, ApiRequestError } from '../api';
import { rulebookFor, useGlue } from '../glue';
import { Nav } from './Nav';

export interface RulesSection {
  heading: string;
  slug: string;
  paragraphs: string[];
}

export interface RulesSections {
  intro: string[];
  sections: RulesSection[];
}

function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\s*\n|\s+$/g, ''))
    .filter((p) => p.trim() !== '');
}

export function rulesSlug(heading: string): string {
  return heading.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim().replace(/\s+/g, '-');
}

// Splits the engine's rules text at lines that start with "## ". Text before
// the first heading is the intro. With no headings at all, `sections` is
// empty and the page shows the text as it came. Lines of only "---" are
// dropped: they separate nothing the headings don't already.
export function splitRulesSections(rules: string): RulesSections {
  const lines = rules.replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() !== '---');
  const intro: string[] = [];
  const sections: { heading: string; body: string[] }[] = [];
  let current: string[] = intro;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      current = [];
      sections.push({ heading: line.slice(3).trim(), body: current });
    } else current.push(line);
  }
  // Every slug is an HTML id on the page, so each one is checked against all
  // the earlier ones: "Setup", "Setup", "Setup 2" must not give "setup-2" twice.
  const used = new Set<string>();
  return {
    intro: paragraphsOf(intro.join('\n')),
    sections: sections.map((sec, i) => {
      const base = rulesSlug(sec.heading) || `section-${i + 1}`;
      let slug = base;
      for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
      used.add(slug);
      return { heading: sec.heading, slug, paragraphs: paragraphsOf(sec.body.join('\n')) };
    }),
  };
}

// A block laid out with spaces (a tile drawn in text, a table in columns): some
// line holds words three or more spaces apart. It only reads right with its
// spaces kept and every letter the same width.
export function isLaidOut(paragraph: string): boolean {
  return /\S {3,}\S/.test(paragraph);
}

function RulesParagraph({ text }: { text: string }) {
  return isLaidOut(text) ? <pre className="rules-layout">{text}</pre> : <p>{text}</p>;
}

function RulesBody({ rules }: { rules: string }) {
  const { intro, sections } = splitRulesSections(rules);
  if (!sections.length) return <div className="rules-text rules-plain">{rules}</div>;
  return (
    <>
      <nav className="rules-toc" aria-label="Sections">
        <ul>
          {sections.map((s) => <li key={s.slug}><a href={`#${s.slug}`}>{s.heading}</a></li>)}
        </ul>
      </nav>
      <div className="rules-text">
        {intro.length > 0 && (
          <div className="rules-section rules-intro">
            {intro.map((p, i) => <RulesParagraph key={i} text={p} />)}
          </div>
        )}
        {sections.map((s) => (
          <section key={s.slug} className="rules-section">
            <h2 id={s.slug}>{s.heading}</h2>
            {s.paragraphs.map((p, i) => <RulesParagraph key={i} text={p} />)}
          </section>
        ))}
      </div>
    </>
  );
}

/** Draws a game's rulebook page; if it fails while drawing, shows `fallback` instead. */
class RulebookGuard extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error('The rulebook page failed to draw; showing the plain rules.', error); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function RulesPage() {
  const { id = '' } = useParams();
  const [game, setGame] = useState<GameCatalogEntry | null>(null);
  const [reference, setReference] = useState<GameReferenceResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.game(id).then((r) => setGame(r.game)).catch((e) => setErr(e instanceof ApiRequestError ? e.message : (e as Error).message));
    api.reference(id).then(setReference).catch((e) => setErr(e instanceof ApiRequestError ? e.message : (e as Error).message));
  }, [id]);

  // The rulebook page comes with the game's code. If that cannot be fetched,
  // the plain text stands in, as it does for a game with no such page.
  const { ready, failed } = useGlue(id);
  const settled = ready || failed;
  const rulebook = rulebookFor(id);
  const Book = rulebook && rulebook.ready(reference) ? rulebook.Page : null;

  return (
    <div>
      <Nav />
      <div className={`page ${Book ? 'rules-wide' : 'narrow'} stack`} style={{ paddingTop: 28 }}>
        <Link to={`/games/${id}`} className="crumb">‹ {game?.name ?? 'The game'}</Link>
        <h1>{game ? `${game.name}: the rules` : 'The rules'}</h1>
        {err && <p className="error">{err}</p>}
        {game?.rulesUrl && <p><a href={game.rulesUrl} target="_blank" rel="noreferrer">The printed rulebook</a></p>}
        {reference && Book ? (
          <>
            <RulebookGuard key={id} fallback={<RulesBody rules={reference.rules} />}>
              <div className="rules-book">
                <Book reference={reference} />
              </div>
              <details className="rules-plain-toggle">
                <summary>The rules as plain text</summary>
                <RulesBody rules={reference.rules} />
              </details>
            </RulebookGuard>
          </>
        ) : reference && settled ? (
          <RulesBody rules={reference.rules} />
        ) : !err ? <p className="muted">Loading…</p> : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 20 }}>
          {Book
            ? "The rulebook is drawn from the engine's own data, and the plain text is the engine's own words: the same rules the table enforces."
            : "These rules are the engine's own text: the same rules the table enforces."}
        </p>
      </div>
    </div>
  );
}
