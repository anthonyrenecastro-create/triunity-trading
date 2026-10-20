// Desk operating mode (Phase 10): the desk's execution posture is an
// explicit, server-side setting — never a client claim and never implied by
// an alert or a recommendation.
//
//   research      — analysis and recommendations only. The pipeline runs,
//                   verdicts are produced and recorded, but NO order of any
//                   kind is placed (no paper position, nothing to confirm).
//   paper         — simulated orders and portfolio accounting against live
//                   observed prices (the default). Fills are estimates from
//                   the desk's slippage/fee model, labeled as paper in the
//                   ledger.
//   live-assisted — recommendations only from the pipeline. A real position
//                   exists in the book ONLY when the user supplies an
//                   independently verified fill (executed in their own
//                   wallet) through the confirm endpoint; it is stored with
//                   origin 'live-assisted' and its external tx reference.
//                   The desk never signs, never custodies, never assumes a
//                   trade happened because an alert fired.
//
// The mode comes from the TRIUNITY_MODE environment variable (default
// 'paper') and can be changed at runtime by an operator; every change is a
// mode transition and the engine audit-logs it as a risk event.

export type DeskMode = 'research' | 'paper' | 'live-assisted';

export const DESK_MODES: readonly DeskMode[] = ['research', 'paper', 'live-assisted'];

export function isDeskMode(value: unknown): value is DeskMode {
  return typeof value === 'string' && (DESK_MODES as readonly string[]).includes(value);
}

export interface ModeTransition {
  from: DeskMode;
  to: DeskMode;
  at: string;
  source: string;
}

export interface ModeStatus {
  mode: DeskMode;
  /** True only in paper mode (the desk itself places simulated orders). */
  deskPlacesOrders: boolean;
  /** True in live-assisted mode (positions come from user-confirmed fills). */
  acceptsConfirmedFills: boolean;
  description: string;
  /** Where the current value came from: the env default or a runtime change. */
  source: 'env' | 'runtime';
  lastTransition: ModeTransition | null;
}

const DESCRIPTIONS: Record<DeskMode, string> = {
  research: 'Research mode: analysis and recommendations only — the desk places no orders and records no positions.',
  paper: 'Paper mode: the desk places simulated orders and keeps paper portfolio accounting against live observed prices.',
  'live-assisted':
    'Live-assisted mode: recommendations only — a real position is recorded solely from a user-supplied verified fill (price, quantity, external tx reference). The desk never signs or assumes a trade.',
};

function modeFromEnv(): { mode: DeskMode; invalid: string | null } {
  const raw = (process.env.TRIUNITY_MODE || '').trim().toLowerCase();
  if (!raw) return { mode: 'paper', invalid: null };
  if (isDeskMode(raw)) return { mode: raw, invalid: null };
  return { mode: 'paper', invalid: raw };
}

const envBoot = modeFromEnv();
if (envBoot.invalid !== null) {
  console.warn(
    `[security] TRIUNITY_MODE="${envBoot.invalid}" is not a valid mode (${DESK_MODES.join(' | ')}); falling back to 'paper'`,
  );
}

let currentMode: DeskMode = envBoot.mode;
let currentSource: 'env' | 'runtime' = 'env';
let lastTransition: ModeTransition | null = null;

/** The boot mode resolved from the environment (before any runtime change). */
export function bootMode(): DeskMode {
  return envBoot.mode;
}

export function getDeskMode(): DeskMode {
  return currentMode;
}

/**
 * Change the desk mode. Returns the transition when the mode actually
 * changed, or null when it was already the requested mode. Callers (the
 * engine) are responsible for audit-logging the transition.
 */
export function setDeskMode(mode: DeskMode, source: string): ModeTransition | null {
  if (mode === currentMode) return null;
  const transition: ModeTransition = {
    from: currentMode,
    to: mode,
    at: new Date().toISOString(),
    source,
  };
  currentMode = mode;
  currentSource = 'runtime';
  lastTransition = transition;
  return transition;
}

export function describeMode(): ModeStatus {
  return {
    mode: currentMode,
    deskPlacesOrders: currentMode === 'paper',
    acceptsConfirmedFills: currentMode === 'live-assisted',
    description: DESCRIPTIONS[currentMode],
    source: currentSource,
    lastTransition,
  };
}

/** Test hook: restore the env-resolved boot state. */
export function __resetModeForTests(): void {
  currentMode = envBoot.mode;
  currentSource = 'env';
  lastTransition = null;
}
