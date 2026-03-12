import type { OptimizationTrigger } from './performance-monitor.js';
import type { MarketDataService } from '../data/market-data-service.js';
import { runGreedyOptimization, buildInitialParams } from '../backtest/greedy-optimizer.js';
import type { OptimizeProgress } from '../backtest/greedy-optimizer.js';
import { getDb } from '../db/database.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import type { Resolution, Candle } from '@capital-trader/shared';
import * as path from 'path';
import { fileURLToPath } from 'url';

export interface OptimizationResult {
  success: boolean;
  reason: string;
  epic: string;
  bestReturn: number;
  validationReturn: number;
  paramsDeployed: boolean;
  params?: Record<string, Record<string, any>>;
  duration: number;
}

/**
 * Orchestrates the full optimization cycle:
 * 1. Pause agent trading
 * 2. Fetch historical data
 * 3. Split into train/validation sets (70/30)
 * 4. Run greedy optimization on training set
 * 5. Validate on hold-out set (walk-forward)
 * 6. Deploy params if validation passes
 * 7. Resume agent
 */
export class OptimizationOrchestrator {
  private marketData: MarketDataService | null = null;

  setMarketData(md: MarketDataService): void {
    this.marketData = md;
  }

  async runCycle(
    epic: string,
    trigger: OptimizationTrigger,
    onProgress?: (event: OptimizeProgress) => void,
  ): Promise<OptimizationResult> {
    const startTime = Date.now();
    const send = onProgress ?? (() => {});

    if (!config.openaiApiKey) {
      return {
        success: false, reason: 'OpenAI API key not configured',
        epic, bestReturn: 0, validationReturn: 0,
        paramsDeployed: false, duration: Date.now() - startTime,
      };
    }

    if (!this.marketData) {
      return {
        success: false, reason: 'MarketDataService not available',
        epic, bestReturn: 0, validationReturn: 0,
        paramsDeployed: false, duration: Date.now() - startTime,
      };
    }

    send({ type: 'log', message: `Optimization cycle started for ${epic} (${trigger.reason})` });

    try {
      // 1. Fetch 48h of candle data
      const now = new Date();
      const from = new Date(now.getTime() - 48 * 60 * 60 * 1000);
      const resolution: Resolution = 'MINUTE_5';
      const candles = await this.marketData.fetchAndCacheCandlesSafe(
        epic, resolution, from.toISOString(), now.toISOString(), 2000,
      );

      if (candles.length < 200) {
        return {
          success: false, reason: `Insufficient candle data: ${candles.length} (need 200+)`,
          epic, bestReturn: 0, validationReturn: 0,
          paramsDeployed: false, duration: Date.now() - startTime,
        };
      }

      // 2. Split: 70% train, 30% validation
      const splitIdx = Math.floor(candles.length * 0.7);
      const trainCandles = candles.slice(0, splitIdx);
      const valCandles = candles.slice(splitIdx);

      send({ type: 'log', message: `Data split: ${trainCandles.length} train / ${valCandles.length} validation candles` });

      // 3. Build initial params from DB
      const db = getDb();
      const dbRows = db.prepare('SELECT strategy_id, epic, params FROM strategy_epic_params').all() as any[];
      const perEpicParams = buildInitialParams([epic], undefined, dbRows);

      // 4. Resolve strategies dir
      let strategiesDir: string | undefined;
      try {
        const thisDir = path.dirname(fileURLToPath(import.meta.url));
        strategiesDir = path.join(thisDir, '..', 'strategies');
      } catch {
        // Fallback if import.meta.url not available
      }

      // 5. Run greedy optimization on training set
      send({ type: 'log', message: 'Phase 1: Training optimization...' });
      const trainResult = await runGreedyOptimization(
        { [epic]: trainCandles },
        JSON.parse(JSON.stringify(perEpicParams)),
        {
          resolution,
          maxIterations: 3,
          targetReturn: 0.03,
          initialBalance: 1000,
          openaiApiKey: config.openaiApiKey,
          openaiModel: config.openaiModel,
          strategiesDir,
        },
        (event) => send({ ...event, message: event.message ? `[Train] ${event.message}` : undefined }),
      );

      send({ type: 'log', message: `Training complete: best return ${(trainResult.bestReturn * 100).toFixed(2)}%` });

      // 6. Walk-forward validation on hold-out set
      send({ type: 'log', message: 'Phase 2: Walk-forward validation...' });
      const { BacktestEngine } = await import('../backtest/backtest-engine.js');
      const btEngine = new BacktestEngine();

      const valResult = btEngine.runDetailedFiltered(
        epic, valCandles, resolution,
        { initialBalance: 1000 },
        undefined,
        trainResult.bestParams[epic] || {},
      );

      const validationReturn = valResult.totalReturn;
      send({ type: 'log', message: `Validation return: ${(validationReturn * 100).toFixed(2)}%` });

      // 7. Deploy if validation passes (≥ 50% of training performance)
      const validationThreshold = trainResult.bestReturn * 0.5;
      const shouldDeploy = validationReturn >= validationThreshold && trainResult.bestReturn > 0;

      if (shouldDeploy) {
        send({ type: 'log', message: 'Validation passed — deploying optimized params' });

        // Save to DB
        const epicStmt = db.prepare(`
          INSERT INTO strategy_epic_params (strategy_id, epic, params, optimized_at, optimization_info, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(strategy_id, epic) DO UPDATE SET params = ?, optimized_at = ?, optimization_info = ?, updated_at = ?
        `);

        const optimizationInfo = JSON.stringify({
          source: 'auto-optimization',
          trigger: trigger.reason,
          trainReturn: trainResult.bestReturn,
          validationReturn,
          timestamp: new Date().toISOString(),
        });

        const bestEpicParams = trainResult.bestParams[epic] || {};
        for (const [strategyId, params] of Object.entries(bestEpicParams)) {
          const paramsJson = JSON.stringify(params);
          const ts = Date.now();
          epicStmt.run(strategyId, epic, paramsJson, ts, optimizationInfo, ts,
                       paramsJson, ts, optimizationInfo, ts);
        }

        logger.info(`Auto-optimization deployed for ${epic}: train=${(trainResult.bestReturn * 100).toFixed(2)}%, val=${(validationReturn * 100).toFixed(2)}%`);
      } else {
        send({ type: 'log', message: `Validation failed (${(validationReturn * 100).toFixed(2)}% < ${(validationThreshold * 100).toFixed(2)}% threshold) — params NOT deployed` });
        logger.info(`Auto-optimization validation failed for ${epic}: train=${(trainResult.bestReturn * 100).toFixed(2)}%, val=${(validationReturn * 100).toFixed(2)}%`);
      }

      return {
        success: true,
        reason: shouldDeploy ? 'Optimized and deployed' : 'Optimization complete but validation failed',
        epic,
        bestReturn: trainResult.bestReturn,
        validationReturn,
        paramsDeployed: shouldDeploy,
        params: shouldDeploy ? trainResult.bestParams : undefined,
        duration: Date.now() - startTime,
      };
    } catch (err) {
      logger.error(`Optimization cycle error for ${epic}: ${String(err)}`);
      return {
        success: false,
        reason: `Error: ${String(err)}`,
        epic,
        bestReturn: 0,
        validationReturn: 0,
        paramsDeployed: false,
        duration: Date.now() - startTime,
      };
    }
  }
}
