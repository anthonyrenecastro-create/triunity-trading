// Phase 10 mode-system tests: env resolution (fail-safe to paper), runtime
// transitions, and confirm-live payload validation.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateConfirmLiveBody, validateModeBody } from './validate';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('mode env resolution', () => {
  it('defaults to paper when TRIUNITY_MODE is unset', async () => {
    vi.stubEnv('TRIUNITY_MODE', '');
    vi.resetModules();
    const mode = await import('./mode');
    expect(mode.getDeskMode()).toBe('paper');
    expect(mode.bootMode()).toBe('paper');
  });

  it('honors a valid TRIUNITY_MODE', async () => {
    vi.stubEnv('TRIUNITY_MODE', 'live-assisted');
    vi.resetModules();
    const mode = await import('./mode');
    expect(mode.getDeskMode()).toBe('live-assisted');
    const status = mode.describeMode();
    expect(status.deskPlacesOrders).toBe(false);
    expect(status.acceptsConfirmedFills).toBe(true);
  });

  it('falls back to paper on an invalid TRIUNITY_MODE (never an unknown posture)', async () => {
    vi.stubEnv('TRIUNITY_MODE', 'yolo');
    vi.resetModules();
    const mode = await import('./mode');
    expect(mode.getDeskMode()).toBe('paper');
  });

  it('transitions report from/to and no-op when unchanged', async () => {
    vi.stubEnv('TRIUNITY_MODE', '');
    vi.resetModules();
    const mode = await import('./mode');
    const t = mode.setDeskMode('research', 'test');
    expect(t).toMatchObject({ from: 'paper', to: 'research', source: 'test' });
    expect(mode.getDeskMode()).toBe('research');
    expect(mode.describeMode().deskPlacesOrders).toBe(false);
    expect(mode.setDeskMode('research', 'test')).toBeNull();
    mode.__resetModeForTests();
    expect(mode.getDeskMode()).toBe('paper');
    expect(mode.describeMode().lastTransition).toBeNull();
  });
});

describe('payload validation', () => {
  it('mode body must name a real mode', () => {
    expect(validateModeBody({ mode: 'research' }).ok).toBe(true);
    expect(validateModeBody({ mode: 'live-assisted' }).value?.mode).toBe('live-assisted');
    expect(validateModeBody({ mode: 'yolo' }).ok).toBe(false);
    expect(validateModeBody({}).ok).toBe(false);
    expect(validateModeBody(null).ok).toBe(false);
    expect(validateModeBody('paper').ok).toBe(false);
  });

  it('confirm-live requires an explicit verified fill', () => {
    const good = { side: 'buy', mint: 'MINT', priceUsd: 0.5, qty: 100, txRef: 'txsig' };
    expect(validateConfirmLiveBody(good).ok).toBe(true);
    // The transaction reference is what makes the fill verifiable — required.
    expect(validateConfirmLiveBody({ ...good, txRef: '' }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, txRef: undefined }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, priceUsd: 0 }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, priceUsd: -1 }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, qty: 0 }).ok).toBe(false);
    // Buys require qty; sells may omit it (full remaining position).
    expect(validateConfirmLiveBody({ side: 'buy', mint: 'M', priceUsd: 1, txRef: 't' }).ok).toBe(false);
    expect(validateConfirmLiveBody({ side: 'sell', mint: 'M', priceUsd: 1, txRef: 't' }).ok).toBe(true);
    expect(validateConfirmLiveBody({ ...good, side: 'hold' }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, feeUsd: -0.5 }).ok).toBe(false);
    expect(validateConfirmLiveBody({ ...good, filledAt: 'not-a-date' }).ok).toBe(false);
  });
});
