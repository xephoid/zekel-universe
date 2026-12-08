// The order of sign-ins and sign-outs in one browser (T38; observation O2).
//
// Each browser holds a cookie `<random id>.<number>`: the number of the last
// sign-in or sign-out it has heard of. The server keeps the true number per
// browser. A sign-in is accepted only if the number it was sent with is still
// the true one, so a sign-in held up on the way cannot undo a later choice.
// A sign-out is always accepted and moves the number on. Both end every
// session the browser has, so an answer that arrives late carries a cookie
// that no longer works.
//
// No row means nothing to be behind: any number is accepted. Rows are made
// only by a sign-in or by signing out of a session, never by asking.

import type { Kysely } from 'kysely';
import type { DB } from './db/schema.js';
import { hashToken, newToken, now } from './identity.js';

export interface BrowserPlace { id: string; turn: number }

export function parsePlace(value: unknown): BrowserPlace | null {
  const m = typeof value === 'string' ? /^([A-Za-z0-9_-]{43})\.(\d{1,9})$/.exec(value) : null;
  return m ? { id: m[1]!, turn: Number(m[2]) } : null;
}

export const placeValue = (p: BrowserPlace): string => `${p.id}.${p.turn}`;
export const newPlace = (): BrowserPlace => ({ id: newToken(), turn: 0 });

/** The server's number for a browser; null when it has none. */
export async function currentTurn(db: Kysely<DB>, id: string): Promise<number | null> {
  const row = await db.selectFrom('sign_in_order').select('turn')
    .where('browser_hash', '=', hashToken(id)).executeTakeFirst();
  return row ? row.turn : null;
}

/** Whether a sign-in sent from this place is still the latest choice. */
export async function isCurrent(db: Kysely<DB>, place: BrowserPlace): Promise<boolean> {
  const turn = await currentTurn(db, place.id);
  return turn === null || turn === place.turn;
}

/** A sign-in takes the next number, inside its transaction: the new number,
 *  or null when something else got there first. */
export async function takeTurn(trx: Kysely<DB>, place: BrowserPlace): Promise<number | null> {
  const browser_hash = hashToken(place.id);
  const next = place.turn + 1;
  const moved = await trx.updateTable('sign_in_order').set({ turn: next, updated_at: now() })
    .where('browser_hash', '=', browser_hash).where('turn', '=', place.turn).executeTakeFirst();
  if (Number(moved.numUpdatedRows) === 1) return next;
  const made = await trx.insertInto('sign_in_order').values({ browser_hash, turn: next, updated_at: now() })
    .onConflict((oc) => oc.column('browser_hash').doNothing()).executeTakeFirst();
  return Number(made.numInsertedOrUpdatedRows) === 1 ? next : null;
}

/** A sign-out moves the number on whatever it was; returns the new one.
 *  `browserHash` is the stored form of the browser's id. */
export async function bumpTurn(trx: Kysely<DB>, browserHash: string): Promise<number> {
  const row = await trx.insertInto('sign_in_order').values({ browser_hash: browserHash, turn: 1, updated_at: now() })
    .onConflict((oc) => oc.column('browser_hash').doUpdateSet((eb) => ({
      turn: eb('sign_in_order.turn', '+', 1), updated_at: now(),
    })))
    .returning('turn').executeTakeFirstOrThrow();
  return row.turn;
}
