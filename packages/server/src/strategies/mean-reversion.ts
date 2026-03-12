import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * Mean Reversion Strategy (User's idea):
 * When price rapidly moves to the previous candle's High or Low,
 * bet on a return to the Open. Works best in volatile/ranging conditions.
 */
export class MeanReversionStrategy implements IStrategy {
  readonly id = 'mean-reversion' as const;
  readonly name = 'Mean Reversion';

  // Tunable parameters (can be overridden via setParams)
  private moveRatioThreshold = 0.8;
  private stopBufferMult = 0.3;
  private targetBufferMult = 0.1;
  private minRR = 0.5;

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, epic, currentTick } = ctx;
    if (candles.length < 3) return null;

    const prev = candles[candles.length - 2]; // Previous closed candle
    const current = candles[candles.length - 1]; // Most recently closed candle
    const prevRange = prev.high - prev.low;

    if (prevRange <= 0) return null;

    // Use current tick if available, otherwise use current candle's close
    const price = currentTick?.mid ?? current.close;
    const moveRatio = (price - current.open) / prevRange;

    // Rapid move UP toward or beyond previous High
    if (moveRatio > this.moveRatioThreshold) {
      // Ensure SELL stop is always ABOVE entry price
      const rawStop = Math.max(prev.high, current.high) + prevRange * this.stopBufferMult;
      const stopPrice = Math.max(rawStop, price + prevRange * this.stopBufferMult);
      const targetPrice = current.open - prevRange * this.targetBufferMult; // Below open (SELL target must be below entry)

      const stopDist = Math.abs(stopPrice - price);
      if (stopDist === 0) return null;
      const rr = Math.abs(price - targetPrice) / stopDist;
      if (rr < this.minRR) return null; // Risk/reward too poor

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence: Math.min(0.9, 0.5 + (moveRatio - 0.8) * 2),
        entryPrice: price,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `Rapid move up (ratio: ${moveRatio.toFixed(2)}), expect reversion to open`,
        timestamp: Date.now(),
      };
    }

    // Rapid move DOWN toward or beyond previous Low
    if (moveRatio < -this.moveRatioThreshold) {
      // Ensure BUY stop is always BELOW entry price
      const rawStop = Math.min(prev.low, current.low) - prevRange * this.stopBufferMult;
      const stopPrice = Math.min(rawStop, price - prevRange * this.stopBufferMult);
      const targetPrice = current.open + prevRange * this.targetBufferMult; // Above open (BUY target must be above entry)

      const stopDist = Math.abs(price - stopPrice);
      if (stopDist === 0) return null;
      const rr = Math.abs(targetPrice - price) / stopDist;
      if (rr < this.minRR) return null;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence: Math.min(0.9, 0.5 + (Math.abs(moveRatio) - 0.8) * 2),
        entryPrice: price,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `Rapid move down (ratio: ${moveRatio.toFixed(2)}), expect reversion to open`,
        timestamp: Date.now(),
      };
    }

    return null;
  }
}
