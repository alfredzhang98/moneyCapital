import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * MACD Crossover Strategy:
 * Buy when MACD crosses above signal + histogram increasing 2 bars
 * Sell when MACD crosses below signal + histogram decreasing 2 bars
 * Filter: ignore when MACD and signal are both near zero.
 */
export class MacdCrossoverStrategy implements IStrategy {
  readonly id = 'macd-crossover' as const;
  readonly name = 'MACD Crossover';

  // Tunable parameters
  private zeroFilterPct = 0.0001;
  private stopAtrMult = 0.2;
  private rrMultiplier = 1.5;

  private histogramHistory: Map<string, number[]> = new Map();
  private prevMacdAboveSignal: Map<string, boolean> = new Map();

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic } = ctx;
    if (candles.length < 10) return null;

    const macd = indicators.macd;
    const atr = indicators.atr14;
    if (!macd || atr === undefined) return null;

    // Track histogram history
    const hist = this.histogramHistory.get(epic) ?? [];
    hist.push(macd.histogram);
    if (hist.length > 5) hist.shift();
    this.histogramHistory.set(epic, hist);
    if (this.histogramHistory.size > 50) {
      const first = this.histogramHistory.keys().next().value;
      if (first !== undefined) this.histogramHistory.delete(first);
    }

    if (hist.length < 3) return null;

    // Filter: ignore when both MACD and signal are near zero
    const avgPrice = candles[candles.length - 1].close;
    const threshold = avgPrice * this.zeroFilterPct;
    if (Math.abs(macd.macd) < threshold && Math.abs(macd.signal) < threshold) {
      return null;
    }

    const current = candles[candles.length - 1];
    const isAbove = macd.macd > macd.signal;
    const wasAbove = this.prevMacdAboveSignal.get(epic);
    this.prevMacdAboveSignal.set(epic, isAbove);
    if (this.prevMacdAboveSignal.size > 50) {
      const first = this.prevMacdAboveSignal.keys().next().value;
      if (first !== undefined) this.prevMacdAboveSignal.delete(first);
    }

    if (wasAbove === undefined) return null;

    // Find swing high/low from recent candles for stop placement
    const recentCandles = candles.slice(-10);
    const recentLow = Math.min(...recentCandles.map((c) => c.low));
    const recentHigh = Math.max(...recentCandles.map((c) => c.high));

    // Dynamic confidence based on signal strength
    const histMag = Math.abs(macd.histogram) / threshold;
    const spreadMag = Math.abs(macd.macd - macd.signal) / threshold;
    const confidence = Math.min(0.9, Math.max(0.3,
      0.45 + Math.min(0.2, histMag * 0.05) + Math.min(0.15, spreadMag * 0.03),
    ));

    // BUY: MACD crossed above signal + histogram increasing for 2 consecutive bars
    if (!wasAbove && isAbove) {
      const histIncreasing = hist.length >= 3
        && hist[hist.length - 1] > hist[hist.length - 2]
        && hist[hist.length - 2] > hist[hist.length - 3];
      if (!histIncreasing) return null;

      const stopPrice = recentLow - atr * this.stopAtrMult;
      const risk = current.close - stopPrice;
      if (risk <= 0) return null; // Stop must be below entry
      const targetPrice = current.close + risk * this.rrMultiplier;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence,
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: true,
        reason: `MACD bullish crossover (MACD: ${macd.macd.toFixed(4)}, Signal: ${macd.signal.toFixed(4)})`,
        timestamp: Date.now(),
      };
    }

    // SELL: MACD crossed below signal + histogram decreasing for 2 consecutive bars
    if (wasAbove && !isAbove) {
      const histDecreasing = hist.length >= 3
        && hist[hist.length - 1] < hist[hist.length - 2]
        && hist[hist.length - 2] < hist[hist.length - 3];
      if (!histDecreasing) return null;

      const stopPrice = recentHigh + atr * this.stopAtrMult;
      const risk = stopPrice - current.close;
      if (risk <= 0) return null; // Stop must be above entry
      const targetPrice = current.close - risk * this.rrMultiplier;

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence,
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: true,
        reason: `MACD bearish crossover (MACD: ${macd.macd.toFixed(4)}, Signal: ${macd.signal.toFixed(4)})`,
        timestamp: Date.now(),
      };
    }

    return null;
  }
}
