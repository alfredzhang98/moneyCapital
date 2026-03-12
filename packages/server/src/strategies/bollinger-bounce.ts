import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * Bollinger Band Bounce Strategy:
 * Price touches lower band → BUY (expecting bounce to middle)
 * Price touches upper band → SELL (expecting bounce to middle)
 * With squeeze filter: skip when bandwidth is too narrow (breakout likely).
 */
export class BollingerBounceStrategy implements IStrategy {
  readonly id = 'bollinger-bounce' as const;
  readonly name = 'Bollinger Bounce';

  // Tunable parameters
  private squeezeThreshold = 0.02;
  private stopAtrMult = 0.5;
  private minRR = 1.0;

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic } = ctx;
    if (candles.length < 2) return null;

    const bb = indicators.bollingerBands;
    const atr = indicators.atr14;
    if (!bb || atr === undefined) return null;

    const current = candles[candles.length - 1];
    if (bb.middle === 0) return null;
    const bandwidth = (bb.upper - bb.lower) / bb.middle;

    // Squeeze filter: bands too narrow, skip
    if (bandwidth < this.squeezeThreshold) return null;

    // BUY: candle wick touched lower band but closed inside
    if (current.low <= bb.lower && current.close > bb.lower) {
      const stopPrice = current.low - atr * this.stopAtrMult;
      const targetPrice = bb.middle;

      const rr = Math.abs(targetPrice - current.close) / Math.abs(current.close - stopPrice);
      if (rr < this.minRR) return null;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence: Math.min(0.8, 0.5 + bandwidth * 5),
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `Price bounced off lower Bollinger Band (BW: ${bandwidth.toFixed(3)})`,
        timestamp: Date.now(),
      };
    }

    // SELL: candle wick touched upper band but closed inside
    if (current.high >= bb.upper && current.close < bb.upper) {
      const stopPrice = current.high + atr * this.stopAtrMult;
      const targetPrice = bb.middle;

      const rr = Math.abs(current.close - targetPrice) / Math.abs(stopPrice - current.close);
      if (rr < this.minRR) return null;

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence: Math.min(0.8, 0.5 + bandwidth * 5),
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `Price bounced off upper Bollinger Band (BW: ${bandwidth.toFixed(3)})`,
        timestamp: Date.now(),
      };
    }

    return null;
  }
}
