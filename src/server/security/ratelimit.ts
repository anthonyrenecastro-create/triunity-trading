// In-memory sliding-window rate limiting for the API (Phase 10).
//
// Keyed by client IP plus a non-reversible fingerprint of the presented
// bearer token, so one leaked/abusive credential can't starve the operator
// and anonymous traffic is budgeted separately from authenticated traffic.
//
// IMPORTANT: this limiter is PER-INSTANCE — state lives in this process's
// memory and is not shared across replicas. For a single-operator desk
// running one server process that is the honest scope; if the desk is ever
// deployed multi-instance, limits must move to a shared store (and this
// note is the reminder). Limits are env-tunable:
//   TRIUNITY_RATE_LIMIT_MAX        (default 600 requests)
//   TRIUNITY_RATE_LIMIT_WINDOW_MS  (default 60000)

import type { NextFunction, Request, Response } from 'express';

import { bearerToken, tokenFingerprint } from './auth';

export interface RateLimitOptions {
  max: number;
  windowMs: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export function rateLimitOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitOptions {
  const max = Number(env.TRIUNITY_RATE_LIMIT_MAX);
  const windowMs = Number(env.TRIUNITY_RATE_LIMIT_WINDOW_MS);
  return {
    max: Number.isFinite(max) && max > 0 ? Math.floor(max) : 600,
    windowMs: Number.isFinite(windowMs) && windowMs > 0 ? Math.floor(windowMs) : 60_000,
  };
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly opts: RateLimitOptions) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /** Record a hit; returns allowance plus retry delay when over the limit. */
  check(key: string): { allowed: boolean; retryAfterMs: number; remaining: number } {
    const now = this.now();
    const cutoff = now - this.opts.windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (arr.length >= this.opts.max) {
      this.hits.set(key, arr);
      return { allowed: false, retryAfterMs: Math.max(1, arr[0] + this.opts.windowMs - now), remaining: 0 };
    }
    arr.push(now);
    this.hits.set(key, arr);
    // Opportunistic cleanup so a long-lived process doesn't grow unbounded.
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (v.every((t) => t <= cutoff)) this.hits.delete(k);
      }
    }
    return { allowed: true, retryAfterMs: 0, remaining: this.opts.max - arr.length };
  }

  reset(): void {
    this.hits.clear();
  }
}

export function rateLimitKey(req: Pick<Request, 'ip' | 'headers'>): string {
  const ip = req.ip ?? 'unknown-ip';
  const token = bearerToken(req as Request);
  return token ? `${ip}:${tokenFingerprint(token)}` : `${ip}:anon`;
}

/** Express middleware factory enforcing the limiter (429 + Retry-After). */
export function createRateLimitMiddleware(opts?: Partial<RateLimitOptions>) {
  const limiter = new SlidingWindowLimiter({ ...rateLimitOptionsFromEnv(), ...opts });
  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const verdict = limiter.check(rateLimitKey(req));
    if (!verdict.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(verdict.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Rate limit exceeded for this client. Slow down and retry after the indicated delay.',
        retryAfterMs: verdict.retryAfterMs,
      });
      return;
    }
    res.setHeader('X-RateLimit-Remaining', String(verdict.remaining));
    next();
  };
  return { middleware, limiter };
}
