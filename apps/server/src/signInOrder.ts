// The order of sign-ins and sign-outs in one browser (T38; observation O2).
//
// Each browser holds a cookie with a random id. The server keeps a number per
// browser that every sign-in and sign-out there moves on. A sign-in attempt
// (an email link, a Discord or Google trip) records the number when it
// starts, and goes through only if the number has not moved since: a sign-in
// started before a later sign-in or sign-out is refused, however late its
// completion is sent. A sign-out is always accepted. Both end every session
// the browser has, so an answer that arrives late carries a cookie that no
// longer works.
//
// Rows are made only by starting a sign-in (which is rate limited) or
// finishing one, never by signing out.

import type { Kysely } from 'kysely';
import type { DB } from './db/schema.js';
import { hashToken, newToken, now } from './identity.js';

/** Where a sign-in attempt began: the browser (its id's stored form) and the
 *  browser's number at that moment. */
export interface SignInAttempt { browserHash: string; turn: number }

export const parseBrowserId = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
export const newBrowserId = (): string => newToken();

export const attemptValue = (a: SignInAttempt): string => `${a.browserHash}.${a.turn}`;
export function parseAttempt(value: unknown): SignInAttempt | null {
  const m = typeof value === 'string' ? /^([a-f0-9]{64})\.(\d{1,9})$/.exec(value) : null;
  return m ? { browserHash: m[1]!, turn: Number(m[2]) } : null;
}

/** A sign-in starts: the browser gets a row if it has none, and the attempt
 *  gets the number as it stands. */
export async function startAttempt(db: Kysely<DB>, browserId: string): Promise<SignInAttempt> {
  const browserHash = hashToken(browserId);
  const row = await db.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 0, updated_at: now() })
    .onConflict((oc) => oc.column('browser_hash').doUpdateSet({ updated_at: now() }))
    .returning('turn').executeTakeFirstOrThrow();
  return { browserHash, turn: row.turn };
}

/** Whether nothing has happened in the browser since the attempt started. */
export async function isCurrent(db: Kysely<DB>, attempt: SignInAttempt): Promise<boolean> {
  const row = await db.selectFrom('sign_in_order').select('turn')
    .where('browser_hash', '=', attempt.browserHash).executeTakeFirst();
  return row?.turn === attempt.turn;
}

/** A sign-in takes the next number, inside its transaction; false when
 *  something else got there since the attempt started. */
export async function takeTurn(trx: Kysely<DB>, attempt: SignInAttempt): Promise<boolean> {
  const moved = await trx.updateTable('sign_in_order').set({ turn: attempt.turn + 1, updated_at: now() })
    .where('browser_hash', '=', attempt.browserHash).where('turn', '=', attempt.turn).executeTakeFirst();
  return Number(moved.numUpdatedRows) === 1;
}

/** Move a browser's number on whatever it was: a sign-out, or a sign-in
 *  begun before attempts were recorded. Only `create` makes a missing row. */
export async function bumpTurn(trx: Kysely<DB>, browserHash: string, create = false): Promise<void> {
  if (create) {
    await trx.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 0, updated_at: now() })
      .onConflict((oc) => oc.column('browser_hash').doNothing()).execute();
  }
  await trx.updateTable('sign_in_order')
    .set((eb) => ({ turn: eb('turn', '+', 1), updated_at: now() }))
    .where('browser_hash', '=', browserHash).execute();
}
