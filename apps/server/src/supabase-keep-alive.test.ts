// The Supabase keep-alive (T09): one small request that runs in the
// project's database, at start and every six hours, so a free-plan project
// is not paused. Nothing here touches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEEP_ALIVE_EVERY_MS, pingSupabase, startSupabaseKeepAlive } from './supabaseKeepAlive.js';

const PROJECT = { url: 'https://project.supabase.example', publishableKey: 'sb_publishable_test_key_not_real' };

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

describe('pingSupabase', () => {
  it("asks the project's own data API, with the publishable key and nothing else", async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response('{"errors":[]}', { status: 200 }));
    expect(await pingSupabase({ ...PROJECT, fetchFn })).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://project.supabase.example/graphql/v1');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toEqual({ apikey: PROJECT.publishableKey, 'content-type': 'application/json' });
    expect(calls[0]!.init.body).toBe('{"query":"{ __typename }"}');
    // The key is never carried to another address, and a slow answer ends.
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('a trailing slash on the address does not double up', async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 200 }));
    await pingSupabase({ ...PROJECT, url: `${PROJECT.url}/`, fetchFn });
    expect(calls[0]!.url).toBe('https://project.supabase.example/graphql/v1');
  });

  it('reports a refusal by its status', async () => {
    for (const status of [401, 404, 500, 540]) {
      const { fetchFn } = fakeFetch(() => new Response('no', { status }));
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

describe('startSupabaseKeepAlive', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing when Supabase is not set up', async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 200 }));
    const log = fakeLog();
    expect(startSupabaseKeepAlive({ supabase: null, log, fetchFn })).toBeNull();
    await vi.advanceTimersByTimeAsync(3 * KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(0);
    expect(log.lines).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks at once, then every six hours, and logs each success', async () => {
    expect(KEEP_ALIVE_EVERY_MS).toBe(6 * 60 * 60 * 1000);
    const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 200 }));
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
    expect(log.lines.every((l) => l.level === 'info' && l.msg === 'supabase keep-alive: ok (200)')).toBe(true);
    job!.stop();
  });

  it('logs a failure as an error, keeps going, and never logs the key or the address', async () => {
    let n = 0;
    const { fetchFn, calls } = fakeFetch(() => {
      n += 1;
      if (n === 1) throw new TypeError(`getaddrinfo ENOTFOUND ${PROJECT.url} ${PROJECT.publishableKey}`);
      if (n === 2) return new Response(`denied ${PROJECT.publishableKey}`, { status: 401 });
      return new Response(null, { status: 200 });
    });
    const log = fakeLog();
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(3);
    expect(log.lines.map((l) => l.level)).toEqual(['error', 'error', 'info']);
    expect(log.lines[0]!.msg).toContain('FAILED (unreachable)');
    expect(log.lines[0]!.msg).toContain('paused');
    expect(log.lines[1]!.msg).toContain('FAILED (status_401)');
    for (const line of log.lines) {
      expect(line.msg).not.toContain(PROJECT.publishableKey);
      expect(line.msg).not.toContain('sb_publishable');
      expect(line.msg).not.toContain('project.supabase.example');
    }
    job!.stop();
  });

  it('stop ends the timer', async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 200 }));
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log: fakeLog(), fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    job!.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * KEEP_ALIVE_EVERY_MS);
    expect(calls).toHaveLength(1);
  });

  it('does not start a second request while one is still out', async () => {
    let release: (r: Response) => void = () => undefined;
    const { fetchFn, calls } = fakeFetch(() => new Promise<Response>((resolve) => { release = resolve; }));
    const log = fakeLog();
    const job = startSupabaseKeepAlive({ supabase: PROJECT, log, fetchFn, everyMs: 1000 });
    await vi.advanceTimersByTimeAsync(3500);
    expect(calls).toHaveLength(1);
    release(new Response(null, { status: 200 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    job!.stop();
  });
});
