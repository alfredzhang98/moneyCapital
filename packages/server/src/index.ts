import { config } from './config.js';
import { logger } from './logger.js';
import { initDatabase, closeDatabase } from './db/database.js';
import { createSession } from './api/session.js';
import { CapitalWsClient } from './api/ws-client.js';
import { MarketDataService } from './data/market-data-service.js';
import { IndicatorManager } from './indicators/indicator-manager.js';
import { RiskManager } from './risk/risk-manager.js';
import { PositionTracker } from './engine/position-tracker.js';
import { TradingEngine } from './engine/trading-engine.js';
import { BacktestRunner } from './backtest/backtest-runner.js';
import { createExpressApp } from './server/express-app.js';
import { FrontendWsServer } from './server/ws-server.js';
import { AgentScheduler } from './agent/agent-scheduler.js';
import type { AgentContext } from './agent/context-builder.js';
import { Epic } from '@capital-trader/shared';
import { getDb } from './db/database.js';

const DEFAULT_EPICS = [Epic.OIL_CRUDE, Epic.GOLD, Epic.SILVER];

const DEFAULT_WATCHLIST = [
  { epic: Epic.OIL_CRUDE, name: 'Crude Oil' },
  { epic: Epic.GOLD, name: 'Gold' },
  { epic: Epic.SILVER, name: 'Silver' },
];

async function main() {
  const modeLabel = config.capitalEnv.toUpperCase();

  logger.info('=== Capital.com CFD Trading System ===');
  logger.info(`Mode: ${modeLabel}`);

  // 1. Initialize database
  initDatabase();

  // 1.5 Seed default watchlist items (if empty)
  try {
    const db = getDb();
    const count = db.prepare('SELECT COUNT(*) as cnt FROM watchlist').get() as any;
    if (count.cnt === 0) {
      const insert = db.prepare('INSERT OR IGNORE INTO watchlist (epic, name) VALUES (?, ?)');
      for (const item of DEFAULT_WATCHLIST) {
        insert.run(item.epic, item.name);
      }
      logger.info('Seeded default watchlist items');
    }
  } catch (err) {
    logger.warn(`Could not seed watchlist: ${String(err)}`);
  }

  // 2. Initialize components
  const capitalWs = new CapitalWsClient();
  const marketData = new MarketDataService(capitalWs);
  const indicatorManager = new IndicatorManager();
  const riskManager = new RiskManager({
    riskPerTradePct: config.defaultRiskPerTrade,
    maxDailyLossPct: config.defaultMaxDailyLoss,
    maxPositions: config.defaultMaxPositions,
  });
  const positionTracker = new PositionTracker();
  positionTracker.setMarketDataService(marketData);
  const backtestRunner = new BacktestRunner();
  backtestRunner.setMarketDataService(marketData);

  // 3. Try to create Capital.com session (non-fatal)
  let apiConnected = false;
  try {
    await createSession();
    apiConnected = true;
    logger.info('Capital.com API session established');
  } catch (err) {
    logger.warn(`Could not connect to Capital.com API: ${String(err)}`);
    logger.warn('System will start in offline mode — UI available, no live data');
  }

  // 4. Fetch account info
  if (apiConnected) {
    try {
      const account = await marketData.getAccountInfo();
      logger.info(`Account: ${account?.accountName}, Balance: ${account?.balance?.balance} ${account?.currency}`);
      riskManager.resetDay(account?.balance?.balance ?? 1000);
    } catch (err) {
      logger.warn(`Could not fetch account info: ${String(err)}`);
      riskManager.resetDay(1000);
    }
  } else {
    riskManager.resetDay(1000);
  }

  // 5. Load historical data and warm up indicators (via MarketDataService)
  if (apiConnected) {
    for (const epic of DEFAULT_EPICS) {
      try {
        const now = new Date();
        const hoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
        const candles = await marketData.fetchAndCacheCandlesSafe(
          epic, 'MINUTE', hoursAgo.toISOString(), now.toISOString(), 200,
        );

        if (candles.length > 0) {
          indicatorManager.warmUp(epic, 'MINUTE', candles);
          logger.info(`Loaded ${candles.length} historical candles for ${epic}`);
        }

        // Warm up higher timeframe data for AI agent context
        const daysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const h1Candles = await marketData.fetchAndCacheCandlesSafe(epic, 'HOUR', daysAgo.toISOString(), now.toISOString(), 200);
        if (h1Candles.length > 0) indicatorManager.warmUp(epic, 'HOUR', h1Candles);
        const d1Candles = await marketData.fetchAndCacheCandlesSafe(epic, 'DAY', undefined, undefined, 60);
        if (d1Candles.length > 0) indicatorManager.warmUp(epic, 'DAY', d1Candles);
      } catch (err) {
        logger.warn(`Could not load historical data for ${epic}: ${String(err)}`);
      }
    }
  }

  // 6. Create trading engine (uses MarketDataService instead of PriceFeed)
  const engine = new TradingEngine(indicatorManager, riskManager, positionTracker, marketData);
  engine.getOrderManager().setMarketDataService(marketData);

  // 7. Run initial backtest (per-epic scoring)
  const runBacktestsForAllEpics = async () => {
    for (const epic of DEFAULT_EPICS) {
      try {
        const candles = marketData.getCandles(epic, 'MINUTE');
        if (candles.length >= 60) {
          const { BacktestEngine } = await import('./backtest/backtest-engine.js');
          const btEngine = new BacktestEngine();
          btEngine.run(epic, candles);
          const weights = backtestRunner.getStrategyWeights(epic);
          engine.getSignalProcessor().setBacktestScores(weights, epic);
        }
      } catch (err) {
        logger.warn(`Backtest failed for ${epic}: ${String(err)}`);
      }
    }
  };

  try {
    await runBacktestsForAllEpics();
  } catch (err) {
    logger.warn(`Initial backtest failed: ${String(err)}`);
  }

  // 8. Connect WS and subscribe (only if API connected)
  if (apiConnected) {
    try {
      await capitalWs.connect();
      for (const epic of DEFAULT_EPICS) {
        marketData.subscribeEpic(epic);
      }
    } catch (err) {
      logger.warn(`Could not connect Capital.com WebSocket: ${String(err)}`);
    }
  }

  // 9. Start tick polling + candle polling + trading engine
  marketData.startTickPolling();
  marketData.startCandlePolling();
  engine.start();

  // 9.5 Periodic backtest refresh every 30 minutes
  setInterval(async () => {
    try {
      await runBacktestsForAllEpics();
      logger.info('Periodic backtest refresh completed');
    } catch (err) {
      logger.warn(`Periodic backtest refresh failed: ${String(err)}`);
    }
  }, 30 * 60 * 1000);

  // 10. Initialize AI Agent Scheduler
  const agentScheduler = new AgentScheduler();
  agentScheduler.setContextProvider((requestedEpic?: string) => {
    const epic = requestedEpic ?? DEFAULT_EPICS[0];
    const candles = marketData.getCandles(epic, 'MINUTE');
    const indicators = indicatorManager.getValues(epic, 'MINUTE');
    const riskState = riskManager.getState();
    if (!riskState || candles.length === 0) return null;

    const tick = marketData.getLatestTick(epic);
    const currentPrice = tick ? { bid: tick.bid, ask: tick.ask } : null;

    // Get decision outcomes for self-awareness
    const recentDecisionOutcomes = agentScheduler.getAgent().getRecentDecisionOutcomes(10);

    // Build higher timeframe trend summaries
    const h1Indicators = indicatorManager.getValues(epic, 'HOUR' as any);
    const d1Indicators = indicatorManager.getValues(epic, 'DAY' as any);

    const buildTrendSummary = (ind: any): string | undefined => {
      if (!ind || Object.keys(ind).length === 0) return undefined;
      const parts: string[] = [];
      if (ind.rsi14 !== undefined) parts.push(`RSI=${ind.rsi14.toFixed(1)}`);
      if (ind.ema50 !== undefined && ind.ema9 !== undefined) {
        parts.push(ind.ema9 > ind.ema50 ? 'EMA9 > EMA50 (bullish)' : 'EMA9 < EMA50 (bearish)');
      }
      if (ind.macd?.histogram !== undefined) {
        parts.push(`MACD hist=${ind.macd.histogram > 0 ? '+' : ''}${ind.macd.histogram.toFixed(4)}`);
      }
      return parts.length > 0 ? parts.join(', ') : undefined;
    };

    // Count today's trades for target tracking
    let tradesToday = 0;
    try {
      const db = getDb();
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const row = db.prepare('SELECT COUNT(*) as cnt FROM trades WHERE opened_at >= ?').get(todayStart.getTime()) as any;
      tradesToday = row?.cnt ?? 0;
    } catch {}

    // Get current strategy parameters for agent awareness
    let strategyParams: Record<string, Record<string, number>> | undefined;
    try {
      const db = getDb();
      const paramRows = db.prepare(
        'SELECT strategy_id, params FROM strategy_epic_params WHERE epic = ?',
      ).all(epic) as Array<{ strategy_id: string; params: string }>;
      if (paramRows.length > 0) {
        strategyParams = {};
        for (const row of paramRows) {
          const parsed = JSON.parse(row.params || '{}');
          if (Object.keys(parsed).length > 0) strategyParams[row.strategy_id] = parsed;
        }
      }
    } catch {}

    // Get performance alerts from monitor
    const performanceAlerts = agentScheduler.getPerformanceMonitor().alerts;

    const context: AgentContext = {
      epic,
      recentCandles: candles.slice(-100),
      indicators,
      positions: positionTracker.getPositions(),
      riskState,
      recentTrades: engine.getOrderManager().getRecentTrades(10),
      strategyScores: backtestRunner.getStrategyWeights(epic),
      currentPrice,
      recentDecisionOutcomes,
      h1TrendSummary: buildTrendSummary(h1Indicators),
      d1TrendSummary: buildTrendSummary(d1Indicators),
      tradesToday,
      tradeTarget: 20,
      strategyParams: strategyParams && Object.keys(strategyParams).length > 0 ? strategyParams : undefined,
      performanceAlerts: performanceAlerts.length > 0 ? performanceAlerts : undefined,
    };
    return context;
  });

  // Wire up auto-trade deps for periodic/auto modes
  agentScheduler.setAutoTradeDeps({
    orderManager: engine.getOrderManager(),
    riskManager,
    getAccountEquity: async () => {
      const state = riskManager.getState();
      if (state.startOfDayEquity > 0) return state.startOfDayEquity + state.realizedPnL;
      return marketData.getAccountEquity();
    },
    getMarketStatus: (epic: string) => marketData.getMarketStatus(epic),
  });

  // Wire up smart trigger deps for auto mode
  agentScheduler.setSmartTriggerDeps({
    getATR: (epic: string) => indicatorManager.getValues(epic, 'MINUTE').atr14,
    getLastPrice: (epic: string) => marketData.getLatestTick(epic)?.mid,
  });

  // Forward candle:closed events to agent scheduler for smart auto-mode
  marketData.on('candle:closed', (event: { epic: string }) => {
    agentScheduler.onCandleClosed(event.epic);
  });

  agentScheduler.on('trade:executed', (trade) => {
    engine.emit('trade:executed', trade);
  });

  // Wire AI agent to trading engine for LLM trade validation
  engine.setAIAgent(agentScheduler.getAgent());

  // Wire optimization orchestrator with market data
  agentScheduler.getOrchestrator().setMarketData(marketData);

  agentScheduler.start();

  // 11. Start Express REST API
  const app = createExpressApp(engine, positionTracker, riskManager, backtestRunner, marketData, agentScheduler);

  app.get('/api/mode', (_req, res) => {
    res.json({
      mode: config.capitalEnv,
      epics: DEFAULT_EPICS,
    });
  });

  app.listen(config.serverPort, () => {
    logger.info(`REST API server listening on port ${config.serverPort}`);
  });

  // 12. Start Frontend WebSocket server
  const frontendWs = new FrontendWsServer(config.wsPort, engine, riskManager, backtestRunner, marketData);
  frontendWs.setIndicatorManager(indicatorManager);
  frontendWs.setAgentScheduler(agentScheduler);

  // Graceful shutdown
  const shutdown = () => {
    logger.info('Shutting down...');
    agentScheduler.stop();
    engine.stop();
    marketData.stop();
    capitalWs.disconnect();
    frontendWs.close();
    closeDatabase();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logger.info(`System fully initialized — ${modeLabel} mode`);
  logger.info('Open http://localhost:7321 to view the trading dashboard');
}

main().catch((err) => {
  logger.error(`Fatal error: ${String(err)}`);
  process.exit(1);
});
