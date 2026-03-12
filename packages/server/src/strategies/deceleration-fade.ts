import type { IStrategy, StrategyContext } from './strategy.interface.js';
import type { TradeSignal } from '@capital-trader/shared';

// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  Range-Center Overshoot Reversion Strategy                              ║
// ║  (区间中心过冲回归策略)                                                  ║
// ║                                                                         ║
// ║  ID: deceleration-fade                                                  ║
// ║  Type: Mean-reversion / Fade                                            ║
// ║  Timeframes: 1min – 1H (recommended 5min / 15min)                       ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// ─── Mathematical Foundation ───────────────────────────────────────────────
//
// The strategy exploits the empirical observation that strong directional
// momentum beyond a local consolidation zone tends to be unsustainable.
// Price frequently overshoots, then reverts toward the zone center (local
// fair value). This is consistent with microstructure theory: aggressive
// directional flow exhausts resting liquidity, triggering counter-flow.
//
// ─── Algorithm (3-Phase Pipeline) ──────────────────────────────────────────
//
// PHASE 1 — Formation Window (Stable Range Detection)
//   Given the most recent `formationBars` closed candles (excluding the
//   execution window):
//
//   rangeH = max(high_i)            for i in [0, formationBars)
//   rangeL = min(low_i)             for i in [0, formationBars)
//   rangeSize = rangeH - rangeL
//   rangeCenter = mean(close_i)     local fair value (reversion target)
//
//   Stability filters (all ATR-normalized):
//     1. rangeSize / ATR ∈ [minRangeAtr, maxRangeAtr]
//        → Ensures range is neither too tight (dead market, no opportunity)
//          nor too wide (choppy, no clear consolidation)
//
//     2. σ(close_i) / ATR ≤ maxCloseStdevAtr
//        → Standard deviation of closes within the formation must be small
//          relative to ATR, confirming genuine consolidation vs. whipsaw
//
//     3. avgBody / rangeSize ≤ maxAvgBodyRatio
//        → Average |close - open| / rangeSize must be small, confirming
//          tight-bodied candles (indecision) rather than strong directional bars
//
// PHASE 2 — Execution Window (Momentum & Acceleration Detection)
//   Given the most recent `execBars` candles (after formation window):
//
//   Velocity computation:
//     v_i = (close_i - close_{i-1}) / ATR    (ATR-normalized change)
//
//   Acceleration computation:
//     a_i = v_i - v_{i-1}                    (change in velocity)
//
//   Direction consistency:
//     All v_i must have the same sign (all positive = upward thrust,
//     all negative = downward thrust)
//
//   Momentum strength:
//     avgAbsVelocity = mean(|v_i|) ≥ minVelocity
//
//   Acceleration check:
//     If all |v_i| > |v_{i-1}| → accelerating = true (bonus confidence)
//
//   Overshoot exhaustion signals (any of these increases confidence):
//     - Last candle has long upper/lower wick relative to body
//       → wickRatio = (relevant wick) / max(body, ε) > wickExhaustionRatio
//     - Last candle velocity is smaller than previous (deceleration)
//       → decelerating = |v_last| < |v_{last-1}|
//
// PHASE 3 — Entry Signal Generation
//   Scenario A — Upward Overshoot → SELL fade:
//     Conditions: all velocities > 0 AND currentPrice > rangeH
//     breakoutDepth = (currentPrice - rangeH) / ATR
//
//     entryPrice  = currentPrice + ATR × entryOffsetAtr
//     targetPrice = rangeCenter + ATR × targetOffsetAtr
//     stopPrice   = max(currentCandle.high, entryPrice) + ATR × stopAtr
//
//     Validate: entryPrice > targetPrice (room to profit)
//     Validate: reward / risk ≥ minRewardRisk
//
//   Scenario B — Downward Overshoot → BUY fade:
//     Conditions: all velocities < 0 AND currentPrice < rangeL
//     breakoutDepth = (rangeL - currentPrice) / ATR
//
//     entryPrice  = currentPrice - ATR × entryOffsetAtr
//     targetPrice = rangeCenter - ATR × targetOffsetAtr
//     stopPrice   = min(currentCandle.low, entryPrice) - ATR × stopAtr
//
//     Validate: targetPrice > entryPrice (room to profit)
//     Validate: reward / risk ≥ minRewardRisk
//
//   Confidence scoring (0 → 1, capped at 0.90):
//     base = 0.25
//     + momentumComponent: avgAbsVelocity × velocityConfidenceScale
//     + breakoutComponent: breakoutDepth × breakoutConfidenceScale
//     + accelerationBonus: +0.08 if accelerating
//     + exhaustionBonus:   +0.07 if wick exhaustion detected
//     + decelerationBonus: +0.05 if last bar decelerating
//
// ─── Parameter Table ───────────────────────────────────────────────────────
//
// | Parameter            | Default | Range      | Description                          |
// |----------------------|---------|------------|--------------------------------------|
// | formationBars        |       6 |    5 – 30  | # candles for range detection        |
// | execBars             |       3 |    2 – 6   | # candles for momentum detection     |
// | minRangeAtr          |    0.30 | 0.1 – 1.0  | Min range/ATR (too narrow filter)    |
// | maxRangeAtr          |    3.00 | 1.0 – 5.0  | Max range/ATR (too wide filter)      |
// | maxCloseStdevAtr     |    0.55 | 0.1 – 1.0  | Max σ(close)/ATR (stability filter)  |
// | maxAvgBodyRatio      |    0.65 | 0.2 – 0.8  | Max avg body/range (tight body)      |
// | minVelocity          |    0.06 | 0.03 – 0.5 | Min avg |velocity|/ATR               |
// | wickExhaustionRatio  |    2.00 | 1.0 – 5.0  | Wick/body ratio for exhaustion       |
// | entryOffsetAtr       |    0.08 | 0.0 – 0.3  | Entry offset beyond current price    |
// | stopAtr              |    0.60 | 0.2 – 2.0  | Stop distance from entry (ATR)       |
// | targetOffsetAtr      |    0.05 | 0.0 – 0.3  | Target offset from rangeCenter       |
// | minRewardRisk        |    1.00 | 0.5 – 3.0  | Minimum reward/risk ratio            |
// | velocityConfScale    |    1.20 | 0.5 – 3.0  | Confidence scale for velocity        |
// | breakoutConfScale    |    0.15 | 0.05 – 0.5 | Confidence scale for breakout depth  |
//

/**
 * Signal state for per-epic tracking.
 * Prevents duplicate signals within the same overshoot event.
 */
interface SignalState {
  /** Timestamp of last signal generation */
  lastSignalTs: number;
  /** Direction of last signal */
  lastDirection: 'BUY' | 'SELL';
  /** Cooldown: min ms between signals for same epic */
  cooldownMs: number;
}

export class DecelerationFadeStrategy implements IStrategy {
  readonly id = 'deceleration-fade' as const;
  readonly name = '区间过冲回归';

  // ══════════════════════════════════════════════════════════════
  // PHASE 1 — Formation Window Parameters
  // ══════════════════════════════════════════════════════════════

  /** Number of candles to build the reference OHLC consolidation range */
  private formationBars = 6;

  /** Min range/ATR — too narrow means dead market, no opportunity */
  private minRangeAtr = 0.30;

  /** Max range/ATR — too wide means choppy, not a clean consolidation */
  private maxRangeAtr = 3.00;

  /** Max σ(close)/ATR — close prices must cluster tightly for stable range */
  private maxCloseStdevAtr = 0.55;

  /** Max avg |body|/rangeSize — candles should be tight-bodied (indecision) */
  private maxAvgBodyRatio = 0.65;

  // ══════════════════════════════════════════════════════════════
  // PHASE 2 — Execution Window Parameters
  // ══════════════════════════════════════════════════════════════

  /** Number of candles in the execution (momentum) window */
  private execBars = 3;

  /** Minimum average |velocity| (ATR-normalized) to confirm strong thrust */
  private minVelocity = 0.06;

  /** Wick/body ratio to detect exhaustion candle */
  private wickExhaustionRatio = 2.0;

  // ══════════════════════════════════════════════════════════════
  // PHASE 3 — Trade Parameters
  // ══════════════════════════════════════════════════════════════

  /** Entry offset beyond current price (ATR fraction) */
  private entryOffsetAtr = 0.08;

  /** Stop loss distance from entry extreme (ATR fraction) */
  private stopAtr = 0.60;

  /** Target offset from rangeCenter (ATR fraction, slightly inside range) */
  private targetOffsetAtr = 0.05;

  /** Minimum reward/risk ratio to accept a trade */
  private minRewardRisk = 1.00;

  /** Confidence scaling factor for velocity magnitude */
  private velocityConfScale = 1.20;

  /** Confidence scaling factor for breakout depth */
  private breakoutConfScale = 0.15;

  // ══════════════════════════════════════════════════════════════
  // Signal State Machine — prevents duplicate signals
  // ══════════════════════════════════════════════════════════════

  private signalStates = new Map<string, SignalState>();
  private readonly signalCooldownMs = 10_000; // 10 second cooldown

  // ──────────────────────────────────────────────────────────────
  // Core evaluate() — called on each candle close
  // ──────────────────────────────────────────────────────────────

  evaluate(ctx: StrategyContext): TradeSignal | null {
    const { candles, indicators, epic } = ctx;

    // Minimum data requirement: formation + execution + 1 anchor bar
    const minCandles = this.formationBars + this.execBars + 1;
    if (candles.length < minCandles) return null;

    const { atr14 } = indicators;
    if (atr14 === undefined || atr14 <= 0) return null;

    // ═══════════════════════════════════════════════════════════
    // PHASE 1: Stable Range Detection (Formation Window)
    // ═══════════════════════════════════════════════════════════

    const windowCandles = candles.slice(-minCandles);
    const formationCandles = windowCandles.slice(0, this.formationBars);
    const execCandles = windowCandles.slice(this.formationBars);

    // 1a. Compute range boundaries
    const rangeH = Math.max(...formationCandles.map((c) => c.high));
    const rangeL = Math.min(...formationCandles.map((c) => c.low));
    const rangeSize = rangeH - rangeL;

    if (rangeSize <= 0) return null;

    // 1b. ATR-normalized range check
    const rangeAtrRatio = rangeSize / atr14;
    if (rangeAtrRatio < this.minRangeAtr || rangeAtrRatio > this.maxRangeAtr) {
      return null;
    }

    // 1c. Range center — mean of closes (local fair value / reversion target)
    const closes = formationCandles.map((c) => c.close);
    const rangeCenter = closes.reduce((s, v) => s + v, 0) / closes.length;

    // 1d. Close price standard deviation — must be tight for real consolidation
    //     σ = sqrt( Σ(x_i - μ)² / N )
    const closeMean = rangeCenter; // same as mean(closes)
    const closeVariance =
      closes.reduce((s, v) => s + (v - closeMean) ** 2, 0) / closes.length;
    const closeStdev = Math.sqrt(closeVariance);
    const closeStdevAtr = closeStdev / atr14;

    if (closeStdevAtr > this.maxCloseStdevAtr) {
      return null; // Close prices too dispersed — not a stable range
    }

    // 1e. Average body size relative to range — tight bodies = indecision
    const avgBody =
      formationCandles.reduce((s, c) => s + Math.abs(c.close - c.open), 0) /
      formationCandles.length;
    const avgBodyRatio = avgBody / rangeSize;

    if (avgBodyRatio > this.maxAvgBodyRatio) {
      return null; // Bodies too large — directional candles, not consolidation
    }

    // ═══════════════════════════════════════════════════════════
    // PHASE 2: Momentum & Acceleration Detection (Exec Window)
    // ═══════════════════════════════════════════════════════════

    // 2a. Compute ATR-normalized velocities between consecutive closes
    const velocities: number[] = [];
    for (let i = 1; i < execCandles.length; i++) {
      const v = (execCandles[i].close - execCandles[i - 1].close) / atr14;
      velocities.push(v);
    }

    if (velocities.length < 2) return null; // Need at least 2 velocity readings

    // 2b. Direction consistency — all velocities must share the same sign
    const allUp = velocities.every((v) => v > 0);
    const allDown = velocities.every((v) => v < 0);
    if (!allUp && !allDown) return null;

    // 2c. Momentum strength — average absolute velocity must exceed threshold
    const avgAbsVelocity =
      velocities.reduce((s, v) => s + Math.abs(v), 0) / velocities.length;
    if (avgAbsVelocity < this.minVelocity) return null;

    // 2d. Acceleration detection — is each velocity magnitude larger than prior?
    let accelerating = true;
    for (let i = 1; i < velocities.length; i++) {
      if (Math.abs(velocities[i]) <= Math.abs(velocities[i - 1])) {
        accelerating = false;
        break;
      }
    }

    // 2e. Deceleration on the last bar — sign of exhaustion
    const lastV = Math.abs(velocities[velocities.length - 1]);
    const prevV = Math.abs(velocities[velocities.length - 2]);
    const decelerating = lastV < prevV;

    // 2f. Wick exhaustion — last candle has disproportionately long wick
    const lastCandle = execCandles[execCandles.length - 1];
    const body = Math.abs(lastCandle.close - lastCandle.open);
    const bodyOrEps = Math.max(body, atr14 * 0.001); // avoid division by zero

    let wickExhaustion = false;
    if (allUp) {
      // Upper wick relative to body — suggests rejection of higher prices
      const upperWick = lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
      wickExhaustion = upperWick / bodyOrEps >= this.wickExhaustionRatio;
    } else {
      // Lower wick relative to body — suggests rejection of lower prices
      const lowerWick = Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
      wickExhaustion = lowerWick / bodyOrEps >= this.wickExhaustionRatio;
    }

    // ═══════════════════════════════════════════════════════════
    // PHASE 3: Entry Signal Generation
    // ═══════════════════════════════════════════════════════════

    const currentPrice = lastCandle.close;
    const now = Date.now();

    // Check signal cooldown (state machine)
    const state = this.signalStates.get(epic);
    if (state && now - state.lastSignalTs < state.cooldownMs) {
      return null; // Still in cooldown from previous signal
    }
    // Prevent Map from growing unbounded
    if (this.signalStates.size > 50) {
      const first = this.signalStates.keys().next().value;
      if (first !== undefined) this.signalStates.delete(first);
    }

    // ── Confidence scoring (shared by both scenarios) ──
    const computeConfidence = (breakoutDepth: number): number => {
      let conf = 0.25; // base
      conf += avgAbsVelocity * this.velocityConfScale;       // momentum component
      conf += breakoutDepth * this.breakoutConfScale;         // breakout depth component
      if (accelerating) conf += 0.08;                         // acceleration bonus
      if (wickExhaustion) conf += 0.07;                       // wick exhaustion bonus
      if (decelerating) conf += 0.05;                         // deceleration bonus
      return Math.min(0.90, Math.max(0.10, conf));
    };

    // ── Scenario A: Upward overshoot → SELL fade ──
    if (allUp && currentPrice > rangeH) {
      const breakoutDepth = (currentPrice - rangeH) / atr14;

      const entryPrice = currentPrice + atr14 * this.entryOffsetAtr;
      const targetPrice = rangeCenter + atr14 * this.targetOffsetAtr;
      // Stop beyond the overshoot extreme (whichever is higher: candle high or entry)
      const stopPrice = Math.max(lastCandle.high, entryPrice) + atr14 * this.stopAtr;

      // Validate: must have room to profit
      if (entryPrice <= targetPrice) return null;

      const reward = entryPrice - targetPrice;
      const risk = stopPrice - entryPrice;
      if (risk <= 0) return null;
      if (reward / risk < this.minRewardRisk) return null;

      const confidence = computeConfidence(breakoutDepth);

      // Update state machine
      this.signalStates.set(epic, {
        lastSignalTs: now,
        lastDirection: 'SELL',
        cooldownMs: this.signalCooldownMs,
      });

      return {
        strategyId: this.id,
        epic,
        direction: 'SELL',
        confidence,
        entryPrice,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: this.buildReason(
          'SELL', rangeL, rangeH, rangeCenter, avgAbsVelocity,
          breakoutDepth, accelerating, decelerating, wickExhaustion,
          closeStdevAtr, reward / risk,
        ),
        timestamp: now,
      };
    }

    // ── Scenario B: Downward overshoot → BUY fade ──
    if (allDown && currentPrice < rangeL) {
      const breakoutDepth = (rangeL - currentPrice) / atr14;

      const entryPrice = currentPrice - atr14 * this.entryOffsetAtr;
      const targetPrice = rangeCenter - atr14 * this.targetOffsetAtr;
      // Stop beyond the overshoot extreme (whichever is lower: candle low or entry)
      const stopPrice = Math.min(lastCandle.low, entryPrice) - atr14 * this.stopAtr;

      // Validate: must have room to profit
      if (targetPrice <= entryPrice) return null;

      const reward = targetPrice - entryPrice;
      const risk = entryPrice - stopPrice;
      if (risk <= 0) return null;
      if (reward / risk < this.minRewardRisk) return null;

      const confidence = computeConfidence(breakoutDepth);

      // Update state machine
      this.signalStates.set(epic, {
        lastSignalTs: now,
        lastDirection: 'BUY',
        cooldownMs: this.signalCooldownMs,
      });

      return {
        strategyId: this.id,
        epic,
        direction: 'BUY',
        confidence,
        entryPrice,
        stopPrice,
        targetPrice,
        useTrailingStop: false,
        reason: this.buildReason(
          'BUY', rangeL, rangeH, rangeCenter, avgAbsVelocity,
          breakoutDepth, accelerating, decelerating, wickExhaustion,
          closeStdevAtr, reward / risk,
        ),
        timestamp: now,
      };
    }

    return null;
  }

  // ──────────────────────────────────────────────────────────────
  // Reason string builder — structured for log/UI readability
  // ──────────────────────────────────────────────────────────────

  private buildReason(
    dir: 'BUY' | 'SELL',
    rangeL: number, rangeH: number, rangeCenter: number,
    avgVel: number, breakoutDepth: number,
    accelerating: boolean, decelerating: boolean, wickExhaustion: boolean,
    stdevAtr: number, rr: number,
  ): string {
    const dp = rangeCenter < 10 ? 4 : rangeCenter < 100 ? 3 : 2;
    const tags: string[] = [];
    if (accelerating) tags.push('加速');
    if (decelerating) tags.push('减速');
    if (wickExhaustion) tags.push('影线衰竭');

    const dirLabel = dir === 'SELL' ? '冲高过冲→SELL回归' : '冲低过冲→BUY回归';

    return (
      `区间[${rangeL.toFixed(dp)}-${rangeH.toFixed(dp)}] ` +
      `C=${rangeCenter.toFixed(dp)} ` +
      `σ/ATR=${stdevAtr.toFixed(2)} | ` +
      `${dirLabel} ` +
      `(v=${avgVel.toFixed(2)}, 突破=${breakoutDepth.toFixed(2)}ATR, ` +
      `R:R=${rr.toFixed(1)}` +
      `${tags.length > 0 ? ', ' + tags.join('+') : ''})`
    );
  }
}
