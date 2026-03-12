import OpenAI from 'openai';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { getDb } from '../db/database.js';
import { SYSTEM_PROMPT, VALIDATION_SYSTEM_PROMPT, buildPrompt, buildValidationPrompt, type AgentContext } from './context-builder.js';
import type { AgentDecision, AgentStatus, TradeSignal, RiskState, IndicatorValues } from '@capital-trader/shared';

const AgentResponseSchema = z.object({
  action: z.enum(['BUY', 'SELL', 'HOLD']),
  epic: z.string().optional(),
  confidence: z.number().min(0).max(1),
  reasoning: z.string(),
  suggestedStop: z.number().optional(),
  suggestedTarget: z.number().optional(),
});

export interface LLMValidation {
  approved: boolean;
  reason: string;
}

export class AIAgent {
  private client: OpenAI | null = null;
  private _status: AgentStatus = 'idle';

  constructor() {
    if (config.openaiApiKey) {
      this.client = new OpenAI({ apiKey: config.openaiApiKey });
    }
  }

  get status(): AgentStatus {
    return this._status;
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  async makeDecision(context: AgentContext): Promise<AgentDecision | null> {
    if (!this.client) {
      logger.warn('AI Agent: OpenAI API key not configured');
      return null;
    }

    this._status = 'thinking';

    try {
      const userPrompt = buildPrompt(context);

      const response = await this.client.chat.completions.create({
        model: config.openaiModel,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        max_completion_tokens: 512,
        response_format: { type: 'json_object' },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        logger.warn('AI Agent: Empty response from OpenAI');
        this._status = 'idle';
        return null;
      }

      const raw = JSON.parse(content);
      const parseResult = AgentResponseSchema.safeParse(raw);
      if (!parseResult.success) {
        logger.warn(`AI Agent: Invalid response format: ${parseResult.error.message}`);
        this._status = 'idle';
        return null;
      }
      const parsed = parseResult.data;

      const decision: AgentDecision = {
        id: uuid(),
        timestamp: Date.now(),
        epic: parsed.epic || context.epic,
        action: parsed.action,
        confidence: parsed.confidence,
        reasoning: parsed.reasoning,
        suggestedStop: parsed.suggestedStop ?? undefined,
        suggestedTarget: parsed.suggestedTarget ?? undefined,
      };

      this.saveDecision(decision);
      logger.info(`AI Agent decision: ${decision.action} ${decision.epic} (confidence: ${(decision.confidence * 100).toFixed(0)}%)`, {
        reasoning: decision.reasoning,
      });

      this._status = 'cooldown';
      // Differentiated cooldown: HOLD decisions cool down faster to allow re-evaluation
      const cooldownMs = decision.action === 'HOLD' ? 15_000 : 30_000;
      setTimeout(() => { this._status = 'idle'; }, cooldownMs);

      return decision;
    } catch (err) {
      logger.error(`AI Agent error: ${String(err)}`);
      this._status = 'error';
      setTimeout(() => { this._status = 'idle'; }, 10000);
      return null;
    }
  }

  /** Lightweight LLM validation for auto-trade signals. Fail-open on any error. */
  async validateSignal(
    signal: TradeSignal,
    context: { epic: string; currentPrice: number; riskState: RiskState; indicators: IndicatorValues },
  ): Promise<LLMValidation> {
    if (!this.client) {
      return { approved: true, reason: 'LLM not configured, auto-approved' };
    }

    try {
      const response = await this.client.chat.completions.create({
        model: config.openaiModel,
        messages: [
          { role: 'system', content: VALIDATION_SYSTEM_PROMPT },
          { role: 'user', content: buildValidationPrompt(signal, context) },
        ],
        temperature: 0.1,
        max_completion_tokens: 150,
        response_format: { type: 'json_object' },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) return { approved: true, reason: 'Empty LLM response, auto-approved' };

      const parsed = JSON.parse(content);
      return {
        approved: parsed.approved === true,
        reason: parsed.reason || 'No reason given',
      };
    } catch (err) {
      logger.warn(`LLM validation error: ${String(err)} — auto-approving`);
      return { approved: true, reason: `LLM error: ${String(err)}` };
    }
  }

  private saveDecision(decision: AgentDecision): void {
    try {
      const db = getDb();
      db.prepare(`
        INSERT INTO agent_decisions (id, timestamp, epic, action, confidence, reasoning, suggested_stop, suggested_target)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        decision.id, decision.timestamp, decision.epic,
        decision.action, decision.confidence, decision.reasoning,
        decision.suggestedStop ?? null, decision.suggestedTarget ?? null,
      );
    } catch (err) {
      logger.error(`Failed to save agent decision: ${String(err)}`);
    }
  }

  getRecentDecisions(limit = 20): AgentDecision[] {
    try {
      const db = getDb();
      const rows = db.prepare('SELECT * FROM agent_decisions ORDER BY timestamp DESC LIMIT ?').all(limit) as any[];
      return rows.map((r) => ({
        id: r.id,
        timestamp: r.timestamp,
        epic: r.epic,
        action: r.action,
        confidence: r.confidence,
        reasoning: r.reasoning,
        suggestedStop: r.suggested_stop ?? undefined,
        suggestedTarget: r.suggested_target ?? undefined,
        outcomePnl: r.outcome_pnl ?? undefined,
        outcomeStatus: r.outcome_status ?? undefined,
      }));
    } catch {
      return [];
    }
  }

  /** Link a decision to an executed trade */
  recordDecisionOutcome(decisionId: string, dealId: string, pnl: number | undefined, status: string): void {
    try {
      const db = getDb();
      db.prepare(`
        UPDATE agent_decisions SET deal_id = ?, outcome_pnl = ?, outcome_status = ?, outcome_recorded_at = ?
        WHERE id = ?
      `).run(dealId, pnl ?? null, status, Date.now(), decisionId);
    } catch (err) {
      logger.error(`Failed to record decision outcome: ${String(err)}`);
    }
  }

  /** Update outcomes for pending decisions by cross-referencing closed trades */
  resolvePendingOutcomes(): void {
    try {
      const db = getDb();
      const pending = db.prepare(`
        SELECT ad.id, ad.deal_id
        FROM agent_decisions ad
        WHERE ad.outcome_status = 'pending' AND ad.deal_id IS NOT NULL
      `).all() as Array<{ id: string; deal_id: string }>;

      for (const row of pending) {
        const trade = db.prepare(`
          SELECT pnl, status FROM trades WHERE deal_id = ? AND status = 'closed'
        `).get(row.deal_id) as { pnl: number | null; status: string } | undefined;

        if (trade) {
          const pnl = trade.pnl ?? 0;
          const outcomeStatus = pnl >= 0 ? 'won' : 'lost';
          db.prepare(`
            UPDATE agent_decisions SET outcome_pnl = ?, outcome_status = ?, outcome_recorded_at = ?
            WHERE id = ?
          `).run(pnl, outcomeStatus, Date.now(), row.id);
        }
      }
    } catch (err) {
      logger.error(`Failed to resolve pending outcomes: ${String(err)}`);
    }
  }

  /** Get performance summary for agent decisions */
  getPerformanceSummary(epic?: string): {
    totalDecisions: number;
    tradesExecuted: number;
    winRate: number;
    avgPnl: number;
    bestTrade: number;
    worstTrade: number;
  } {
    try {
      const db = getDb();
      const whereEpic = epic ? ' AND epic = ?' : '';
      const args: any[] = epic ? [epic] : [];

      const total = db.prepare(`SELECT COUNT(*) as cnt FROM agent_decisions WHERE action != 'HOLD'${whereEpic}`).get(...args) as any;
      const withOutcome = db.prepare(`
        SELECT outcome_pnl, outcome_status
        FROM agent_decisions
        WHERE outcome_status IN ('won', 'lost')${whereEpic}
      `).all(...args) as Array<{ outcome_pnl: number; outcome_status: string }>;

      const wins = withOutcome.filter(r => r.outcome_status === 'won').length;
      const pnls = withOutcome.map(r => r.outcome_pnl);

      return {
        totalDecisions: total?.cnt ?? 0,
        tradesExecuted: withOutcome.length,
        winRate: withOutcome.length > 0 ? wins / withOutcome.length : 0,
        avgPnl: pnls.length > 0 ? pnls.reduce((a, b) => a + b, 0) / pnls.length : 0,
        bestTrade: pnls.length > 0 ? Math.max(...pnls) : 0,
        worstTrade: pnls.length > 0 ? Math.min(...pnls) : 0,
      };
    } catch {
      return { totalDecisions: 0, tradesExecuted: 0, winRate: 0, avgPnl: 0, bestTrade: 0, worstTrade: 0 };
    }
  }

  /** Get recent decision outcomes for context building */
  getRecentDecisionOutcomes(limit = 10): Array<{
    action: string; epic: string; confidence: number;
    outcomePnl: number; outcomeStatus: string; timestamp: number;
  }> {
    try {
      const db = getDb();
      return db.prepare(`
        SELECT action, epic, confidence, outcome_pnl, outcome_status, timestamp
        FROM agent_decisions
        WHERE outcome_status IN ('won', 'lost')
        ORDER BY timestamp DESC
        LIMIT ?
      `).all(limit) as any[];
    } catch {
      return [];
    }
  }
}
