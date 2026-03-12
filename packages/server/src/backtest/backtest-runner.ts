import type { StrategyScore, StrategyWeight, Epic, StrategyId } from '@capital-trader/shared';
import type { MarketDataService } from '../data/market-data-service.js';
import { BacktestEngine } from './backtest-engine.js';
import { getDb } from '../db/database.js';
import { logger } from '../logger.js';

/**
 * Orchestrates backtesting: fetches historical data, runs backtest, stores results.
 */
export class BacktestRunner {
  private engine = new BacktestEngine();
  private marketData: MarketDataService | null = null;

  setMarketDataService(service: MarketDataService): void {
    this.marketData = service;
  }

  /**
   * Run backtest for a single epic using last 24h of 1-minute data.
   */
  async runForEpic(epic: string): Promise<StrategyScore[]> {
    if (!this.marketData) throw new Error('MarketDataService not set on BacktestRunner');

    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    logger.info(`Running backtest for ${epic}...`);

    const candles = await this.marketData.fetchAndCacheCandlesSafe(
      epic,
      'MINUTE',
      yesterday.toISOString(),
      now.toISOString(),
      1000,
    );
    logger.info(`Fetched ${candles.length} candles for ${epic}`);

    if (candles.length < 60) {
      logger.warn(`Insufficient data for ${epic} backtest`);
      return [];
    }

    // Run backtest
    const scores = this.engine.run(epic, candles);

    // Store results in database
    this.storeResults(scores);

    return scores;
  }

  /**
   * Run backtest for all configured epics.
   */
  async runAll(epics: string[]): Promise<Map<string, StrategyScore[]>> {
    const results = new Map<string, StrategyScore[]>();

    for (const epic of epics) {
      try {
        const scores = await this.runForEpic(epic);
        results.set(epic, scores);
      } catch (err) {
        logger.error(`Backtest failed for ${epic}: ${String(err)}`);
      }
    }

    return results;
  }

  /**
   * Get strategy weights based on latest backtest results.
   */
  getStrategyWeights(epic: string): StrategyWeight[] {
    try {
      const db = getDb();
      const today = new Date().toISOString().slice(0, 10);
      const rows = db.prepare(`
        SELECT strategy_id, composite_score
        FROM backtest_results
        WHERE epic = ? AND date = ?
        ORDER BY composite_score DESC
      `).all(epic, today) as any[];

      if (rows.length === 0) {
        // Return equal weights if no backtest data
        const strategies: StrategyId[] = [
          'mean-reversion', 'rsi-reversal', 'bollinger-bounce', 'macd-crossover', 'ema-scalping', 'momentum-acceleration', 'deceleration-fade',
        ];
        const weight = 1 / strategies.length;
        return strategies.map((id) => ({
          strategyId: id,
          backtestScore: 0.5,
          currentWeight: weight,
        }));
      }

      const total = rows.reduce((s: number, r: any) => s + r.composite_score, 0);
      return rows.map((r: any) => ({
        strategyId: r.strategy_id as StrategyId,
        backtestScore: r.composite_score,
        currentWeight: total > 0 ? r.composite_score / total : 0.2,
      }));
    } catch {
      return [];
    }
  }

  private storeResults(scores: StrategyScore[]): void {
    try {
      const db = getDb();
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO backtest_results
        (strategy_id, epic, date, win_rate, profit_factor, sharpe_ratio, max_drawdown, total_trades, composite_score)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const transaction = db.transaction(() => {
        for (const s of scores) {
          stmt.run(
            s.strategyId, s.epic, s.date,
            s.winRate, s.profitFactor, s.sharpeRatio,
            s.maxDrawdown, s.totalTrades, s.compositeScore,
          );
        }
      });

      transaction();
      logger.info(`Stored ${scores.length} backtest results`);
    } catch (err) {
      logger.error(`Failed to store backtest results: ${String(err)}`);
    }
  }
}
