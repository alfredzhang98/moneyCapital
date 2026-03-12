import type { Candle, StrategyScore, StrategyId, Resolution } from '@capital-trader/shared';
import { SCORE_WEIGHTS } from '@capital-trader/shared';
import type { IStrategy, StrategyContext } from '../strategies/strategy.interface.js';
import { applyStrategyParams } from '../strategies/strategy-params.js';
import { IndicatorManager } from '../indicators/indicator-manager.js';
import { VirtualAccount } from './virtual-account.js';
import { logger } from '../logger.js';

import { MeanReversionStrategy } from '../strategies/mean-reversion.js';
import { RsiReversalStrategy } from '../strategies/rsi-reversal.js';
import { BollingerBounceStrategy } from '../strategies/bollinger-bounce.js';
import { MacdCrossoverStrategy } from '../strategies/macd-crossover.js';
import { EmaScalpingStrategy } from '../strategies/ema-scalping.js';
import { MomentumAccelerationStrategy } from '../strategies/momentum-acceleration.js';
import { DecelerationFadeStrategy } from '../strategies/deceleration-fade.js';

export interface BacktestConfig {
  initialBalance: number;
  spread: number;
  riskPerTrade: number; // percentage
  maxPositions: number;
}

export interface BacktestTradeDetail {
  strategyId: string;
  epic: string;
  direction: string;
  entryPrice: number;
  exitPrice: number;
  size: number;
  pnl: number;
  won: boolean;
  signalEntry?: number;
  signalStop?: number;
  signalTarget?: number;
  signalConfidence?: number;
  signalReason?: string;
  openTimestamp?: number;
}

export interface BacktestDetailedResult {
  epic: string;
  resolution: Resolution;
  candleCount: number;
  config: BacktestConfig;
  scores: StrategyScore[];
  trades: BacktestTradeDetail[];
  finalBalance: number;
  totalPnL: number;
  totalReturn: number;
}

export interface PerStrategyPnL {
  strategyId: string;
  initialBalance: number;
  finalBalance: number;
  totalPnL: number;
  totalReturn: number;
  tradeCount: number;
}

export interface BacktestDetailedResultV2 {
  epic: string;
  resolution: Resolution;
  candleCount: number;
  config: BacktestConfig;
  scores: StrategyScore[];
  trades: BacktestTradeDetail[];
  perStrategyPnL: PerStrategyPnL[];
  finalBalance: number;
  totalPnL: number;
  totalReturn: number;
}

const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  initialBalance: 1000,
  spread: 0.05,
  riskPerTrade: 1,
  maxPositions: 3,
};

/**
 * For higher timeframes (MINUTE_15, HOUR etc.) we need fewer candles
 * to have a meaningful backtest than for MINUTE.
 */
function getMinCandles(resolution: Resolution): { minCandles: number; warmup: number } {
  switch (resolution) {
    case 'MINUTE':    return { minCandles: 60, warmup: 50 };
    case 'MINUTE_5':  return { minCandles: 40, warmup: 30 };
    case 'MINUTE_15': return { minCandles: 30, warmup: 20 };
    case 'MINUTE_30': return { minCandles: 25, warmup: 15 };
    case 'HOUR':      return { minCandles: 20, warmup: 14 };
    case 'HOUR_4':    return { minCandles: 20, warmup: 14 };
    case 'DAY':       return { minCandles: 20, warmup: 14 };
    default:          return { minCandles: 60, warmup: 50 };
  }
}

export class BacktestEngine {
  /**
   * Run backtest on historical candles for a single epic.
   * Returns scores for each strategy.
   */
  run(
    epic: string,
    candles: Candle[],
    resolution: Resolution = 'MINUTE',
    config: Partial<BacktestConfig> = {},
  ): StrategyScore[] {
    const cfg = { ...DEFAULT_BACKTEST_CONFIG, ...config };
    const { minCandles, warmup } = getMinCandles(resolution);

    if (candles.length < minCandles) {
      logger.warn(`Not enough candles for backtest: ${candles.length} (need ${minCandles} for ${resolution})`);
      return [];
    }

    const strategies: IStrategy[] = [
      new MeanReversionStrategy(),
      new RsiReversalStrategy(),
      new BollingerBounceStrategy(),
      new MacdCrossoverStrategy(),
      new EmaScalpingStrategy(),
      new MomentumAccelerationStrategy(),
      new DecelerationFadeStrategy(),
    ];

    const indicatorManager = new IndicatorManager();
    const virtualAccount = new VirtualAccount(cfg.initialBalance, cfg.spread);

    // Sort candles chronologically
    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);

    // Warm-up period: feed indicators before simulation
    const warmupEnd = Math.max(0, Math.min(warmup, sorted.length - 10));
    for (let i = 0; i < warmupEnd; i++) {
      indicatorManager.updateWithCandle(epic, resolution, sorted[i]);
    }

    // Simulation loop
    for (let i = warmupEnd; i < sorted.length; i++) {
      const candle = sorted[i];

      // First, check existing positions against this candle
      virtualAccount.processCandle(epic, candle.high, candle.low, candle.close);

      // Update indicators
      indicatorManager.updateWithCandle(epic, resolution, candle);
      const indicators = indicatorManager.getValues(epic, resolution);

      // Build context
      const historicalCandles = sorted.slice(Math.max(0, i - 100), i + 1);
      const hour = new Date(candle.timestamp).getUTCHours();

      const context: StrategyContext = {
        epic,
        candles: historicalCandles,
        indicators,
        timeOfDayUtc: hour,
      };

      // Skip if max positions reached
      if (virtualAccount.getOpenPositionCount() >= cfg.maxPositions) continue;

      // Run each strategy
      for (const strategy of strategies) {
        try {
          const signal = strategy.evaluate(context);
          if (signal) {
            // Calculate position size
            const equity = virtualAccount.getBalance();
            const riskAmount = equity * (cfg.riskPerTrade / 100);
            const stopDist = Math.abs(signal.entryPrice - signal.stopPrice);
            if (stopDist <= 0) continue;
            const size = Math.max(0.01, Math.round((riskAmount / stopDist) * 100) / 100);

            virtualAccount.openPosition(
              epic,
              signal.direction,
              size,
              candle.close,
              signal.stopPrice,
              signal.targetPrice,
              signal.strategyId,
              {
                signalEntry: signal.entryPrice,
                signalStop: signal.stopPrice,
                signalTarget: signal.targetPrice,
                confidence: signal.confidence,
                reason: signal.reason,
                timestamp: candle.timestamp,
              },
            );
          }
        } catch {
          // Ignore individual strategy errors in backtest
        }
      }
    }

    // Calculate scores per strategy
    const today = new Date().toISOString().slice(0, 10);
    const scores: StrategyScore[] = [];

    for (const strategy of strategies) {
      const trades = virtualAccount.getTradesByStrategy(strategy.id);
      if (trades.length === 0) {
        scores.push({
          strategyId: strategy.id,
          winRate: 0,
          profitFactor: 0,
          sharpeRatio: 0,
          maxDrawdown: 0,
          totalTrades: 0,
          compositeScore: 0,
          date: today,
          epic,
        });
        continue;
      }

      const wins = trades.filter((t) => t.won).length;
      const winRate = wins / trades.length;

      const grossProfit = trades.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
      const grossLoss = Math.abs(trades.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
      const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 10 : 0;

      // Sharpe ratio (simplified)
      const returns = trades.map((t) => t.pnl / cfg.initialBalance);
      const avgReturn = returns.reduce((s, r) => s + r, 0) / returns.length;
      const stdDev = Math.sqrt(
        returns.reduce((s, r) => s + (r - avgReturn) ** 2, 0) / returns.length,
      );
      const sharpeRatio = stdDev > 0 ? (avgReturn / stdDev) * Math.sqrt(252) : 0;

      const maxDrawdown = virtualAccount.getMaxDrawdown();

      // Composite score
      const normalize = (v: number, max: number) => max === 0 ? 0 : Math.min(1, Math.max(0, v / max));
      const compositeScore =
        SCORE_WEIGHTS.winRate * normalize(winRate, 1) +
        SCORE_WEIGHTS.profitFactor * normalize(profitFactor, 5) +
        SCORE_WEIGHTS.sharpeRatio * normalize(sharpeRatio, 3) +
        SCORE_WEIGHTS.maxDrawdown * (1 - normalize(maxDrawdown, 0.5));

      scores.push({
        strategyId: strategy.id,
        winRate,
        profitFactor,
        sharpeRatio,
        maxDrawdown,
        totalTrades: trades.length,
        compositeScore,
        date: today,
        epic,
      });
    }

    logger.info(`Backtest complete for ${epic}: ${sorted.length} candles`, {
      scores: scores.map((s) => `${s.strategyId}: ${s.compositeScore.toFixed(3)} (${s.totalTrades} trades)`),
    });

    return scores;
  }

  /**
   * Run detailed backtest returning all trade details for report generation.
   */
  runDetailed(
    epic: string,
    candles: Candle[],
    resolution: Resolution = 'MINUTE',
    config: Partial<BacktestConfig> = {},
  ): BacktestDetailedResult {
    const cfg = { ...DEFAULT_BACKTEST_CONFIG, ...config };
    const { minCandles, warmup } = getMinCandles(resolution);

    if (candles.length < minCandles) {
      return {
        epic, resolution, candleCount: candles.length, config: cfg,
        scores: [], trades: [], finalBalance: cfg.initialBalance,
        totalPnL: 0, totalReturn: 0,
      };
    }

    const strategies: IStrategy[] = [
      new MeanReversionStrategy(),
      new RsiReversalStrategy(),
      new BollingerBounceStrategy(),
      new MacdCrossoverStrategy(),
      new EmaScalpingStrategy(),
      new MomentumAccelerationStrategy(),
      new DecelerationFadeStrategy(),
    ];

    const indicatorManager = new IndicatorManager();
    const virtualAccount = new VirtualAccount(cfg.initialBalance, cfg.spread);

    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
    const warmupEnd = Math.max(0, Math.min(warmup, sorted.length - 10));
    for (let i = 0; i < warmupEnd; i++) {
      indicatorManager.updateWithCandle(epic, resolution, sorted[i]);
    }

    for (let i = warmupEnd; i < sorted.length; i++) {
      const candle = sorted[i];
      virtualAccount.processCandle(epic, candle.high, candle.low, candle.close);
      indicatorManager.updateWithCandle(epic, resolution, candle);
      const indicators = indicatorManager.getValues(epic, resolution);
      const historicalCandles = sorted.slice(Math.max(0, i - 100), i + 1);
      const hour = new Date(candle.timestamp).getUTCHours();

      const context: StrategyContext = {
        epic, candles: historicalCandles, indicators, timeOfDayUtc: hour,
      };

      if (virtualAccount.getOpenPositionCount() >= cfg.maxPositions) continue;

      for (const strategy of strategies) {
        try {
          const signal = strategy.evaluate(context);
          if (signal) {
            const equity = virtualAccount.getBalance();
            const riskAmount = equity * (cfg.riskPerTrade / 100);
            const stopDist = Math.abs(signal.entryPrice - signal.stopPrice);
            if (stopDist <= 0) continue;
            const size = Math.max(0.01, Math.round((riskAmount / stopDist) * 100) / 100);

            virtualAccount.openPosition(
              epic, signal.direction, size, candle.close,
              signal.stopPrice, signal.targetPrice, signal.strategyId,
              {
                signalEntry: signal.entryPrice,
                signalStop: signal.stopPrice,
                signalTarget: signal.targetPrice,
                confidence: signal.confidence,
                reason: signal.reason,
                timestamp: candle.timestamp,
              },
            );
          }
        } catch {}
      }
    }

    // Scores
    const today = new Date().toISOString().slice(0, 10);
    const scores: StrategyScore[] = [];
    for (const strategy of strategies) {
      const trades = virtualAccount.getTradesByStrategy(strategy.id);
      if (trades.length === 0) {
        scores.push({
          strategyId: strategy.id, winRate: 0, profitFactor: 0,
          sharpeRatio: 0, maxDrawdown: 0, totalTrades: 0,
          compositeScore: 0, date: today, epic,
        });
        continue;
      }
      const wins = trades.filter((t) => t.won).length;
      const winRate = wins / trades.length;
      const grossProfit = trades.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
      const grossLoss = Math.abs(trades.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
      const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 10 : 0;
      const returns = trades.map((t) => t.pnl / cfg.initialBalance);
      const avgReturn = returns.reduce((s, r) => s + r, 0) / returns.length;
      const stdDev = Math.sqrt(returns.reduce((s, r) => s + (r - avgReturn) ** 2, 0) / returns.length);
      const sharpeRatio = stdDev > 0 ? (avgReturn / stdDev) * Math.sqrt(252) : 0;
      const maxDrawdown = virtualAccount.getMaxDrawdown();
      const normalize = (v: number, max: number) => max === 0 ? 0 : Math.min(1, Math.max(0, v / max));
      const compositeScore =
        SCORE_WEIGHTS.winRate * normalize(winRate, 1) +
        SCORE_WEIGHTS.profitFactor * normalize(profitFactor, 5) +
        SCORE_WEIGHTS.sharpeRatio * normalize(sharpeRatio, 3) +
        SCORE_WEIGHTS.maxDrawdown * (1 - normalize(maxDrawdown, 0.5));

      scores.push({
        strategyId: strategy.id, winRate, profitFactor, sharpeRatio,
        maxDrawdown, totalTrades: trades.length, compositeScore, date: today, epic,
      });
    }

    const allTrades = virtualAccount.getTrades();
    const finalBalance = virtualAccount.getBalance();
    const totalPnL = finalBalance - cfg.initialBalance;

    return {
      epic,
      resolution,
      candleCount: sorted.length,
      config: cfg,
      scores,
      trades: allTrades,
      finalBalance,
      totalPnL,
      totalReturn: totalPnL / cfg.initialBalance,
    };
  }

  /**
   * Run detailed backtest with strategy filtering and per-strategy isolated P&L.
   * Each strategy gets its own VirtualAccount for independent profit tracking.
   */
  runDetailedFiltered(
    epic: string,
    candles: Candle[],
    resolution: Resolution = 'MINUTE',
    config: Partial<BacktestConfig> = {},
    strategyFilter?: string[],
    strategyParams?: Record<string, Record<string, any>>,
  ): BacktestDetailedResultV2 {
    const cfg = { ...DEFAULT_BACKTEST_CONFIG, ...config };
    const { minCandles, warmup } = getMinCandles(resolution);

    if (candles.length < minCandles) {
      return {
        epic, resolution, candleCount: candles.length, config: cfg,
        scores: [], trades: [], perStrategyPnL: [],
        finalBalance: cfg.initialBalance, totalPnL: 0, totalReturn: 0,
      };
    }

    const allStrategies: IStrategy[] = [
      new MeanReversionStrategy(),
      new RsiReversalStrategy(),
      new BollingerBounceStrategy(),
      new MacdCrossoverStrategy(),
      new EmaScalpingStrategy(),
      new MomentumAccelerationStrategy(),
      new DecelerationFadeStrategy(),
    ];

    // Apply runtime params to strategies (from AI greedy optimization)
    if (strategyParams) {
      for (const s of allStrategies) {
        const params = strategyParams[s.id];
        if (params && Object.keys(params).length > 0) {
          applyStrategyParams(s, params);
        }
      }
    }

    // Filter strategies if specified
    const strategies = strategyFilter && strategyFilter.length > 0
      ? allStrategies.filter((s) => strategyFilter.includes(s.id))
      : allStrategies;

    if (strategies.length === 0) {
      return {
        epic, resolution, candleCount: candles.length, config: cfg,
        scores: [], trades: [], perStrategyPnL: [],
        finalBalance: cfg.initialBalance, totalPnL: 0, totalReturn: 0,
      };
    }

    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);

    // Each strategy gets its own VirtualAccount for isolated P&L
    const strategyAccounts = new Map<string, VirtualAccount>();
    for (const strategy of strategies) {
      strategyAccounts.set(strategy.id, new VirtualAccount(cfg.initialBalance, cfg.spread));
    }

    // Shared indicator manager (indicators don't depend on strategy)
    const indicatorManager = new IndicatorManager();

    const warmupEnd = Math.max(0, Math.min(warmup, sorted.length - 10));
    for (let i = 0; i < warmupEnd; i++) {
      indicatorManager.updateWithCandle(epic, resolution, sorted[i]);
    }

    for (let i = warmupEnd; i < sorted.length; i++) {
      const candle = sorted[i];

      // Process candles for all strategy accounts
      for (const account of strategyAccounts.values()) {
        account.processCandle(epic, candle.high, candle.low, candle.close);
      }

      indicatorManager.updateWithCandle(epic, resolution, candle);
      const indicators = indicatorManager.getValues(epic, resolution);
      const historicalCandles = sorted.slice(Math.max(0, i - 100), i + 1);
      const hour = new Date(candle.timestamp).getUTCHours();

      const context: StrategyContext = {
        epic, candles: historicalCandles, indicators, timeOfDayUtc: hour,
      };

      for (const strategy of strategies) {
        const account = strategyAccounts.get(strategy.id)!;
        if (account.getOpenPositionCount() >= cfg.maxPositions) continue;

        try {
          const signal = strategy.evaluate(context);
          if (signal) {
            const equity = account.getBalance();
            const riskAmount = equity * (cfg.riskPerTrade / 100);
            const stopDist = Math.abs(signal.entryPrice - signal.stopPrice);
            if (stopDist <= 0) continue;
            const size = Math.max(0.01, Math.round((riskAmount / stopDist) * 100) / 100);

            account.openPosition(
              epic, signal.direction, size, candle.close,
              signal.stopPrice, signal.targetPrice, signal.strategyId,
              {
                signalEntry: signal.entryPrice,
                signalStop: signal.stopPrice,
                signalTarget: signal.targetPrice,
                confidence: signal.confidence,
                reason: signal.reason,
                timestamp: candle.timestamp,
              },
            );
          }
        } catch {}
      }
    }

    // Calculate per-strategy scores and P&L
    const today = new Date().toISOString().slice(0, 10);
    const scores: StrategyScore[] = [];
    const perStrategyPnL: PerStrategyPnL[] = [];
    const allTrades: BacktestTradeDetail[] = [];

    for (const strategy of strategies) {
      const account = strategyAccounts.get(strategy.id)!;
      const trades = account.getTrades();
      const strategyBalance = account.getBalance();
      const strategyPnL = strategyBalance - cfg.initialBalance;

      perStrategyPnL.push({
        strategyId: strategy.id,
        initialBalance: cfg.initialBalance,
        finalBalance: strategyBalance,
        totalPnL: strategyPnL,
        totalReturn: strategyPnL / cfg.initialBalance,
        tradeCount: trades.length,
      });

      allTrades.push(...trades);

      if (trades.length === 0) {
        scores.push({
          strategyId: strategy.id, winRate: 0, profitFactor: 0,
          sharpeRatio: 0, maxDrawdown: 0, totalTrades: 0,
          compositeScore: 0, date: today, epic,
        });
        continue;
      }

      const wins = trades.filter((t) => t.won).length;
      const winRate = wins / trades.length;
      const grossProfit = trades.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
      const grossLoss = Math.abs(trades.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0));
      const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 10 : 0;
      const returns = trades.map((t) => t.pnl / cfg.initialBalance);
      const avgReturn = returns.reduce((s, r) => s + r, 0) / returns.length;
      const stdDev = Math.sqrt(returns.reduce((s, r) => s + (r - avgReturn) ** 2, 0) / returns.length);
      const sharpeRatio = stdDev > 0 ? (avgReturn / stdDev) * Math.sqrt(252) : 0;
      const maxDrawdown = account.getMaxDrawdown();
      const normalize = (v: number, max: number) => max === 0 ? 0 : Math.min(1, Math.max(0, v / max));
      const compositeScore =
        SCORE_WEIGHTS.winRate * normalize(winRate, 1) +
        SCORE_WEIGHTS.profitFactor * normalize(profitFactor, 5) +
        SCORE_WEIGHTS.sharpeRatio * normalize(sharpeRatio, 3) +
        SCORE_WEIGHTS.maxDrawdown * (1 - normalize(maxDrawdown, 0.5));

      scores.push({
        strategyId: strategy.id, winRate, profitFactor, sharpeRatio,
        maxDrawdown, totalTrades: trades.length, compositeScore, date: today, epic,
      });
    }

    // Combined P&L is average across strategies (since each has its own account)
    const avgPnL = perStrategyPnL.reduce((s, p) => s + p.totalPnL, 0) / perStrategyPnL.length;

    return {
      epic,
      resolution,
      candleCount: sorted.length,
      config: cfg,
      scores,
      trades: allTrades,
      perStrategyPnL,
      finalBalance: cfg.initialBalance + avgPnL,
      totalPnL: avgPnL,
      totalReturn: avgPnL / cfg.initialBalance,
    };
  }
}
