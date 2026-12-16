// The order of sign-ins and sign-outs in one browser (T38; observation O2).
//
// Each browser holds a cookie with a random id. The server keeps a number per
// id that every sign-in and sign-out there moves on. A sign-in attempt (an
// email link, a Discord or Google trip) records an id and its number when it
// starts, and goes through only if the number has not moved since: a sign-in
// started before a later sign-in or sign-out is refused, however late its
// completion is sent. A sign-out is always accepted. Both end every session
// the browser has, so an answer that arrives late carries a cookie that no
// longer works.
//
// A sign-in starts only in a browser that already holds an id, which the
// sign-in page is given when it opens. So every sign-in and sign-out sent
// after a start carries that start's id, whether or not the start has been
// answered, and moves it on.
//
// A browser can hold more than one id: a page opened twice at once in a
// browser that has none is given two, and neither request can know of the
// other. So each id has a cookie name of its own and never replaces another,
// and a sign-in or sign-out moves on every id the browser holds.
//
// Rows are made only by starting a sign-in (which is rate limited) or
// finishing one, never by signing out.

import type { Kysely } from 'kysely';
import type { DB } from './db/schema.js';
import { hashToken, newToken, now } from './identity.js';

/** Where a sign-in attempt began: one of the browser's ids (its stored form)
 *  and that id's number at the moment, the highest of any id it held. */
export interface SignInAttempt { browserHash: string; turn: number }

const isBrowserId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const newBrowserId = (): string => newToken();

/** The cookie an id is kept in. Each has its own name, so an answer that
 *  arrives late adds its id and never writes over another. */
export const browserIdCookie = (prefix: string, id: string): string => `${prefix}_${hashToken(id).slice(0, 16)}`;

/** Every id the browser holds. */
export function browserIdsIn(prefix: string, cookies: Record<string, string | undefined>): string[] {
  return Object.entries(cookies)
    .filter(([name, value]) => isBrowserId(value) && name === browserIdCookie(prefix, value))
    .map(([, value]) => value!);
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

/** A sign-in starts in a browser holding these ids (at least one). The attempt goes by the id with the highest number. */
export async function startAttempt(db: Kysely<DB>, ids: string[]): Promise<SignInAttempt> {
  const held = await rowsOf(db, ids.map(hashToken));
  if (held.length) {
    const first = held.reduce((a, b) => (b.turn > a.turn ? b : a));
    // Still in use, so not swept.
    await db.updateTable('sign_in_order').set({ updated_at: now() })
      .where('browser_hash', 'in', held.map((r) => r.browser_hash)).execute();
    return { browserHash: first.browser_hash, turn: first.turn };
  }
  const browserHash = hashToken(ids[0]!);
  const row = await db.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 0, updated_at: now() })
    .onConflict((oc) => oc.column('browser_hash').doUpdateSet({ updated_at: now() }))
    .returning('turn').executeTakeFirstOrThrow();
  return { browserHash, turn: row.turn };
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

/** A sign-in moves every id on, inside its transaction; false when something
 *  else got there since the attempt started, and the caller then rolls back.
 *  The same test as isCurrent, made on the rows this transaction now holds. */
export async function takeTurn(trx: Kysely<DB>, attempt: SignInAttempt, held: string[]): Promise<boolean> {
  const moved = await bumpTurns(trx, [attempt.browserHash, ...held]);
  return moved.get(attempt.browserHash) === attempt.turn + 1
    && [...moved.values()].every((turn) => turn <= attempt.turn + 1);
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
