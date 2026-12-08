// The Supabase keep-alive (T09): one small request that runs in the
// project's database, at start and every six hours, so a free-plan project
// is not paused. Nothing here leaves this machine: a stand-in for fetch, or
// real fetch against servers on 127.0.0.1.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEEP_ALIVE_EVERY_MS, keepAliveAnswer, pingSupabase, startSupabaseKeepAlive } from './supabaseKeepAlive.js';

const PROJECT = { url: 'https://project.supabase.example', publishableKey: 'sb_publishable_test_key_not_real' };

/** What Supabase sends back with GraphQL on, and with it off. */
const GRAPHQL_ON = '{"data": {"__typename": "Query"}}';
const GRAPHQL_OFF = '{"errors": [{"message": "pg_graphql extension is not enabled."}]}';
const answered = (): Response => new Response(GRAPHQL_OFF, { status: 200 });

interface Call { url: string; init: RequestInit }

/** A stand-in for fetch that records each call and answers as told. */
function fakeFetch(answer: () => Response | Promise<Response>): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  }) as typeof fetch;
  return { fetchFn, calls };
}

function fakeLog(): { info: (m: string) => void; error: (m: string) => void; lines: Array<{ level: 'info' | 'error'; msg: string }> } {
  const lines: Array<{ level: 'info' | 'error'; msg: string }> = [];
  return {
    lines,
    info: (msg) => { lines.push({ level: 'info', msg }); },
    error: (msg) => { lines.push({ level: 'error', msg }); },
  };
}

describe('keepAliveAnswer', () => {
  it('knows the two answers that come out of the database', () => {
    expect(keepAliveAnswer(GRAPHQL_ON)).toBe('graphql');
    expect(keepAliveAnswer('{"data":{"__typename":"Query"},"errors":null}')).toBe('graphql');
    expect(keepAliveAnswer(GRAPHQL_OFF)).toBe('graphql_off');
  });

  it('takes nothing else for an answer', () => {
    for (const text of [
      '', 'ok', '<html>ok</html>', 'null', '[]', '{}', '"data"',
      '{"data":null}', '{"data":{}}', '{"data":{"__typename":""}}', '{"data":{"__typename":7}}',
      '{"errors":[]}',
      '{"errors":[{"message":"permission denied for function graphql"}]}',
      '{"errors":[{"message":"pg_graphql extension is not enabled."},{"message":"another"}]}',
      '{"errors":"pg_graphql extension is not enabled."}',
      // A query that failed is not an answer, even next to data.
      '{"data":{"__typename":"Query"},"errors":[{"message":"pg_graphql extension is not enabled."}]}',
      '{"data":{"__typename":"Query"},"errors":[{"message":"boom"}]}',
    ]) {
      expect(keepAliveAnswer(text), text).toBeNull();
    }
  });
});

describe('pingSupabase', () => {
  it("asks the project's own data API, with the publishable key and nothing else", async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(GRAPHQL_ON, { status: 200 }));
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: true, status: 200, answer: 'graphql' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://project.supabase.example/graphql/v1');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toEqual({ apikey: PROJECT.publishableKey, 'content-type': 'application/json' });
    expect(calls[0]!.init.body).toBe('{"query":"{ __typename }"}');
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("with GraphQL off, the database's stand-in answer is a success too", async () => {
    const { fetchFn } = fakeFetch(answered);
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: true, status: 200, answer: 'graphql_off' });
  });

  it('a 200 that is not one of the two answers is a failure', async () => {
    for (const body of ['', '{"errors":[]}', '{"errors":[{"message":"boom"}]}', '<html>ok</html>', '{"data":null}']) {
      const { fetchFn } = fakeFetch(() => new Response(body, { status: 200 }));
      expect(await pingSupabase({ ...PROJECT, fetchFn }), body).toEqual({ ok: false, reason: 'unexpected_answer' });
    }
  });

  it('an answer too long to be one of the two is a failure, and is not read to the end', async () => {
    const { fetchFn } = fakeFetch(() => new Response(`${GRAPHQL_ON}${' '.repeat(5000)}`, { status: 200 }));
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: false, reason: 'unexpected_answer' });
  });

  it('an answer that breaks off part way is a failure', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"da')); controller.error(new Error('reset')); },
    });
    const { fetchFn } = fakeFetch(() => new Response(broken, { status: 200 }));
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: false, reason: 'unreadable_answer' });
  });

  it('a trailing slash on the address does not double up', async () => {
    const { fetchFn, calls } = fakeFetch(answered);
    await pingSupabase({ ...PROJECT, url: `${PROJECT.url}/`, fetchFn });
    expect(calls[0]!.url).toBe('https://project.supabase.example/graphql/v1');
  });

  it('reports a refusal by its status', async () => {
    for (const status of [401, 404, 500, 540]) {
      const { fetchFn } = fakeFetch(() => new Response(GRAPHQL_ON, { status }));
      expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: false, reason: `status_${status}` });
    }
  });

  it('reports an unreachable project (a paused one has no address) without throwing', async () => {
    const { fetchFn } = fakeFetch(() => { throw new TypeError(`fetch failed for ${PROJECT.publishableKey}`); });
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('reports a timeout', async () => {
    const { fetchFn } = fakeFetch(() => { throw new DOMException('too slow', 'TimeoutError'); });
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: false, reason: 'timeout' });
  });
});

// Real fetch against servers on this machine: what `redirect: 'error'` and
// the time limit really do.
describe('pingSupabase with real fetch', () => {
  const servers: Server[] = [];
  const listen = async (handler: Parameters<typeof createServer>[1]): Promise<string> => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
    }
  });

  it('gets the answer from a real server, key in the apikey header', async () => {
    const seen: Array<{ method?: string; url?: string; apikey: unknown; body: string }> = [];
    const url = await listen((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, apikey: req.headers['apikey'], body });
        res.writeHead(200, { 'content-type': 'application/json' }).end(GRAPHQL_OFF);
      });
    });
    expect(await pingSupabase({ url, publishableKey: PROJECT.publishableKey })).toEqual({ ok: true, status: 200, answer: 'graphql_off' });
    expect(seen).toEqual([{ method: 'POST', url: '/graphql/v1', apikey: PROJECT.publishableKey, body: '{"query":"{ __typename }"}' }]);
  });

  it('a redirect is refused: the other address never hears from us', async () => {
    let elsewhere = 0;
    const other = await listen((_req, res) => { elsewhere += 1; res.writeHead(200).end(GRAPHQL_ON); });
    for (const status of [301, 302, 307, 308]) {
      const url = await listen((_req, res) => { res.writeHead(status, { location: `${other}/graphql/v1` }).end(); });
      expect(await pingSupabase({ url, publishableKey: PROJECT.publishableKey })).toEqual({ ok: false, reason: 'unreachable' });
    }
    expect(elsewhere).toBe(0);
  });

  it('a server that never answers ends in a timeout', async () => {
    const url = await listen(() => { /* say nothing */ });
    expect(await pingSupabase({ url, publishableKey: PROJECT.publishableKey, timeoutMs: 100 })).toEqual({ ok: false, reason: 'timeout' });
  });

  it('a server that starts an answer and stops ends in a timeout', async () => {
    const url = await listen((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"da'); });
    expect(await pingSupabase({ url, publishableKey: PROJECT.publishableKey, timeoutMs: 100 })).toEqual({ ok: false, reason: 'timeout' });
  });
});

describe('startSupabaseKeepAlive', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing when Supabase is not set up', async () => {
    const { fetchFn, calls } = fakeFetch(answered);
    const log = fakeLog();
    expect(startSupabaseKeepAlive({ supabase: null, log, fetchFn })).toBeNull();
    await vi.advanceTimersByTimeAsync(3 * KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(0);
    expect(log.lines).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks at once, then every six hours, and logs each success', async () => {
    expect(KEEP_ALIVE_EVERY_MS).toBe(6 * 60 * 60 * 1000);
    const { fetchFn, calls } = fakeFetch(answered);
    const log = fakeLog();
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    // A whole day: the first one and four more.
    await vi.advanceTimersByTimeAsync(3 * KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(5);
    expect(log.lines).toHaveLength(5);
    expect(log.lines.every((l) => l.level === 'info' && l.msg === 'supabase keep-alive: ok (200, graphql is off, the database answered)')).toBe(true);
    job!.stop();
  });

  it('logs a failure as an error, keeps going, and never logs the key or the address', async () => {
    let n = 0;
    const { fetchFn, calls } = fakeFetch(() => {
      n += 1;
      if (n === 1) throw new TypeError(`getaddrinfo ENOTFOUND ${PROJECT.url} ${PROJECT.publishableKey}`);
      if (n === 2) return new Response(`denied ${PROJECT.publishableKey}`, { status: 401 });
      if (n === 3) return new Response(`{"errors":[{"message":"${PROJECT.publishableKey}"}]}`, { status: 200 });
      return new Response(GRAPHQL_ON, { status: 200 });
    });
    const log = fakeLog();
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(4);
    expect(log.lines.map((l) => l.level)).toEqual(['error', 'error', 'error', 'info']);
    expect(log.lines[0]!.msg).toContain('FAILED (unreachable)');
    expect(log.lines[0]!.msg).toContain('paused');
    expect(log.lines[1]!.msg).toContain('FAILED (status_401)');
    expect(log.lines[2]!.msg).toContain('FAILED (unexpected_answer)');
    expect(log.lines[3]!.msg).toBe('supabase keep-alive: ok (200, graphql answered)');
    for (const line of log.lines) {
      expect(line.msg).not.toContain(PROJECT.publishableKey);
      expect(line.msg).not.toContain('sb_publishable');
      expect(line.msg).not.toContain('project.supabase.example');
    }
    job!.stop();
  });

  it('stop ends the timer', async () => {
    const { fetchFn, calls } = fakeFetch(answered);
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log: fakeLog(), fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    job!.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(1);
  });

  it('a logger that throws does not stop the job or leave a rejection behind', async () => {
    const { fetchFn, calls } = fakeFetch(answered);
    const rejections: unknown[] = [];
    const onRejection = (e: unknown): void => { rejections.push(e); };
    process.on('unhandledRejection', onRejection);
    const log = { info: () => { throw new Error('log is closed'); }, error: () => { throw new Error('log is closed'); } };
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    vi.useRealTimers();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    process.off('unhandledRejection', onRejection);
    expect(calls).toHaveLength(2);
    expect(rejections).toEqual([]);
    job!.stop();
  });

  it('does not start a second request while one is still out', async () => {
    let release: (r: Response) => void = () => undefined;
    const { fetchFn, calls } = fakeFetch(() => new Promise<Response>((resolve) => { release = resolve; }));
    const log = fakeLog();
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn, everyMs: 1000 });
    await vi.advanceTimersByTimeAsync(3500);
    expect(calls).toHaveLength(1);
    release(answered());
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    job!.stop();
  });
});
