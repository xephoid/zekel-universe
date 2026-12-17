// The order of sign-ins and sign-outs in one browser (T38; observation O2).
//
// Each browser holds a cookie with a random id and a number. The server keeps
// the number too, in a row per id, and every sign-in and sign-out in that
// browser moves it on and answers with the new one. So the number a request
// carries is what the browser knew when the request was sent.
//
// A sign-in attempt (an email link, a Discord or Google trip) goes by the
// number its start carried, never by one read when the start is handled. It
// goes through only if the number has not moved since: a sign-in started
// before a later sign-in or sign-out is refused, however long its start or
// its completion was held up, on the way or inside the server. A sign-out is
// always accepted. Both end every session the browser has, so an answer that
// arrives late carries a cookie that no longer works.
//
// The sign-in page gives the browser its id when it opens, and the id's row
// is written then. A sign-in starts only under an id that has a row, so there
// is no moment when a start is under way and a sign-out finds nothing to move
// on. An id without a row stays useless: no row is ever made for it again.
//
// A browser can hold more than one id: a page opened twice at once in a
// browser that has none is given two, and neither request can know of the
// other. So each id has a cookie name of its own and never replaces another,
// and a sign-in or sign-out moves on every id the browser holds. An answer
// that arrives late can put back an older number under the same id. That only
// makes the next start refused, with the right number in the refusal.
//
// Rows are made only by giving an id (which is rate limited) or finishing a
// sign-in, never by signing out.

import type { Kysely } from 'kysely';
import type { DB } from './db/schema.js';
import { hashToken, newToken, now } from './identity.js';

/** Where a sign-in attempt began: one of the browser's ids (its stored form)
 *  and that id's number at the moment, the highest of any id it held. */
export interface SignInAttempt { browserHash: string; turn: number }

/** An id the browser holds, its stored form, and the number it carried. */
export interface HeldId { id: string; browserHash: string; turn: number }

/** The cookie an id is kept in. Each has its own name, so an answer that
 *  arrives late never writes over another id. */
export const browserIdCookie = (prefix: string, id: string): string => `${prefix}_${hashToken(id).slice(0, 16)}`;
export const browserIdValue = (id: string, turn: number): string => `${id}.${turn}`;

/** Every id the browser holds. */
export function heldIdsIn(prefix: string, cookies: Record<string, string | undefined>): HeldId[] {
  return Object.entries(cookies).flatMap(([name, value]) => {
    const m = /^([A-Za-z0-9_-]{43})\.(\d{1,9})$/.exec(value ?? '');
    return m && name === browserIdCookie(prefix, m[1]!)
      ? [{ id: m[1]!, browserHash: hashToken(m[1]!), turn: Number(m[2]) }] : [];
  });
}

export const attemptValue = (a: SignInAttempt): string => `${a.browserHash}.${a.turn}`;
export function parseAttempt(value: unknown): SignInAttempt | null {
  const m = typeof value === 'string' ? /^([a-f0-9]{64})\.(\d{1,9})$/.exec(value) : null;
  return m ? { browserHash: m[1]!, turn: Number(m[2]) } : null;
}

/** The ids' rows, in one order everywhere so two transactions moving the same
 *  ids on wait for each other instead of deadlocking. */
async function rowsOf(db: Kysely<DB>, hashes: string[]) {
  if (!hashes.length) return [];
  const rows = await db.selectFrom('sign_in_order').select(['browser_hash', 'turn'])
    .where('browser_hash', 'in', [...new Set(hashes)]).execute();
  return rows.sort((a, b) => (a.browser_hash < b.browser_hash ? -1 : 1));
}

/** The numbers the ids have now; an id with no row is left out. */
export async function turnsOf(db: Kysely<DB>, hashes: string[]): Promise<Map<string, number>> {
  return new Map((await rowsOf(db, hashes)).map((r) => [r.browser_hash, r.turn]));
}

/** A new id for a browser, with its row: the row is there before the browser
 *  can send anything under the id. */
export async function giveId(db: Kysely<DB>): Promise<HeldId> {
  const id = newToken();
  const browserHash = hashToken(id);
  await db.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 0, updated_at: now() }).execute();
  return { id, browserHash, turn: 0 };
}

/** A sign-in starts in a browser that sent these ids. The attempt goes by
 *  the one with the highest number, as the browser sent it. 'no_id': none of
 *  them has a row. 'overtaken': one has moved on since the start was sent. */
export async function startAttempt(db: Kysely<DB>, held: HeldId[]): Promise<SignInAttempt | 'no_id' | 'overtaken'> {
  const turns = await turnsOf(db, held.map((h) => h.browserHash));
  const known = held.filter((h) => turns.has(h.browserHash));
  if (!known.length) return 'no_id';
  // Only to say so early: the completion's own check refuses it too, also
  // when the number moves after this read.
  if (known.some((h) => turns.get(h.browserHash) !== h.turn)) return 'overtaken';
  // Still in use, so not swept.
  await db.updateTable('sign_in_order').set({ updated_at: now() })
    .where('browser_hash', 'in', known.map((h) => h.browserHash)).execute();
  const { browserHash, turn } = known.reduce((a, b) => (b.turn > a.turn ? b : a));
  return { browserHash, turn };
}

/** Whether nothing has happened in the browser since the attempt started:
 *  its own id has not moved, and no other id the browser now holds (`held`,
 *  stored forms) is past it. Another id can be past it only when the two were
 *  given out at once and something has since been done under the other. */
export async function isCurrent(db: Kysely<DB>, attempt: SignInAttempt, held: string[]): Promise<boolean> {
  const rows = await rowsOf(db, [attempt.browserHash, ...held]);
  return rows.some((r) => r.browser_hash === attempt.browserHash && r.turn === attempt.turn)
    && rows.every((r) => r.turn <= attempt.turn);
}

/** A sign-in moves every id on, inside its transaction, and returns the new
 *  numbers; null when something else got there since the attempt started, and
 *  the caller then rolls back.
 *  The same test as isCurrent, made on the rows this transaction now holds. */
export async function takeTurn(trx: Kysely<DB>, attempt: SignInAttempt, held: string[]): Promise<Map<string, number> | null> {
  const moved = await bumpTurns(trx, [attempt.browserHash, ...held]);
  return moved.get(attempt.browserHash) === attempt.turn + 1
    && [...moved.values()].every((turn) => turn <= attempt.turn + 1) ? moved : null;
}

/** Move ids on whatever their numbers were: a sign-out, or a sign-in. Returns
 *  the new numbers. An id with no row gets none. */
export async function bumpTurns(trx: Kysely<DB>, hashes: string[]): Promise<Map<string, number>> {
  const moved = new Map<string, number>();
  for (const { browser_hash } of await rowsOf(trx, hashes)) {
    const row = await trx.updateTable('sign_in_order')
      .set((eb) => ({ turn: eb('turn', '+', 1), updated_at: now() }))
      .where('browser_hash', '=', browser_hash).returning('turn').executeTakeFirst();
    if (row) moved.set(browser_hash, row.turn);
  }
  return moved;
}

/** Give an id a row if it has none: for a sign-in begun before attempts were
 *  recorded. */
export async function ensureRow(trx: Kysely<DB>, browserHash: string): Promise<void> {
  await trx.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 0, updated_at: now() })
    .onConflict((oc) => oc.column('browser_hash').doNothing()).execute();
}
