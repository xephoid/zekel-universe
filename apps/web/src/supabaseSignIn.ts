// Sign-in with Discord or Google through Supabase (T09). The server runs
// Supabase's PKCE flow (apps/server/src/supabaseAuth.ts): it keeps the
// secret in an HttpOnly cookie and trades the code itself, so this page
// never holds a Supabase token and needs no Supabase library. The page only
// asks the server where to go, goes, and hands the server the one-time code
// Discord or Google send back.

import { api, ApiRequestError } from './api';
import { leaveTo } from './leave';

export type SignInProvider = 'discord' | 'google';

/** Where the player goes after signing in: the same key the email link uses. */
export const NEXT_KEY = 'universe:signin:next';

/** Start the trip to Discord or Google. The page leaves for Supabase. */
export async function startSignIn(provider: SignInProvider, next: string): Promise<void> {
  try { sessionStorage.setItem(NEXT_KEY, next); } catch { /* ignore */ }
  const { url } = await api.startSupabaseSignIn(provider);
  leaveTo(url);
}

/** Why a sign-in did not finish, for the player. `retry`: the same code
 *  can be tried again (the server or Supabase did not answer). `unsure`:
 *  the answer was lost, so the sign-in may have finished anyway (the cookie
 *  can arrive even when the rest of the answer does not). */
export class SignInError extends Error {
  constructor(message: string, readonly retry: boolean, readonly unsure = false) { super(message); }
}

const UNSURE = 'We could not tell whether the sign-in finished: the answer was lost on the way. See which account you are signed in with, or try again.';

/** The completion in flight, per code: React's development double run waits
 *  on the first rather than sending the code twice. A failure lets the same
 *  code be tried again. */
let inFlight: { code: string; run: Promise<void> } | null = null;

/** Hand the code to the server, which signs the player in. Throws a
 *  SignInError otherwise; `retry` when the server or Supabase did not
 *  answer, so the same code may still work. Sending it again is safe: the
 *  server refuses a code that is spent. */
export function finishSignIn(code: string): Promise<void> {
  if (inFlight?.code === code) return inFlight.run;
  const run = (async () => {
    try {
      await api.completeSupabaseSignIn(code);
    } catch (e) {
      if (e instanceof ApiRequestError) {
        throw new SignInError(e.message, e.code === 'sign_in_unavailable' || e.code === 'too_many_requests' || e.code === 'sign_in_superseded');
      }
      throw new SignInError(UNSURE, true, true);
    }
  })();
  const entry = { code, run };
  inFlight = entry;
  run.catch(() => { if (inFlight === entry) inFlight = null; });
  return run;
}

/** Where to go after signing in: a page of this site only. The address is
 *  parsed as the browser will read it, so `//other.site`, `/\other.site` and
 *  full addresses elsewhere all go home instead. */
export function safeNext(next: string | null): string {
  if (!next) return '/';
  try {
    const url = new URL(next, window.location.origin);
    // The whole checked address, not its path: a path such as `//other.site`
    // would be read as another site.
    return url.origin === window.location.origin ? url.href : '/';
  } catch {
    return '/';
  }
}
