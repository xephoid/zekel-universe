// Keeps a free-plan Supabase project from being paused (T09).
//
// Supabase pauses a free project that gets too little "user database
// activity" over a week, and sign-in with Discord and Google then stops
// until someone restores it by hand. Its guide says a few user requests to
// the database each day is typically enough, and promises nothing more.
//
// So the server sends one small request that runs in the project's database,
// when it starts and every six hours after. It uses only what sign-in
// already has: the project address and the publishable key.
//
// The request is a GraphQL query for nothing (`{ __typename }`). Supabase's
// data API answers it by calling a function in the database as the public
// role, whether or not GraphQL is switched on, so it needs no table and
// reads no data. Supabase does not say which requests it counts; this is the
// one most likely to, and docs/auth-supabase-plan.md says how to check.
//
// Every attempt is logged. The key is never logged, nor anything Supabase
// sends back.

/** Four times a day: "a few user requests to the database each day". */
export const KEEP_ALIVE_EVERY_MS = 6 * 60 * 60 * 1000;

const KEEP_ALIVE_PATH = '/graphql/v1';
const KEEP_ALIVE_BODY = JSON.stringify({ query: '{ __typename }' });

export type KeepAliveResult =
  | { ok: true; status: number }
  /** `reason` is a short code: `status_<n>`, `unreachable` or `timeout`. */
  | { ok: false; reason: string };

export interface KeepAliveOptions {
  /** The project's address, e.g. https://abcd.supabase.co */
  url: string;
  /** The project's publishable key (public; sent as Supabase's apikey). */
  publishableKey: string;
  /** Tests pass their own; otherwise fetch. */
  fetchFn?: typeof fetch;
}

/** One keep-alive request. Never throws. */
export async function pingSupabase(opts: KeepAliveOptions): Promise<KeepAliveResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(`${opts.url.replace(/\/$/, '')}${KEEP_ALIVE_PATH}`, {
      method: 'POST',
      headers: { apikey: opts.publishableKey, 'content-type': 'application/json' },
      body: KEEP_ALIVE_BODY,
      // Never follow a redirect: the key goes to the project and nowhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable' };
  }
  // The answer itself is not needed.
  await res.body?.cancel().catch(() => undefined);
  return res.ok ? { ok: true, status: res.status } : { ok: false, reason: `status_${res.status}` };
}

/** The part of the server's logger the keep-alive uses. */
export interface KeepAliveLog {
  info(msg: string): void;
  error(msg: string): void;
}

export interface KeepAliveJob {
  /** Stop the timer. A request already on its way is left to finish. */
  stop(): void;
}

/**
 * Send a keep-alive now and then every `everyMs`. Returns null, and does
 * nothing, when Supabase is not set up.
 */
export function startSupabaseKeepAlive(opts: {
  supabase: { url: string; publishableKey: string } | null;
  log: KeepAliveLog;
  everyMs?: number;
  fetchFn?: typeof fetch;
}): KeepAliveJob | null {
  const { supabase, log } = opts;
  if (!supabase) return null;
  const everyMs = opts.everyMs ?? KEEP_ALIVE_EVERY_MS;
  let busy = false;
  const run = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const result = await pingSupabase({ ...supabase, fetchFn: opts.fetchFn });
      if (result.ok) {
        log.info(`supabase keep-alive: ok (${result.status})`);
      } else {
        log.error(
          `supabase keep-alive: FAILED (${result.reason}). Sign-in with Discord and Google may be down; ` +
          'if this repeats, open the Supabase dashboard and see whether the project is paused.',
        );
      }
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(() => { void run(); }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
