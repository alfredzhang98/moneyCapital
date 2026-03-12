import type { TradeSignal, StrategyWeight, StrategyId } from '@capital-trader/shared';
import {
  STRATEGY_SELECTION,
  VOLATILE_WINDOWS,
  VOLATILE_MEAN_REVERSION_MULT,
  VOLATILE_TREND_MULT,
} from '@capital-trader/shared';
import { logger } from '../logger.js';

const TREND_STRATEGIES: StrategyId[] = ['macd-crossover', 'ema-scalping', 'momentum-acceleration'];
const REVERSION_STRATEGIES: StrategyId[] = ['mean-reversion', 'rsi-reversal', 'bollinger-bounce', 'deceleration-fade'];

function isInVolatileWindow(hourUtc: number): boolean {
  return VOLATILE_WINDOWS.some(({ start, end }) => {
    if (start < end) {
      return hourUtc >= start && hourUtc < end;
    }
    // Wraps around midnight
    return hourUtc >= start || hourUtc < end;
  });
}

export class SignalProcessor {
  /** Per-epic scores: key = "strategyId:epic", fallback to global "strategyId" */
  private backtestScores = new Map<string, number>();

  /**
   * Set backtest scores. If epic is provided, stores per-epic scores.
   */
  setBacktestScores(weights: StrategyWeight[], epic?: string): void {
    for (const w of weights) {
      const key = epic ? `${w.strategyId}:${epic}` : w.strategyId;
      this.backtestScores.set(key, w.backtestScore);
    }
  }

  /**
   * Select the best signal from multiple strategy outputs.
   * Composite = 0.4 * backtest_score + 0.6 * signal.confidence
   * With time-of-day adjustments.
   */
  selectBestSignal(signals: TradeSignal[], hourUtc: number): TradeSignal | null {
    if (signals.length === 0) return null;

    const isVolatile = isInVolatileWindow(hourUtc);
    let bestSignal: TradeSignal | null = null;
    let bestScore = -Infinity;

    for (const signal of signals) {
      const strategyId = signal.strategyId as StrategyId;
      // Look up per-epic score first, then fall back to global score
      const backtestScore = this.backtestScores.get(`${strategyId}:${signal.epic}`)
        ?? this.backtestScores.get(strategyId)
        ?? 0.5;

      let composite =
        STRATEGY_SELECTION.backtestWeight * backtestScore +
        STRATEGY_SELECTION.signalWeight * signal.confidence;

      // Time-of-day adjustment
      if (isVolatile) {
        if (REVERSION_STRATEGIES.includes(strategyId)) {
          composite *= VOLATILE_MEAN_REVERSION_MULT;
        } else if (TREND_STRATEGIES.includes(strategyId)) {
          composite *= VOLATILE_TREND_MULT;
        }
      }

      if (composite > bestScore) {
        bestScore = composite;
        bestSignal = signal;
      }
    }

    if (bestSignal) {
      logger.info(`Signal selected: ${bestSignal.strategyId} ${bestSignal.direction} ${bestSignal.epic}`, {
        confidence: bestSignal.confidence,
        compositeScore: bestScore,
        reason: bestSignal.reason,
      });
    }

    return bestSignal;
  }
}
