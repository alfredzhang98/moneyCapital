import type { DecisionOutcome } from './context-builder.js';
import { logger } from '../logger.js';

export interface OptimizationTrigger {
  shouldOptimize: boolean;
  reason: string;
  epic: string;
  urgency: 'low' | 'medium' | 'high';
}

/**
 * Monitors agent decision outcomes and triggers parameter optimization
 * when performance degrades below acceptable thresholds.
 */
export class PerformanceMonitor {
  /** Minimum trades before evaluating performance */
  private static readonly MIN_TRADES = 10;
  /** Win rate floor — below this triggers optimization */
  private static readonly WIN_RATE_FLOOR = 0.35;
  /** Average P&L floor — below this triggers optimization */
  private static readonly AVG_PNL_FLOOR = -0.5;
  /** Minimum interval between evaluations */
  private static readonly EVAL_INTERVAL_MS = 15 * 60_000; // 15 min
  /** Cooldown between optimization triggers */
  private static readonly OPTIMIZE_COOLDOWN_MS = 2 * 60 * 60_000; // 2 hours

  private lastEvalTime = 0;
  private lastOptimizeTime = 0;
  /** Current performance alerts for context building */
  private _alerts: string[] = [];

  get alerts(): string[] {
    return [...this._alerts];
  }

  /**
   * Evaluate recent decision outcomes and determine if optimization is needed.
   * Returns null if no optimization is warranted.
   */
  evaluate(epic: string, outcomes: DecisionOutcome[]): OptimizationTrigger | null {
    const now = Date.now();

    // Rate-limit evaluations
    if (now - this.lastEvalTime < PerformanceMonitor.EVAL_INTERVAL_MS) {
      return null;
    }
    this.lastEvalTime = now;

    // Not enough data
    if (outcomes.length < PerformanceMonitor.MIN_TRADES) {
      this._alerts = [];
      return null;
    }

    // Compute rolling metrics
    const wins = outcomes.filter(o => o.outcomeStatus === 'won').length;
    const winRate = wins / outcomes.length;
    const avgPnl = outcomes.reduce((s, o) => s + o.outcomePnl, 0) / outcomes.length;

    // Check for consecutive losses (last 5)
    const last5 = outcomes.slice(0, 5);
    const consecutiveLosses = last5.filter(o => o.outcomeStatus === 'lost').length;

    // Build alerts
    this._alerts = [];
    if (winRate < PerformanceMonitor.WIN_RATE_FLOOR) {
      this._alerts.push(`Win rate dropped to ${(winRate * 100).toFixed(0)}% over last ${outcomes.length} trades.`);
    }
    if (avgPnl < PerformanceMonitor.AVG_PNL_FLOOR) {
      this._alerts.push(`Avg P&L is ${avgPnl.toFixed(2)} — negative trend detected.`);
    }
    if (consecutiveLosses >= 4) {
      this._alerts.push(`${consecutiveLosses} losses in last 5 trades.`);
    }

    // Determine if optimization should be triggered
    const shouldOptimize =
      winRate < PerformanceMonitor.WIN_RATE_FLOOR ||
      avgPnl < PerformanceMonitor.AVG_PNL_FLOOR;

    if (!shouldOptimize) {
      return null;
    }

    // Respect cooldown
    if (now - this.lastOptimizeTime < PerformanceMonitor.OPTIMIZE_COOLDOWN_MS) {
      if (this._alerts.length > 0) {
        this._alerts.push('Optimization cooldown active — skipping auto-optimization.');
      }
      return null;
    }

    const urgency: OptimizationTrigger['urgency'] =
      winRate < 0.25 || consecutiveLosses >= 4 ? 'high' :
      winRate < 0.30 ? 'medium' : 'low';

    const reason = `winRate=${(winRate * 100).toFixed(0)}%, avgPnl=${avgPnl.toFixed(2)}, last5Losses=${consecutiveLosses}`;

    logger.info(`PerformanceMonitor: optimization triggered for ${epic} — ${reason}`);
    this.lastOptimizeTime = now;

    if (this._alerts.length > 0) {
      this._alerts.push('Optimization scheduled.');
    }

    return { shouldOptimize: true, reason, epic, urgency };
  }

  /** Reset the optimize cooldown (e.g., after manual trigger) */
  resetCooldown(): void {
    this.lastOptimizeTime = 0;
  }
}
