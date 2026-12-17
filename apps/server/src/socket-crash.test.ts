// A broken upgrade request must never stop the server (SEC-16-F30). An
// 'error' on a connection nobody listens to is an uncaught exception, which
// ends the process in production; here it is caught and counted instead. A
// legitimate socket and the health check must still work afterwards.

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { io as ioClient } from 'socket.io-client';
import { createDatabase, type DatabaseClient } from './db/index.js';
import { newId, newToken, hashToken, now } from './identity.js';
import { ConsoleMailer } from './email.js';
import { buildApp, type UniverseApp } from './app.js';
import { createSocketServer } from './sockets.js';
import { FakeEngine } from './test-engine.js';

const ORIGIN = 'http://localhost:5173';
const GOOD_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';

describe('a broken upgrade request does not stop the server', () => {
  let database: DatabaseClient;
  let universe: UniverseApp;
  let port: number;
  let token: string;
  let crashes: unknown[];
  let runnerListeners: NodeJS.UncaughtExceptionListener[];
  const onCrash = (err: unknown) => { crashes.push(err); };

  beforeEach(async () => {
    database = await createDatabase(':memory:');
    token = newToken();
    await database.db.insertInto('users').values({
      id: 'user-a', display_name: 'user-a', avatar_url: null, bio: null, created_at: now(),
    }).execute();
    await database.db.insertInto('auth_sessions').values({
      id: newId(), user_id: 'user-a', token_hash: hashToken(token), created_at: now(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }).execute();
    const io = createSocketServer({ allowedOrigins: [ORIGIN] });
    universe = buildApp({
      db: database.db, engine: new FakeEngine(), mailer: new ConsoleMailer(), secretKey: 'test-secret',
      appOrigin: ORIGIN, allowedOrigins: [ORIGIN], secureCookies: false, io, logger: false,
    });
    await universe.fastify.ready();
    io.attach(universe.fastify.server);
    await new Promise<void>((res) => universe.fastify.server.listen(0, '127.0.0.1', () => res()));
    port = (universe.fastify.server.address() as AddressInfo).port;
    // Stand in for the test runner's own handlers, so a crash is ours to count.
    crashes = [];
    runnerListeners = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', onCrash);
  });

  afterEach(async () => {
    process.removeListener('uncaughtException', onCrash);
    for (const l of runnerListeners) process.on('uncaughtException', l);
    await universe.fastify.close();
    await database.close();
  });

  const socketPath = '/socket.io/?EIO=4&transport=websocket';
  const cases: Array<{ name: string; path: string; key?: string; origin?: string }> = [
    { name: 'a path that is not the socket', path: '/' },
    { name: 'the socket path', path: socketPath },
    { name: 'the socket path, unknown transport', path: '/socket.io/?EIO=4&transport=nope' },
    { name: 'the socket path, unknown session', path: `${socketPath}&sid=nope` },
    { name: 'the socket path, a foreign origin', path: socketPath, origin: 'http://other.example' },
    { name: 'the socket path, a bad key', path: socketPath, key: 'bad' },
  ];

  for (const { name, path, key = GOOD_KEY, origin = ORIGIN } of cases) {
    it(`${name}, then the connection is reset`, async () => {
      const upgraded = once(universe.fastify.server, 'upgrade') as Promise<[unknown, Socket]>;
      const broken = connect(port, '127.0.0.1');
      broken.on('error', () => {});
      await once(broken, 'connect');
      broken.write([
        `GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Connection: Upgrade', 'Upgrade: websocket',
        'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${key}`, `Origin: ${origin}`, '', '',
      ].join('\r\n'));
      const [, serverSide] = await upgraded;
      const closed = new Promise<void>((resolve) => {
        if (serverSide.closed) resolve();
        else serverSide.once('close', () => resolve());
      });
      broken.resetAndDestroy();
      // The server notices the reset at once, or gives up on the connection
      // after a second. An uncaught error arrives before the close.
      await Promise.race([closed, sleep(3000)]);
      expect(serverSide.destroyed).toBe(true);
      expect(crashes).toEqual([]);

      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(health.status).toBe(200);
      const good = ioClient(`http://127.0.0.1:${port}`, {
        extraHeaders: { cookie: `universe_auth=${token}`, origin: ORIGIN }, transports: ['websocket'], reconnection: false,
      });
      try {
        await new Promise<void>((resolve, reject) => {
          good.on('connect', resolve);
          good.on('connect_error', reject);
        });
      } finally {
        good.close();
      }
      expect(crashes).toEqual([]);
    });
  }
});
