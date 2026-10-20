// Intelligence providers (Phase 3): the AI stage behind one interface.
//
// Contract for every implementation:
//  - The provider receives ONLY verified evidence (the Phase 2 verification
//    report, market context, governor and bridge outputs). It is invoked
//    exclusively after deterministic checks 1–13 PASS — the pipeline never
//    calls it for a rejected/ineligible token.
//  - Output is strictly validated. Malformed output -> status 'error', and
//    the risk gate treats that as fail-closed (INELIGIBLE), never as a pass.
//  - Social evidence: unless a SocialEvidence payload was actually supplied
//    in the input, the provider MUST report the social assessment as
//    unavailable. No provider in this build has a live X/social connection,
//    so none may claim to have read posts, sentiment, or community activity.
//    (Trade 01's desk used Grok's X search for check 14; here Grok is a slot
//    behind this same interface, and until an X-search integration is
//    validated it assesses supplied evidence only.)

import { GoogleGenAI } from '@google/genai';
import type { VerificationReport } from '../verification/types';
import type { RugcheckTokenData } from '../marketdata/rugcheck';
import type { DexPoolData } from '../marketdata/dexscreener';
import type { GovernorOutput } from './eulerGovernor';
import type { BridgeOutput } from './parabolicBridge';

export interface SocialEvidence {
  /** Where the evidence came from, e.g. 'x-search'. */
  source: string;
  postsReviewed: number;
  summary: string;
  copycatDetected: boolean;
  coordinatedPromotion: boolean;
}

export interface IntelligenceInput {
  mint: string;
  symbol: string | null;
  synthetic: boolean;
  verification: VerificationReport;
  rug: RugcheckTokenData | null;
  pool: DexPoolData | null;
  governor: GovernorOutput;
  bridge: BridgeOutput;
  /** Real social evidence, when a source is connected. Null today. */
  socialEvidence: SocialEvidence | null;
}

export interface SocialAssessment {
  status: 'assessed' | 'unavailable';
  /** Basis for check 14 when assessed. */
  verdict: 'clean' | 'suspect' | null;
  narrative: string;
}

export interface IntelligenceOutput {
  provider: string;
  status: 'ok' | 'unavailable' | 'error';
  recommendation: 'BUY' | 'SKIP' | null;
  confidence: number | null;
  narrative: string;
  mainRisk: string;
  uncertainty: string[];
  contradictions: string[];
  social: SocialAssessment;
  error?: string;
}

export interface IntelligenceProvider {
  readonly name: string;
  isConfigured(): boolean;
  analyze(input: IntelligenceInput): Promise<IntelligenceOutput>;
}

const SOCIAL_UNAVAILABLE: SocialAssessment = {
  status: 'unavailable',
  verdict: null,
  narrative: 'Not evaluated — no social evidence source is connected to this desk.',
};

function unavailableOutput(provider: string, error: string): IntelligenceOutput {
  return {
    provider,
    status: 'unavailable',
    recommendation: null,
    confidence: null,
    narrative: '',
    mainRisk: 'Unverified social narrative: copycat/promotion risk unassessed.',
    uncertainty: ['AI analysis was not performed.'],
    contradictions: [],
    social: SOCIAL_UNAVAILABLE,
    error,
  };
}

function errorOutput(provider: string, error: string): IntelligenceOutput {
  return { ...unavailableOutput(provider, error), status: 'error' };
}

// ---------- Shared prompt + strict output validation ----------

export function buildJudgePrompt(input: IntelligenceInput): string {
  const checkLines = input.verification.checks
    .filter((c) => c.id !== 14)
    .map((c) => `  ${c.id}. ${c.name}: ${c.status} (${c.reasonCode}) — ${c.reason}`)
    .join('\n');
  const pool = input.pool;
  const rug = input.rug;
  return `You are the narrative-analysis stage (check 14) of a Solana memecoin trading desk.
The deterministic verification stage has already run; its per-check results are listed below. Do not re-decide those checks and do not claim any of them passed or failed beyond what is printed here.

VERIFICATION RESULTS (checks 1-13):
${checkLines}

TOKEN FACTS (verified evidence only):
- Symbol: ${input.symbol ?? rug?.symbol ?? 'unknown'}
- Mint: ${input.mint}
- Pool liquidity: ${pool?.liquidityUsd != null ? `$${Math.round(pool.liquidityUsd).toLocaleString()}` : 'not reported'}
- Pool age: ${pool?.ageMin != null ? `${pool.ageMin} minutes` : 'not reported'}
- Buys (1h): ${pool?.buys1h ?? 'not reported'} | Sells (1h): ${pool?.sells1h ?? 'not reported'}
- 24h price change: ${pool?.priceChangeH24 != null ? `${pool.priceChangeH24}%` : 'not reported'}

GOVERNOR CONTRADICTIONS FLAGGED: ${input.governor.contradictions.length > 0 ? input.governor.contradictions.map((c) => c.code).join(', ') : 'none'}

SOCIAL EVIDENCE: ${input.socialEvidence ? `supplied from ${input.socialEvidence.source} (${input.socialEvidence.postsReviewed} posts reviewed): ${input.socialEvidence.summary}` : 'NONE. No X/social data source is connected to this desk. You have NOT read any posts, sentiment, or community activity, and you must not claim otherwise. Assess only the narrative risk inferable from the on-chain and market evidence above.'}

Respond ONLY with a valid JSON object matching this schema:
{
  "recommendation": "BUY" | "SKIP",
  "confidence": number between 0.0 and 1.0,
  "narrative": "1-2 crisp sentences explaining the recommendation",
  "mainRisk": "primary failure mode or danger",
  "uncertainty": ["things the evidence cannot settle"],
  "contradictions": ["conflicts you notice in the evidence"]
}

Directives:
1. If the evidence suggests paid hype, a copycat ticker, or astroturfed promotion, recommendation must be "SKIP".
2. Recommend "BUY" only for genuine organic momentum with confidence >= 0.70.
3. Return raw JSON without markdown code fences.`;
}

interface ParsedModelJson {
  recommendation: 'BUY' | 'SKIP';
  confidence: number;
  narrative: string;
  mainRisk: string;
  uncertainty: string[];
  contradictions: string[];
}

/** Strict validation of a model's JSON text. Any deviation -> not ok. */
export function parseModelJson(text: string): { ok: true; value: ParsedModelJson } | { ok: false; error: string } {
  let raw: unknown;
  try {
    const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    raw = JSON.parse(cleaned);
  } catch (err: any) {
    return { ok: false, error: `response was not valid JSON: ${err?.message || String(err)}` };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'response JSON was not an object' };
  const o = raw as Record<string, unknown>;
  if (o.recommendation !== 'BUY' && o.recommendation !== 'SKIP') {
    return { ok: false, error: `recommendation must be "BUY" or "SKIP", got ${JSON.stringify(o.recommendation)}` };
  }
  if (typeof o.confidence !== 'number' || !Number.isFinite(o.confidence) || o.confidence < 0 || o.confidence > 1) {
    return { ok: false, error: `confidence must be a number in [0,1], got ${JSON.stringify(o.confidence)}` };
  }
  if (typeof o.narrative !== 'string' || o.narrative.trim().length === 0) {
    return { ok: false, error: 'narrative must be a non-empty string' };
  }
  if (typeof o.mainRisk !== 'string') return { ok: false, error: 'mainRisk must be a string' };
  const stringList = (v: unknown, field: string): string[] | null => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return null;
    return v as string[];
  };
  const uncertainty = stringList(o.uncertainty, 'uncertainty');
  if (uncertainty === null) return { ok: false, error: 'uncertainty must be an array of strings' };
  const contradictions = stringList(o.contradictions, 'contradictions');
  if (contradictions === null) return { ok: false, error: 'contradictions must be an array of strings' };
  return {
    ok: true,
    value: {
      recommendation: o.recommendation,
      confidence: o.confidence,
      narrative: o.narrative,
      mainRisk: o.mainRisk || 'Provider did not state a main risk',
      uncertainty,
      contradictions,
    },
  };
}

function outputFromParsed(provider: string, parsed: ParsedModelJson, input: IntelligenceInput): IntelligenceOutput {
  // Social assessment is derived from SUPPLIED evidence only. A model may
  // not upgrade it: without supplied evidence it stays unavailable.
  const social: SocialAssessment =
    input.socialEvidence === null
      ? SOCIAL_UNAVAILABLE
      : {
          status: 'assessed',
          verdict: input.socialEvidence.copycatDetected || input.socialEvidence.coordinatedPromotion ? 'suspect' : 'clean',
          narrative: input.socialEvidence.summary,
        };
  return {
    provider,
    status: 'ok',
    recommendation: parsed.recommendation,
    confidence: parsed.confidence,
    narrative: parsed.narrative,
    mainRisk: parsed.mainRisk,
    uncertainty: parsed.uncertainty,
    contradictions: parsed.contradictions,
    social,
  };
}

// ---------- Gemini (default provider) ----------

export type GeminiClientFactory = (apiKey: string) => {
  generateContent: (req: Record<string, unknown>) => Promise<{ text?: string }>;
};

const defaultGeminiFactory: GeminiClientFactory = (apiKey) => {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return {
    generateContent: async (req) => {
      const resp: any = await ai.models.generateContent(req as any);
      return { text: typeof resp?.text === 'string' ? resp.text : undefined };
    },
  };
};

export class GeminiIntelligenceProvider implements IntelligenceProvider {
  readonly name = 'gemini';
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly factory: GeminiClientFactory;

  constructor(opts: { apiKey?: string; model?: string; clientFactory?: GeminiClientFactory } = {}) {
    this.apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
    this.model = opts.model ?? 'gemini-2.5-flash';
    this.factory = opts.clientFactory ?? defaultGeminiFactory;
  }

  isConfigured(): boolean {
    return !!this.apiKey;
  }

  async analyze(input: IntelligenceInput): Promise<IntelligenceOutput> {
    if (!this.apiKey) {
      return unavailableOutput(this.name, 'GEMINI_API_KEY is not configured; AI analysis was not performed.');
    }
    try {
      const client = this.factory(this.apiKey);
      const resp = await client.generateContent({
        model: this.model,
        contents: buildJudgePrompt(input),
        config: { temperature: 0.3, maxOutputTokens: 600, responseMimeType: 'application/json' },
      });
      if (!resp.text) return errorOutput(this.name, 'Gemini returned no text content.');
      const parsed = parseModelJson(resp.text);
      if ('error' in parsed) return errorOutput(this.name, `Gemini output malformed: ${parsed.error}`);
      return outputFromParsed(this.name, parsed.value, input);
    } catch (err: any) {
      return errorOutput(this.name, `Gemini call failed: ${err?.message || String(err)}`);
    }
  }
}

// ---------- xAI / Grok (optional slot) ----------

export type FetchFn = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
}>;

export class GrokIntelligenceProvider implements IntelligenceProvider {
  readonly name = 'grok';
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly fetchFn: FetchFn;

  constructor(opts: { apiKey?: string; model?: string; fetchFn?: FetchFn } = {}) {
    this.apiKey = opts.apiKey ?? process.env.XAI_API_KEY;
    this.model = opts.model ?? 'grok-4';
    this.fetchFn = opts.fetchFn ?? (globalThis.fetch as unknown as FetchFn);
  }

  isConfigured(): boolean {
    return !!this.apiKey;
  }

  async analyze(input: IntelligenceInput): Promise<IntelligenceOutput> {
    if (!this.apiKey) {
      // Typed UNAVAILABLE — the desk must never imply X search or social
      // evidence exists when no xAI connection is configured.
      return unavailableOutput(this.name, 'XAI_API_KEY is not configured; Grok/X analysis was not performed.');
    }
    try {
      const res = await this.fetchFn('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0.3,
          messages: [
            { role: 'system', content: 'You are the narrative-analysis stage of a trading desk. Respond with raw JSON only.' },
            { role: 'user', content: buildJudgePrompt(input) },
          ],
          response_format: { type: 'json_object' },
        }),
      });
      if (!res.ok) return errorOutput(this.name, `xAI call failed with HTTP ${res.status}.`);
      const data: any = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string') return errorOutput(this.name, 'xAI response carried no message content.');
      const parsed = parseModelJson(text);
      if ('error' in parsed) return errorOutput(this.name, `Grok output malformed: ${parsed.error}`);
      return outputFromParsed(this.name, parsed.value, input);
    } catch (err: any) {
      return errorOutput(this.name, `xAI call failed: ${err?.message || String(err)}`);
    }
  }
}

// ---------- Fixture provider (synthetic preset scenarios only) ----------

/**
 * Canned judge reads for the labeled synthetic preset fixtures. This exists
 * so the demo/test scenarios stay exercisable end-to-end without an API key;
 * it is selected ONLY for synthetic inputs and its outputs are labeled
 * synthetic by the pipeline. It must never be used for live tokens.
 */
export class FixtureIntelligenceProvider implements IntelligenceProvider {
  readonly name = 'fixture';

  isConfigured(): boolean {
    return true;
  }

  async analyze(input: IntelligenceInput): Promise<IntelligenceOutput> {
    const symbol = input.symbol ?? input.rug?.symbol ?? '';
    if (symbol === 'BOTFARM') {
      return {
        provider: this.name,
        status: 'ok',
        recommendation: 'SKIP',
        confidence: 0.76,
        narrative: 'Passes every hard factual check, but 42 identical posts detected from fresh accounts created this week with identical wording.',
        mainRisk: 'Manufactured hype farm. The buyers leave the second the posting routine pauses.',
        uncertainty: [],
        contradictions: ['Fixture social read reports coordinated promotion despite clean on-chain checks.'],
        social: {
          status: 'assessed',
          verdict: 'suspect',
          narrative: 'One original post, sudden burst of 40+ bot accounts copy-pasting the exact same phrase within 3 minutes.',
        },
      };
    }
    const riskScore = input.rug?.riskScore ?? null;
    if (symbol === 'ALPHA' || (riskScore !== null && riskScore < 30)) {
      return {
        provider: this.name,
        status: 'ok',
        recommendation: 'BUY',
        confidence: 0.86,
        narrative: `Solid organic momentum for ${symbol}. High LP lock (${input.rug?.lpLockedPct ?? 'unknown'}%), balanced holder curve (${input.rug?.top10Pct ?? 'unknown'}%), and steady two-way volume.`,
        mainRisk: 'Standard high-volatility microcap pullback before next consolidation tier.',
        uncertainty: [],
        contradictions: [],
        social: {
          status: 'assessed',
          verdict: 'clean',
          narrative: 'Legitimate developer footprint, multiple active community discussions, no cloned contract address mismatches.',
        },
      };
    }
    return {
      provider: this.name,
      status: 'ok',
      recommendation: 'SKIP',
      confidence: 0.62,
      narrative: `Questionable social velocity for ${symbol}. Engagement appears concentrated in repetitive promotional loops.`,
      mainRisk: 'Premature liquidity exit upon next resistance peak.',
      uncertainty: [],
      contradictions: [],
      social: {
        status: 'assessed',
        verdict: 'suspect',
        narrative: 'Limited original developer interaction; elevated churn rate among early wallets.',
      },
    };
  }
}
