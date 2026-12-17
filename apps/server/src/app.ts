// App assembly: Fastify REST + Socket.IO over the same HTTP server.
// Auth is two cookies, universe_auth (signed-in user session) and
// universe_guest (guest cookie), both holding bearer tokens hashed at rest.

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import type { Server as SocketServer, Socket } from 'socket.io';
import { sql, type Kysely } from 'kysely';
import type {
  CreateTableRequest, CreateTableResponse, FriendsResponse, GameCatalogEntry, GameReferenceResponse, GameResponse,
  ConfigResponse, GamesResponse, InvitesResponse, JoinTableAck, JoinTableMessage, MeResponse, MoveAck, MoveMessage, MyTablesResponse, QueryAck, QueryMessage,
  SeatSummary, TableEventsResponse, TableInvite, TableResponse, TableStatus, TableSummary, UndoAck, UndoMessage, GameUpdate, UpdatesResponse, DesignerResponse, DesignerProfile, DesignersResponse, WatchResponse } from '@universe/shared';
import { SOCKET_EVENTS } from '@universe/shared';
import { EngineError } from '@universe/engine-client';

import type { DB } from './db/schema.js';
import { assignFirstTwo, parseJson } from './db/index.js';
import { newId, newToken, hashToken, now, type Principal } from './identity.js';
import {
  consumeSignInLink, peekSignInLink, GUEST_TTL_MS, guestExpiresAt, isWellFormedNonce, issueSignInLink, LINK_TTL_MS, RateLimiter,
  SESSION_TTL_MS, sweepExpired,
} from './auth.js';
import type { Mailer } from './email.js';
import {
  isSignInProvider, isWellFormedVerifier, newPkcePair, SIGN_IN_PROVIDERS, SupabaseTokenError,
  type SupabaseService, type SupabaseSignIn,
} from './supabaseAuth.js';
import type { EngineService } from './engine.js';
import { isHostOf, TableError, TableService, type SeatRecord, type TableRecord } from './tables/service.js';
import { Realtime, MoveError } from './realtime.js';
import { historyEvent, ownsSeat, toWireEvent } from './events.js';
import { originAllowed } from './sockets.js';
import { parseClientIpHeader } from './config.js';

export const AUTH_COOKIE = 'universe_auth';
export const GUEST_COOKIE = 'universe_guest';
/** The sign-in nonce: set when a browser asks for a link, required when the
 *  link is opened (SEC-03-F11). Over HTTPS it carries the `__Host-` prefix,
 *  so a sibling subdomain cannot plant one. */
export const SIGNIN_COOKIE = 'universe_signin';
/** Holds the PKCE secret of a Discord or Google sign-in in progress (T09),
 *  in the browser that started it; HttpOnly, so page scripts never see it. */
export const OAUTH_COOKIE = 'universe_oauth';
/** How long a Discord or Google sign-in may take, start to finish. */
const OAUTH_TTL_S = 10 * 60;
/** Starts the name of each cookie holding an id of the browser and its
 *  number, for ordering its sign-ins and sign-outs (T38, signInOrder.ts).
 *  Cleared only when the server no longer knows the id. */
export const ORDER_COOKIE = 'universe_order';
/** Where the Discord or Google sign-in in progress began (signInOrder.ts). */
export const OAUTH_ORDER_COOKIE = 'universe_oauth_order';
const ORDER_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const GUEST_COOKIE_MAX_AGE_S = Math.floor(GUEST_TTL_MS / 1000);

import {
  attemptValue, browserIdCookie, browserIdValue, bumpTurns, giveId, heldIdsIn, isCurrent, parseAttempt,
  startAttempt, takeTurn, turnsOf, ensureRow,
  type HeldId, type SignInAttempt,
} from './signInOrder.js';
import { DESIGNERS, ZEKEL_GAMES, ZEKEL_UPDATES } from './storefront.js';
import { isAdminUser, registerAdmin } from './admin.js';
import type { AnalyticsConfig } from './analytics.js';
import { renderIndexHtml, robotsTxt, sitemapXml, type SeoGame } from './seo.js';

export interface BuildAppOptions {
  db: Kysely<DB>;
  engine: EngineService;
  mailer: Mailer;
  secretKey: string;
  /** public origin, used in sign-in links */
  appOrigin: string;
  /** origins allowed to make state-changing requests and open sockets */
  allowedOrigins: string[];
  secureCookies: boolean;
  io?: SocketServer; // injected in tests; created by index.ts in production
  logger?: boolean;
  /** abuse limits, lowered in tests */
  limits?: { guestsPerIp?: number; tablesPerPrincipal?: number; lookupsPerUser?: number; linksPerIp?: number; browsersPerIp?: number };
  /** A header the hosting platform writes with the client's address, such
   *  as cf-connecting-ip on Render; it keys the per-client limits. Unset:
   *  the socket's peer address. X-Forwarded-For is never read. */
  clientIpHeader?: string | null;
  /** By-turns email nudges: how long a player must be away and up before
   *  the email goes, and how often the server looks (0 disables the timer). */
  turnNudge?: { delayMs: number; sweepMs: number };
  /** How often open sockets have their session or guest token checked
   *  again, so one that only listens still stops after sign-out or expiry
   *  (0 disables the timer; every message is checked regardless). */
  socketRecheckMs?: number;
  /** Sign-in emails whose accounts may use the admin page (/api/admin/*).
   *  Empty: nobody can. */
  adminEmails?: string[];
  /** Sign-in with Discord and Google through Supabase (T09): the server runs
   *  Supabase's PKCE flow (supabaseAuth.ts). Unset: those buttons are not
   *  offered and the routes answer 404. */
  supabase?: SupabaseService | null;
  /** PostHog site analytics, handed to the page at /api/config and allowed
   *  in its Content-Security-Policy. Unset: the page sends nothing. */
  analytics?: AnalyticsConfig | null;
  /** Test-only: expose the ConsoleMailer's outbox at /api/test/outbox.
   *  Must never be set in production (index.ts enforces). */
  testOutbox?: boolean;
}

/** A read-only engine question: at most this many per connection per window. */
const QUERY_BURST = 30;
const QUERY_WINDOW_MS = 10_000;

export interface UniverseApp {
  fastify: FastifyInstance;
  io: SocketServer | null;
  tableService: TableService;
  realtime: Realtime;
  /** Read a request's principal from its cookie header; null when anonymous. */
  principalFromCookies(cookieHeader: string | undefined): Promise<Principal | null>;
  /** Reload the game catalog from the engine (also done on startup). */
  refreshCatalog(): Promise<number>;
  /** Send the by-turns email nudges that are due (also done on a timer). */
  sendDueNudges(): Promise<number>;
  /** Check every open socket's credential again and disconnect the ones that
   *  no longer work; returns how many were cut (also done on a timer). */
  recheckSockets(): Promise<number>;
  /** How many credential rooms are being revoked right now (each is
   *  removed once its request's work and reply have both finished). */
  revocationsInProgress(): number;
}

/** What a request or socket authenticated with, kept so it can be checked
 *  again later: the session's token hash, or the guest's id. */
type Credential =
  | { kind: 'session'; tokenHash: string; expiresAt: number }
  | { kind: 'guest'; guestId: string; expiresAt: number };

/** The Socket.IO room every socket of one credential joins, so sign-out
 *  and guest upgrade can disconnect them all. */
function credentialRoom(c: { kind: 'session'; tokenHash: string } | { kind: 'guest'; guestId: string }): string {
  return c.kind === 'session' ? `cred:session:${c.tokenHash}` : `cred:guest:${c.guestId}`;
}

/** What a session stores of the sign-in link that made it: a hash under its
 *  own prefix, so it never equals the link row's own token hash. */
function linkProof(token: string): string {
  return hashToken(`signin-link:${token}`);
}

const ENDED = 'Your session has ended. Sign in again.';

/** A socket message dropped because its socket never passed its check. */
class Refused extends Error {}

export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export function buildApp(opts: BuildAppOptions): UniverseApp {
  const app = Fastify({
    logger: opts.logger ?? process.env.NODE_ENV !== 'test',
    // Request logging would write sign-in tokens and cookies to logs.
    disableRequestLogging: true,
  });
  void app.register(fastifyCookie);
  const db = opts.db;

  const tableService = new TableService(db, opts.engine, opts.secretKey);
  const realtime = new Realtime(db, opts.engine, tableService, opts.mailer, { appOrigin: opts.appOrigin });

  // By turns: a player who is away when their turn comes gets one email
  // after a delay, so a quick return never draws one.
  const nudge = opts.turnNudge ?? { delayMs: 10 * 60 * 1000, sweepMs: 60 * 1000 };
  const sendDueNudges = () => realtime.sendDueNudges(nudge.delayMs);
  if (nudge.sweepMs > 0) {
    const timer = setInterval(() => { sendDueNudges().catch((err) => app.log.error(err)); }, nudge.sweepMs);
    timer.unref?.();
    app.addHook('onClose', async () => { clearInterval(timer); });
  }
  // Sign-in links: a small budget per address (it is that person's inbox)
  // and a larger one per client address, since one office or one test run
  // signs in more than one person.
  const linkLimiter = new RateLimiter(5, 15 * 60 * 1000);
  const linkIpLimiter = new RateLimiter(opts.limits?.linksPerIp ?? 30, 15 * 60 * 1000);
  const supabaseIpLimiter = new RateLimiter(opts.limits?.linksPerIp ?? 30, 15 * 60 * 1000);
  // Browsers given an id for signing in, which stores a row each.
  const browserIpLimiter = new RateLimiter(opts.limits?.browsersPerIp ?? 60, 15 * 60 * 1000);
  const guestLimiter = new RateLimiter(opts.limits?.guestsPerIp ?? 30, 15 * 60 * 1000);
  const tableLimiter = new RateLimiter(opts.limits?.tablesPerPrincipal ?? 30, 60 * 60 * 1000);
  const referenceCache = new Map<string, GameReferenceResponse>();

  // The client address behind the per-client limits (SEC-16-F13). Behind
  // Render, every request's peer is the platform's proxy, so all visitors
  // would share one budget. Render's edge (Cloudflare) writes
  // CF-Connecting-IP on every request and overwrites a caller's copy, so
  // when configured that header names the client. A missing, repeated or
  // malformed value falls back to the peer address; it never gives a
  // caller a budget of their choosing beyond the one address they claim
  // in a header the platform has already replaced.
  const clientIpHeader = parseClientIpHeader(opts.clientIpHeader ?? undefined);
  function clientIp(req: FastifyRequest): string {
    if (clientIpHeader) {
      const value = req.headers[clientIpHeader];
      if (typeof value === 'string') {
        const ip = value.trim();
        if (isIP(ip) !== 0) return ip;
      }
    }
    return req.ip;
  }

  // ---- identity helpers ------------------------------------------------

  async function authenticate(cookieHeader: string | undefined): Promise<{ principal: Principal; credential: Credential } | null> {
    if (!cookieHeader) return null;
    const cookies = fastifyCookie.parse(cookieHeader);
    const authToken = cookies[AUTH_COOKIE];
    if (authToken) {
      const tokenHash = hashToken(authToken);
      const session = await db.selectFrom('auth_sessions').select(['user_id', 'expires_at'])
        .where('token_hash', '=', tokenHash).executeTakeFirst();
      const expiresAt = session ? new Date(session.expires_at).getTime() : 0;
      if (session && expiresAt > Date.now()) {
        return { principal: { kind: 'user', userId: session.user_id }, credential: { kind: 'session', tokenHash, expiresAt } };
      }
    }
    const guestToken = cookies[GUEST_COOKIE];
    if (guestToken) {
      const guest = await db.selectFrom('guests').select(['id', 'upgraded_to_user_id', 'created_at', 'expires_at'])
        .where('token_hash', '=', hashToken(guestToken)).executeTakeFirst();
      // An upgraded guest's token is spent: its seats moved to the user, and
      // the token itself never acts as the user (that is the auth cookie's
      // job, and signing out must end it). A guest token also expires on
      // the server, not only in the browser.
      const expiresAt = guest ? guestExpiresAt(guest) : 0;
      if (guest && !guest.upgraded_to_user_id && expiresAt > Date.now()) {
        return { principal: { kind: 'guest', guestId: guest.id }, credential: { kind: 'guest', guestId: guest.id, expiresAt } };
      }
    }
    return null;
  }

  async function principalFromCookies(cookieHeader: string | undefined): Promise<Principal | null> {
    return (await authenticate(cookieHeader))?.principal ?? null;
  }

  /** Does a credential read when a socket opened still work? Returns its
   *  current expiry, or null when it has been signed out, upgraded or has
   *  expired. The expiry is compared with the time after the read: a read
   *  that started just before expiry and returned after it says expired. */
  async function credentialExpiry(c: Credential): Promise<number | null> {
    if (c.expiresAt <= Date.now()) return null;
    if (c.kind === 'session') {
      const row = await db.selectFrom('auth_sessions').select('expires_at')
        .where('token_hash', '=', c.tokenHash).executeTakeFirst();
      const expiresAt = row ? new Date(row.expires_at).getTime() : 0;
      return expiresAt > Date.now() ? expiresAt : null;
    }
    const row = await db.selectFrom('guests').select(['upgraded_to_user_id', 'created_at', 'expires_at'])
      .where('id', '=', c.guestId).executeTakeFirst();
    if (!row || row.upgraded_to_user_id) return null;
    const expiresAt = guestExpiresAt(row);
    return expiresAt > Date.now() ? expiresAt : null;
  }

  /** Credential rooms whose revocation is in progress, with a count for
   *  overlapping requests. A socket of such a room gets no broadcast and
   *  passes no check, even one that joins the room mid-revocation. */
  const revoking = new Map<string, number>();

  /** Is this socket's credential revoked, or being revoked right now? */
  function isRevoked(socket: Socket): boolean {
    if (socket.data.revoked === true) return true;
    const credential = socket.data.credential as Credential | undefined;
    return !credential || revoking.has(credentialRoom(credential));
  }

  /** A revocation in progress: credential rooms whose sockets get no
   *  broadcast and pass no check from the moment they are added. */
  interface Revocation {
    /** Revoke this credential room's sockets from now on. */
    add(room: string): void;
    /** The database work has finished, well or badly. Call it in a
     *  `finally`; the sockets are cut once this and the reply have both
     *  happened. */
    settled(): void;
  }

  /** Start revoking before the database change. The mark stays until the
   *  database work has settled AND the reply has gone (or the client went
   *  away): a client that drops the request early cannot end it while the
   *  write is still pending, and a socket that connects meanwhile is refused
   *  by its own check. Then every socket still in those rooms is cut, so the
   *  browser holds its new cookies before it reconnects, and the mark is
   *  removed. */
  function beginRevocation(reply: FastifyReply): Revocation {
    const rooms: string[] = [];
    let workDone = false;
    let replyDone = false;
    let finished = false;
    const finish = () => {
      if (finished || !workDone || !replyDone) return;
      finished = true;
      if (rooms.length > 0) io?.in(rooms).disconnectSockets(true);
      for (const room of rooms) {
        const n = (revoking.get(room) ?? 1) - 1;
        if (n > 0) revoking.set(room, n);
        else revoking.delete(room);
      }
    };
    const onReply = () => { replyDone = true; finish(); };
    reply.raw.once('finish', onReply);
    reply.raw.once('close', onReply);
    return {
      add(room) {
        if (finished || rooms.includes(room)) return;
        rooms.push(room);
        revoking.set(room, (revoking.get(room) ?? 0) + 1);
        for (const id of io?.sockets.adapter.rooms.get(room) ?? []) {
          const socket = io!.sockets.sockets.get(id);
          if (socket) socket.data.revoked = true;
        }
      },
      settled() { workDone = true; finish(); },
    };
  }

  function principalOf(req: FastifyRequest): Promise<Principal | null> {
    return principalFromCookies(req.headers.cookie);
  }

  async function requirePrincipal(req: FastifyRequest): Promise<Principal> {
    const p = await principalOf(req);
    if (!p) throw new HttpError(401, 'unauthorized', 'Sign in or call POST /api/guests first.');
    return p;
  }

  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: opts.secureCookies,
  };

  // Is this an API request? The router matches the decoded path, so
  // `/%61pi/me` reaches `/api/me`; the raw `req.url` cannot answer this.
  // Ask the matched route first, then the decoded path (for answers with
  // no route, such as a 404). A path that will not decode counts as API,
  // so it gets no-store rather than being treated as a page.
  function isApiRequest(req: FastifyRequest): boolean {
    const route = req.routeOptions.url;
    if (route !== undefined && route.startsWith('/api/')) return true;
    const raw = req.url.split('?', 1)[0]!;
    let decoded: string;
    try { decoded = decodeURIComponent(raw); } catch { return true; }
    return decoded === '/api' || decoded.startsWith('/api/');
  }

  // Every state-changing request must come from the app's own origin. The
  // cookies are SameSite=Lax already; this closes the remaining gap. It
  // covers every path, not just /api/: static files are GET only, and the
  // socket's own requests never reach Fastify (sockets.ts checks those).
  // Checking the path here once let `/%61pi/...` skip the check (SEC-05-F10).
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!originAllowed(req.headers.origin, opts.allowedOrigins)) {
      return reply.code(403).send({ error: 'origin_not_allowed' });
    }
  });

  // The page may send events to the analytics host and nowhere else new. It
  // never loads PostHog's own scripts: script-src stays 'self'.
  const analyticsOrigin = opts.analytics ? ` ${opts.analytics.host}` : '';

  // Security headers on every response; private API answers are never
  // cached by a shared cache. The policy allows the built app's own scripts,
  // inline styles (React style props), same-origin data, and the socket.
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isApiRequest(req)) {
      reply.header('Cache-Control', 'no-store');
    } else {
      reply.header('Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        `font-src 'self' data:; connect-src 'self' ws: wss:${analyticsOrigin}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
    }
  });

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    if (err instanceof TableError) return reply.code(400).send({ error: err.code, message: err.message });
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (typeof e.statusCode === 'number' && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: e.code ?? 'bad_request', message: e.message });
    }
    app.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong on the server.' });
  });

  // Test-only outbox: lets e2e tests read sign-in links the console mailer
  // "sent". It exists only when asked for and only with a ConsoleMailer —
  // a real provider's mail is not recoverable here.
  if (opts.testOutbox) {
    const m = opts.mailer as { sent?: { to: string; subject: string; text: string }[] };
    if (!Array.isArray(m.sent)) {
      throw new Error('testOutbox requires the ConsoleMailer');
    }
    app.get('/api/test/outbox', async () => ({ mails: m.sent }));
  }

  // A health check for the hosting platform: the process is up and the
  // database answers. It does not ask the engine (a slow engine must not
  // get the web service restarted) and says nothing else.
  app.get('/healthz', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      await sql`select 1`.execute(db);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  // Public settings the page needs at startup. Nothing here is secret.
  app.get('/api/config', async (): Promise<ConfigResponse> => ({
    analytics: opts.analytics ? { key: opts.analytics.key, host: opts.analytics.host } : null,
  }));

  // ---- people ------------------------------------------------------------

  app.post('/api/guests', async (req, reply) => {
    // Idempotent: a caller who already has a principal keeps it.
    const existing = await principalOf(req);
    if (existing?.kind === 'guest') {
      const g = await db.selectFrom('guests').selectAll().where('id', '=', existing.guestId).executeTakeFirst();
      if (g) return { guest: { id: g.id, displayName: g.display_name, upgradedToUserId: g.upgraded_to_user_id } };
    }
    if (existing?.kind === 'user') {
      return reply.code(409).send({ error: 'already_signed_in' });
    }
    if (!guestLimiter.allow(`ip:${clientIp(req)}`)) {
      return reply.code(429).send({ error: 'too_many_requests', message: 'Try again in a few minutes.' });
    }
    const body = (req.body ?? {}) as { displayName?: string };
    const id = newId();
    const token = newToken();
    const displayName = body.displayName?.trim().slice(0, 40) || `Guest ${id.slice(0, 6)}`;
    // One clock reading for both times, so the expiry is exactly the lifetime.
    const createdAt = Date.now();
    await db.insertInto('guests').values({
      id, token_hash: hashToken(token), display_name: displayName, created_at: new Date(createdAt).toISOString(),
      upgraded_to_user_id: null, expires_at: new Date(createdAt + GUEST_TTL_MS).toISOString(),
    }).execute();
    reply.setCookie(GUEST_COOKIE, token, { ...cookieOptions, maxAge: GUEST_COOKIE_MAX_AGE_S });
    return { guest: { id, displayName, upgradedToUserId: null } };
  });

  app.get('/api/me', async (req): Promise<MeResponse> => {
    const p = await principalOf(req);
    if (!p) return { user: null, guest: null };
    if (p.kind === 'user') {
      const u = await db.selectFrom('users').selectAll().where('id', '=', p.userId).executeTakeFirst();
      return {
        user: u ? { id: u.id, displayName: u.display_name, avatarUrl: u.avatar_url, bio: u.bio, createdAt: u.created_at } : null,
        guest: null,
        isAdmin: u ? await isAdminUser(db, opts.adminEmails ?? [], u.id) : false,
      };
    }
    const g = await db.selectFrom('guests').selectAll().where('id', '=', p.guestId).executeTakeFirst();
    return {
      user: null,
      guest: g ? { id: g.id, displayName: g.display_name, upgradedToUserId: g.upgraded_to_user_id } : null,
    };
  });

  app.patch('/api/me', async (req) => {
    const p = await requirePrincipal(req);
    const body = (req.body ?? {}) as { displayName?: string; bio?: string };
    const displayName = body.displayName?.trim().slice(0, 40);
    if (!displayName) throw new HttpError(400, 'display_name_required');
    if (p.kind === 'user') {
      await db.updateTable('users').set({ display_name: displayName, bio: body.bio?.slice(0, 280) ?? null })
        .where('id', '=', p.userId).execute();
    } else {
      await db.updateTable('guests').set({ display_name: displayName }).where('id', '=', p.guestId).execute();
    }
    return { ok: true };
  });

  // Passwordless email sign-in: ask for a link, then exchange it. The token
  // travels in the URL fragment, which browsers never send to the server, and
  // the landing page posts it in a body. Asking also sets the sign-in nonce
  // cookie, and only a browser holding it can exchange the link (F11).
  const signinCookieName = opts.secureCookies ? `__Host-${SIGNIN_COOKIE}` : SIGNIN_COOKIE;
  const signinCookieOptions = { ...cookieOptions, path: '/' };

  /** The account behind an email identity, made if there is none yet. */
  async function findOrCreateEmailUser(trx: Kysely<DB>, email: string): Promise<string> {
    const identity = await trx.selectFrom('identities').select('user_id')
      .where('provider', '=', 'email').where('provider_subject', '=', email).executeTakeFirst();
    if (identity) return identity.user_id;
    const userId = newId();
    await trx.insertInto('users').values({
      id: userId, display_name: email.split('@')[0] ?? 'Player', avatar_url: null, bio: null, created_at: now(),
    }).execute();
    await trx.insertInto('identities').values({
      id: newId(), user_id: userId, provider: 'email', provider_subject: email,
    }).execute();
    return userId;
  }

  /** The account behind a Supabase sign-in. In order: the account this
   *  Supabase user already signed in to; else the account that already has
   *  this email, if Supabase has the email confirmed; else a new one. A
   *  confirmed email no account holds is recorded as an email identity too,
   *  so the email link and the admin check (admin.ts) find the account. An
   *  unconfirmed email is never recorded and never joins an account. */
  async function findOrCreateSupabaseUser(trx: Kysely<DB>, who: SupabaseSignIn): Promise<string> {
    const linked = await trx.selectFrom('identities').select('user_id')
      .where('provider', '=', 'supabase').where('provider_subject', '=', who.subject).executeTakeFirst();
    const byEmail = who.confirmedEmail
      ? await trx.selectFrom('identities').select('user_id')
        .where('provider', '=', 'email').where('provider_subject', '=', who.confirmedEmail).executeTakeFirst()
      : undefined;
    let userId = linked?.user_id ?? byEmail?.user_id;
    if (!userId) {
      userId = newId();
      const name = who.displayName ?? who.confirmedEmail?.split('@')[0] ?? 'Player';
      await trx.insertInto('users').values({
        id: userId, display_name: name.slice(0, 40), avatar_url: null, bio: null, created_at: now(),
      }).execute();
    }
    if (!linked) {
      await trx.insertInto('identities').values({
        id: newId(), user_id: userId, provider: 'supabase', provider_subject: who.subject,
      }).execute();
    }
    if (who.confirmedEmail && !byEmail) {
      await trx.insertInto('identities').values({
        id: newId(), user_id: userId, provider: 'email', provider_subject: who.confirmedEmail,
      }).execute();
    }
    return userId;
  }

  const orderCookiePrefix = opts.secureCookies ? `__Host-${ORDER_COOKIE}` : ORDER_COOKIE;
  const heldIdsOf = (req: FastifyRequest) => heldIdsIn(orderCookiePrefix, req.cookies);
  const setBrowserId = (reply: FastifyReply, id: string, turn: number) => {
    reply.setCookie(browserIdCookie(orderCookiePrefix, id), browserIdValue(id, turn), { ...cookieOptions, maxAge: ORDER_COOKIE_MAX_AGE_S });
  };
  /** Tell the browser the numbers its ids have now, where they differ from
   *  what it sent. */
  const showTurns = (reply: FastifyReply, held: HeldId[], turns: Map<string, number>) => {
    for (const h of held) {
      const turn = turns.get(h.browserHash);
      if (turn !== undefined && turn !== h.turn) setBrowserId(reply, h.id, turn);
    }
  };
  /** Make the browser ready to start a sign-in: its ids' numbers as they are
   *  now, or a new id when the server knows none of them. False when this
   *  client has been given too many. */
  async function readyBrowser(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const held = heldIdsOf(req);
    const turns = await turnsOf(db, held.map((h) => h.browserHash));
    showTurns(reply, held, turns);
    for (const h of held) {
      // Unused for so long that it was dropped, as its sessions were.
      if (!turns.has(h.browserHash)) reply.clearCookie(browserIdCookie(orderCookiePrefix, h.id), cookieOptions);
    }
    if (turns.size) return true;
    if (!browserIpLimiter.allow(`ip:${clientIp(req)}`)) return false;
    const given = await giveId(db);
    setBrowserId(reply, given.id, given.turn);
    return true;
  }
  /** A sign-in starts in this browser. Null when it cannot: the refusal is
   *  sent, nothing is started, and the browser is made ready, so pressing
   *  again works. The page must not do that for the player: the press would
   *  then count as later than a sign-out this start came before. */
  async function beginAttempt(req: FastifyRequest, reply: FastifyReply): Promise<SignInAttempt | null> {
    const held = heldIdsOf(req);
    const attempt = await startAttempt(db, held);
    if (attempt === 'overtaken' || attempt === 'no_id') {
      if (!(await readyBrowser(req, reply))) {
        void reply.code(429).send({ error: 'too_many_requests', message: 'Try again in a few minutes.' });
      } else if (attempt === 'overtaken') {
        void refuseOvertaken(reply);
      } else {
        void reply.code(409).send({
          error: 'sign_in_not_ready',
          message: 'This browser was not ready to sign in yet. Try again. If this keeps happening, allow cookies for this site.',
        });
      }
      return null;
    }
    return attempt;
  }
  /** Whether something later has overtaken the attempt. One from before
   *  attempts were recorded (null) is not ordered. */
  const isOvertaken = async (req: FastifyRequest, attempt: SignInAttempt | null): Promise<boolean> =>
    !!attempt && !(await isCurrent(db, attempt, heldIdsOf(req).map((h) => h.browserHash)));
  const refuseOvertaken = (reply: FastifyReply) => reply.code(409).send({
    error: 'sign_in_overtaken',
    message: 'You signed in or out in this browser after this sign-in began. Start again if you still want it.',
  });

  /** The end of every sign-in, whichever way the player proved who they
   *  are. `claim` runs first inside the transaction and returns the account
   *  to sign in to, or null to refuse (nothing is then changed). `linkHash`
   *  records what made the session, for the status questions.
   *
   *  The session this browser was signed in with, if any, ends here: the
   *  new cookie replaces it, and a socket still holding it (in this tab or
   *  another of this browser) must not go on acting as that account. Only
   *  the session in this request is ended; it moves nothing to the new
   *  account. A guest cookie on this request keeps its seats, its tables and
   *  its notifications: everything moves to the user. Both credentials'
   *  sockets are revoked from now, and cut at the end, so they reconnect as
   *  the user. The auth cookie is set only once everything is written.
   *
   *  A sign-in started before a later sign-in or sign-out in this browser is
   *  'overtaken' and changes nothing (signInOrder.ts). One that goes ahead
   *  ends every session the browser has, including one whose cookie has not
   *  arrived yet. */
  async function finishSignIn(
    req: FastifyRequest, reply: FastifyReply, linkHash: string | null, attempt: SignInAttempt | null,
    claim: (trx: Kysely<DB>) => Promise<string | null>,
  ): Promise<{ userId: string } | null | 'overtaken'> {
    const revocation = beginRevocation(reply);
    // The attempt names the browser; an older attempt takes a cookie's id.
    const held = heldIdsOf(req);
    if (!attempt && !held.length) {
      const id = newToken();
      held.push({ id, browserHash: hashToken(id), turn: 0 });
    }
    const browserHash = attempt?.browserHash ?? held[0]!.browserHash;
    const browsers = [...new Set([browserHash, ...held.map((h) => h.browserHash)])];
    let outcome: { userId: string; sessionToken: string; turns: Map<string, number> } | null | 'overtaken';
    const stop = new Error('sign-in stopped'); // rolls the transaction back
    try {
      const oldAuth = req.cookies[AUTH_COOKIE];
      const oldHash = oldAuth ? hashToken(oldAuth) : null;
      if (oldHash) revocation.add(credentialRoom({ kind: 'session', tokenHash: oldHash }));

      const guestToken = req.cookies[GUEST_COOKIE];
      const guest = guestToken
        ? await db.selectFrom('guests').select(['id', 'upgraded_to_user_id', 'created_at', 'expires_at'])
          .where('token_hash', '=', hashToken(guestToken)).executeTakeFirst()
        : undefined;
      const upgrading = guest && !guest.upgraded_to_user_id && guestExpiresAt(guest) > Date.now() ? guest : null;
      if (upgrading) revocation.add(credentialRoom({ kind: 'guest', guestId: upgrading.id }));

      for (const s of await db.selectFrom('auth_sessions').select('token_hash').where('browser_hash', 'in', browsers).execute()) {
        revocation.add(credentialRoom({ kind: 'session', tokenHash: s.token_hash }));
      }

      // One transaction: the claim, ending the old session, the guest's
      // transfer and the new session all happen or none does. A failure
      // leaves everything as it was, so trying again finishes the job.
      let stopped: null | 'overtaken' = null;
      outcome = await db.transaction().execute(async (trx) => {
        // First, so a sign-out at the same moment waits for this or wins.
        if (!attempt) await ensureRow(trx, browserHash);
        const turns = attempt ? await takeTurn(trx, attempt, browsers) : await bumpTurns(trx, browsers);
        if (!turns) {
          stopped = 'overtaken';
          throw stop;
        }
        const userId = await claim(trx);
        if (!userId) throw stop;

        if (oldHash) await trx.deleteFrom('auth_sessions').where('token_hash', '=', oldHash).execute();
        await trx.deleteFrom('auth_sessions').where('browser_hash', 'in', browsers).execute();
        if (upgrading) {
          // Only a guest still not upgraded moves; a concurrent upgrade won.
          const marked = await trx.updateTable('guests').set({ upgraded_to_user_id: userId })
            .where('id', '=', upgrading.id).where('upgraded_to_user_id', 'is', null).executeTakeFirst();
          if (Number(marked.numUpdatedRows) === 1) {
            await trx.updateTable('seats').set({ user_id: userId, guest_id: null }).where('guest_id', '=', upgrading.id).execute();
            await trx.updateTable('tables').set({ host_user_id: userId, host_guest_id: null }).where('host_guest_id', '=', upgrading.id).execute();
            await trx.updateTable('notifications').set({ user_id: userId, guest_id: null }).where('guest_id', '=', upgrading.id).execute();
          }
        }

        // The session remembers what made it (the email link, or the
        // Discord or Google code), so a browser whose answer was lost can
        // ask whether that sign-in signed it in (the two status routes).
        const sessionToken = newToken();
        await trx.insertInto('auth_sessions').values({
          id: newId(), user_id: userId, token_hash: hashToken(sessionToken), created_at: now(),
          expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(), link_hash: linkHash,
          browser_hash: browserHash,
        }).execute();
        return { userId, sessionToken, turns };
      }).catch((e: unknown) => {
        if (e === stop) return stopped;
        throw e;
      });
    } finally {
      revocation.settled();
    }
    if (!outcome || outcome === 'overtaken') return outcome;
    showTurns(reply, held, outcome.turns);
    reply.setCookie(AUTH_COOKIE, outcome.sessionToken, { ...cookieOptions, maxAge: Math.floor(SESSION_TTL_MS / 1000) });
    return { userId: outcome.userId };
  }

  app.post('/api/auth/email/link', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string };
    const email = body.email?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return reply.code(400).send({ error: 'email_required' });
    }
    const attempt = await beginAttempt(req, reply);
    if (!attempt) return reply;
    if (!linkLimiter.allow(`email:${email}`) || !linkIpLimiter.allow(`ip:${clientIp(req)}`)) {
      return reply.code(429).send({ error: 'too_many_requests', message: 'Try again in a few minutes.' });
    }
    await sweepExpired(db);
    // One nonce per browser: asking twice keeps the first link working.
    const held = req.cookies[signinCookieName];
    const nonce = isWellFormedNonce(held) ? held : newToken();
    const token = await issueSignInLink(db, email, nonce, attempt);
    reply.setCookie(signinCookieName, nonce, { ...signinCookieOptions, maxAge: Math.floor(LINK_TTL_MS / 1000) });
    const url = `${opts.appOrigin}/signin/complete#token=${encodeURIComponent(token)}`;
    await opts.mailer.send({
      to: email,
      subject: 'Your zekel sign-in link',
      text: `Open this link to sign in to zekel universe. It works once and expires in 15 minutes.\n\n${url}\n`,
    });
    return { ok: true };
  });

  app.post('/api/auth/email/complete', async (req, reply) => {
    const body = (req.body ?? {}) as { token?: unknown };
    const token = typeof body.token === 'string' ? body.token : '';
    // A browser that never asked for a link is refused before the token is
    // looked at: it is not consumed, and nothing about this browser (its
    // guest seats above all) changes.
    const nonce = req.cookies[signinCookieName];
    if (!isWellFormedNonce(nonce)) {
      return reply.code(401).send({
        error: 'sign_in_wrong_browser',
        message: 'Open the sign-in link in the browser where you asked for it.',
      });
    }
    // Refused links are decided by a read, before anything is marked or
    // written: a refusal changes nothing and leaves every socket alone.
    const link = token ? await peekSignInLink(db, token, nonce) : null;
    if (!link) return reply.code(401).send({ error: 'invalid_or_expired_token' });
    if (await isOvertaken(req, link.attempt)) return refuseOvertaken(reply);

    const outcome = await finishSignIn(req, reply, linkProof(token), link.attempt, async (trx) => {
      const consumed = await consumeSignInLink(trx, token, nonce);
      if (!consumed) return null; // used or expired since the read above
      // The nonce is spent: this browser's other pending links go with it.
      await trx.deleteFrom('sign_in_links').where('nonce_hash', '=', hashToken(nonce)).execute();
      return findOrCreateEmailUser(trx, consumed);
    });
    if (outcome === 'overtaken') return refuseOvertaken(reply);
    // A failed completion keeps this browser's nonce, so the same link can
    // be tried again.
    if (!outcome) return reply.code(401).send({ error: 'invalid_or_expired_token' });
    reply.clearCookie(signinCookieName, signinCookieOptions);
    return { ok: true, userId: outcome.userId };
  });

  // Which other ways to sign in this server offers, for the sign-in page.
  // The page asks before it lets the player start, so this is also where a
  // first-time browser gets its id, and any other the numbers its ids have
  // now (signInOrder.ts). A client given too many ids still gets the list.
  app.get('/api/auth/providers', async (req, reply) => {
    await readyBrowser(req, reply);
    return { providers: opts.supabase ? [...SIGN_IN_PROVIDERS] : [] };
  });

  const oauthCookieName = opts.secureCookies ? `__Host-${OAUTH_COOKIE}` : OAUTH_COOKIE;
  const oauthOrderCookieName = opts.secureCookies ? `__Host-${OAUTH_ORDER_COOKIE}` : OAUTH_ORDER_COOKIE;
  const oauthRefused = (reply: FastifyReply) =>
    reply.code(401).send({ error: 'sign_in_refused', message: 'That sign-in did not work. Start again.' });
  const oauthUnavailable = (reply: FastifyReply) =>
    reply.code(503).send({ error: 'sign_in_unavailable', message: 'Sign-in is not answering. Try again in a moment.' });
  const oauthLimit = (req: FastifyRequest, reply: FastifyReply) => {
    if (supabaseIpLimiter.allow(`ip:${clientIp(req)}`)) return false;
    void reply.code(429).send({ error: 'too_many_requests', message: 'Try again in a few minutes.' });
    return true;
  };
  const codeOf = (body: unknown) => {
    const c = (body as { code?: unknown } | null)?.code;
    return typeof c === 'string' && c.length > 0 && c.length <= 512 ? c : null;
  };

  // A Discord or Google sign-in begins here (T09). This browser gets a new
  // PKCE secret in an HttpOnly cookie, replacing any earlier one, and the
  // address of Supabase's authorize page, which carries only the secret's
  // hash. The cookie is never cleared, only left to expire or replaced: a
  // secret whose code is spent is useless (Supabase trades a code once), and
  // keeping it means an older sign-in's late return cannot wipe a newer
  // one's secret. The email link's own cookie is not touched.
  app.post('/api/auth/supabase/start', async (req, reply) => {
    if (!opts.supabase) return reply.code(404).send({ error: 'not_offered' });
    if (oauthLimit(req, reply)) return reply;
    const body = (req.body ?? {}) as { provider?: unknown };
    if (!isSignInProvider(body.provider)) return reply.code(400).send({ error: 'unknown_provider' });
    const attempt = await beginAttempt(req, reply);
    if (!attempt) return reply;
    const { verifier, challenge } = newPkcePair();
    reply.setCookie(oauthOrderCookieName, attemptValue(attempt), { ...cookieOptions, path: '/', maxAge: OAUTH_TTL_S });
    reply.setCookie(oauthCookieName, verifier, { ...cookieOptions, path: '/', maxAge: OAUTH_TTL_S });
    return { url: opts.supabase.authorizeUrl(body.provider, `${opts.appOrigin}/auth/callback`, challenge) };
  });

  // The end of a Discord or Google sign-in (T09). The page brings Supabase's
  // one-time code; the server trades it, with this browser's PKCE secret,
  // for Supabase's access token, checks it (supabaseAuth.ts), and signs the
  // player in as an email link does (finishSignIn). Refused before anything
  // changes: a browser with no sign-in in progress, a code Supabase will not
  // trade (another browser's, used, expired), a token that fails the check.
  //
  // Only a trade Supabase did not take (busy or down) can be tried again with
  // the same code; once traded, any failure means starting again. Sending a
  // code again is always safe: Supabase refuses a spent one. If an answer is
  // lost after the sign-in was saved, either its cookie still arrived (the
  // player is signed in, and the page says it cannot tell and links to the
  // account), or it did not, and the session it made is useless to anyone
  // (its cookie value is random) and the player signs in again. The Supabase
  // session is ended either way and its tokens dropped.
  app.post('/api/auth/supabase/complete', async (req, reply) => {
    if (!opts.supabase) return reply.code(404).send({ error: 'not_offered' });
    if (oauthLimit(req, reply)) return reply;
    const verifier = req.cookies[oauthCookieName];
    if (!isWellFormedVerifier(verifier)) {
      return reply.code(401).send({ error: 'sign_in_wrong_browser', message: 'Start the sign-in again in this browser.' });
    }
    const code = codeOf(req.body);
    if (!code) return oauthRefused(reply);
    // Before the trade, so an overtaken sign-in does not spend its code.
    const attempt = parseAttempt(req.cookies[oauthOrderCookieName]);
    if (await isOvertaken(req, attempt)) return refuseOvertaken(reply);
    const supabase = opts.supabase;
    const reason = (e: unknown) => (e instanceof SupabaseTokenError ? e.reason : 'error');
    let token: string;
    try {
      token = await supabase.exchange(code, verifier);
    } catch (e) {
      req.log.warn({ reason: reason(e) }, 'supabase sign-in refused at the trade');
      return e instanceof SupabaseTokenError && !e.final ? oauthUnavailable(reply) : oauthRefused(reply);
    }
    try {
      let who: SupabaseSignIn;
      try {
        who = await supabase.check(token);
      } catch (e) {
        // The code is spent: whatever went wrong, this sign-in is over.
        req.log.warn({ reason: reason(e) }, 'supabase sign-in refused at the check');
        return oauthRefused(reply);
      }
      let outcome: { userId: string } | null | 'overtaken';
      try {
        outcome = await finishSignIn(req, reply, null, attempt, (trx) => findOrCreateSupabaseUser(trx, who));
      } catch (e) {
        // Nothing was written (one transaction), and the code is spent.
        req.log.error({ err: e }, 'supabase sign-in failed to save');
        return reply.code(500).send({ error: 'sign_in_failed', message: 'That sign-in could not be saved. Start again.' });
      }
      if (outcome === 'overtaken') return refuseOvertaken(reply);
      if (!outcome) return oauthRefused(reply);
      return { ok: true, userId: outcome.userId };
    } finally {
      // Universe's cookie is the only sign-in that counts: end the Supabase
      // session, which also ends its refresh token. A failure is logged; the
      // tokens are dropped here either way and were never sent to anyone.
      await supabase.end(token).catch((e: unknown) => {
        req.log.warn({ reason: reason(e) }, 'supabase session not ended');
      });
    }
  });

  // Did this link sign this browser in? Asked by the landing page when the
  // completion's answer was lost or refused: the token is spent either way,
  // so the only evidence is the session the browser now holds. It answers
  // yes only when that session was made by this very link; it changes
  // nothing and tells a caller nothing about anyone else.
  app.post('/api/auth/email/link-status', async (req) => {
    const body = (req.body ?? {}) as { token?: unknown };
    const token = typeof body.token === 'string' ? body.token : '';
    const authToken = req.cookies[AUTH_COOKIE];
    if (!token || !authToken) return { signedIn: false };
    const session = await db.selectFrom('auth_sessions').select(['user_id', 'expires_at', 'link_hash'])
      .where('token_hash', '=', hashToken(authToken)).executeTakeFirst();
    const live = session && new Date(session.expires_at).getTime() > Date.now();
    if (!live || session.link_hash !== linkProof(token)) return { signedIn: false };
    return { signedIn: true, userId: session.user_id };
  });

  app.post('/api/auth/signout', async (req, reply) => {
    // Sign-out ends the session in the database and cuts every socket that
    // opened with it (SEC-04-F12).
    // The session's sockets are revoked before anything is read or
    // written, and cut once the work has settled and the reply has gone.
    // The guest cookie that was upgraded into this account is spent too. A
    // guest cookie that was not upgraded is ended on the server as well: the
    // browser is told to forget it, so nobody should still be using it.
    //
    // A sign-out is never refused for being late. It ends every session the
    // browser has and moves its number on, so a sign-in started before it is
    // refused and one whose answer is still on the way no longer works. All
    // in one transaction: a later sign-in comes wholly before or after.
    const held = heldIdsOf(req);
    const revocation = beginRevocation(reply);
    try {
      const token = req.cookies[AUTH_COOKIE];
      const tokenHash = token ? hashToken(token) : null;
      if (tokenHash) revocation.add(credentialRoom({ kind: 'session', tokenHash }));
      const guestToken = req.cookies[GUEST_COOKIE];
      const guest = guestToken
        ? await db.selectFrom('guests').select(['id', 'upgraded_to_user_id'])
          .where('token_hash', '=', hashToken(guestToken)).executeTakeFirst()
        : undefined;
      if (guest) revocation.add(credentialRoom({ kind: 'guest', guestId: guest.id }));
      const session = tokenHash
        ? await db.selectFrom('auth_sessions').select('browser_hash').where('token_hash', '=', tokenHash).executeTakeFirst()
        : undefined;
      const browsers = [...new Set([...held.map((h) => h.browserHash), ...(session?.browser_hash ? [session.browser_hash] : [])])];
      if (browsers.length) {
        for (const s of await db.selectFrom('auth_sessions').select('token_hash').where('browser_hash', 'in', browsers).execute()) {
          revocation.add(credentialRoom({ kind: 'session', tokenHash: s.token_hash }));
        }
      }
      const turns = await db.transaction().execute(async (trx) => {
        // The numbers first, which holds back a sign-in until this is done.
        const moved = await bumpTurns(trx, browsers);
        if (tokenHash) await trx.deleteFrom('auth_sessions').where('token_hash', '=', tokenHash).execute();
        if (browsers.length) {
          const ended = await trx.deleteFrom('auth_sessions').where('browser_hash', 'in', browsers).returning('token_hash').execute();
          for (const s of ended) revocation.add(credentialRoom({ kind: 'session', tokenHash: s.token_hash }));
        }
        if (guest && !guest.upgraded_to_user_id) {
          await trx.updateTable('guests').set({ expires_at: now() }).where('id', '=', guest.id).execute();
        }
        return moved;
      });
      showTurns(reply, held, turns);
    } finally {
      revocation.settled();
    }
    reply.clearCookie(AUTH_COOKIE, { path: '/' });
    reply.clearCookie(GUEST_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ---- friends -----------------------------------------------------------
  // Friends are signed-in users only (guests have no stable identity to
  // address). A request is addressed by the friend's sign-in email; that is
  // deliberately the one discovery channel in v0, and it is rate limited so
  // it cannot be trawled. Accepting a request when the other side already
  // asked turns both rows into one accepted friendship.

  async function requireUser(req: FastifyRequest): Promise<{ userId: string }> {
    const p = await requirePrincipal(req);
    if (p.kind !== 'user') throw new HttpError(403, 'sign_in_required', 'Friends need an account. Sign in first.');
    return { userId: p.userId };
  }

  async function userByEmail(email: string) {
    const identity = await db.selectFrom('identities').select('user_id')
      .where('provider', '=', 'email').where('provider_subject', '=', email).executeTakeFirst();
    if (!identity) return undefined;
    return db.selectFrom('users').select(['id', 'display_name']).where('id', '=', identity.user_id).executeTakeFirst();
  }

  async function friendshipBetween(a: string, b: string) {
    return db.selectFrom('friendships').selectAll()
      .where(({ eb, or, and }) => or([
        and([eb('requester_id', '=', a), eb('addressee_id', '=', b)]),
        and([eb('requester_id', '=', b), eb('addressee_id', '=', a)]),
      ])).executeTakeFirst();
  }

  // One budget for every lookup of another account by email address (friend
  // requests and invites): the answer says whether an address has an account,
  // so the budget is what stops trawling.
  const lookupLimiter = new RateLimiter(opts.limits?.lookupsPerUser ?? 20, 15 * 60 * 1000);

  app.get('/api/friends', async (req) => {
    const { userId } = await requireUser(req);
    const rows = await db.selectFrom('friendships').selectAll()
      .where(({ eb, or }) => or([eb('requester_id', '=', userId), eb('addressee_id', '=', userId)]))
      .execute();
    const otherIds = rows.map((r) => (r.requester_id === userId ? r.addressee_id : r.requester_id));
    const users = otherIds.length
      ? await db.selectFrom('users').select(['id', 'display_name']).where('id', 'in', otherIds).execute()
      : [];
    const nameOf = (id: string) => users.find((u) => u.id === id)?.display_name ?? 'Player';
    const friends: FriendsResponse['friends'] = [];
    const incoming: FriendsResponse['incoming'] = [];
    const outgoing: FriendsResponse['outgoing'] = [];
    for (const r of rows) {
      const other = r.requester_id === userId ? r.addressee_id : r.requester_id;
      if (r.status === 'accepted') {
        friends.push({ userId: other, displayName: nameOf(other), since: r.created_at });
      } else if (r.requester_id === userId) {
        outgoing.push({ id: r.id, userId: other, displayName: nameOf(other), createdAt: r.created_at });
      } else {
        incoming.push({ id: r.id, userId: other, displayName: nameOf(other), createdAt: r.created_at });
      }
    }
    return { friends, incoming, outgoing } satisfies FriendsResponse;
  });

  app.post('/api/friends/requests', async (req, reply) => {
    const { userId } = await requireUser(req);
    if (!lookupLimiter.allow(`user:${userId}`)) {
      throw new HttpError(429, 'too_many_requests', 'Try again in a few minutes.');
    }
    const body = (req.body ?? {}) as { email?: string };
    const email = body.email?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'email_required');
    const other = await userByEmail(email);
    if (!other) return reply.code(404).send({ error: 'no_user', message: 'No account with that address. They may still join by lobby link.' });
    if (other.id === userId) return reply.code(400).send({ error: 'cannot_friend_self' });
    const existing = await friendshipBetween(userId, other.id);
    if (existing) {
      if (existing.status === 'accepted') return reply.code(409).send({ error: 'already_friends' });
      if (existing.requester_id === userId) return reply.code(409).send({ error: 'already_requested' });
      // Cross-request: they asked first, so this accepts.
      await db.updateTable('friendships').set({ status: 'accepted' }).where('id', '=', existing.id).execute();
      return { ok: true, accepted: true, userId: other.id };
    }
    await db.insertInto('friendships').values({
      id: newId(), requester_id: userId, addressee_id: other.id, status: 'pending', created_at: now(),
    }).execute();
    return { ok: true, accepted: false, userId: other.id };
  });

  app.post('/api/friends/requests/:id/accept', async (req) => {
    const { userId } = await requireUser(req);
    const { id } = req.params as { id: string };
    const row = await db.selectFrom('friendships').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row || row.addressee_id !== userId || row.status !== 'pending') throw new HttpError(404, 'no_request');
    await db.updateTable('friendships').set({ status: 'accepted' }).where('id', '=', id).execute();
    return { ok: true };
  });

  // Decline an incoming request, cancel an outgoing one, or end a friendship:
  // one delete, checked to involve the caller on its own side.
  app.delete('/api/friends/requests/:id', async (req) => {
    const { userId } = await requireUser(req);
    const { id } = req.params as { id: string };
    const row = await db.selectFrom('friendships').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw new HttpError(404, 'no_request');
    const mine = row.addressee_id === userId || row.requester_id === userId;
    if (!mine) throw new HttpError(404, 'no_request');
    await db.deleteFrom('friendships').where('id', '=', id).execute();
    return { ok: true };
  });

  app.delete('/api/friends/:userId', async (req) => {
    const { userId } = await requireUser(req);
    const { userId: otherId } = req.params as { userId: string };
    const row = await friendshipBetween(userId, otherId);
    if (!row || row.status !== 'accepted') throw new HttpError(404, 'no_friendship');
    await db.deleteFrom('friendships').where('id', '=', row.id).execute();
    return { ok: true };
  });

  // ---- invites -------------------------------------------------------------
  // An invite names a table and an account. The recipient accepts to take an
  // open seat (the same path as joining by link) or declines. Anyone seated
  // at the table can invite while it is in the lobby.

  async function inviteToWire(row: { id: string; table_id: string; from_user_id: string; to_user_id: string; status: string }, includeTo: boolean): Promise<TableInvite> {
    const [table, from, to] = await Promise.all([
      db.selectFrom('tables').selectAll().where('id', '=', row.table_id).executeTakeFirst(),
      db.selectFrom('users').select(['display_name']).where('id', '=', row.from_user_id).executeTakeFirst(),
      db.selectFrom('users').select(['display_name']).where('id', '=', row.to_user_id).executeTakeFirst(),
    ]);
    const game = table
      ? await db.selectFrom('games').select('name').where('engine_game_id', '=', table.game_id).executeTakeFirst()
      : null;
    return {
      id: row.id,
      tableId: row.table_id,
      gameName: game?.name ?? table?.game_id ?? 'A table',
      fromDisplayName: from?.display_name ?? 'A player',
      ...(includeTo ? { toDisplayName: to?.display_name ?? 'A player' } : {}),
      status: row.status as TableInvite['status'],
    };
  }

  app.post('/api/tables/:id/invites', async (req, reply) => {
    const { userId } = await requireUser(req);
    const { id: tableId } = req.params as { id: string };
    const body = (req.body ?? {}) as { email?: string; userId?: string };
    const email = body.email?.trim().toLowerCase();
    if (!email && !body.userId) throw new HttpError(400, 'email_required');
    const table = await tableService.getTable(tableId);
    if (!table) throw new HttpError(404, 'no_table');
    if (table.status !== 'lobby') throw new HttpError(400, 'already_started', 'This table has already started; share a spectator link later.');
    const mine = (await tableService.getSeats(tableId)).find((s) => s.userId === userId);
    if (!mine) throw new HttpError(403, 'not_seated', 'Only players at this table can invite to it');
    if (email && !lookupLimiter.allow(`user:${userId}`)) {
      throw new HttpError(429, 'too_many_requests', 'Try again in a few minutes.');
    }
    let to: { id: string; display_name: string } | undefined;
    if (body.userId) {
      // Inviting by id is for friends picked from a list: the user id alone
      // must not be a discovery channel, so only an accepted friend resolves.
      const f = await friendshipBetween(userId, body.userId);
      if (!f || f.status !== 'accepted') return reply.code(404).send({ error: 'no_user' });
      to = await db.selectFrom('users').select(['id', 'display_name']).where('id', '=', body.userId).executeTakeFirst();
    } else {
      to = await userByEmail(email!);
    }
    if (!to) return reply.code(404).send({ error: 'no_user', message: 'No account with that address. The lobby link works for them instead.' });
    if (to.id === userId) return reply.code(400).send({ error: 'cannot_invite_self' });
    const seats = await tableService.getSeats(tableId);
    if (seats.some((s) => s.userId === to.id)) return reply.code(409).send({ error: 'already_seated', message: 'They already have a seat at this table.' });
    if (!seats.some((s) => s.kind === 'human' && !s.userId && !s.guestId)) {
      return reply.code(409).send({ error: 'table_full', message: 'No open seats at this table.' });
    }
    const existing = await db.selectFrom('invites').selectAll()
      .where('table_id', '=', tableId).where('to_user_id', '=', to.id).where('status', '=', 'pending').executeTakeFirst();
    if (existing) return reply.code(409).send({ error: 'already_invited' });
    const inviteId = newId();
    await db.insertInto('invites').values({ id: inviteId, table_id: tableId, from_user_id: userId, to_user_id: to.id, status: 'pending' }).execute();
    await db.insertInto('notifications').values({
      id: newId(), user_id: to.id, guest_id: null, kind: 'invite', table_id: tableId, read: 0, created_at: now(),
    }).execute();
    return { ok: true, inviteId };
  });

  app.get('/api/tables/:id/invites', async (req) => {
    const { userId } = await requireUser(req);
    const { id: tableId } = req.params as { id: string };
    const mine = (await tableService.getSeats(tableId)).find((s) => s.userId === userId);
    if (!mine) throw new HttpError(403, 'not_seated');
    const rows = await db.selectFrom('invites').selectAll().where('table_id', '=', tableId).execute();
    const invites: TableInvite[] = [];
    for (const r of rows) invites.push(await inviteToWire(r, true));
    return { invites } satisfies InvitesResponse;
  });

  app.get('/api/invites', async (req) => {
    const { userId } = await requireUser(req);
    const rows = await db.selectFrom('invites').selectAll()
      .where('to_user_id', '=', userId).where('status', '=', 'pending').execute();
    const invites: TableInvite[] = [];
    for (const r of rows) invites.push(await inviteToWire(r, false));
    return { invites } satisfies InvitesResponse;
  });

  app.post('/api/invites/:id/accept', async (req) => {
    const { userId } = await requireUser(req);
    const { id } = req.params as { id: string };
    const row = await db.selectFrom('invites').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row || row.to_user_id !== userId || row.status !== 'pending') throw new HttpError(404, 'no_invite');
    // Accepting is joining: an open seat is taken or it fails the same way.
    await tableService.joinTable({ kind: 'user', userId }, row.table_id);
    await db.updateTable('invites').set({ status: 'accepted' }).where('id', '=', id).execute();
    return { ok: true, tableId: row.table_id };
  });

  app.post('/api/invites/:id/decline', async (req) => {
    const { userId } = await requireUser(req);
    const { id } = req.params as { id: string };
    const row = await db.selectFrom('invites').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row || row.to_user_id !== userId || row.status !== 'pending') throw new HttpError(404, 'no_invite');
    await db.updateTable('invites').set({ status: 'declined' }).where('id', '=', id).execute();
    return { ok: true };
  });

  // ---- catalog -----------------------------------------------------------------

  /** The designers' rows by slug: a small table, read whole. */
  async function designerMap(): Promise<Map<string, DB['designers']>> {
    const rows = await db.selectFrom('designers').selectAll().execute();
    return new Map(rows.map((d) => [d.slug, d]));
  }

  function designerProfile(d: DB['designers']): DesignerProfile {
    return { slug: d.slug, name: d.name, bio: d.bio, avatarImage: d.avatar_image };
  }

  function catalogEntry(g: DB['games'], designers: Map<string, DB['designers']>): GameCatalogEntry {
    const designer = g.designer_slug ? designers.get(g.designer_slug) : undefined;
    return {
      engineGameId: g.engine_game_id,
      name: g.name,
      designerName: designer?.name ?? g.designer_name,
      playerCount: g.player_count,
      minPlayers: g.min_players,
      maxPlayers: g.max_players,
      supportsAi: g.supports_ai === 1,
      playTime: g.play_time,
      tags: parseJson<string[]>(g.tags, []),
      coverImage: g.cover_image,
      coverFocus: g.cover_focus ?? null,
      description: g.description,
      rulesUrl: g.rules_url,
      visibility: g.visibility === 'unlisted' ? 'unlisted' : 'public',
      designerSlug: designer ? designer.slug : null,
      screenshots: parseJson<string[]>(g.screenshots ?? '[]', []),
      featuredRank: g.featured_rank ?? null,
    };
  }

  async function catalog(): Promise<GameCatalogEntry[]> {
    const [rows, designers] = await Promise.all([
      db.selectFrom('games').selectAll().orderBy('name', 'asc').execute(),
      designerMap(),
    ]);
    return rows.map((g) => catalogEntry(g, designers));
  }

  function updateEntry(u: Pick<DB['game_updates'], 'id' | 'game_id' | 'title' | 'body' | 'posted_at'>, gameName: string): GameUpdate {
    return { id: u.id, gameId: u.game_id, gameName, title: u.title, body: u.body, postedAt: u.posted_at };
  }

  /** Updates newest first, with their game's name; optionally one game's.
   *  An update an admin removed is not listed. */
  async function listUpdates(gameId?: string, limit = 50): Promise<GameUpdate[]> {
    let q = db.selectFrom('game_updates').innerJoin('games', 'games.engine_game_id', 'game_updates.game_id')
      .select(['game_updates.id', 'game_updates.game_id', 'game_updates.title', 'game_updates.body', 'game_updates.posted_at', 'games.name'])
      .where('game_updates.deleted_at', 'is', null)
      .orderBy('game_updates.posted_at', 'desc').limit(limit);
    if (gameId) q = q.where('game_updates.game_id', '=', gameId);
    const rows = await q.execute();
    return rows.map((r) => updateEntry(r, r.name));
  }

  // Refresh the catalog from the engine's list. The engine owns the player
  // counts and AI support, so those follow it on every refresh. Everything
  // a player reads on the storefront (the name, the copy, the art, the
  // designer, the posts) is the database's from the day a row is made: the
  // seed in storefront.ts fills a row only when it is new, so an edit on the
  // admin page survives a restart or a deploy.
  async function refreshCatalog(): Promise<number> {
    const listed = await opts.engine.listGames();
    for (const d of Object.values(DESIGNERS)) {
      const have = await db.selectFrom('designers').select('slug').where('slug', '=', d.slug).executeTakeFirst();
      if (!have) await db.insertInto('designers').values({ slug: d.slug, name: d.name, bio: d.bio, avatar_image: null }).execute();
    }
    // The games' rows and, on a brand-new database, its first two featured
    // places go in one transaction: a crash part-way leaves the table empty,
    // so the next start is a first fill again and the places are not lost.
    await db.transaction().execute(async (trx) => {
      const firstFill = !(await trx.selectFrom('games').select('engine_game_id').executeTakeFirst());
      for (const g of listed.games) {
        const playerCount = g.min_players === g.max_players
          ? String(g.min_players)
          : `${g.min_players}–${g.max_players}`;
        const existing = await trx.selectFrom('games').select(['engine_game_id', 'designer_slug'])
          .where('engine_game_id', '=', g.game_id).executeTakeFirst();
        const shared = {
          player_count: playerCount,
          min_players: g.min_players,
          max_players: g.max_players,
          supports_ai: g.supports_ai ? 1 : 0,
        };
        const own = ZEKEL_GAMES[g.game_id];
        const designerName = own ? DESIGNERS[own.designer]?.name ?? '' : '';
        if (existing) {
          await trx.updateTable('games').set({
            ...shared,
            // A row from before schema 8 has no designer slug, cover focus or
            // screenshots yet; it takes the seed's once.
            ...(own && existing.designer_slug == null
              ? { designer_slug: own.designer, cover_focus: own.coverFocus ?? null, screenshots: JSON.stringify(own.screenshots) }
              : {}),
          }).where('engine_game_id', '=', g.game_id).execute();
        } else {
          await trx.insertInto('games').values({
            engine_game_id: g.game_id,
            name: g.name ?? g.game_id,
            ...shared,
            designer_name: designerName,
            designer_slug: own?.designer ?? null,
            play_time: own?.playTime ?? '',
            tags: JSON.stringify(own?.tags ?? []),
            cover_image: own?.coverImage ?? null,
            cover_focus: own?.coverFocus ?? null,
            screenshots: JSON.stringify(own?.screenshots ?? []),
            featured_rank: null,
            description: own?.description ?? g.description ?? '',
            rules_url: null,
            visibility: 'public',
          }).execute();
        }
      }
      // A brand-new database starts with two featured games; see assignFirstTwo.
      if (firstFill) await assignFirstTwo(trx);
    });
    // The designer's posts, once each: a post an admin removed keeps its
    // row (deleted_at), so it is never posted again. A game the engine no
    // longer lists keeps no posts.
    const known = new Set(listed.games.map((g) => g.game_id));
    for (const u of ZEKEL_UPDATES) {
      if (!known.has(u.gameId)) continue;
      const have = await db.selectFrom('game_updates').select('id').where('id', '=', u.id).executeTakeFirst();
      if (have) continue;
      await db.insertInto('game_updates').values({ id: u.id, game_id: u.gameId, title: u.title, body: u.body, posted_at: u.postedAt }).execute();
    }
    return listed.games.length;
  }

  // ---- storefront ---------------------------------------------------------------

  app.get('/api/updates', async (req): Promise<UpdatesResponse> => {
    const q = req.query as { limit?: string };
    const limit = Math.max(1, Math.min(100, Number(q.limit) || 20));
    return { updates: await listUpdates(undefined, limit) };
  });

  app.get('/api/games/:id/updates', async (req): Promise<UpdatesResponse> => {
    const { id } = req.params as { id: string };
    const g = await db.selectFrom('games').select('engine_game_id').where('engine_game_id', '=', id).executeTakeFirst();
    if (!g) throw new HttpError(404, 'no_game');
    return { updates: await listUpdates(id) };
  });

  app.get('/api/designers', async (): Promise<DesignersResponse> => {
    const [designers, games] = await Promise.all([
      db.selectFrom('designers').selectAll().orderBy('name', 'asc').execute(),
      catalog(),
    ]);
    const listed = games.filter((g) => g.visibility === 'public');
    return {
      designers: designers.map((d) => ({
        ...designerProfile(d),
        gameCount: listed.filter((g) => g.designerSlug === d.slug).length,
      })),
    };
  });

  app.get('/api/designers/:slug', async (req): Promise<DesignerResponse> => {
    const { slug } = req.params as { slug: string };
    const designer = await db.selectFrom('designers').selectAll().where('slug', '=', slug).executeTakeFirst();
    if (!designer) throw new HttpError(404, 'no_designer');
    const games = (await catalog()).filter((g) => g.designerSlug === slug && g.visibility === 'public');
    const updates = (await listUpdates()).filter((u) => games.some((g) => g.engineGameId === u.gameId));
    return { designer: designerProfile(designer), games, updates };
  });

  registerAdmin(app, {
    db,
    adminEmails: opts.adminEmails ?? [],
    principalOf,
    catalog,
    listAllUpdates: () => listUpdates(undefined, 500),
    designerProfile,
    gameSaved: () => { seoCache = null; },
    HttpError,
  });

  // Anyone with a table's link may watch it: the engine's public view (it
  // omits hidden information), the seats by display name, and the log of
  // event summaries. No seat's payload is ever read here, and the engine is
  // asked at most once every two seconds per table.
  const watchCache = new Map<string, { at: number; seq: number; view: unknown }>();
  app.get('/api/tables/:id/watch', async (req, reply): Promise<WatchResponse> => {
    const { id } = req.params as { id: string };
    const table = await tableService.getTable(id);
    if (!table) throw new HttpError(404, 'no_table');
    const seats = await tableService.getSeats(id);
    const names = await displayNamesFor(seats);
    const game = await db.selectFrom('games').select('name').where('engine_game_id', '=', table.gameId).executeTakeFirst();
    const events = await realtime.eventsAfter(id, 0);
    const last = events[events.length - 1];
    let view: unknown = null;
    if (table.engineSessionId && last) {
      const cached = watchCache.get(id);
      if (cached && cached.seq === last.seq && Date.now() - cached.at < 2000) {
        view = cached.view;
      } else {
        try {
          view = await opts.engine.getPublicView(table.gameId, table.engineSessionId);
        } catch (err) {
          app.log.warn(err);
          throw new HttpError(503, 'engine_unavailable', 'The rules engine did not answer. Try again in a moment.');
        }
        watchCache.set(id, { at: Date.now(), seq: last.seq, view });
      }
    }
    void reply.header('cache-control', 'no-store');
    return {
      table: {
        id: table.id, gameId: table.gameId, gameName: game?.name ?? table.gameId, mode: table.mode, status: table.status,
        nextActorPosition: table.nextActorPosition, result: table.result,
      },
      seats: seats.map((s) => ({
        position: s.position, kind: s.kind, aiDifficulty: s.aiDifficulty,
        displayName: s.kind === 'ai' ? `AI${s.aiDifficulty ? ` (${s.aiDifficulty})` : ''}` : names.get(s.position) ?? null,
      })),
      view,
      log: events.slice(-40).reverse().map((e) => ({ seq: e.seq, kind: e.kind, summary: e.summary, actorSeatPosition: e.actorSeatPosition, createdAt: e.createdAt })),
      seq: last?.seq ?? 0,
    };
  });

  app.get('/api/games', async (): Promise<GamesResponse> => {
    return { games: await catalog() };
  });

  app.get('/api/games/:id', async (req): Promise<GameResponse> => {
    const { id } = req.params as { id: string };
    const g = await db.selectFrom('games').selectAll().where('engine_game_id', '=', id).executeTakeFirst();
    if (!g) throw new HttpError(404, 'no_game');
    return { game: catalogEntry(g, await designerMap()) };
  });

  app.get('/api/games/:id/reference', async (req): Promise<GameReferenceResponse> => {
    const { id } = req.params as { id: string };
    const cached = referenceCache.get(id);
    if (cached) return cached;
    const g = await db.selectFrom('games').select('engine_game_id').where('engine_game_id', '=', id).executeTakeFirst();
    if (!g) throw new HttpError(404, 'no_game');
    const [rules, listed] = await Promise.all([opts.engine.getRules(id), opts.engine.listGames()]);
    const meta = listed.games.find((x) => x.game_id === id);
    const ref: GameReferenceResponse = {
      gameId: id,
      rules: rules.rules,
      referenceData: rules.reference_data ?? null,
      moveSchema: rules.move_schema ?? null,
      optionsSchema: meta?.options_schema ?? null,
    };
    referenceCache.set(id, ref);
    return ref;
  });

  // ---- tables ------------------------------------------------------------------

  async function displayNamesFor(seats: SeatRecord[]): Promise<Map<number, string | null>> {
    const names = new Map<number, string | null>();
    const userIds = seats.map((s) => s.userId).filter((x): x is string => !!x);
    const guestIds = seats.map((s) => s.guestId).filter((x): x is string => !!x);
    const users = userIds.length
      ? await db.selectFrom('users').select(['id', 'display_name']).where('id', 'in', userIds).execute()
      : [];
    const guests = guestIds.length
      ? await db.selectFrom('guests').select(['id', 'display_name']).where('id', 'in', guestIds).execute()
      : [];
    for (const s of seats) {
      const name = s.userId
        ? users.find((u) => u.id === s.userId)?.display_name
        : s.guestId
          ? guests.find((g) => g.id === s.guestId)?.display_name
          : null;
      names.set(s.position, name ?? null);
    }
    return names;
  }

  async function tableSummary(table: TableRecord, seats: SeatRecord[], p: Principal): Promise<TableSummary> {
    const game = await db.selectFrom('games').select(['name', 'cover_image']).where('engine_game_id', '=', table.gameId).executeTakeFirst();
    const next = table.nextActorPosition === null ? null : seats.find((s) => s.position === table.nextActorPosition);
    return {
      id: table.id,
      gameId: table.gameId,
      gameName: game?.name ?? table.gameId,
      gameCoverImage: game?.cover_image ?? null,
      mode: table.mode,
      status: table.status,
      createdAt: table.createdAt,
      finishedAt: table.finishedAt,
      hostIsMe: isHostOf(table, p),
      nextActorPosition: table.nextActorPosition,
      waitingOnMe: !!next && ownsSeat(next, p),
      deletable: isHostOf(table, p) && seats.every((s) => s.kind === 'ai' || !(s.userId || s.guestId) || ownsSeat(s, p)),
    };
  }

  app.post('/api/tables', async (req): Promise<CreateTableResponse> => {
    const p = await requirePrincipal(req);
    if (!tableLimiter.allow(p.kind === 'user' ? `user:${p.userId}` : `guest:${p.guestId}`)) {
      throw new HttpError(429, 'too_many_requests', 'You have opened many tables recently. Try again later.');
    }
    const body = (req.body ?? {}) as Partial<CreateTableRequest>;
    if (!body.gameId || !body.mode || !Array.isArray(body.seats) || body.hostPosition === undefined) {
      throw new HttpError(400, 'bad_request', 'gameId, mode, seats and hostPosition are required');
    }
    const setupMoves = Array.isArray(body.setupMoves) ? body.setupMoves : [];
    if (setupMoves.length > 20 || setupMoves.some((m) => !m || typeof m !== 'object' || Array.isArray(m))) {
      throw new HttpError(400, 'bad_request', 'setupMoves must be a short list of move objects');
    }
    try {
      return await tableService.createTable(p, {
        gameId: body.gameId,
        mode: body.mode,
        seatSpecs: body.seats,
        hostPosition: body.hostPosition,
        options: body.options && typeof body.options === 'object' ? body.options : {},
        setupMoves,
      });
    } catch (err) {
      // A setup choice the engine refused reads as a rule, not a fault.
      if (err instanceof EngineError && err.isRuleRejection) throw new HttpError(422, 'setup_rejected', err.message);
      throw err;
    }
  });

  app.delete('/api/tables/:id', async (req) => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    const table = await tableService.getTable(id);
    if (!table) throw new HttpError(404, 'no_table');
    try {
      await tableService.deleteTable(p, id);
    } catch (err) {
      if (err instanceof TableError && err.code === 'cannot_delete') throw new HttpError(403, err.code, err.message);
      throw err;
    }
    return { ok: true };
  });

  app.post('/api/tables/:id/join', async (req) => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    return tableService.joinTable(p, id);
  });

  app.post('/api/tables/:id/ready', async (req) => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { ready?: boolean };
    return tableService.setReady(p, id, body.ready !== false);
  });

  app.post('/api/tables/:id/start', async (req) => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    return tableService.startTable(p, id);
  });

  app.get('/api/tables/:id', async (req): Promise<TableResponse> => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    const table = await tableService.getTable(id);
    if (!table) throw new HttpError(404, 'no_table');
    const seats = await tableService.getSeats(id);
    const names = await displayNamesFor(seats);
    const seatSummaries: SeatSummary[] = seats.map((s) => ({
      position: s.position,
      kind: s.kind,
      aiDifficulty: s.aiDifficulty,
      ready: s.ready,
      mine: ownsSeat(s, p),
      taken: s.userId !== null || s.guestId !== null,
      displayName: s.kind === 'ai' ? `AI${s.aiDifficulty ? ` (${s.aiDifficulty})` : ''}` : names.get(s.position) ?? null,
    }));
    return {
      table: await tableSummary(table, seats, p),
      seats: seatSummaries,
      mySeats: seats.filter((s) => ownsSeat(s, p)).map((s) => s.position),
    };
  });

  // Per-seat event feed: only the requesting seat's payload is included.
  app.get('/api/tables/:id/events', async (req): Promise<TableEventsResponse> => {
    const p = await requirePrincipal(req);
    const { id } = req.params as { id: string };
    const { after, history } = req.query as { after?: string; history?: string };
    const table = await tableService.getTable(id);
    if (!table) throw new HttpError(404, 'no_table');
    const mine = (await tableService.getSeats(id)).filter((s) => ownsSeat(s, p));
    if (mine.length === 0) throw new HttpError(403, 'not_seated', 'Only players at this table can read it');
    const seatPosition = mine[0]!.position;
    const events = await realtime.eventsAfter(id, Number(after ?? 0) || 0);
    // ?history=1: the table's past for its log, without each seat's view,
    // moves and briefing (a long game's views would be megabytes).
    if (history === '1') return { events: events.map((e) => historyEvent(toWireEvent(e, seatPosition))) };
    return { events: events.map((e) => toWireEvent(e, seatPosition)) };
  });

  app.get('/api/my-tables', async (req): Promise<MyTablesResponse> => {
    const p = await requirePrincipal(req);
    const mySeats = await db.selectFrom('seats').select('table_id')
      .where(p.kind === 'user' ? 'user_id' : 'guest_id', '=', p.kind === 'user' ? p.userId : p.guestId)
      .execute();
    const tableIds = [...new Set(mySeats.map((s) => s.table_id))];
    if (tableIds.length === 0) return { tables: [] };
    const rows = await db.selectFrom('tables').selectAll()
      .where('id', 'in', tableIds)
      .orderBy('created_at', 'desc')
      .execute();
    const tables: TableSummary[] = [];
    for (const row of rows) {
      const table = await tableService.getTable(row.id);
      if (!table) continue;
      const seats = await tableService.getSeats(row.id);
      tables.push(await tableSummary(table, seats, p));
    }
    return { tables };
  });

  // ---- Socket.IO ----------------------------------------------------------

  const io: SocketServer | null = opts.io ?? null;
  if (io) wireSockets(io);

  async function recheckSockets(): Promise<number> {
    if (!io) return 0;
    let cut = 0;
    for (const socket of [...io.sockets.sockets.values()]) {
      const credential = socket.data.credential as Credential | undefined;
      const expiresAt = credential ? await credentialExpiry(credential) : null;
      if (expiresAt === null || isRevoked(socket)) {
        socket.disconnect(true);
        cut++;
      } else {
        credential!.expiresAt = expiresAt;
      }
    }
    return cut;
  }
  // A socket that only listens sends nothing to be checked, so a timer
  // checks every open socket too; this bounds how long a signed-out or
  // expired one can keep receiving its seat's view.
  const recheckMs = opts.socketRecheckMs ?? 60 * 1000;
  if (io && recheckMs > 0) {
    const timer = setInterval(() => { recheckSockets().catch((err) => app.log.error(err)); }, recheckMs);
    timer.unref?.();
    app.addHook('onClose', async () => { clearInterval(timer); });
  }

  function wireSockets(server: SocketServer): void {
    // Each socket remembers, per table, which seat it owns there. A socket
    // subscribed to two tables never has one table's seat used for the other.
    type SeatMap = Map<string, number>;
    const seatsOf = (socket: Socket): SeatMap => {
      if (!socket.data.seats) socket.data.seats = new Map<string, number>();
      return socket.data.seats as SeatMap;
    };

    realtime.onBroadcast((tableId, event) => {
      const room = server.sockets.adapter.rooms.get(`table:${tableId}`);
      if (!room) return;
      for (const socketId of room) {
        const socket = server.sockets.sockets.get(socketId);
        if (!socket) continue;
        // A credential past its expiry gets no more views; the timer and the
        // next message catch the ones revoked before their time.
        const credential = socket.data.credential as Credential | undefined;
        if (!credential || credential.expiresAt <= Date.now()) {
          socket.disconnect(true);
          continue;
        }
        // A seat is recorded only after join_table has checked the
        // credential with the socket already in its credential room, so a
        // socket without one here gets nothing.
        if (socket.data.verified !== true || isRevoked(socket)) continue;
        const seat = seatsOf(socket).get(tableId);
        if (seat === undefined) continue; // not seated here: nothing to send
        socket.emit(SOCKET_EVENTS.tableEvent, toWireEvent(event, seat));
      }
    });

    server.use((socket, next) => {
      void authenticate(socket.handshake.headers.cookie).then((a) => {
        if (!a) return next(new Error('unauthorized'));
        socket.data.principal = a.principal;
        socket.data.credential = a.credential;
        next();
      }).catch((err: Error) => next(err));
    });

    server.on('connection', (socket: Socket) => {
      const principal = socket.data.principal as Principal;
      const credential = socket.data.credential as Credential;
      // Sign-out, upgrade and account switching disconnect every socket in
      // this room. The credential was read at the handshake, possibly before
      // a sign-out whose disconnect this socket, not yet in the room, missed.
      // So: join the room first, then read the credential again. A sign-out
      // that landed before the read is seen by it; one after it finds the
      // socket in the room. Nothing this socket sends is handled until both
      // are done, and it is cut if the credential no longer works.
      const ready: Promise<boolean> = (async () => {
        await socket.join(credentialRoom(credential));
        const expiresAt = await credentialExpiry(credential);
        // A revocation that began during the read is seen here: it marks
        // the room before it changes the database.
        if (expiresAt === null || !socket.connected || isRevoked(socket)) {
          socket.disconnect(true);
          return false;
        }
        credential.expiresAt = expiresAt;
        socket.data.verified = true;
        return true;
      })().catch((err: unknown) => {
        // Fail closed: a socket whose credential could not be checked goes.
        app.log.error(err);
        socket.disconnect(true);
        return false;
      });

      /** Nothing known against this socket right now (no database read):
       *  connected, checked, and not being revoked. */
      const usable = () => socket.connected && socket.data.verified === true && !isRevoked(socket)
        && credential.expiresAt > Date.now();

      /** Answer a refused ack. A socket whose credential has expired is cut
       *  too (a revoked one is cut by its revocation, after the reply). */
      const refuseEnded = (respond: (r: never) => void, field: 'reason' | 'message') => {
        respond({ error: 'unauthorized', [field]: ENDED } as never);
        if (credential.expiresAt <= Date.now()) socket.disconnect(true);
      };

      /** For an action waiting in its table's queue: asked when it reaches
       *  the front, so a sign-out while it waited stops it. */
      const allowed = {
        check: async (): Promise<boolean> => usable() && (await stillValid()),
        now: usable,
      };

      /** Is this socket's credential still good right now? Updates the
       *  cached expiry; cuts the socket and returns false when not. */
      const stillValid = async (): Promise<boolean> => {
        const expiresAt = await credentialExpiry(credential);
        if (expiresAt === null || isRevoked(socket)) {
          socket.disconnect(true);
          return false;
        }
        credential.expiresAt = expiresAt;
        return socket.connected;
      };

      // Every message checks the credential again: the cookie read at the
      // handshake may have been signed out, upgraded or expired since
      // (SEC-04-F12). A refused message is answered and the socket closed.
      socket.use((packet, next) => {
        const refuse = (error: string, reason: string) => {
          const ack = packet[packet.length - 1];
          if (typeof ack === 'function') (ack as (r: unknown) => void)({ error, reason, message: reason });
        };
        ready.then((ok) => {
          if (!ok) throw new Refused();
          return credentialExpiry(credential);
        }).then((expiresAt) => {
          if (expiresAt !== null && !isRevoked(socket)) {
            credential.expiresAt = expiresAt;
            return next();
          }
          refuse('unauthorized', 'Your session has ended. Sign in again.');
          socket.disconnect(true);
        }, (err: unknown) => {
          // The socket is already cut when it never got ready.
          if (err instanceof Refused) return;
          // Fail closed: an unchecked message never reaches a handler.
          app.log.error(err);
          refuse('internal', 'Something went wrong on the server.');
        });
      });

      socket.on(SOCKET_EVENTS.joinTable, async (msg: Partial<JoinTableMessage>, ack?: (r: JoinTableAck) => void) => {
        const respond = ack ?? (() => {});
        const tableId = msg?.tableId;
        const room = `table:${tableId}`;
        let registered = false;
        /** Undo this table's subscription: room, seat and presence. */
        const drop = () => {
          if (seatsOf(socket).delete(tableId!)) realtime.markDisconnected(tableId!, principal);
          void Promise.resolve(socket.leave(room)).catch(() => {});
        };
        try {
          if (!tableId) return respond({ error: 'bad_request' });
          const table = await tableService.getTable(tableId);
          if (!table) return respond({ error: 'no_table' });
          const mine = (await tableService.getSeats(tableId)).filter((s) => ownsSeat(s, principal));
          // v0 tables are not spectatable: a connection without a seat here
          // gets nothing, not even the move stream.
          if (mine.length === 0) return respond({ error: 'not_seated', message: 'You hold no seat at this table' });
          // Subscribe, then check the credential once more: a sign-out while
          // the seats were read either shows in this check or cuts the
          // socket, which sits in its credential room. Only then does it get
          // a seat (and so broadcasts), presence and the missed events.
          registered = true;
          await socket.join(room);
          if (!(await stillValid())) {
            drop();
            return respond({ error: 'unauthorized', message: 'Your session has ended. Sign in again.' });
          }
          seatsOf(socket).set(tableId, mine[0]!.position);
          realtime.markConnected(tableId, principal);
          // Replay missed events so a reconnecting browser catches up. A
          // revocation that began while they were read stops the replay
          // before the first view goes out.
          const missed = await realtime.eventsAfter(tableId, Number(msg.lastSeenSeq ?? 0) || 0);
          for (const e of missed) {
            if (!usable()) { drop(); socket.disconnect(true); return respond({ error: 'unauthorized', message: 'Your session has ended. Sign in again.' }); }
            socket.emit(SOCKET_EVENTS.tableEvent, toWireEvent(e, mine[0]!.position));
          }
          if (!usable()) { drop(); socket.disconnect(true); return respond({ error: 'unauthorized', message: 'Your session has ended. Sign in again.' }); }
          respond({ ok: true, seats: mine.map((s) => s.position), status: table.status as TableStatus });
          // Being here answers this table's notifications; and if a restart
          // left the table between events, the engine's next step is written
          // now and reaches this socket like any other event.
          await realtime.markNotificationsRead(tableId, principal);
          realtime.resumeTable(tableId).catch((err) => app.log.error(err));
        } catch (err) {
          app.log.error(err);
          respond({ error: 'internal' });
          // Fail closed once subscribed: whether the credential still works
          // is unknown, so this table's subscription goes and so does the
          // socket (the browser reconnects and joins again).
          if (registered) {
            drop();
            socket.disconnect(true);
          }
        }
      });

      socket.on(SOCKET_EVENTS.leaveTable, async (msg: { tableId?: string }) => {
        const tableId = msg?.tableId;
        if (!tableId) return;
        seatsOf(socket).delete(tableId);
        await socket.leave(`table:${tableId}`);
        realtime.markDisconnected(tableId, principal);
      });

      socket.on(SOCKET_EVENTS.move, async (msg: Partial<MoveMessage>, ack?: (r: MoveAck) => void) => {
        const respond = ack ?? (() => {});
        try {
          if (!msg?.tableId || typeof msg.seat !== 'number' || !msg.move || typeof msg.move !== 'object') {
            return respond({ error: 'bad_request' });
          }
          const result = await realtime.handleMove(principal, msg.tableId, msg.seat, msg.move, allowed);
          if (!usable()) return refuseEnded(respond, 'reason');
          respond({ ok: true, lastSeq: result.lastSeq });
        } catch (err) {
          // An answer from the engine (a rejection with this seat's legal
          // moves, its reasons) never goes to a socket revoked meanwhile.
          if (!usable()) return refuseEnded(respond, 'reason');
          if (err instanceof MoveError) {
            respond({ error: err.code, reason: err.reason ?? err.message, lesson: err.lesson, legalMoves: err.legalMoves });
          } else {
            app.log.error(err);
            respond({ error: 'internal', reason: 'Something went wrong on the server.' });
          }
        }
      });

      // A read-only question about a decision being composed. Bounded: a short
      // name and a small argument object; the engine answers or refuses.
      socket.on(SOCKET_EVENTS.query, async (msg: Partial<QueryMessage>, ack?: (r: QueryAck) => void) => {
        const respond = ack ?? (() => {});
        // Each question is an engine call: at most QUERY_BURST in any
        // QUERY_WINDOW_MS on one connection. A person placing collectors asks
        // once per placement; this only stops a runaway client.
        const now = Date.now();
        const recent = ((socket.data.queryTimes as number[] | undefined) ?? []).filter((t) => now - t < QUERY_WINDOW_MS);
        if (recent.length >= QUERY_BURST) {
          socket.data.queryTimes = recent;
          return respond({ error: 'rate_limited', reason: 'Too many questions at once; try again in a moment.' });
        }
        socket.data.queryTimes = [...recent, now];
        try {
          const args = msg?.args ?? {};
          if (!msg?.tableId || typeof msg.seat !== 'number' || typeof msg.name !== 'string'
            || msg.name.length === 0 || msg.name.length > 64 || typeof args !== 'object' || Array.isArray(args)
            || JSON.stringify(args).length > 4096) {
            return respond({ error: 'bad_request' });
          }
          const answer = await realtime.handleQuery(principal, msg.tableId, msg.seat, msg.name, args as Record<string, unknown>);
          // The answer is about this seat's private choices: none goes to a
          // socket revoked while the engine was asked.
          if (!usable()) return refuseEnded(respond, 'reason');
          respond({ ok: true, answer });
        } catch (err) {
          if (!usable()) return refuseEnded(respond, 'reason');
          if (err instanceof MoveError) respond({ error: err.code, reason: err.reason ?? err.message });
          else {
            app.log.error(err);
            respond({ error: 'internal', reason: 'Something went wrong on the server.' });
          }
        }
      });

      socket.on(SOCKET_EVENTS.undo, async (msg: Partial<UndoMessage>, ack?: (r: UndoAck) => void) => {
        const respond = ack ?? (() => {});
        try {
          if (!msg?.tableId) return respond({ error: 'bad_request' });
          const result = await realtime.handleUndo(principal, msg.tableId, allowed);
          if (!usable()) return refuseEnded(respond, 'message');
          respond({ ok: true, seq: result.seq });
        } catch (err) {
          if (!usable()) return refuseEnded(respond, 'message');
          if (err instanceof MoveError) respond({ error: err.code, message: err.message });
          else {
            app.log.error(err);
            respond({ error: 'internal' });
          }
        }
      });

      socket.on('disconnect', () => {
        for (const tableId of seatsOf(socket).keys()) realtime.markDisconnected(tableId, principal);
      });
    });
  }

  // The server also serves the built frontend when it is there. In dev, Vite
  // serves it and this does not run, because there is no build output.
  //
  // It used to ask for `NODE_ENV=production` as well, which made the e2e
  // stack impossible to stand up: those specs sign in by reading the test
  // outbox, and the outbox refuses to exist in production — rightly. So the
  // one configuration that served the app was the one configuration that
  // could not sign in, and the browser specs got a 404 for every page.
  const webDist = path.resolve(import.meta.dirname, '../../web/dist');

  // ---- search and link previews (seo.ts) ------------------------------------------

  const startedAt = Date.now();
  /** The catalog as the page tags, sitemap and schema.org data need it. A
   *  game's lastmod is its newest designer post's date. A cover drawn as SVG
   *  (which link previews do not show) is shared as the PNG beside it when
   *  the build has one. Kept for a minute, so a stream of page loads does not
   *  read the database on each one. Saving a game on the admin page drops it
   *  (gameSaved), so an unlisted game is gone from the next page or sitemap
   *  sent; other admin edits show within a minute. */
  let seoCache: { at: number; games: Promise<SeoGame[]> } | null = null;
  function seoGames(): Promise<SeoGame[]> {
    if (seoCache && Date.now() - seoCache.at < 60_000) return seoCache.games;
    const games = readSeoGames();
    seoCache = { at: Date.now(), games };
    games.catch(() => { if (seoCache?.games === games) seoCache = null; });
    return games;
  }
  async function readSeoGames(): Promise<SeoGame[]> {
    const [games, posted] = await Promise.all([
      catalog(),
      db.selectFrom('game_updates').select(['game_id', 'posted_at'])
        .where('deleted_at', 'is', null).execute(),
    ]);
    const newest = new Map<string, string>();
    for (const u of posted) {
      if ((newest.get(u.game_id) ?? '') < u.posted_at) newest.set(u.game_id, u.posted_at);
    }
    const fallback = new Date(startedAt).toISOString().slice(0, 10);
    return games.map((g) => {
      let image = g.coverImage;
      if (image && /\.svg$/i.test(image)) {
        const png = image.replace(/\.svg$/i, '.png');
        image = existsSync(path.join(webDist, png)) ? png : null;
      }
      // scripts/marketing/cards.mjs draws these; not every game has one.
      const card = `/art/share/${g.engineGameId}.jpg`;
      return {
        id: g.engineGameId,
        name: g.name,
        description: g.description,
        minPlayers: g.minPlayers,
        maxPlayers: g.maxPlayers,
        playTime: g.playTime,
        tags: g.tags,
        image,
        shareCard: existsSync(path.join(webDist, card)) ? card : null,
        designerName: g.designerName,
        listed: g.visibility === 'public',
        lastmod: (newest.get(g.engineGameId) ?? fallback).slice(0, 10),
      };
    });
  }

  app.get('/robots.txt', async (_req, reply) => {
    return reply.type('text/plain; charset=utf-8').send(robotsTxt());
  });

  app.get('/sitemap.xml', async (_req, reply) => {
    return reply.type('application/xml; charset=utf-8').send(sitemapXml(await seoGames()));
  });

  if (existsSync(webDist)) {
    // index.html with the title, description, link-preview tags and
    // schema.org data for the path, so a crawler that runs no script still
    // reads them.
    const appPage = async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const html = await readFile(path.join(webDist, 'index.html'), 'utf8');
        const page = renderIndexHtml(html, req.url, await seoGames());
        return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(page);
      } catch (err) {
        req.log.warn(`page tags skipped: ${(err as Error).message}`);
        return reply.sendFile('index.html');
      }
    };
    // `index: false`: the home page comes from appPage too, not the bare file.
    void app.register(fastifyStatic, { root: webDist, index: false });
    app.get('/', appPage);
    // Client-side routing: any GET that is not /api/* gets the app page.
    app.setNotFoundHandler(async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.method === 'GET' && !isApiRequest(req)) return appPage(req, reply);
      return reply.status(404).send({ error: 'not_found' });
    });
  }

  return {
    fastify: app, io, tableService, realtime, principalFromCookies, refreshCatalog, sendDueNudges, recheckSockets,
    revocationsInProgress: () => revoking.size,
  };
}
