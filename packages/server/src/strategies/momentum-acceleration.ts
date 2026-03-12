import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

/**
 * Momentum Acceleration Strategy (动量加速度策略):
 *
 * 核心逻辑：
 * 1. 计算每根K线的价格变化斜率 (slope = close - prev_close)
 * 2. 计算斜率的变化率 = 加速度 (acceleration = slope - prev_slope)
 * 3. 要求连续 N 根K线 (默认3-4根) 加速度方向一致，确认持续加速
 * 4. 确认后按加速度方向入场
 * 5. 入场价设在这几根K线的中间价平均值附近（买入稍低，卖出稍高）
 * 6. 止损设在加速起点之外，止盈设在加速方向延伸处
 *
 * 防护：
 * - 单根大K线不触发（要求连续确认）
 * - 加速度太小忽略（噪音过滤）
 * - ATR 过滤：波动太低时不交易
 */
export class MomentumAccelerationStrategy implements IStrategy {
  readonly id = 'momentum-acceleration' as const;
  readonly name = 'Momentum Acceleration';

  /** Number of consecutive candles required to confirm acceleration */
  private confirmBars = 3;

  /** Minimum acceleration magnitude as % of price to filter noise */
  private minAccelPct = 0.0002; // 0.02%

  /** ATR multipliers for entry offset, stop, and target */
  private entryOffsetMult = 0.1;
  private stopAtrMult = 0.3;
  private targetAtrMult = 1.5;

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic } = ctx;

    // Need at least confirmBars + 2 candles to compute slopes and accelerations
    const minCandles = this.confirmBars + 3;
    if (candles.length < minCandles) return null;

    const { atr14 } = indicators;
    if (atr14 === undefined || atr14 <= 0) return null;

    // Take the last N+3 candles for analysis
    const recent = candles.slice(-(minCandles));

    // Compute slopes: price change per candle
    const slopes: number[] = [];
    for (let i = 1; i < recent.length; i++) {
      slopes.push(recent[i].close - recent[i - 1].close);
    }

    // Compute accelerations: change in slope
    const accels: number[] = [];
    for (let i = 1; i < slopes.length; i++) {
      accels.push(slopes[i] - slopes[i - 1]);
    }

    // Check last `confirmBars` accelerations are all in the same direction
    const lastAccels = accels.slice(-this.confirmBars);
    if (lastAccels.length < this.confirmBars) return null;

    const currentPrice = recent[recent.length - 1].close;
    const minAccel = currentPrice * this.minAccelPct;

    const allPositive = lastAccels.every((a) => a > minAccel);
    const allNegative = lastAccels.every((a) => a < -minAccel);

    if (!allPositive && !allNegative) return null;

    // Calculate average midpoint of the confirming candles for limit entry
    const confirmCandles = recent.slice(-this.confirmBars);
    const avgMid = confirmCandles.reduce((sum, c) => sum + (c.high + c.low) / 2, 0) / confirmCandles.length;

    // Average acceleration magnitude for confidence scaling
    const avgAccelMag = lastAccels.reduce((sum, a) => sum + Math.abs(a), 0) / lastAccels.length;
    const accelRatio = avgAccelMag / atr14; // normalized by ATR

    // Confidence: higher acceleration relative to ATR → more confident
    const confidence = Math.min(0.9, 0.5 + accelRatio * 2);

    if (allPositive) {
      // Accelerating upward → BUY
      // Entry slightly below avg midpoint (we expect continuation, but want better fill)
      const entryPrice = avgMid - atr14 * this.entryOffsetMult;
      const stopPrice = Math.min(...confirmCandles.map((c) => c.low)) - atr14 * this.stopAtrMult;
      const targetPrice = currentPrice + atr14 * this.targetAtrMult;

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence,
        entryPrice,
        stopPrice,
        targetPrice,
        useTrailingStop: true,
        reason: `连续${this.confirmBars}根K线加速上涨 (avg accel: ${avgAccelMag.toFixed(4)}, ATR ratio: ${accelRatio.toFixed(2)})`,
        timestamp: Date.now(),
      };
    }

    // Accelerating downward → SELL
    const entryPrice = avgMid + atr14 * this.entryOffsetMult;
    const stopPrice = Math.max(...confirmCandles.map((c) => c.high)) + atr14 * this.stopAtrMult;
    const targetPrice = currentPrice - atr14 * this.targetAtrMult;

    return {
      strategyId: this.id,
      epic,
      direction: 'SELL',
      confidence,
      entryPrice,
      stopPrice,
      targetPrice,
      useTrailingStop: true,
      reason: `连续${this.confirmBars}根K线加速下跌 (avg accel: ${avgAccelMag.toFixed(4)}, ATR ratio: ${accelRatio.toFixed(2)})`,
      timestamp: Date.now(),
    };
  }
}
