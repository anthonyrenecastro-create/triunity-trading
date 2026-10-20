import { describe, it, expect } from 'vitest';
import {
  GeminiIntelligenceProvider, GrokIntelligenceProvider, FixtureIntelligenceProvider,
  buildJudgePrompt, parseModelJson, type IntelligenceInput,
} from './providers';
import { runEulerGovernor } from './eulerGovernor';
import { runParabolicBridge } from './parabolicBridge';
import { verifyFromRecords } from '../verification/verify';
import { baseRug, basePool, rugRecord, dexRecord, FACTS, TICKET } from '../verification/testkit';

const MINT = 'Mint111';

function makeInput(over: Partial<IntelligenceInput> = {}): IntelligenceInput {
  const rug = baseRug();
  const pool = basePool();
  const report = verifyFromRecords(MINT, rugRecord(rug), dexRecord(pool), FACTS, TICKET);
  const governor = runEulerGovernor({
    report, rug, pool,
    minLiquidityUsd: FACTS.minLiquidityUsd, maxTop10Pct: FACTS.maxTop10Pct,
  });
  const bridge = runParabolicBridge({ rug, pool, minLiquidityUsd: FACTS.minLiquidityUsd });
  return {
    mint: MINT, symbol: 'TEST', synthetic: false, verification: report, rug, pool,
    governor, bridge, socialEvidence: null, ...over,
  };
}

const validJson = JSON.stringify({
  recommendation: 'BUY', confidence: 0.88,
  narrative: 'Structure and flow agree.', mainRisk: 'Exit depth is thin.',
  uncertainty: ['Holder list truncated at 20.'], contradictions: [],
});

describe('intelligence providers (Phase 3)', () => {
  it('Gemini without an API key returns a typed UNAVAILABLE, never a fabricated opinion', async () => {
    const p = new GeminiIntelligenceProvider({ apiKey: '' });
    expect(p.isConfigured()).toBe(false);
    const out = await p.analyze(makeInput());
    expect(out.status).toBe('unavailable');
    expect(out.recommendation).toBeNull();
    expect(out.confidence).toBeNull();
    expect(out.social.status).toBe('unavailable');
  });

  it('Gemini malformed output is a structured ERROR (fail-closed)', async () => {
    const p = new GeminiIntelligenceProvider({
      apiKey: 'test-key',
      clientFactory: () => ({ generateContent: async () => ({ text: 'BUY it, trust me' }) }),
    });
    const out = await p.analyze(makeInput());
    expect(out.status).toBe('error');
    expect(out.recommendation).toBeNull();
  });

  it('Gemini output with an out-of-range confidence is rejected as malformed', async () => {
    const bad = JSON.stringify({ recommendation: 'BUY', confidence: 1.4, narrative: 'x', mainRisk: 'y' });
    const p = new GeminiIntelligenceProvider({
      apiKey: 'test-key',
      clientFactory: () => ({ generateContent: async () => ({ text: bad }) }),
    });
    expect((await p.analyze(makeInput())).status).toBe('error');
  });

  it('Gemini valid output parses; social stays UNAVAILABLE when no social evidence exists', async () => {
    const p = new GeminiIntelligenceProvider({
      apiKey: 'test-key',
      clientFactory: () => ({ generateContent: async () => ({ text: validJson }) }),
    });
    const out = await p.analyze(makeInput());
    expect(out.status).toBe('ok');
    expect(out.recommendation).toBe('BUY');
    expect(out.confidence).toBe(0.88);
    // The model cannot manufacture a social assessment: with no evidence
    // input, the wrapper reports unavailable regardless of model text.
    expect(out.social.status).toBe('unavailable');
  });

  it('social evidence, when actually supplied, is what the provider reports', async () => {
    const p = new GeminiIntelligenceProvider({
      apiKey: 'test-key',
      clientFactory: () => ({ generateContent: async () => ({ text: validJson }) }),
    });
    const out = await p.analyze(makeInput({
      socialEvidence: {
        source: 'test-feed', postsReviewed: 42,
        summary: 'Coordinated fresh-account promotion.',
        copycatDetected: true, coordinatedPromotion: true,
      },
    }));
    expect(out.social.status).toBe('assessed');
    expect(out.social.verdict).toBe('suspect');
  });

  it('Grok without XAI_API_KEY returns typed UNAVAILABLE and never claims X search', async () => {
    const p = new GrokIntelligenceProvider({ apiKey: '' });
    expect(p.isConfigured()).toBe(false);
    const out = await p.analyze(makeInput());
    expect(out.status).toBe('unavailable');
    expect(out.social.status).toBe('unavailable');
  });

  it('Grok transport and payload failures are structured ERRORs', async () => {
    const httpFail = new GrokIntelligenceProvider({
      apiKey: 'k',
      fetchFn: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    });
    expect((await httpFail.analyze(makeInput())).status).toBe('error');

    const garbage = new GrokIntelligenceProvider({
      apiKey: 'k',
      fetchFn: async () => ({
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: 'not json at all' } }] }),
      }),
    });
    expect((await garbage.analyze(makeInput())).status).toBe('error');

    const good = new GrokIntelligenceProvider({
      apiKey: 'k',
      fetchFn: async () => ({
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: validJson } }] }),
      }),
    });
    const out = await good.analyze(makeInput());
    expect(out.status).toBe('ok');
    expect(out.recommendation).toBe('BUY');
  });

  it('fixture provider reproduces the canned scenario reads (BOTFARM suspect, clean low-risk BUY)', async () => {
    const p = new FixtureIntelligenceProvider();
    const botfarm = await p.analyze(makeInput({ rug: baseRug({ symbol: 'BOTFARM' }), symbol: 'BOTFARM' }));
    expect(botfarm.recommendation).toBe('SKIP');
    expect(botfarm.social.verdict).toBe('suspect');

    const clean = await p.analyze(makeInput());
    expect(clean.recommendation).toBe('BUY'); // baseRug riskScore 20 < 30
    expect(clean.social.verdict).toBe('clean');
  });
});

describe('judge prompt and output parsing (D7)', () => {
  it('the prompt states only what the evidence shows — per-check lines, no blanket pass claim', () => {
    const prompt = buildJudgePrompt(makeInput());
    expect(prompt).toContain('deterministic verification stage');
    expect(prompt).toContain('VERIFICATION RESULTS (checks 1-13)');
    expect(prompt).toMatch(/1\. .*: PASS \(/);
    expect(prompt).not.toMatch(/passed all 13/i);
    expect(prompt).not.toMatch(/passed all checks/i);
    // Social honesty: the prompt must state no social source is connected.
    expect(prompt).toContain('No X/social data source is connected');
    expect(prompt).toContain('must not claim otherwise');
  });

  it('parseModelJson accepts fenced JSON and rejects bad shapes', () => {
    const fenced = '```json\n' + validJson + '\n```';
    const parsed = parseModelJson(fenced);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) expect(parsed.value.recommendation).toBe('BUY');

    expect('error' in parseModelJson('{"recommendation":"HOLD","confidence":0.5,"narrative":"x","mainRisk":"y"}')).toBe(true);
    expect('error' in parseModelJson('{"recommendation":"BUY","confidence":"high","narrative":"x","mainRisk":"y"}')).toBe(true);
    expect('error' in parseModelJson('{"recommendation":"BUY","confidence":0.5}')).toBe(true);
    expect('error' in parseModelJson('not json')).toBe(true);
  });
});
