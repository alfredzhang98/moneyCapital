import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * RSI Reversal Strategy:
 * RSI(14) < 30 and crossing back up = BUY (confirmed oversold reversal)
 * RSI(14) > 70 and crossing back down = SELL (confirmed overbought reversal)
 */
export class RsiReversalStrategy implements IStrategy {
  readonly id = 'rsi-reversal' as const;
  readonly name = 'RSI Reversal';

  // Tunable parameters
  private oversoldThreshold = 30;
  private overboughtThreshold = 70;
  private stopAtrMult = 1.5;
  private targetAtrMult = 2;

  private prevRsi: Map<string, number> = new Map();

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic } = ctx;
    if (candles.length < 2) return null;

    const rsi = indicators.rsi14;
    const atr = indicators.atr14;
    if (rsi === undefined || atr === undefined) return null;

    const prevRsiVal = this.prevRsi.get(epic);
    this.prevRsi.set(epic, rsi);
    if (this.prevRsi.size > 50) {
      const first = this.prevRsi.keys().next().value;
      if (first !== undefined) this.prevRsi.delete(first);
    }
    if (prevRsiVal === undefined) return null;

    const current = candles[candles.length - 1];

    // BUY: RSI was below oversold, now crossing back above
    if (prevRsiVal < this.oversoldThreshold && rsi >= this.oversoldThreshold) {
      const stopPrice = current.close - atr * this.stopAtrMult;
      const targetPrice = current.close + atr * this.targetAtrMult;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence: Math.max(0.10, Math.min(0.85, 0.6 + (this.oversoldThreshold - prevRsiVal) * 0.01)),
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: true,
        reason: `RSI reversal from oversold (${prevRsiVal.toFixed(1)} → ${rsi.toFixed(1)})`,
        timestamp: Date.now(),
      };
    }

    // SELL: RSI was above overbought, now crossing back below
    if (prevRsiVal > this.overboughtThreshold && rsi <= this.overboughtThreshold) {
      const stopPrice = current.close + atr * this.stopAtrMult;
      const targetPrice = current.close - atr * this.targetAtrMult;

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence: Math.max(0.10, Math.min(0.85, 0.6 + (prevRsiVal - this.overboughtThreshold) * 0.01)),
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: true,
        reason: `RSI reversal from overbought (${prevRsiVal.toFixed(1)} → ${rsi.toFixed(1)})`,
        timestamp: Date.now(),
      };
    }

    return null;
  }
}
