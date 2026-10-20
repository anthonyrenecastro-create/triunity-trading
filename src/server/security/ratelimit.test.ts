// Phase 10 rate limiter tests (in-memory, per-instance by design).

import { describe, it, expect } from 'vitest';
import { SlidingWindowLimiter, createRateLimitMiddleware, rateLimitKey } from './ratelimit';

describe('SlidingWindowLimiter', () => {
  it('allows up to max, then blocks with a retry delay, and recovers after the window', () => {
    let nowMs = 1_000_000;
    const limiter = new SlidingWindowLimiter({ max: 3, windowMs: 1000, now: () => nowMs });
    expect(limiter.check('k').allowed).toBe(true);
    expect(limiter.check('k').allowed).toBe(true);
    expect(limiter.check('k').allowed).toBe(true);
    const blocked = limiter.check('k');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.remaining).toBe(0);
    nowMs += 1001;
    expect(limiter.check('k').allowed).toBe(true);
  });

  it('budgets keys independently', () => {
    const limiter = new SlidingWindowLimiter({ max: 1, windowMs: 60_000, now: () => 5000 });
    expect(limiter.check('a').allowed).toBe(true);
    expect(limiter.check('a').allowed).toBe(false);
    expect(limiter.check('b').allowed).toBe(true);
  });
});

describe('rate-limit middleware + keying', () => {
  function fakeReq(token?: string, ip = '198.51.100.3') {
    return { ip, headers: token ? { authorization: `Bearer ${token}` } : {} } as any;
  }
  function fakeRes() {
    const res: any = { statusCode: 200, body: null, headers: {} as Record<string, string> };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (body: unknown) => { res.body = body; return res; };
    return res;
  }

  it('keys by IP + token fingerprint: anonymous and token traffic are separate budgets', () => {
    expect(rateLimitKey(fakeReq())).toContain(':anon');
    const keyed = rateLimitKey(fakeReq('some-token'));
    expect(keyed).not.toContain(':anon');
    expect(keyed).not.toContain('some-token'); // raw token never appears in a key
  });

  it('returns 429 with Retry-After once the budget is spent', () => {
    const { middleware } = createRateLimitMiddleware({ max: 2, windowMs: 60_000 });
    const call = (token?: string) => {
      const res = fakeRes();
      let next = false;
      middleware(fakeReq(token), res, () => { next = true; });
      return { res, next };
    };
    expect(call('t1').next).toBe(true);
    expect(call('t1').next).toBe(true);
    const blocked = call('t1');
    expect(blocked.next).toBe(false);
    expect(blocked.res.statusCode).toBe(429);
    expect(blocked.res.headers['Retry-After']).toBeDefined();
    // A different token still has its own budget.
    expect(call('t2').next).toBe(true);
  });
});
