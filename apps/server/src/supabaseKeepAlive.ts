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
// role, so it needs no table and reads no data. With GraphQL switched on the
// function answers the query; with it switched off, a stand-in function in
// the database answers "pg_graphql extension is not enabled." Either answer
// came out of the database, which is the point, so both count as success.
// Any other answer is a failure, whatever its status.
//
// Supabase does not say which requests it counts; this is the one most
// likely to, and docs/auth-supabase-plan.md says what can and cannot be
// checked.
//
// Every attempt is logged. The key is never logged, nor anything Supabase
// sends back.

/** Four times a day: "a few user requests to the database each day". */
export const KEEP_ALIVE_EVERY_MS = 6 * 60 * 60 * 1000;

const KEEP_ALIVE_PATH = '/graphql/v1';
const KEEP_ALIVE_BODY = JSON.stringify({ query: '{ __typename }' });
/** Both expected answers are under 100 bytes. */
const MAX_ANSWER_BYTES = 4096;
/** What the database's stand-in function says when GraphQL is off. */
const GRAPHQL_OFF_MESSAGE = 'pg_graphql extension is not enabled.';

export type KeepAliveResult =
  /** `answer`: GraphQL answered the query, or the database's stand-in
   *  function said GraphQL is off. */
  | { ok: true; status: number; answer: 'graphql' | 'graphql_off' }
  /** `reason` is a short code: `status_<n>`, `unreachable`, `timeout`,
   *  `unreadable_answer` or `unexpected_answer`. */
  | { ok: false; reason: string };

export interface KeepAliveOptions {
  /** The project's address, e.g. https://abcd.supabase.co */
  url: string;
  /** The project's publishable key (public; sent as Supabase's apikey). */
  publishableKey: string;
  /** Tests pass their own; otherwise fetch. */
  fetchFn?: typeof fetch;
  /** How long to wait for the whole answer. */
  timeoutMs?: number;
}

/** Which of the two expected answers this is, or null. */
export function keepAliveAnswer(text: string): 'graphql' | 'graphql_off' | null {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return null; }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { data, errors } = body as { data?: unknown; errors?: unknown };
  if (errors === undefined || errors === null) {
    const typename = (data as { __typename?: unknown } | null | undefined)?.__typename;
    return typeof typename === 'string' && typename !== '' ? 'graphql' : null;
  }
  if (data !== undefined && data !== null) return null;
  if (!Array.isArray(errors) || errors.length !== 1) return null;
  return (errors[0] as { message?: unknown } | null)?.message === GRAPHQL_OFF_MESSAGE ? 'graphql_off' : null;
}

/** An answer as text, or null when it is longer than `max`: the part
 *  already received is dropped and the rest is not read. */
async function readBounded(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function failureOf(e: unknown): KeepAliveResult {
  const name = (e as { name?: unknown } | null)?.name;
  return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable' };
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
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch (e) {
    return failureOf(e);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, reason: `status_${res.status}` };
  }
  let text: string | null;
  try {
    text = await readBounded(res, MAX_ANSWER_BYTES);
  } catch (e) {
    const failure = failureOf(e);
    return failure.ok === false && failure.reason === 'timeout' ? failure : { ok: false, reason: 'unreadable_answer' };
  }
  const answer = text === null ? null : keepAliveAnswer(text);
  return answer ? { ok: true, status: res.status, answer } : { ok: false, reason: 'unexpected_answer' };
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
        log.info(`supabase keep-alive: ok (${result.status}, ${result.answer === 'graphql' ? 'graphql answered' : 'graphql is off, the database answered'})`);
      } else {
        log.error(
          `supabase keep-alive: FAILED (${result.reason}). Sign-in with Discord and Google may be down; ` +
          'if this repeats, open the Supabase dashboard and see whether the project is paused.',
        );
      }
    } catch {
      // Only a logger that throws gets here; there is nowhere left to say so.
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(() => { void run(); }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
