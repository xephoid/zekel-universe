// A browser's id cookie, for tests that start a sign-in: the server starts
// one only in a browser that holds an id (signInOrder.ts).

import { browserIdCookie, newBrowserId } from './signInOrder.js';

/** The cookie of a browser that has opened the sign-in page, as `name=value`. */
export function orderCookie(prefix = 'universe_order'): string {
  const id = newBrowserId();
  return `${browserIdCookie(prefix, id)}=${id}`;
}
