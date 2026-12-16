// One browser's sign-ins and sign-outs happen in order (T38; observation O2).
// A "browser" here is a cookie jar. A request held up on the way is one sent
// with a copy of the jar taken before a later change; an answer held up on
// the way is one applied to the jar late. Supabase is stood in for.
//
// Runs on SQLite, and again on Postgres when TEST_DATABASE_URL is set, in a
// database of its own beside that one (db.test.ts empties that one).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { sql, type Kysely } from 'kysely';
import pg from 'pg';
import type { MeResponse } from '@universe/shared';
import type { DB } from './db/schema.js';
import { createDatabase, type DatabaseClient } from './db/index.js';
import { ConsoleMailer } from './email.js';
import { buildApp, type UniverseApp } from './app.js';
import type { SupabaseService } from './supabaseAuth.js';
import { FakeEngine } from './test-engine.js';
import { browserIdCookie } from './signInOrder.js';

const ORIGIN = 'http://localhost:5173';

type Jar = Map<string, string>;
type Res = Awaited<ReturnType<UniverseApp['fastify']['inject']>>;

const PG = process.env.TEST_DATABASE_URL;
const PG_NAME = 'universe_sign_in_order_test';

/** An empty Postgres database for one test. */
async function freshPostgres(): Promise<string> {
  const client = new pg.Client({ connectionString: PG });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${PG_NAME} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${PG_NAME}`);
  } finally {
    await client.end();
  }
  const url = new URL(PG!);
  url.pathname = `/${PG_NAME}`;
  return url.toString();
}

describe.each(PG ? ['sqlite', 'postgres'] as const : ['sqlite'] as const)('the order of sign-ins and sign-outs in one browser (%s)', (dialect) => {
  let database: DatabaseClient;
  let db: Kysely<DB>;
  let app: UniverseApp;
  let mailer: ConsoleMailer;
  let exchanges: number;
  /** Runs while Supabase is trading a code, then is forgotten. */
  let duringTrade: (() => Promise<unknown>) | null;

  beforeEach(async () => {
    exchanges = 0;
    duringTrade = null;
    // The code is the Supabase user's name.
    const supabase: SupabaseService = {
      authorizeUrl: () => 'https://testproject.supabase.co/auth/v1/authorize',
      async exchange(code) {
        exchanges++;
        const run = duringTrade;
        duringTrade = null;
        await run?.();
        return code;
      },
      async check(token) { return { subject: token, confirmedEmail: `${token}@example.com`, displayName: token }; },
      async end() {},
    };
    database = await createDatabase(dialect === 'postgres' ? await freshPostgres() : ':memory:');
    db = database.db;
    mailer = new ConsoleMailer();
    app = buildApp({
      db, engine: new FakeEngine(), mailer, secretKey: 's', appOrigin: ORIGIN, allowedOrigins: [ORIGIN],
      secureCookies: false, logger: false, supabase,
    });
    await app.fastify.ready();
  });

  afterEach(async () => {
    await app.fastify.close();
    await database.close();
  });

  const header = (jar: Jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

  /** The browser takes in an answer's cookies. */
  function receive(jar: Jar, res: Res): Res {
    for (const c of res.cookies) {
      if (c.value === '') jar.delete(c.name);
      else jar.set(c.name, c.value);
    }
    return res;
  }

  /** Send with the jar's cookies as they are now; the answer is not applied. */
  const send = (jar: Jar, url: string, payload: object = {}) => app.fastify.inject({
    method: 'POST', url, headers: { origin: ORIGIN, cookie: header(jar) }, payload,
  });
  const call = async (jar: Jar, url: string, payload: object = {}) => receive(jar, await send(jar, url, payload));

  /** The sign-in page asks this first, which gives a first-time browser its id. */
  const openSignInPage = async (jar: Jar) =>
    receive(jar, await app.fastify.inject({ method: 'GET', url: '/api/auth/providers', headers: { cookie: header(jar) } }));

  async function askLink(jar: Jar, email: string): Promise<string> {
    await openSignInPage(jar);
    expect((await call(jar, '/api/auth/email/link', { email })).statusCode).toBe(200);
    const url = /https?:\/\/\S+/.exec(mailer.sent[mailer.sent.length - 1]!.text)![0];
    return decodeURIComponent(url.split('#token=')[1]!);
  }
  const startDiscord = async (jar: Jar) => {
    await openSignInPage(jar);
    expect((await call(jar, '/api/auth/supabase/start', { provider: 'discord' })).statusCode).toBe(200);
  };

  /** Who the browser is signed in as. */
  const who = async (jar: Jar): Promise<string | null> => {
    const res = await app.fastify.inject({ method: 'GET', url: '/api/me', headers: { cookie: header(jar) } });
    return (res.json() as MeResponse).user?.displayName ?? null;
  };
  const sessions = async () => (await db.selectFrom('auth_sessions').select('id').execute()).length;

  async function signedIn(name: string): Promise<Jar> {
    const jar: Jar = new Map();
    const token = await askLink(jar, `${name}@example.com`);
    expect((await call(jar, '/api/auth/email/complete', { token })).statusCode).toBe(200);
    return jar;
  }

  /** A whole sign-in, started and finished now. */
  async function signIn(jar: Jar, name: string): Promise<void> {
    const token = await askLink(jar, `${name}@example.com`);
    expect((await call(jar, '/api/auth/email/complete', { token })).statusCode).toBe(200);
  }

  type Way = { name: string; start: { url: string; payload: object }; begin: (jar: Jar, who: string) => Promise<{ url: string; payload: object }> };
  const ways: Way[] = [
    { name: 'email link', start: { url: '/api/auth/email/link', payload: { email: 'a@example.com' } }, begin: async (jar, w) => ({ url: '/api/auth/email/complete', payload: { token: await askLink(jar, `${w}@example.com`) } }) },
    { name: 'Discord', start: { url: '/api/auth/supabase/start', payload: { provider: 'discord' } }, begin: async (jar, w) => { await startDiscord(jar); return { url: '/api/auth/supabase/complete', payload: { code: w } }; } },
  ];

  for (const way of ways) {
    describe(`a held-up ${way.name} sign-in`, () => {
      it('is refused after a later sign-in in another tab, and sets no sign-in cookie', async () => {
        const jar: Jar = new Map();
        const slow = await way.begin(jar, 'slow');
        const asSent = new Map(jar);
        const other = ways.find((w) => w !== way)!;
        const later = await other.begin(jar, 'later');
        expect((await call(jar, later.url, later.payload)).statusCode).toBe(200);
        const traded = exchanges;

        const res = await call(asSent, slow.url, slow.payload);
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('sign_in_overtaken');
        expect(res.cookies.map((c) => c.name)).not.toContain('universe_auth');
        expect(await who(jar)).toBe('later');
        expect(await sessions()).toBe(1);
        expect(exchanges).toBe(traded); // the code is not spent
      });

      it('is refused after a later sign-out', async () => {
        const jar = await signedIn('first');
        const slow = await way.begin(jar, 'slow');
        const asSent = new Map(jar);
        expect((await call(jar, '/api/auth/signout')).statusCode).toBe(200);

        expect((await call(asSent, slow.url, slow.payload)).statusCode).toBe(409);
        expect(await who(jar)).toBeNull();
        expect(await sessions()).toBe(0);
      });

      for (const [change, apply] of [
        ['sign-in', async (jar: Jar) => {
          const later = await ways.find((w) => w !== way)!.begin(jar, 'later');
          expect((await call(jar, later.url, later.payload)).statusCode).toBe(200);
        }],
        ['sign-out', async (jar: Jar) => { await call(jar, '/api/auth/signout'); }],
      ] as const) {
        it(`is refused when its completion is only sent after a later ${change}`, async () => {
          const jar = await signedIn('first');
          const slow = await way.begin(jar, 'slow');
          // The later change must not use up the waiting attempt's secrets.
          const held = new Map(jar);
          await apply(jar);
          for (const [name, value] of held) if (/signin|oauth/.test(name)) jar.set(name, value);
          const before = await sessions();
          const res = await call(jar, slow.url, slow.payload);
          expect(res.statusCode).toBe(409);
          expect(await who(jar)).toBe(change === 'sign-in' ? 'later' : null);
          expect(await sessions()).toBe(before);
        });
      }

      for (const other of ways) {
        for (const order of ['before', 'after'] as const) {
          it(`is refused after a ${other.name} sign-in started at the same moment in a first-time browser (its start answered ${order})`, async () => {
            // The page is opened twice at once, so each is given its own id.
            const jar: Jar = new Map();
            const a: Jar = new Map();
            const b: Jar = new Map();
            const slow = await way.begin(a, 'slow');
            const later = await other.begin(b, 'later');
            const take = (from: Jar) => { for (const [k, v] of from) jar.set(k, v); };
            if (order === 'before') take(b); // the later one's answer is in already
            take(a);
            const asSent = new Map(jar); // the slow completion leaves here
            take(b);
            expect((await call(jar, later.url, later.payload)).statusCode).toBe(200);

            const res = await call(asSent, slow.url, slow.payload);
            expect(res.statusCode).toBe(409);
            expect(res.cookies.map((c) => c.name)).not.toContain('universe_auth');
            expect(await who(jar)).toBe('later');
            expect(await sessions()).toBe(1);
          });
        }

        it(`is refused when a ${other.name} sign-in started at the same moment finished before its own start was answered`, async () => {
          const jar: Jar = new Map();
          const a: Jar = new Map();
          const slow = await way.begin(a, 'slow');
          const later = await other.begin(jar, 'later');
          expect((await call(jar, later.url, later.payload)).statusCode).toBe(200);
          for (const [k, v] of a) jar.set(k, v);
          expect((await call(jar, slow.url, slow.payload)).statusCode).toBe(409);
          expect(await who(jar)).toBe('later');
          expect(await sessions()).toBe(1);

          // Holding two ids does not get in the way of the next sign-in.
          const again = await way.begin(jar, 'slow');
          expect((await call(jar, again.url, again.payload)).statusCode).toBe(200);
          expect(await who(jar)).toBe('slow');
          expect(await sessions()).toBe(1);
          await call(jar, '/api/auth/signout');
          expect(await sessions()).toBe(0);
        });
      }

      it('is refused after a sign-out in a first-time browser that started two at once', async () => {
        const jar: Jar = new Map();
        const b: Jar = new Map();
        const slow = await way.begin(jar, 'slow');
        const asSent = new Map(jar);
        await startDiscord(b);
        for (const [k, v] of b) jar.set(k, v);
        await call(jar, '/api/auth/signout');
        expect((await call(asSent, slow.url, slow.payload)).statusCode).toBe(409);
        expect(await sessions()).toBe(0);
      });

      it('is refused when a first-time browser signs out before it lands', async () => {
        const jar: Jar = new Map();
        const slow = await way.begin(jar, 'slow');
        const asSent = new Map(jar);
        await call(jar, '/api/auth/signout');

        expect((await call(asSent, slow.url, slow.payload)).statusCode).toBe(409);
        expect(await sessions()).toBe(0);
      });

      for (const [change, apply] of [
        ['sign-in', async (jar: Jar) => { await signIn(jar, 'later'); }],
        ['sign-out', async (jar: Jar) => { expect((await call(jar, '/api/auth/signout')).statusCode).toBe(200); }],
      ] as const) {
        it(`is refused after a first-time browser's ${change} sent before the sign-in's start was answered`, async () => {
          const jar: Jar = new Map();
          await openSignInPage(jar);
          // The start is received; its answer is still on the way.
          const onTheWay: Jar = new Map(jar);
          const slow = await way.begin(onTheWay, 'slow');
          await apply(jar);
          // Now the answer arrives, and the sign-in is finished.
          for (const [k, v] of onTheWay) jar.set(k, v);
          const res = await call(jar, slow.url, slow.payload);
          expect(res.statusCode).toBe(409);
          expect(res.cookies.map((c) => c.name)).not.toContain('universe_auth');
          expect(await who(jar)).toBe(change === 'sign-in' ? 'later' : null);
          expect(await sessions()).toBe(change === 'sign-in' ? 1 : 0);
        });
      }

      it('cannot start in a browser with no id, which a sign-out could not reach', async () => {
        const jar: Jar = new Map();
        const res = await send(jar, way.start.url, way.start.payload);
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('sign_in_not_ready');
        // Nothing was started: no mail, no link, no secret, no row.
        expect(res.cookies.map((c) => c.name).filter((n) => !n.startsWith('universe_order_'))).toEqual([]);
        expect(mailer.sent).toHaveLength(0);
        expect(await db.selectFrom('sign_in_links').select('id').execute()).toHaveLength(0);
        expect(await db.selectFrom('sign_in_order').selectAll().execute()).toHaveLength(0);

        // The refusal gave the browser its id, so pressing again works.
        receive(jar, res);
        expect((await send(jar, way.start.url, way.start.payload)).statusCode).toBe(200);
      });

      it('can be started again, which is a new choice', async () => {
        const jar = await signedIn('first');
        await way.begin(jar, 'slow');
        await call(jar, '/api/auth/signout');
        const again = await way.begin(jar, 'slow');
        expect((await call(jar, again.url, again.payload)).statusCode).toBe(200);
        expect(await who(jar)).toBe('slow');
      });

      for (const [change, apply] of [
        ['sign-in', async (jar: Jar) => { await signIn(jar, 'later'); }],
        ['sign-out', async (jar: Jar) => { await call(jar, '/api/auth/signout'); }],
      ] as const) {
        it(`whose answer arrives after a later ${change} signs in to nothing`, async () => {
          const jar = await signedIn('first');
          const slow = await way.begin(jar, 'slow');
          const answer = await send(jar, slow.url, slow.payload); // saved; answer still on the way
          expect(answer.statusCode).toBe(200);
          await apply(jar);
          receive(jar, answer);
          expect(await who(jar)).toBeNull();
          expect(await sessions()).toBe(change === 'sign-in' ? 1 : 0);
        });
      }
    });
  }

  it('a sign-out while Supabase is trading the code stops that sign-in', async () => {
    const jar = await signedIn('first');
    await startDiscord(jar);
    const asSent = new Map(jar);
    duringTrade = () => call(jar, '/api/auth/signout');
    const res = await call(asSent, '/api/auth/supabase/complete', { code: 'slow' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sign_in_overtaken'); // the code is spent
    expect(await who(jar)).toBeNull();
    expect(await sessions()).toBe(0);
    expect(await db.selectFrom('identities').select('id').where('provider', '=', 'supabase').execute()).toHaveLength(0);
  });

  it('a held-up sign-out still ends the later session: it never leaves one behind', async () => {
    const jar = await signedIn('first');
    const asSent = new Map(jar);
    const token = await askLink(jar, 'later@example.com');
    await call(jar, '/api/auth/email/complete', { token });
    await call(jar, '/api/auth/signout'); // as the browser is now
    await send(asSent, '/api/auth/signout'); // the old one lands last
    expect(await who(jar)).toBeNull();
    expect(await sessions()).toBe(0);
  });

  it('two completions landing together leave one session', async () => {
    for (let i = 0; i < 10; i++) {
      const jar: Jar = new Map();
      const b: Jar = new Map();
      const token = await askLink(jar, `a${i}@example.com`);
      await startDiscord(b);
      for (const [k, v] of b) jar.set(k, v);
      const codes = (await Promise.all([
        send(jar, '/api/auth/email/complete', { token }),
        send(jar, '/api/auth/supabase/complete', { code: `b${i}` }),
      ])).map((res) => res.statusCode);
      expect(codes.sort()).toEqual([200, 409]);
      expect(await sessions()).toBe(i + 1);
    }
  });

  it('a sign-in and a sign-out landing together never leave a session the sign-out missed', async () => {
    for (let i = 0; i < 10; i++) {
      const jar = await signedIn(`first${i}`);
      const token = await askLink(jar, `slow${i}@example.com`);
      const [done, out] = await Promise.all([
        send(jar, '/api/auth/email/complete', { token }),
        send(jar, '/api/auth/signout'),
      ]);
      expect([200, 409]).toContain(done.statusCode);
      expect(out.statusCode).toBe(200);
      expect(await sessions()).toBe(0);
    }
  });

  it('one browser never touches another', async () => {
    const one = await signedIn('one');
    const two = await signedIn('two');
    await call(one, '/api/auth/signout');
    expect(await who(two)).toBe('two');
    expect(await sessions()).toBe(1);
  });

  it('a sign-out that fails part-way changes nothing, so it is one step', async () => {
    const jar = await signedIn('first');
    const before = await db.selectFrom('sign_in_order').selectAll().execute();
    if (dialect === 'postgres') {
      await sql.raw("CREATE FUNCTION no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$").execute(db);
      await sql.raw('CREATE TRIGGER no_delete BEFORE DELETE ON auth_sessions FOR EACH ROW EXECUTE FUNCTION no_delete()').execute(db);
    } else {
      await sql.raw("CREATE TRIGGER no_delete BEFORE DELETE ON auth_sessions BEGIN SELECT RAISE(ABORT, 'no'); END").execute(db);
    }
    expect((await call(new Map(jar), '/api/auth/signout')).statusCode).toBe(500);
    expect(await db.selectFrom('sign_in_order').selectAll().execute()).toEqual(before);
    expect(await who(jar)).toBe('first');
  });

  it('opening the sign-in page gives a browser one id, kept from page scripts, and writes nothing', async () => {
    const jar: Jar = new Map();
    const first = await openSignInPage(jar);
    expect(first.cookies).toHaveLength(1);
    expect(first.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect((await openSignInPage(jar)).cookies).toHaveLength(0); // it has one
    expect(await db.selectFrom('sign_in_order').selectAll().execute()).toHaveLength(0);
  });

  it('a sign-out with a made-up browser id writes nothing', async () => {
    const jar: Jar = new Map([[browserIdCookie('universe_order', 'a'.repeat(43)), 'a'.repeat(43)]]);
    expect((await call(jar, '/api/auth/signout')).statusCode).toBe(200);
    expect(await db.selectFrom('sign_in_order').selectAll().execute()).toHaveLength(0);
  });
});
