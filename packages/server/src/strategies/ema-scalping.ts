import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * EMA Scalping Strategy:
 * EMA(9) crosses above EMA(21) → BUY
 * EMA(9) crosses below EMA(21) → SELL
 * Trend filter: only trade in direction of EMA(50)
 * Time filter: skip first 15 minutes of trading session
 */
export class EmaScalpingStrategy implements IStrategy {
  readonly id = 'ema-scalping' as const;
  readonly name = 'EMA Scalping';

  // Tunable parameters
  private stopAtrMult = 0.5;
  private targetAtrMult = 1.0;

  private prevEma9AboveEma21: Map<string, boolean> = new Map();

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic, timeOfDayUtc } = ctx;
    if (candles.length < 5) return null;

    const { ema9, ema21, ema50, atr14 } = indicators;
    if (ema9 === undefined || ema21 === undefined || ema50 === undefined || atr14 === undefined) {
      return null;
    }

    // Time filter: skip first 15 minutes of major sessions (use candle timestamp, not system time)
    // London open: 8:00 UTC, NY open: 13:30 UTC
    const lastCandle = candles[candles.length - 1];
    const candleDate = new Date(lastCandle.timestamp);
    const minuteOfDay = candleDate.getUTCHours() * 60 + candleDate.getUTCMinutes();
    const isSessionOpen =
      (minuteOfDay >= 480 && minuteOfDay <= 495) || // London 8:00-8:15
      (minuteOfDay >= 810 && minuteOfDay <= 825);    // NY 13:30-13:45
    if (isSessionOpen) return null;

    const current = lastCandle;
    const isAbove = ema9 > ema21;
    const wasAbove = this.prevEma9AboveEma21.get(epic);
    this.prevEma9AboveEma21.set(epic, isAbove);
    if (this.prevEma9AboveEma21.size > 50) {
      const first = this.prevEma9AboveEma21.keys().next().value;
      if (first !== undefined) this.prevEma9AboveEma21.delete(first);
    }

    if (wasAbove === undefined) return null;

    // Dynamic confidence based on EMA spread and trend alignment
    const emaSpread = Math.abs(ema9 - ema21) / atr14;
    const trendAlign = Math.abs(current.close - ema50) / atr14;
    const confidence = Math.min(0.85, Math.max(0.3,
      0.4 + Math.min(0.25, emaSpread * 0.5) + Math.min(0.15, trendAlign * 0.05),
    ));

    // BUY: EMA9 crossed above EMA21 + EMA50 is rising (trend confirmation)
    if (!wasAbove && isAbove && current.close > ema50) {
      const stopPrice = current.close - atr14 * this.stopAtrMult;
      const targetPrice = current.close + atr14 * this.targetAtrMult;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence,
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `EMA9 crossed above EMA21, trend aligned (EMA50: ${ema50.toFixed(2)})`,
        timestamp: Date.now(),
      };
    }

    // SELL: EMA9 crossed below EMA21 + EMA50 is falling (trend confirmation)
    if (wasAbove && !isAbove && current.close < ema50) {
      const stopPrice = current.close + atr14 * this.stopAtrMult;
      const targetPrice = current.close - atr14 * this.targetAtrMult;

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence,
        entryPrice: current.close,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: `EMA9 crossed below EMA21, trend aligned (EMA50: ${ema50.toFixed(2)})`,
        timestamp: Date.now(),
      };
    }

    return null;
  }
}
