// Token authentication for a single-operator desk (Phase 10).
//
// Two scopes, both supplied via environment and never sent to any client:
//   TRIUNITY_OPERATOR_TOKEN — full control: config updates, position
//     actions, emergency stop, mode changes, job control, resets.
//   TRIUNITY_ANALYST_TOKEN  — analysis only: run checks/scans/backtests and
//     read the desk. Cannot trade, change config, or stop the desk.
//
// Fail-closed contract:
//   - When NO token is configured the API is open (local development), and
//     the status surface says so plainly — nothing pretends to be secured.
//   - When ANY token is configured, protected routes require a valid bearer
//     token: missing or wrong token → 401; a valid token of the wrong scope
//     → 403. Reads require any valid token; mutations require the operator.
// Tokens are compared by SHA-256 digest with a constant-time comparison, so
// neither the raw token nor its length leaks through timing, and the raw
// value is never stored or logged. Every rejection is reported to the
// injected failure recorder (the engine audit-logs it as a risk event).

import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type AuthRole = 'operator' | 'analyst';

export interface AuthConfig {
  operatorToken: string | null;
  analystToken: string | null;
}

export interface AuthStatus {
  /** Any token configured → the API requires authentication. */
  configured: boolean;
  operatorConfigured: boolean;
  analystConfigured: boolean;
  /** True when no token is configured and the API is intentionally open. */
  openMode: boolean;
  note: string;
}

export interface AuthFailureInfo {
  method: string;
  path: string;
  ip: string;
  reason: 'missing_token' | 'invalid_token' | 'insufficient_scope';
  requiredRole: 'any' | AuthRole;
  /** Role the presented token resolved to, when it was valid but under-scoped. */
  presentedRole: AuthRole | null;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const operator = (env.TRIUNITY_OPERATOR_TOKEN || '').trim();
  const analyst = (env.TRIUNITY_ANALYST_TOKEN || '').trim();
  return {
    operatorToken: operator || null,
    analystToken: analyst || null,
  };
}

export function authConfigured(cfg: AuthConfig): boolean {
  return cfg.operatorToken !== null || cfg.analystToken !== null;
}

export function authStatus(cfg: AuthConfig): AuthStatus {
  const configured = authConfigured(cfg);
  return {
    configured,
    operatorConfigured: cfg.operatorToken !== null,
    analystConfigured: cfg.analystToken !== null,
    openMode: !configured,
    note: configured
      ? 'Authentication is configured: reads and analysis require a valid bearer token; mutations (config, trades, mode, jobs, resets, emergency stop) require the operator token.'
      : 'No TRIUNITY_OPERATOR_TOKEN / TRIUNITY_ANALYST_TOKEN configured — the API is OPEN (local development only). Set an operator token before exposing this server.',
  };
}

/** SHA-256 digest of a token — the only form ever compared or fingerprinted. */
export function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

/** Constant-time token comparison over digests (length-safe). */
export function tokensEqual(presented: string, expected: string): boolean {
  return timingSafeEqual(tokenDigest(presented), tokenDigest(expected));
}

/** Short non-reversible fingerprint for logs/rate-limit keys. */
export function tokenFingerprint(token: string): string {
  return tokenDigest(token).toString('hex').slice(0, 12);
}

export function bearerToken(req: Pick<Request, 'headers'>): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

/** Resolve the caller's role from the request, or null when unauthenticated. */
export function resolveRole(req: Pick<Request, 'headers'>, cfg: AuthConfig): AuthRole | null {
  const token = bearerToken(req);
  if (!token) return null;
  if (cfg.operatorToken && tokensEqual(token, cfg.operatorToken)) return 'operator';
  if (cfg.analystToken && tokensEqual(token, cfg.analystToken)) return 'analyst';
  return null;
}

export interface AuthMiddlewareSet {
  /** Any valid token (either scope). Open when no token is configured. */
  requireAny: (req: Request, res: Response, next: NextFunction) => void;
  /** Analysis scope: analyst or operator. Open when nothing is configured. */
  requireAnalysis: (req: Request, res: Response, next: NextFunction) => void;
  /** Operator scope only. Open when nothing is configured. */
  requireOperator: (req: Request, res: Response, next: NextFunction) => void;
}

export function createAuthMiddleware(opts: {
  getConfig?: () => AuthConfig;
  recordFailure?: (info: AuthFailureInfo) => void;
} = {}): AuthMiddlewareSet {
  const getConfig = opts.getConfig ?? (() => authConfigFromEnv());
  const record = opts.recordFailure ?? (() => { /* no recorder wired */ });

  function guard(requiredRole: 'any' | AuthRole) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const cfg = getConfig();
      if (!authConfigured(cfg)) {
        next();
        return;
      }
      const token = bearerToken(req);
      const role = resolveRole(req, cfg);
      const fail = (status: number, reason: AuthFailureInfo['reason'], body: Record<string, unknown>): void => {
        try {
          record({
            method: req.method,
            path: req.path ?? req.url ?? '',
            ip: req.ip ?? '',
            reason,
            requiredRole,
            presentedRole: role,
          });
        } catch {
          /* the recorder must never break request handling */
        }
        if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        res.status(status).json(body);
      };
      if (!token) {
        fail(401, 'missing_token', {
          error: 'Authentication required: send Authorization: Bearer <token>.',
          authRequired: true,
        });
        return;
      }
      if (!role) {
        fail(401, 'invalid_token', { error: 'Invalid bearer token.', authRequired: true });
        return;
      }
      if (requiredRole === 'operator' && role !== 'operator') {
        fail(403, 'insufficient_scope', {
          error: 'Forbidden: this action requires the operator token. The analyst token is analysis-only.',
          requiredRole: 'operator',
        });
        return;
      }
      (req as Request & { authRole?: AuthRole }).authRole = role;
      next();
    };
  }

  return {
    requireAny: guard('any'),
    requireAnalysis: guard('analyst'),
    requireOperator: guard('operator'),
  };
}

/** Default env-backed status (used by the engine status surface). */
export function defaultAuthStatus(): AuthStatus {
  return authStatus(authConfigFromEnv());
}
