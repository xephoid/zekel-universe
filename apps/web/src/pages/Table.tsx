// THE TABLE. The bench layout from the brief: a slim top bar (game name,
// turn indicator, undo, settings, leave), the board in the center, the
// player's own hand along the bottom, and a side column that stacks the
// other seats, the points track and the log, with rules one tap away.
//
// A per-game glue module maps the seat's view onto primitives; the engine's
// legal moves light the parts you can touch. Every submission goes through
// submitMove() with the trigger that caused it (see glue/agency.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { LegalMove } from '@universe/shared';
import { Die, FlipRoot, paletteVars, useSystemReducedMotion, type CardData, type SelectEvent } from '@zekel/primitives';
import { GAME_LOAD_FAILED } from '../glue';
import { BoardZones, JsonInspector, MoveFormSheet, PaceControl, Sheet, ZoneRenderer, formForMove, movesForSelect, submitMove } from '@zekel/glue-kit';
import type { GlueInput, MoveForm, FormContext, Moment, PromptAction } from '@zekel/glue-kit';
import { useTable } from '../table/useTable';
import { ActionBar, CaptionWords, CardUpClose, LessonNote, EndPanel, Log, MoveChooser, MoveMenuList, NoticeToast, findCard, lessonsOf, type Lesson, type Notice, Notices } from '../table/parts';
import { usePhone } from '../table/phone';
import { api } from '../api';
import { track } from '../analytics';
import { useSession } from '../session';
import { Wordmark } from '../ui';

const LESSONS_KEY = 'universe:lessons';
/** Lessons this person has said "Got it" to, per game, kept across reloads:
 *  a rule you already know should not greet you again every time you open a
 *  table. */
const seenKey = (gameId: string) => `universe:lessons:seen:${gameId}`;
function readSeen(gameId: string): Set<string> {
  try {
    const raw = localStorage.getItem(seenKey(gameId));
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function rememberSeen(gameId: string, ids: Set<string>): void {
  try { localStorage.setItem(seenKey(gameId), JSON.stringify([...ids])); } catch { /* private window */ }
}

function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** Small color-dot avatar + name chip carried by the caption card, as in the
 *  canvas slideshow card. */
function ActorChip({ seat, you }: { seat?: { displayName: string | null; kind: string }; you: boolean }) {
  if (!seat) return null;
  const name = seat.displayName ?? (seat.kind === 'ai' ? 'AI' : 'Player');
  const hue = hueOf(name);
  return (
    <span className="actor-chip">
      <span className="avatar" style={{ background: `hsl(${hue}, 46%, 52%)`, color: `hsl(${hue}, 46%, 96%)` }}>{name.slice(0, 1)}</span>
      {you ? 'You' : name}
    </span>
  );
}

export function TablePage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const session = useSession();
  const t = useTable(id, !!session.me);
  const { playback, table } = t;
  const state = playback.state;
  const current = state.current;
  // The log: the table's past before this page started, then what it played.
  const logEvents = useMemo(() => {
    const first = state.applied[0]?.seq ?? Infinity;
    return [...t.history.filter((e) => e.seq < first), ...state.applied];
  }, [t.history, state.applied]);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const seenLessons = useRef<Set<string>>(new Set());
  const [lessonsOn, setLessonsOn] = useState(() => { try { return localStorage.getItem(LESSONS_KEY) !== 'off'; } catch { return true; } });
  const [sideOpen, setSideOpen] = useState(true);
  const [sheet, setSheet] = useState<'rules' | 'settings' | null>(null);
  /** the phone's menu sheet: what the top bar's buttons and the side column hold on a desktop */
  const [menuOpen, setMenuOpen] = useState(false);
  const [chooser, setChooser] = useState<LegalMove[] | null>(null);
  const [shared, setShared] = useState(false);
  const [form, setForm] = useState<MoveForm | null>(null);
  const [detail, setDetail] = useState<{ title: string; lines: string[] } | null>(null);
  /** a card up close on a phone: the card, what is known about it, and its moves */
  const [looking, setLooking] = useState<{ card: CardData; lines: string[]; options: LegalMove[] } | null>(null);
  // The narration on the card is cut to a few lines; this holds the whole of
  // it while the player reads it.
  const [captionClamped, setCaptionClamped] = useState(false);
  const [captionFull, setCaptionFull] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** the bench, as an element a game-drawn screen can fill */
  const [benchSlot, setBenchSlot] = useState<HTMLDivElement | null>(null);
  /** the top of the side column, where a game-drawn screen may put its standings */
  const [sideSlot, setSideSlot] = useState<HTMLDivElement | null>(null);
  /** the top of the phone's open menu sheet, where a game-drawn screen may put its side column */
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null);
  const [playAgainBusy, setPlayAgainBusy] = useState(false);
  const [showEnd, setShowEnd] = useState(true);
  /** a moment playing over the board; `resolve` lets the held event land */
  const [moment, setMoment] = useState<{ m: Moment; seq: number; resolve: () => void } | null>(null);
  /** the last event that came with a moment, so it can be replayed */
  const [momentSeq, setMomentSeq] = useState<number | null>(null);
  /** a batch in flight: the taps still to send, one per event */
  const [batch, setBatch] = useState<SelectEvent[] | null>(null);
  const batchSentFor = useRef<number | null>(null);
  const lastTap = useRef<{ x: number; y: number } | null>(null);
  const memory = useRef(new Map<string, unknown>());
  /** a choice the player is putting together and has not sent (GlueInput.ui) */
  const [ui, setUi] = useState<Record<string, unknown>>({});
  const reduced = useSystemReducedMotion();

  const gameId = table?.table.gameId ?? '';
  const glue = t.glue.glue;
  // A phone layout only for a game that has one; the rest keep the desktop table.
  const phoneSized = usePhone();
  const phone = !!glue?.phone && phoneSized;
  useEffect(() => { if (!phone) setMenuOpen(false); }, [phone]);
  // A strike starting (or replayed from the menu) is the thing to watch.
  useEffect(() => { if (moment) setMenuOpen(false); }, [moment]);
  // What a game-drawn screen puts in the menu is portaled there from the
  // screen, so React hands its key presses to the screen, not to the Sheet.
  // Escape from one of those controls still closes the menu. (Tab needs
  // nothing: the slot sits between the Close button and the table's own
  // buttons, so it is never at the edge of the Sheet's trap.)
  useEffect(() => {
    if (!menuSlot) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); } };
    menuSlot.addEventListener('keydown', onKey);
    return () => menuSlot.removeEventListener('keydown', onKey);
  }, [menuSlot]);
  const myPlayerId = current?.playerId ?? null;
  const legalMoves: LegalMove[] = state.done && current?.yourTurn ? current.legalMoves : [];
  const unavailable = useMemo(() => (state.done && current?.yourTurn ? current.unavailable ?? [] : []), [state.done, current]);
  const yourTurn = !!current?.yourTurn && state.done;

  // Rules lessons ride on events; the first time a rule matters it appears
  // beside the action, and once dismissed it stays dismissed.
  useEffect(() => {
    if (gameId) seenLessons.current = readSeen(gameId);
  }, [gameId]);
  useEffect(() => {
    if (!current?.briefing || !lessonsOn || !gameId) return;
    const fresh = lessonsOf(current.briefing).filter((l) => !seenLessons.current.has(l.id));
    if (fresh.length === 0) return;
    setLessons((prev) => [...prev, ...fresh.filter((f) => !prev.some((p) => p.id === f.id))]);
  }, [current?.briefing, lessonsOn, gameId]);

  /** "Got it" is remembered: the rule does not come back on the next reload. */
  const dismissLesson = useCallback((id: string) => {
    setLessons((ls) => ls.filter((l) => l.id !== id));
    if (!gameId) return;
    seenLessons.current.add(id);
    rememberSeen(gameId, seenLessons.current);
  }, [gameId]);

  const input: GlueInput = useMemo(() => ({
    view: state.view,
    previous: state.previousView,
    legalMoves,
    unavailable,
    playerId: myPlayerId,
    reference: t.reference,
    seq: current?.seq ?? 0,
    engineMove: current?.engineMove ?? null,
    actorPlayerId: current?.actorSeatPosition === null || current?.actorSeatPosition === undefined
      ? null
      : `p${current.actorSeatPosition + 1}`,
    memory: memory.current,
    ui,
    phone,
  }), [state.view, state.previousView, legalMoves, unavailable, myPlayerId, t.reference, current, ui, phone]);

  const plan = useMemo(() => (glue ? glue.plan(input) : null), [glue, input]);
  const lit = useMemo(() => (glue && yourTurn ? glue.litParts(input) : []), [glue, input, yourTurn]);
  const resolveReport = glue && yourTurn ? glue.resolveReportMove(legalMoves) : null;
  const dice = current && (current.kind === 'roll') && glue?.diceFor
    ? glue.diceFor({ engineMove: current.engineMove, summary: current.summary, view: current.view })
    : null;

  // A moment plays before its event lands: the queue holds the event, the
  // glue reads the moment (a strike) from the view on screen and the one
  // arriving, the glue's own overlay plays it, and only then does the board
  // change underneath. Only the glue's overlay can say the moment is over,
  // so a glue with no overlay gets no gate: its events land as they arrive.
  useEffect(() => {
    if (!glue?.momentFor || !glue.Moment) { playback.setGate(null); return; }
    playback.setGate(async (next, cur) => {
      const m = glue.momentFor!({ before: cur?.view ?? null, after: next.view, summary: next.summary, engineMove: next.engineMove, playerId: next.playerId, reference: t.reference });
      if (!m) return;
      setMomentSeq(next.seq);
      await new Promise<void>((resolve) => setMoment({ m, seq: next.seq, resolve }));
    });
    return () => playback.setGate(null);
  }, [glue, playback, t.reference]);
  const momentDone = useCallback(() => {
    setMoment((cur) => { cur?.resolve(); return null; });
  }, []);
  // A moment belongs to the table and the game it started on. Leaving either
  // ends it, so the queue it was holding is free for the next table.
  useEffect(() => () => { setMoment((cur) => { cur?.resolve(); return null; }); }, [id, glue]);

  const send = useCallback(async (trigger: 'tap' | 'resolve_report_button' | 'form' | 'batch', move: Record<string, unknown>, formContext?: FormContext) => {
    if (busy) return;
    setBusy(true);
    setChooser(null);
    setForm(null);
    try {
      const ack = await submitMove(trigger, move, legalMoves, (m) => t.move(m), formContext);
      if (ack && 'error' in ack && ack.error) {
        setNotice({
          kind: ack.error === 'move_rejected' ? 'rule' : 'fault',
          reason: ack.reason ?? ack.error,
          lesson: ack.lesson,
          at: ack.error === 'move_rejected' && trigger === 'tap' ? lastTap.current ?? undefined : undefined,
        });
      }
    } finally {
      setBusy(false);
    }
  }, [busy, legalMoves, t]);

  // One listed move is sent on the tap; a template move asks its questions
  // first; a tap that could mean several moves asks which.
  const pick = useCallback((mv: LegalMove) => {
    const f = formForMove(glue, mv, input);
    if (f) { setChooser(null); setForm(f); return; }
    void send('tap', mv.move);
  }, [glue, input, send]);

  const onSelect = useCallback((sel: SelectEvent) => {
    if (!glue) return;
    // A tap that changes what the player is putting together sends nothing.
    const change = yourTurn ? glue.uiForSelect?.(sel, input) ?? null : null;
    if (change) { setUi((u) => ({ ...u, ...change })); return; }
    // On a phone a card opens up close first, with what can be done with it
    // as the engine lists it; a second tap does it. A game that draws its
    // own screen handles its own taps.
    if (phone && !glue.Screen && sel.component === 'card' && plan) {
      const card = findCard(plan, sel.id);
      if (card) {
        setLooking({ card, options: yourTurn ? movesForSelect(glue, sel, input) : [], lines: glue.detailFor?.(sel, input)?.lines ?? [] });
        return;
      }
    }
    const options = movesForSelect(glue, sel, input);
    if (options.length === 1) { pick(options[0]!); return; }
    if (options.length > 1) { setChooser(options); return; }
    // No move behind it: looking is safe, so show what it is.
    const detail = glue.detailFor?.(sel, input) ?? null;
    if (detail) setDetail(detail);
  }, [glue, input, pick, yourTurn, phone, plan]);

  // A new event closes any chooser or form, and drops a choice being put
  // together: their moves may no longer exist.
  useEffect(() => { setChooser(null); setForm(null); setDetail(null); setLooking(null); setUi({}); }, [current?.seq]);

  // An action-bar button: one listed move, or a batch of taps.
  const onAction = useCallback((a: PromptAction) => {
    if ('ui' in a) { setUi((u) => ({ ...u, ...a.ui })); return; }
    if ('move' in a) { pick(a.move); return; }
    // A verb with several moves behind it asks which, in the engine's own
    // words — unless they are all answers to one question the glue knows how
    // to ask, in which case it asks that once instead of listing sixteen
    // sentences. With one move behind it, that one.
    if ('moves' in a) {
      if (a.moves.length === 1) { pick(a.moves[0]!); return; }
      if (a.moves.length === 0) return;
      const f = formForMove(glue, a.moves[0]!, input);
      if (f) { setChooser(null); setForm(f); return; }
      setChooser(a.moves);
      return;
    }
    setBatch(a.batch);
  }, [glue, input, pick]);

  // The batch sends one tap per event: after each event the glue finds the
  // move the next tap means among the engine's new legal moves, and the
  // batch stops the moment a tap means nothing or several things.
  useEffect(() => {
    if (!batch || !glue) return;
    if (!yourTurn || busy) return;
    if (batchSentFor.current === (current?.seq ?? null)) return;
    const [sel, ...rest] = batch;
    if (!sel) { setBatch(null); return; }
    const options = movesForSelect(glue, sel, input);
    if (options.length !== 1 || formForMove(glue, options[0]!, input)) { setBatch(null); return; }
    batchSentFor.current = current?.seq ?? null;
    setBatch(rest.length ? rest : null);
    void send('batch', options[0]!.move);
  }, [batch, glue, yourTurn, busy, current?.seq, input, send]);

  const undo = useCallback(async () => {
    const ack = await t.undo();
    if ('error' in ack && ack.error) setNotice({ kind: ack.error.startsWith('engine') || ack.error === 'internal' ? 'fault' : 'rule', reason: ack.message ?? ack.error });
  }, [t]);

  const playAgain = useCallback(async () => {
    if (!table) return;
    setPlayAgainBusy(true);
    try {
      const res = await api.createTable({
        gameId: table.table.gameId,
        mode: table.table.mode,
        seats: table.seats.map((s) => (s.kind === 'ai' ? { kind: 'ai' as const, aiDifficulty: s.aiDifficulty ?? undefined } : { kind: 'human' as const })),
        hostPosition: t.mySeat ?? 0,
        options: (memory.current.get('options') as Record<string, unknown> | undefined) ?? {},
      });
      nav(res.status === 'lobby' ? `/table/${res.tableId}/lobby` : `/table/${res.tableId}`);
    } catch (e) {
      setNotice({ kind: 'fault', reason: (e as Error).message });
    } finally {
      setPlayAgainBusy(false);
    }
  }, [table, t.mySeat, nav]);

  // Analytics: a game that ends while this page is open, counted once. A
  // finished table opened later is not counted again.
  const sawPlay = useRef(false);
  const finishSent = useRef(false);
  useEffect(() => {
    if (!current || !table) return;
    if (!current.gameOver) { sawPlay.current = true; return; }
    if (!sawPlay.current || finishSent.current) return;
    finishSent.current = true;
    track('game_finished', {
      game: table.table.gameId,
      mode: table.table.mode,
      seats: table.seats.length,
      ai_seats: table.seats.filter((s) => s.kind === 'ai').length,
      table_id: table.table.id,
    });
  }, [current, table]);

  const result = current?.gameOver ?? table?.table.status === 'finished' ? (current?.gameOver ?? null) : null;
  // What the card says, in one place: the card cuts it to a few lines and the
  // sheet behind "Read it all" prints the same string whole.
  const captionText = current ? current.summary : (t.error ?? 'Setting the table…');
  const nameFor = useCallback((pid: string) => {
    const m = /^p(\d+)$/.exec(pid);
    const seat = m ? table?.seats.find((s) => s.position === Number(m[1]) - 1) : undefined;
    return seat?.displayName ?? (seat?.kind === 'ai' ? 'AI' : pid);
  }, [table]);
  const turnLabel = !table ? '' : table.table.status === 'finished' ? 'Game over'
    : !state.done ? 'Playing back…'
    : current?.yourTurn ? (glue?.yourTurnLabel?.(input) ?? 'Your move')
    : current?.nextActorPosition === null || current?.nextActorPosition === undefined ? 'The AI is thinking…'
    : `Waiting on ${table.seats.find((s) => s.position === current.nextActorPosition)?.displayName ?? 'the other player'}`;

  if (t.error && !table) {
    return (
      <div className="page">
        <p className="error">{t.error}</p>
        <Link to="/">Back home</Link>
      </div>
    );
  }

  // A game-drawn screen keeps the last move and the playback speed in the side
  // column, just above the log; any other table shows them over the board.
  // On a phone there is no side column: they are in the menu sheet, and also
  // there for a screen that places its own when its glue asks
  // (captionInPhoneMenu).
  const captionInSide = (!!glue?.Screen || !!glue?.captionInSide) && sideOpen && !glue?.placesCaption && !phone;
  const captionInMenu = phone && (!glue?.placesCaption || !!glue?.captionInPhoneMenu);
  const share = () => { void navigator.clipboard?.writeText(`${window.location.origin}/table/${id}/watch`); setShared(true); };
  const captionCard = (
    <div className={`caption-card${state.done ? '' : ' pending'}`} aria-live="polite">
      {current?.actorSeatPosition !== null && current?.actorSeatPosition !== undefined && table ? (
        <ActorChip seat={table.seats.find((s) => s.position === current.actorSeatPosition)} you={yourTurn} />
      ) : null}
      <div className="caption-text">
        <CaptionWords text={captionText} onClamped={setCaptionClamped} />
        {/* Always drawn, so the card's height never changes between a
            move playing and a move landed: a change would shift the
            whole board and read as a jitter on every move. */}
        <div className="caption-controls">
          <PaceControl pace={playback.pace} setPace={playback.setPace} />
          <button className="chip-btn" onClick={playback.replayLast} disabled={!current || !!moment}>
            {current && current.seq === momentSeq ? 'Replay the strike' : 'Replay last'}
          </button>
          {captionClamped && (
            <button className="chip-btn" onClick={() => setCaptionFull(captionText)}>Read it all</button>
          )}
        </div>
      </div>
    </div>
  );

  if (t.glue.failed) {
    return (
      <div className="page">
        <p className="error" role="alert">{GAME_LOAD_FAILED}</p>
        <Link to="/">Back home</Link>
      </div>
    );
  }

  return (
    <FlipRoot viewKey={state.tick} className={`table-shell${glue?.themeFor?.(input) ? ` ${glue.themeFor(input)}` : ''}${phone ? ' phone' : ''}`} style={paletteVars(plan?.palette)} reducedMotion={reduced}>
      <div className="table-topbar">
        <Link to="/" className="brand" aria-label="zekel home" style={{ textDecoration: 'none', display: 'inline-flex' }}><Wordmark size={24} /></Link>
        <span className="divider" />
        {plan?.titleArt && <img className="title-art" src={plan.titleArt} alt="" width={30} height={30} />}
        <span className="title">{(phone && plan?.titleShort) || (plan?.title ?? table?.table.gameName ?? 'Table')}</span>
        {plan?.status && <span className="round-note" aria-hidden="true">{plan.status}</span>}
        {phone && plan?.statusShort && <span className="round-tag" aria-hidden="true"><span>{plan.statusShort}</span></span>}
        <span className="spacer center">
          <span className={`turn-pill${yourTurn ? ' mine' : ''}`} aria-live="polite">
            <span className="dot" /><span className="turn-text">{turnLabel}</span>
          </span>
        </span>
        <div className="actions">
          {!t.connected && table && <span className="muted" style={{ fontSize: 12 }}>reconnecting…</span>}
          <button className="chip-btn" onClick={() => void undo()} disabled={!table || table.table.status !== 'playing'}>Undo</button>
          <button className="chip-btn" onClick={() => setSheet('rules')}>Rules</button>
          <button className="chip-btn" onClick={() => setSheet('settings')}>Settings</button>
          <button className="chip-btn" onClick={share} title="Anyone with the link can watch this table">{shared ? 'Link copied' : 'Share'}</button>
          <button className="chip-btn" onClick={() => setSideOpen((v) => !v)} aria-label="Toggle the side column">{sideOpen ? 'Hide panel' : 'Panel'}</button>
          <Link className="chip-btn leave" to="/">Leave</Link>
        </div>
        {phone && (
          <button type="button" className="table-menu-btn" aria-label="Menu: undo, rules, settings, share, the last move and the log" aria-haspopup="dialog" onClick={() => setMenuOpen(true)}>
            <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M3 6h16M3 11h16M3 16h16" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
          </button>
        )}
      </div>

      <div className="table-main">
        <div className="table-play">
        <div className="table-board">
          {result === null && !captionInSide && !captionInMenu && !glue?.placesCaption && captionCard}
          {dice && dice.length > 0 && (
            <div className="dice-row">{dice.map((d, i) => <Die key={i} value={d} rollKey={current?.seq} />)}</div>
          )}
          {glue?.Screen && state.view
            ? <glue.Screen
                input={input}
                yourTurn={yourTurn}
                busy={busy}
                interactive
                nameFor={nameFor}
                seatKind={(pid) => { const m = /^p(\d+)$/.exec(pid); const seat = m ? table?.seats.find((s) => s.position === Number(m[1]) - 1) : undefined; return seat ? (seat.kind === 'ai' ? 'ai' : 'human') : null; }}
                onMove={pick}
                onForm={(template, move, editableKeys) => void send('form', move, { template: template.move, editableKeys })}
                onDraw={resolveReport ? () => void send('resolve_report_button', resolveReport.move) : undefined}
                onBatch={setBatch}
                ask={async (name, args) => {
                  const ack = await t.query(name, args);
                  return 'ok' in ack && ack.ok ? { answer: ack.answer } : { refused: ('reason' in ack && ack.reason) || ack.error };
                }}
                caption={glue.placesCaption && result === null ? captionCard : undefined}
                menu={yourTurn ? <MoveMenuList menu={current?.moveMenu ?? null} legalMoves={legalMoves} onPick={pick} disabled={busy} open={false} /> : null}
                benchSlot={benchSlot}
                sideSlot={sideOpen && !phone ? sideSlot : null}
                phone={phone}
                menuSlot={phone && menuOpen ? menuSlot : null}
                openMenu={phone ? () => setMenuOpen(true) : undefined}
              />
            : plan
            ? <BoardZones zones={plan.board} lit={lit} onSelect={onSelect} />
            : state.view
              ? <JsonInspector value={state.view} />
              : null}
          {resolveReport && !glue?.Screen && (
            <button className="btn big roll-button" onClick={() => void send('resolve_report_button', resolveReport.move)} disabled={busy}>
              {/draw|deal/i.test(resolveReport.description ?? '') ? 'Draw' : 'Roll'}
            </button>
          )}
          {yourTurn && !glue?.Screen && <MoveMenuList menu={current?.moveMenu ?? null} legalMoves={legalMoves} onPick={pick} disabled={busy} open={lit.length === 0 && !plan?.prompt?.actions.length} />}
          {result && showEnd && table && !moment && (
            <div className="sheet-backdrop" role="presentation">
              <div className="sheet" role="dialog" aria-label="Game over">
                <button className="btn secondary small close" onClick={() => setShowEnd(false)} aria-label="Look at the final table">✕</button>
                <EndPanel result={result} stat={glue?.endStat?.(input) ?? null} seats={table.seats} myPlayerId={myPlayerId} gameId={gameId} gameName={table.table.gameName} onPlayAgain={() => void playAgain()} playAgainBusy={playAgainBusy} />
              </div>
            </div>
          )}
        </div>
        <LessonNote lessons={lessons} onDismiss={dismissLesson} />
        {!glue?.Screen && plan && (plan.steps || plan.prompt) && <ActionBar steps={plan.steps} prompt={plan.prompt} onAction={onAction} disabled={busy || !yourTurn} />}
        </div>
        <div className={`table-side${sideOpen ? '' : ' collapsed'}`}>
          {sideOpen && (
            <>
              {glue?.Screen && <div className="table-side-slot" ref={setSideSlot} />}
              {plan?.side.map((z) => <ZoneRenderer key={z.id} zone={z} lit={lit} onSelect={onSelect} />)}
              {plan?.points && <ZoneRenderer zone={plan.points} lit={lit} onSelect={onSelect} />}
              {result === null && captionInSide && captionCard}
              <Log events={logEvents} currentSeq={current?.seq ?? null} me={myPlayerId} />
            </>
          )}
        </div>
      </div>

      <div className={`table-bench${glue?.Screen ? ' slot' : ''}`} ref={glue?.Screen ? setBenchSlot : undefined} onClickCapture={(e) => { lastTap.current = { x: e.clientX, y: e.clientY }; }}>
        {!glue?.Screen && plan?.bench.map((z) => <ZoneRenderer key={z.id} zone={z} lit={lit} onSelect={onSelect} />)}
      </div>

      <NoticeToast notice={notice} onClose={() => setNotice(null)} />
      {/* What happened that this seat must acknowledge (a loss, an answer, a spy). */}
      {id && <Notices events={state.applied} me={myPlayerId} storeKey={`zk-notices:${id}`} />}

      {moment && table && glue?.Moment && (
        <glue.Moment key={`${moment.seq}:${state.tick}`} moment={moment.m} nameFor={nameFor} youPid={myPlayerId} pace={playback.pace} setPace={playback.setPace} onDone={momentDone} reduced={reduced} />
      )}

      {chooser && yourTurn && <MoveChooser moves={chooser} onPick={pick} onClose={() => setChooser(null)} disabled={busy} />}
      {form && yourTurn && (
        <MoveFormSheet
          form={form}
          disabled={busy}
          onClose={() => setForm(null)}
          onSend={(move) => void send('form', move, { template: form.template.move, editableKeys: form.editableKeys })}
        />
      )}

      {captionFull && (
        <Sheet title="What happened" onClose={() => setCaptionFull(null)}>
          <p className="caption-full">{captionFull}</p>
        </Sheet>
      )}
      {looking && (
        <CardUpClose
          card={looking.card} lines={looking.lines} options={looking.options} disabled={busy || !yourTurn}
          onPick={(m) => { setLooking(null); pick(m); }}
          onClose={() => setLooking(null)}
        />
      )}
      {detail && (
        <Sheet title={detail.title} onClose={() => setDetail(null)}>
          <dl className="detail-lines">
            {detail.lines.map((line) => {
              const at = line.indexOf(': ');
              return at > 0
                ? <div key={line}><dt>{line.slice(0, at)}</dt><dd>{line.slice(at + 2)}</dd></div>
                : <div key={line}><dd className="wide">{line}</dd></div>;
            })}
          </dl>
        </Sheet>
      )}

      {menuOpen && (
        <Sheet title="Menu" className="menu-sheet" onClose={() => setMenuOpen(false)}>
          {glue?.Screen && <div className="menu-game" ref={setMenuSlot} />}
          <div className="menu-grid">
            <button className="chip-btn" onClick={() => { setMenuOpen(false); void undo(); }} disabled={!table || table.table.status !== 'playing'}>Undo</button>
            <button className="chip-btn" onClick={() => { setMenuOpen(false); setSheet('rules'); }}>Rules</button>
            <button className="chip-btn" onClick={() => { setMenuOpen(false); setSheet('settings'); }}>Settings</button>
            <button className="chip-btn" onClick={share} title="Anyone with the link can watch this table">{shared ? 'Link copied' : 'Share'}</button>
          </div>
          {result === null && captionInMenu && (
            <section className="menu-last" aria-label="Last move">
              <h3 className="menu-kicker">Last move</h3>
              {captionCard}
            </section>
          )}
          <Log events={logEvents} currentSeq={current?.seq ?? null} me={myPlayerId} />
          <Link className="chip-btn leave menu-leave" to="/">Leave the table</Link>
        </Sheet>
      )}
      {sheet === 'rules' && (
        <Sheet title="Rules" onClose={() => setSheet(null)}>
          {t.reference ? <div className="rules-text">{t.reference.rules}</div> : <p className="muted">Loading…</p>}
        </Sheet>
      )}
      {sheet === 'settings' && (
        <Sheet title="Settings" onClose={() => setSheet(null)}>
          <div className="field">
            <span className="label">Playback pace</span>
            <PaceControl pace={playback.pace} setPace={playback.setPace} />
          </div>
          <div className="field">
            <label><input type="checkbox" checked={lessonsOn} onChange={(e) => { setLessonsOn(e.target.checked); try { localStorage.setItem(LESSONS_KEY, e.target.checked ? 'on' : 'off'); } catch { /* ignore */ } }} /> Show rules lessons the first time a rule matters</label>
          </div>
          <div className="field">
            <span className="label">Theme</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['light', 'dark'] as const).map((th) => (
                <button key={th} className="btn secondary small" onClick={() => { document.documentElement.dataset['theme'] = th; try { localStorage.setItem('universe:theme', th); } catch { /* ignore */ } }}>{th}</button>
              ))}
            </div>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>Reduced motion follows your system setting: movement becomes a fade and the timing stays the same.</p>
        </Sheet>
      )}
    </FlipRoot>
  );
}
