import type { RiskConfig, RiskState, TradeSignal } from '@capital-trader/shared';
import { DEFAULT_RISK_CONFIG } from '@capital-trader/shared';
import { logger } from '../logger.js';

export interface RiskCheckResult {
  allowed: boolean;
  reason?: string;
}

export class RiskManager {
  private config: RiskConfig;
  private state: RiskState;

  constructor(config?: Partial<RiskConfig>) {
    this.config = { ...DEFAULT_RISK_CONFIG, ...config };
    this.state = {
      startOfDayEquity: 0,
      realizedPnL: 0,
      unrealizedPnL: 0,
      currentDrawdownPct: 0,
      openPositions: 0,
      isTradingHalted: false,
      lastLossTime: null,
    };
  }

  /**
   * Pre-trade risk check. All rules must pass.
   */
  checkTrade(signal: TradeSignal, accountEquity: number): RiskCheckResult {
    // Circuit breaker
    if (this.state.isTradingHalted) {
      return { allowed: false, reason: 'Trading halted: daily loss limit reached' };
    }

    // Max positions
    if (this.state.openPositions >= this.config.maxPositions) {
      return { allowed: false, reason: `Max positions reached (${this.config.maxPositions})` };
    }

    // Cooldown after loss
    if (this.state.lastLossTime) {
      const elapsed = Date.now() - this.state.lastLossTime;
      if (elapsed < this.config.cooldownAfterLossMs) {
        const remaining = Math.ceil((this.config.cooldownAfterLossMs - elapsed) / 1000);
        return { allowed: false, reason: `Cooldown active: ${remaining}s remaining` };
      }
    }

    // Min reward-to-risk
    const risk = Math.abs(signal.entryPrice - signal.stopPrice);
    const reward = Math.abs(signal.targetPrice - signal.entryPrice);
    if (risk > 0) {
      const rr = reward / risk;
      if (rr < this.config.minRewardToRisk) {
        return { allowed: false, reason: `R:R too low (${rr.toFixed(2)} < ${this.config.minRewardToRisk})` };
      }
    }

    // Stop-loss required
    if (!signal.stopPrice || signal.stopPrice === signal.entryPrice) {
      return { allowed: false, reason: 'No stop-loss defined' };
    }

    return { allowed: true };
  }

  /**
   * Calculate position size using fixed-fractional method.
   */
  calculatePositionSize(signal: TradeSignal, accountEquity: number): number {
    const riskAmount = accountEquity * (this.config.riskPerTradePct / 100);
    const stopDistance = Math.abs(signal.entryPrice - signal.stopPrice);

    if (stopDistance <= 0) return 0;

    const size = riskAmount / stopDistance;
    return Math.max(0.01, Math.round(size * 100) / 100); // Round to 2 decimals
  }

  /**
   * Update state after a trade is closed.
   */
  recordTradeClose(pnl: number): void {
    this.state.realizedPnL += pnl;
    this.state.openPositions = Math.max(0, this.state.openPositions - 1);

    if (pnl < 0) {
      this.state.lastLossTime = Date.now();
    }

    this.updateDrawdown();
    logger.info(`Trade closed: PnL=${pnl.toFixed(2)}, Daily PnL=${this.state.realizedPnL.toFixed(2)}`);
  }

  /**
   * Record a new position opened.
   */
  recordTradeOpen(): void {
    this.state.openPositions++;
  }

  /**
   * Update unrealized P&L from current positions.
   */
  updateUnrealizedPnL(unrealizedPnL: number): void {
    this.state.unrealizedPnL = unrealizedPnL;
    this.updateDrawdown();
  }

  private updateDrawdown(): void {
    if (this.state.startOfDayEquity <= 0) return;

    const totalPnL = this.state.realizedPnL + this.state.unrealizedPnL;
    this.state.currentDrawdownPct = (totalPnL / this.state.startOfDayEquity) * 100;

    if (this.state.currentDrawdownPct <= -this.config.maxDailyLossPct) {
      if (!this.state.isTradingHalted) {
        this.state.isTradingHalted = true;
        logger.error(`CIRCUIT BREAKER: Daily loss ${this.state.currentDrawdownPct.toFixed(2)}% exceeds limit ${this.config.maxDailyLossPct}%`);
      }
    }
  }

  /**
   * Reset for new trading day.
   */
  resetDay(equity: number): void {
    this.state = {
      startOfDayEquity: equity,
      realizedPnL: 0,
      unrealizedPnL: 0,
      currentDrawdownPct: 0,
      openPositions: 0,
      isTradingHalted: false,
      lastLossTime: null,
    };
    logger.info(`Risk manager reset for new day. Start equity: ${equity}`);
  }

  getState(): RiskState {
    return { ...this.state };
  }

  getConfig(): RiskConfig {
    return { ...this.config };
  }

  updateConfig(config: Partial<RiskConfig>): void {
    this.config = { ...this.config, ...config };
    logger.info('Risk config updated', { config: this.config });
  }
}
