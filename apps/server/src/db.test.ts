// Database URL parsing on every documented form, the schema on SQLite, and
// the same schema plus the sequence-number race on Postgres when
// TEST_DATABASE_URL points at one (docker compose brings one up).

import { describe, it, expect } from 'vitest';
import { sql, type Kysely } from 'kysely';
import type { DB } from './db/schema.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createDatabase, featureFirstTwo, parseDatabaseUrl, SCHEMA_VERSION } from './db/index.js';
import { FakeEngine } from './test-engine.js';
import { TableService } from './tables/service.js';
import { Realtime } from './realtime.js';
import { ConsoleMailer } from './email.js';
import { buildApp } from './app.js';

describe('parseDatabaseUrl', () => {
  it('accepts every documented SQLite form', () => {
    expect(parseDatabaseUrl(':memory:')).toEqual({ dialect: 'sqlite', target: ':memory:' });
    expect(parseDatabaseUrl('sqlite::memory:')).toEqual({ dialect: 'sqlite', target: ':memory:' });
    expect(parseDatabaseUrl('sqlite:./dev.db')).toEqual({ dialect: 'sqlite', target: './dev.db' });
    expect(parseDatabaseUrl('sqlite:/data/dev.db')).toEqual({ dialect: 'sqlite', target: '/data/dev.db' });
    expect(parseDatabaseUrl('sqlite://dev.db')).toEqual({ dialect: 'sqlite', target: 'dev.db' });
    expect(parseDatabaseUrl('sqlite:///data/dev.db')).toEqual({ dialect: 'sqlite', target: '/data/dev.db' });
  });
  it('accepts Postgres and refuses the rest', () => {
    expect(parseDatabaseUrl('postgres://u:p@h:5432/db').dialect).toBe('postgres');
    expect(parseDatabaseUrl('postgresql://u:p@h:5432/db').dialect).toBe('postgres');
    expect(() => parseDatabaseUrl('mysql://x')).toThrow(/Unsupported/);
    expect(() => parseDatabaseUrl('sqlite:')).toThrow();
  });
});

describe('schema migration', () => {
  it('upgrades a version 2 database in place and refuses a newer one', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'v2.db');
    // A version 2 database: notifications without emailed_at.
    const raw = new Database(file);
    raw.exec(`CREATE TABLE schema_version (version integer NOT NULL);
      INSERT INTO schema_version VALUES (2);
      CREATE TABLE tables (id text PRIMARY KEY);
      CREATE TABLE notifications (id text PRIMARY KEY, user_id text, guest_id text, kind text NOT NULL,
        table_id text, read integer NOT NULL DEFAULT 0, created_at text NOT NULL);
      INSERT INTO notifications (id, kind, created_at) VALUES ('n1', 'your_turn', 'then');`);
    raw.close();

    const upgraded = await createDatabase(`sqlite:${file}`);
    try {
      const row = await upgraded.db.selectFrom('notifications').selectAll().where('id', '=', 'n1').executeTakeFirst();
      expect(row?.emailed_at).toBeNull();
      await upgraded.db.updateTable('notifications').set({ emailed_at: 'now' }).where('id', '=', 'n1').execute();
      expect((await upgraded.db.selectFrom('schema_version').select('version').executeTakeFirst())?.version).toBe(SCHEMA_VERSION);
    } finally {
      await upgraded.close();
    }

    // Opening it again is a no-op; a database from the future is refused.
    const again = await createDatabase(`sqlite:${file}`);
    await again.db.updateTable('schema_version').set({ version: SCHEMA_VERSION + 1 }).execute();
    await again.close();
    await expect(createDatabase(`sqlite:${file}`)).rejects.toThrow(/newer/);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
});

describe('schema 5', () => {
  it('adds the log column to an existing events table, keeping its rows', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'v4.db');
    const raw = new Database(file);
    raw.exec(`CREATE TABLE schema_version (version integer NOT NULL);
      INSERT INTO schema_version VALUES (4);
      CREATE TABLE tables (id text PRIMARY KEY, setup_moves text);
      CREATE TABLE notifications (id text PRIMARY KEY, user_id text, guest_id text, kind text NOT NULL,
        table_id text, read integer NOT NULL DEFAULT 0, created_at text NOT NULL, emailed_at text);
      CREATE TABLE table_events (id text PRIMARY KEY, table_id text NOT NULL, seq integer NOT NULL, kind text NOT NULL,
        actor_seat_position integer, summary text NOT NULL DEFAULT '', engine_move text, payloads text NOT NULL DEFAULT '{}',
        next_actor_position integer, game_over text, rewind_to_seq integer, created_at text NOT NULL);
      INSERT INTO tables (id) VALUES ('t1');
      INSERT INTO table_events (id, table_id, seq, kind, created_at) VALUES ('e1', 't1', 1, 'setup', 'then');`);
    raw.close();
    const upgraded = await createDatabase(`sqlite:${file}`);
    try {
      const row = await upgraded.db.selectFrom('table_events').selectAll().where('id', '=', 'e1').executeTakeFirst();
      expect(row?.log_entries).toBe('[]');
      expect((await upgraded.db.selectFrom('schema_version').select('version').executeTakeFirst())?.version).toBe(SCHEMA_VERSION);
    } finally {
      await upgraded.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe('schema 8', () => {
  it('gives existing games their admin columns and the seed designer, keeping what they say', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'v7.db');
    const raw = new Database(file);
    raw.exec(`CREATE TABLE schema_version (version integer NOT NULL);
      INSERT INTO schema_version VALUES (7);
      CREATE TABLE games (engine_game_id text PRIMARY KEY, name text NOT NULL, designer_name text NOT NULL DEFAULT '',
        player_count text NOT NULL DEFAULT '', min_players integer NOT NULL DEFAULT 1, max_players integer NOT NULL DEFAULT 1,
        supports_ai integer NOT NULL DEFAULT 1, play_time text NOT NULL DEFAULT '', tags text NOT NULL DEFAULT '[]',
        cover_image text, description text NOT NULL DEFAULT '', rules_url text, visibility text NOT NULL DEFAULT 'public');
      CREATE TABLE game_updates (id text PRIMARY KEY, game_id text NOT NULL REFERENCES games(engine_game_id),
        title text NOT NULL, body text NOT NULL, posted_at text NOT NULL);
      INSERT INTO games (engine_game_id, name, designer_name, description) VALUES ('fractured-fist', 'FF', 'Zekel Games', 'Written before.');
      INSERT INTO game_updates VALUES ('u1', 'fractured-fist', 'Old', 'Post.', '2026-01-01T00:00:00.000Z');`);
    raw.close();
    const upgraded = await createDatabase(`sqlite:${file}`);
    try {
      expect((await upgraded.db.selectFrom('schema_version').select('version').executeTakeFirst())?.version).toBe(SCHEMA_VERSION);
      const before = await upgraded.db.selectFrom('games').selectAll().executeTakeFirstOrThrow();
      expect(before.screenshots).toBe('[]');
      // Schema 9: with no featured place set, the first game with a designer takes place 1.
      expect(before.featured_rank).toBe(1);
      expect(before.designer_slug).toBeNull();
      expect((await upgraded.db.selectFrom('game_updates').selectAll().executeTakeFirstOrThrow()).deleted_at).toBeNull();

      const app = buildApp({
        db: upgraded.db, engine: new FakeEngine(), mailer: new ConsoleMailer(), secretKey: 's',
        appOrigin: 'http://localhost:5173', allowedOrigins: ['http://localhost:5173'], secureCookies: false, logger: false,
      });
      await app.fastify.ready();
      await app.refreshCatalog();
      const after = await upgraded.db.selectFrom('games').selectAll().where('engine_game_id', '=', 'fractured-fist').executeTakeFirstOrThrow();
      expect(after.designer_slug).toBe('zekel-games');
      expect(JSON.parse(after.screenshots ?? '[]')).toHaveLength(4);
      // The copy already in the row is the row's: the seed does not overwrite it.
      expect(after.description).toBe('Written before.');
      expect(after.name).toBe('FF');
      expect((await upgraded.db.selectFrom('designers').select('slug').execute()).map((d) => d.slug)).toEqual(['zekel-games']);
      await app.fastify.close();
    } finally {
      await upgraded.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe('schema 9', () => {
  async function upgradeFrom8(games: Array<{ id: string; name: string; designer: string; rank: number | null; visibility?: string }>) {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'v8.db');
    const made = await createDatabase(`sqlite:${file}`);
    for (const g of games) {
      await made.db.insertInto('games').values({
        engine_game_id: g.id, name: g.name, designer_name: g.designer, player_count: '2', min_players: 2, max_players: 2,
        supports_ai: 1, play_time: '', tags: '[]', cover_image: null, description: '', rules_url: null,
        visibility: g.visibility ?? 'public', featured_rank: g.rank,
      }).execute();
    }
    await made.db.updateTable('schema_version').set({ version: 8 }).execute();
    await made.close();
    const upgraded = await createDatabase(`sqlite:${file}`);
    const rows = await upgraded.db.selectFrom('games').select(['engine_game_id', 'featured_rank']).orderBy('engine_game_id').execute();
    const version = (await upgraded.db.selectFrom('schema_version').select('version').executeTakeFirst())?.version;
    await upgraded.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    return { version, ranks: Object.fromEntries(rows.map((r) => [r.engine_game_id, r.featured_rank])) };
  }

  it('gives the two games home used to stand in places 1 and 2 when none is featured', async () => {
    const { version, ranks } = await upgradeFrom8([
      { id: 'c', name: 'Charlie', designer: 'Zekel Games', rank: null },
      { id: 'a', name: 'Alpha', designer: 'Zekel Games', rank: null },
      { id: 'n', name: 'Aardvark', designer: '', rank: null },
      { id: 'u', name: 'Able', designer: 'Zekel Games', rank: null, visibility: 'unlisted' },
      { id: 'd', name: 'Delta', designer: 'Zekel Games', rank: null },
    ]);
    expect(version).toBe(SCHEMA_VERSION);
    expect(ranks).toEqual({ a: 1, c: 2, d: null, n: null, u: null });
  });

  it('leaves the places alone when an admin has set any', async () => {
    const { ranks } = await upgradeFrom8([
      { id: 'a', name: 'Alpha', designer: 'Zekel Games', rank: null },
      { id: 'c', name: 'Charlie', designer: 'Zekel Games', rank: 3 },
    ]);
    expect(ranks).toEqual({ a: null, c: 3 });
  });

  type Row = { id: string; name: string; rank: number | null };
  async function addGames(db: Kysely<DB>, games: Row[]) {
    for (const g of games) {
      await db.insertInto('games').values({
        engine_game_id: g.id, name: g.name, designer_name: 'Zekel Games', player_count: '2', min_players: 2, max_players: 2,
        supports_ai: 1, play_time: '', tags: '[]', cover_image: null, description: '', rules_url: null,
        visibility: 'public', featured_rank: g.rank,
      }).execute();
    }
  }
  const ranksOf = async (db: Kysely<DB>) => Object.fromEntries(
    (await db.selectFrom('games').select(['engine_game_id', 'featured_rank']).orderBy('engine_game_id').execute())
      .map((r) => [r.engine_game_id, r.featured_rank]));
  const appOn = async (db: Kysely<DB>) => {
    const app = buildApp({
      db, engine: new FakeEngine(), mailer: new ConsoleMailer(), secretKey: 's',
      appOrigin: 'http://localhost:5173', allowedOrigins: ['http://localhost:5173'], secureCookies: false, logger: false,
    });
    await app.fastify.ready();
    return app;
  };

  it('an upgrade that fails part-way leaves no place and schema 8, and the next start does it whole', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'v8.db');
    try {
      const made = await createDatabase(`sqlite:${file}`);
      await addGames(made.db, [{ id: 'a', name: 'Alpha', rank: null }, { id: 'c', name: 'Charlie', rank: null }]);
      await made.db.updateTable('schema_version').set({ version: 8 }).execute();
      await made.close();
      // The second place fails, as a crash between the two would.
      const raw = new Database(file);
      raw.exec(`CREATE TRIGGER boom BEFORE UPDATE OF featured_rank ON games WHEN NEW.featured_rank = 2
        BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
      raw.close();
      await expect(createDatabase(`sqlite:${file}`)).rejects.toThrow(/boom/);
      const after = new Database(file);
      expect(after.prepare('SELECT engine_game_id, featured_rank FROM games ORDER BY engine_game_id').all())
        .toEqual([{ engine_game_id: 'a', featured_rank: null }, { engine_game_id: 'c', featured_rank: null }]);
      expect(after.prepare('SELECT version FROM schema_version').get()).toEqual({ version: 8 });
      after.exec('DROP TRIGGER boom');
      after.close();
      const retried = await createDatabase(`sqlite:${file}`);
      expect(await ranksOf(retried.db)).toEqual({ a: 1, c: 2 });
      expect((await retried.db.selectFrom('schema_version').select('version').executeTakeFirst())?.version).toBe(SCHEMA_VERSION);
      await retried.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('featureFirstTwo a second time changes nothing', async () => {
    const database = await createDatabase(':memory:');
    try {
      await addGames(database.db, [{ id: 'a', name: 'Alpha', rank: null }, { id: 'b', name: 'Bravo', rank: null }, { id: 'c', name: 'Charlie', rank: null }]);
      await featureFirstTwo(database.db);
      expect(await ranksOf(database.db)).toEqual({ a: 1, b: 2, c: null });
      await database.db.updateTable('games').set({ featured_rank: 7 }).where('engine_game_id', '=', 'a').execute();
      await featureFirstTwo(database.db);
      expect(await ranksOf(database.db)).toEqual({ a: 7, b: 2, c: null });
    } finally {
      await database.close();
    }
  });

  it('a first catalog fill that fails part-way leaves no games, and the next fill features the first two', async () => {
    const database = await createDatabase(':memory:');
    const app = await appOn(database.db);
    try {
      await sql.raw(`CREATE TRIGGER boom BEFORE INSERT ON games WHEN NEW.engine_game_id = 'trio'
        BEGIN SELECT RAISE(ABORT, 'boom'); END`).execute(database.db);
      await expect(app.refreshCatalog()).rejects.toThrow(/boom/);
      expect(await ranksOf(database.db)).toEqual({});
      await sql.raw('DROP TRIGGER boom').execute(database.db);
      await app.refreshCatalog();
      // Fractured Fist is the fake engine's one game with a designer.
      expect(await ranksOf(database.db)).toEqual({ 'fractured-fist': 1, trio: null });
    } finally {
      await app.fastify.close();
      await database.close();
    }
  });

  it('once an admin has cleared every place, a restart features nothing again', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    const file = path.join(dir, 'live.db');
    try {
      const first = await createDatabase(`sqlite:${file}`);
      let app = await appOn(first.db);
      await app.refreshCatalog();
      expect(await ranksOf(first.db)).toEqual({ 'fractured-fist': 1, trio: null });
      await first.db.updateTable('games').set({ featured_rank: null }).execute(); // what the admin's Unfeature writes
      await app.fastify.close();
      await first.close();

      const second = await createDatabase(`sqlite:${file}`); // a restart: schema checks, then a catalog refresh
      app = await appOn(second.db);
      await app.refreshCatalog();
      await app.refreshCatalog();
      expect(await ranksOf(second.db)).toEqual({ 'fractured-fist': null, trio: null });
      await app.fastify.close();
      await second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

/** Take a fresh database back to how an older server left it, then open it
 *  again. Before 10 there was no sign_in_order table and no browser columns. */
async function upgradeFromBefore10(url: string, from: 8 | 9) {
  const made = await createDatabase(url);
  await sql`DROP TABLE sign_in_order`.execute(made.db);
  await sql`ALTER TABLE auth_sessions DROP COLUMN browser_hash`.execute(made.db);
  await sql`ALTER TABLE sign_in_links DROP COLUMN browser_hash`.execute(made.db);
  await sql`ALTER TABLE sign_in_links DROP COLUMN start_turn`.execute(made.db);
  await made.db.insertInto('games').values({
    engine_game_id: 'a', name: 'Alpha', designer_name: 'Zekel Games', player_count: '2', min_players: 2, max_players: 2,
    supports_ai: 1, play_time: '', tags: '[]', cover_image: null, description: '', rules_url: null, visibility: 'public',
  }).execute();
  await sql`INSERT INTO sign_in_links (id, token_hash, email, created_at, expires_at)
    VALUES ('l1', 'h', 'player@example.com', 'then', 'later')`.execute(made.db);
  await made.db.updateTable('schema_version').set({ version: from }).execute();
  await made.close();

  const upgraded = await createDatabase(url);
  try {
    const { db } = upgraded;
    expect((await db.selectFrom('schema_version').select('version').executeTakeFirstOrThrow()).version).toBe(SCHEMA_VERSION);
    const link = await db.selectFrom('sign_in_links').selectAll().where('id', '=', 'l1').executeTakeFirstOrThrow();
    expect(link.browser_hash).toBeNull();
    expect(link.start_turn).toBeNull();
    await db.selectFrom('auth_sessions').select('browser_hash').execute();
    await db.selectFrom('sign_in_order').selectAll().execute();
    // Only the step to 9 gives out featured places; a database already at 9
    // with none set was cleared by an admin.
    const game = await db.selectFrom('games').select('featured_rank').executeTakeFirstOrThrow();
    expect(game.featured_rank).toBe(from === 8 ? 1 : null);
  } finally {
    await upgraded.close();
  }
}

describe('schema 10', () => {
  it.each([8, 9] as const)('upgrades a version %i SQLite database, keeping its rows', async (from) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'universe-db-'));
    try {
      await upgradeFromBefore10(`sqlite:${path.join(dir, 'old.db')}`, from);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

const PG = process.env.TEST_DATABASE_URL;

/** Every table, so a Postgres test starts from nothing. */
async function dropAll(url: string) {
  const database = await createDatabase(url);
  for (const t of ['notifications', 'table_events', 'invites', 'seats', 'tables', 'game_updates', 'games', 'designers', 'media', 'friendships', 'sign_in_links', 'sign_in_order', 'guests', 'auth_sessions', 'identities', 'users', 'schema_version']) {
    await sql.raw(`DROP TABLE IF EXISTS ${t} CASCADE`).execute(database.db);
  }
  await database.close();
}

describe.skipIf(!PG)('postgres', () => {
  it.each([8, 9] as const)('upgrades a version %i database, keeping its rows', async (from) => {
    await dropAll(PG!);
    await upgradeFromBefore10(PG!, from);
  });

  it('runs the schema, a full move flow, and keeps sequence numbers unique under concurrent writers', async () => {
    await dropAll(PG!);
    const fresh = await createDatabase(PG!);
    try {
      const engine = new FakeEngine();
      const tables = new TableService(fresh.db, engine, 'secret');
      const realtime = new Realtime(fresh.db, engine, tables, new ConsoleMailer());
      await fresh.db.insertInto('users').values({ id: 'u', display_name: 'u', avatar_url: null, bio: null, created_at: 'now' }).execute();
      await fresh.db.insertInto('games').values({
        engine_game_id: 'fractured-fist', name: 'FF', designer_name: '', player_count: '2', min_players: 2, max_players: 2,
        supports_ai: 1, play_time: '', tags: '[]', cover_image: null, description: '', rules_url: null, visibility: 'public',
      }).execute();
      const { tableId } = await tables.createTable({ kind: 'user', userId: 'u' }, {
        gameId: 'fractured-fist', mode: 'live', seatSpecs: [{ kind: 'human' }, { kind: 'ai' }], hostPosition: 0,
      });
      await realtime.handleMove({ kind: 'user', userId: 'u' }, tableId, 0, { type: 'pass' });
      const before = await realtime.eventsAfter(tableId, 0);
      expect(before.map((e) => e.seq)).toEqual([1, 2, 3, 4]);

      // Twenty concurrent appends must produce twenty distinct numbers.
      await Promise.all(Array.from({ length: 20 }, (_, i) => realtime.appendEvent(tableId, {
        kind: 'system', actorSeatPosition: null, summary: `s${i}`, engineMove: null, payloads: {},
        nextActorPosition: null, gameOver: null, rewindToSeq: null,
      })));
      const after = await realtime.eventsAfter(tableId, 0);
      const seqs = after.map((e) => e.seq);
      expect(new Set(seqs).size).toBe(24);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    } finally {
      await fresh.close();
    }
  });
});
