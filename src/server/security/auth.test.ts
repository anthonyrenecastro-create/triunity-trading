// Phase 10 auth tests: fail-closed semantics.
//   - no tokens configured → open (guards pass through)
//   - tokens configured → missing/invalid token = 401, wrong scope = 403,
//     and every rejection reaches the audit recorder
//   - analyst can analyze but never mutate; operator can do both

import { describe, it, expect, vi } from 'vitest';
import {
  authStatus, createAuthMiddleware, resolveRole, tokensEqual, type AuthConfig, type AuthFailureInfo,
} from './auth';

const CONFIGURED: AuthConfig = { operatorToken: 'operator-secret', analystToken: 'analyst-secret' };
const OPEN: AuthConfig = { operatorToken: null, analystToken: null };

function fakeReq(token?: string) {
  return {
    method: 'POST',
    path: '/api/trading/config',
    url: '/api/trading/config',
    ip: '203.0.113.7',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  } as any;
}

function fakeRes() {
  const res: any = { statusCode: 200, body: null, headers: {} as Record<string, string> };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  return res;
}

function run(mw: (req: any, res: any, next: () => void) => void, token?: string) {
  const req = fakeReq(token);
  const res = fakeRes();
  let nextCalled = false;
  mw(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

function harness(cfg: AuthConfig) {
  const failures: AuthFailureInfo[] = [];
  const mw = createAuthMiddleware({
    getConfig: () => cfg,
    recordFailure: (info) => { failures.push(info); },
  });
  return { mw, failures };
}

describe('token comparison', () => {
  it('matches equal tokens and rejects different ones, length-safe', () => {
    expect(tokensEqual('abc', 'abc')).toBe(true);
    expect(tokensEqual('abc', 'abd')).toBe(false);
    expect(tokensEqual('abc', 'abcd')).toBe(false);
    expect(tokensEqual('', 'x')).toBe(false);
  });

  it('resolveRole maps tokens to scopes and rejects garbage', () => {
    expect(resolveRole(fakeReq('operator-secret'), CONFIGURED)).toBe('operator');
    expect(resolveRole(fakeReq('analyst-secret'), CONFIGURED)).toBe('analyst');
    expect(resolveRole(fakeReq('nope'), CONFIGURED)).toBeNull();
    expect(resolveRole(fakeReq(), CONFIGURED)).toBeNull();
  });

  it('authStatus reports open mode honestly when nothing is configured', () => {
    const open = authStatus(OPEN);
    expect(open.configured).toBe(false);
    expect(open.openMode).toBe(true);
    const cfg = authStatus(CONFIGURED);
    expect(cfg.configured).toBe(true);
    expect(cfg.operatorConfigured).toBe(true);
    expect(cfg.analystConfigured).toBe(true);
    expect(cfg.openMode).toBe(false);
  });
});

describe('guards when NO token is configured (open local mode)', () => {
  it('every guard passes through and records nothing', () => {
    const { mw, failures } = harness(OPEN);
    expect(run(mw.requireOperator).nextCalled).toBe(true);
    expect(run(mw.requireAnalysis).nextCalled).toBe(true);
    expect(run(mw.requireAny).nextCalled).toBe(true);
    expect(failures).toHaveLength(0);
  });
});

describe('guards when tokens ARE configured (fail closed)', () => {
  it('401 without a token on reads, analysis, and mutations alike', () => {
    const { mw, failures } = harness(CONFIGURED);
    for (const guard of [mw.requireAny, mw.requireAnalysis, mw.requireOperator]) {
      const { res, nextCalled } = run(guard);
      expect(nextCalled).toBe(false);
      expect(res.statusCode).toBe(401);
      expect(res.headers['WWW-Authenticate']).toBe('Bearer');
      expect(res.body.authRequired).toBe(true);
    }
    expect(failures).toHaveLength(3);
    expect(failures.every((f) => f.reason === 'missing_token')).toBe(true);
    expect(failures[0].ip).toBe('203.0.113.7');
    expect(failures[0].path).toBe('/api/trading/config');
  });

  it('401 with a wrong token (invalid_token recorded)', () => {
    const { mw, failures } = harness(CONFIGURED);
    const { res, nextCalled } = run(mw.requireOperator, 'wrong-token');
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(failures).toHaveLength(1);
    expect(failures[0].reason).toBe('invalid_token');
  });

  it('analyst can analyze and read but gets 403 on mutations', () => {
    const { mw, failures } = harness(CONFIGURED);
    expect(run(mw.requireAnalysis, 'analyst-secret').nextCalled).toBe(true);
    expect(run(mw.requireAny, 'analyst-secret').nextCalled).toBe(true);
    const blocked = run(mw.requireOperator, 'analyst-secret');
    expect(blocked.nextCalled).toBe(false);
    expect(blocked.res.statusCode).toBe(403);
    expect(blocked.res.body.requiredRole).toBe('operator');
    expect(failures).toHaveLength(1);
    expect(failures[0].reason).toBe('insufficient_scope');
    expect(failures[0].presentedRole).toBe('analyst');
  });

  it('operator passes every guard', () => {
    const { mw, failures } = harness(CONFIGURED);
    expect(run(mw.requireAny, 'operator-secret').nextCalled).toBe(true);
    expect(run(mw.requireAnalysis, 'operator-secret').nextCalled).toBe(true);
    expect(run(mw.requireOperator, 'operator-secret').nextCalled).toBe(true);
    expect(failures).toHaveLength(0);
  });

  it('a broken failure recorder never breaks request handling', () => {
    const mw = createAuthMiddleware({
      getConfig: () => CONFIGURED,
      recordFailure: () => { throw new Error('recorder down'); },
    });
    const { res, nextCalled } = run(mw.requireOperator);
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('operator-only configuration still rejects the analyst scope check safely', () => {
    const { mw } = harness({ operatorToken: 'op', analystToken: null });
    // A random token is invalid (401), the operator token works.
    expect(run(mw.requireAnalysis, 'analyst-secret').res.statusCode).toBe(401);
    expect(run(mw.requireAnalysis, 'op').nextCalled).toBe(true);
  });
});
