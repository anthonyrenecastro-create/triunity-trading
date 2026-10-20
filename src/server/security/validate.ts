// Request-payload validation for mutating routes (Phase 10).
//
// Same contract style as the rest of the API: handlers respond 400 with
// { error: string } on the first problem found. These helpers are pure and
// deliberately strict about the fields that move money-shaped numbers —
// a live-assisted confirmation must carry an explicit, plausible verified
// fill; anything malformed is rejected rather than coerced.

import { isDeskMode, type DeskMode } from './mode';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export interface ModeBody {
  mode: DeskMode;
}

export type Validation<T> = { ok: boolean; error?: string; value?: T };

export function validateModeBody(body: unknown): Validation<ModeBody> {
  if (!isPlainObject(body)) return { ok: false, error: 'Request body must be a JSON object: { mode }.' };
  if (!isDeskMode(body.mode)) {
    return { ok: false, error: 'mode must be one of: research, paper, live-assisted.' };
  }
  return { ok: true, value: { mode: body.mode } };
}

/** A user-confirmed REAL fill for live-assisted mode. Every field that
 *  describes the trade must be present and explicit — never inferred. */
export interface ConfirmLiveBody {
  side: 'buy' | 'sell';
  mint: string;
  /** Executed price per token in USD, as filled in the user's wallet. */
  priceUsd: number;
  /** Token quantity filled. Required for buys; for sells, omitting it sells
   *  the full remaining position. */
  qty?: number;
  /** External transaction reference (e.g. the chain signature). Required —
   *  it is what makes the fill independently verifiable, and it anchors
   *  idempotency: the same reference can be recorded exactly once. */
  txRef: string;
  /** Actual fee paid in USD, when known. Defaults to 0 — the user's real
   *  fee, never the desk's paper fee model. */
  feeUsd?: number;
  /** ISO timestamp of the fill, when known. Defaults to now. */
  filledAt?: string;
  symbol?: string;
}

export function validateConfirmLiveBody(body: unknown): Validation<ConfirmLiveBody> {
  if (!isPlainObject(body)) return { ok: false, error: 'Request body must be a JSON object describing the verified fill.' };
  if (body.side !== 'buy' && body.side !== 'sell') {
    return { ok: false, error: 'side must be "buy" or "sell".' };
  }
  if (!isNonEmptyString(body.mint)) return { ok: false, error: 'mint (token contract address) is required.' };
  if (!isFinitePositive(body.priceUsd)) {
    return { ok: false, error: 'priceUsd must be a positive number — the actual executed fill price.' };
  }
  if (!isNonEmptyString(body.txRef)) {
    return {
      ok: false,
      error: 'txRef is required: a live-assisted fill is recorded ONLY from an independently verified fill carrying its external transaction reference.',
    };
  }
  if (body.qty !== undefined && !isFinitePositive(body.qty)) {
    return { ok: false, error: 'qty, when provided, must be a positive number of tokens.' };
  }
  if (body.side === 'buy' && body.qty === undefined) {
    return { ok: false, error: 'qty is required for a buy confirmation (the filled token quantity).' };
  }
  if (body.feeUsd !== undefined && !(typeof body.feeUsd === 'number' && Number.isFinite(body.feeUsd) && body.feeUsd >= 0)) {
    return { ok: false, error: 'feeUsd, when provided, must be a non-negative number.' };
  }
  if (body.filledAt !== undefined && !(typeof body.filledAt === 'string' && !Number.isNaN(Date.parse(body.filledAt)))) {
    return { ok: false, error: 'filledAt, when provided, must be an ISO timestamp.' };
  }
  if (body.symbol !== undefined && !isNonEmptyString(body.symbol)) {
    return { ok: false, error: 'symbol, when provided, must be a non-empty string.' };
  }
  return {
    ok: true,
    value: {
      side: body.side,
      mint: body.mint.trim(),
      priceUsd: body.priceUsd,
      qty: body.qty as number | undefined,
      txRef: body.txRef.trim(),
      feeUsd: body.feeUsd as number | undefined,
      filledAt: body.filledAt as string | undefined,
      symbol: body.symbol as string | undefined,
    },
  };
}

/** Config updates stay a plain JSON object; field-level range checks live in
 *  the config layer, which already clamps to Trade 01 ceilings. */
export function validateConfigBody(body: unknown): Validation<Record<string, unknown>> {
  if (!isPlainObject(body)) return { ok: false, error: 'Config body must be a JSON object of config fields.' };
  return { ok: true };
}
