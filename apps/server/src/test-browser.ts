// A browser's id cookie, for tests that start a sign-in: the server starts
// one only in a browser it has given an id (signInOrder.ts).

import type { UniverseApp } from './app.js';

/** The cookie of a browser that has just opened the sign-in page, as
 *  `name=value`. */
export async function orderCookie(app: UniverseApp, headers: Record<string, string> = {}): Promise<string> {
  const res = await app.fastify.inject({ method: 'GET', url: '/api/auth/providers', headers });
  const c = res.cookies.find((x) => x.name.includes('universe_order_'));
  if (!c) throw new Error('the sign-in page gave no id');
  return `${c.name}=${c.value}`;
}
