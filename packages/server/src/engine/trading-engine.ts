import { EventEmitter } from 'events';
import type { Candle, TradeSignal, Tick, Resolution, StrategyExecMode } from '@capital-trader/shared';
import type { IStrategy, StrategyContext } from '../strategies/strategy.interface.js';
import { applyStrategyParams, extractStrategyParams } from '../strategies/strategy-params.js';
import { IndicatorManager } from '../indicators/indicator-manager.js';
import { SignalProcessor } from './signal-processor.js';
import { RiskManager } from '../risk/risk-manager.js';
import { OrderManager } from './order-manager.js';
import { PositionTracker } from './position-tracker.js';
import { PositionMonitor } from './position-monitor.js';
import type { MarketDataService } from '../data/market-data-service.js';
import type { CandleClosedEvent, TickEvent } from '../data/price-feed.js';
import type { AIAgent, LLMValidation } from '../agent/ai-agent.js';
import { getDb } from '../db/database.js';
import { logger } from '../logger.js';

// Import strategies
import { MeanReversionStrategy } from '../strategies/mean-reversion.js';
import { RsiReversalStrategy } from '../strategies/rsi-reversal.js';
import { BollingerBounceStrategy } from '../strategies/bollinger-bounce.js';
import { MacdCrossoverStrategy } from '../strategies/macd-crossover.js';
import { EmaScalpingStrategy } from '../strategies/ema-scalping.js';
import { MomentumAccelerationStrategy } from '../strategies/momentum-acceleration.js';
import { DecelerationFadeStrategy } from '../strategies/deceleration-fade.js';

export class TradingEngine extends EventEmitter {
  private strategies: IStrategy[];
  private signalProcessor: SignalProcessor;
  private orderManager: OrderManager;
  private isRunning = false;
  /** Cached exec modes from DB, refreshed periodically */
  private execModes = new Map<string, StrategyExecMode>();
  /** Per-epic exec mode override: key = "strategyId:epic" */
  private epicExecModes = new Map<string, StrategyExecMode>();
  /** Per-epic strategy params: epic → strategyId → params */
  private epicParams = new Map<string, Map<string, Record<string, any>>>();
  /** Default params for each strategy (captured at construction) */
  private strategyDefaults = new Map<string, Record<string, number>>();
  /** Optional AI agent for LLM trade validation */
  private aiAgent: AIAgent | null = null;
  /** The currently focused epic from the UI — only this epic gets auto-traded */
  private focusedEpic: string | null = null;
  /** Interval handles for cleanup on stop() */
  private intervals: ReturnType<typeof setInterval>[] = [];
  /** Position monitor for breakeven/trailing stop adjustments */
  private positionMonitor = new PositionMonitor();

  constructor(
    private indicatorManager: IndicatorManager,
    private riskManager: RiskManager,
    private positionTracker: PositionTracker,
    private marketData: MarketDataService,
  ) {
    super();

    this.strategies = [
      new MeanReversionStrategy(),
      new RsiReversalStrategy(),
      new BollingerBounceStrategy(),
      new MacdCrossoverStrategy(),
      new EmaScalpingStrategy(),
      new MomentumAccelerationStrategy(),
      new DecelerationFadeStrategy(),
    ];

    // Capture default params before any mutations
    for (const s of this.strategies) {
      this.strategyDefaults.set(s.id, extractStrategyParams(s));
    }

    this.signalProcessor = new SignalProcessor();
    this.orderManager = new OrderManager();
    this.refreshStrategyConfigs();
  }

  /** Set AI agent for LLM trade validation (fail-open if not set) */
  setAIAgent(agent: AIAgent): void {
    this.aiAgent = agent;
  }

  /** Load exec_mode and per-epic params from DB. Called on startup and after REST API config changes. */
  refreshStrategyConfigs(): void {
    try {
      const db = getDb();

      // 1. Load exec modes
      const modeRows = db.prepare('SELECT strategy_id, exec_mode FROM strategy_configs').all() as any[];
      this.execModes.clear();
      for (const row of modeRows) {
        this.execModes.set(row.strategy_id, row.exec_mode as StrategyExecMode);
      }

      // 2. Load per-epic params and exec_mode overrides
      const paramRows = db.prepare('SELECT strategy_id, epic, params, exec_mode FROM strategy_epic_params').all() as any[];
      this.epicParams.clear();
      this.epicExecModes.clear();
      for (const row of paramRows) {
        if (!this.epicParams.has(row.epic)) this.epicParams.set(row.epic, new Map());
        try {
          const params = JSON.parse(row.params || '{}');
          if (Object.keys(params).length > 0) {
            this.epicParams.get(row.epic)!.set(row.strategy_id, params);
          }
        } catch {}
        // Per-epic exec_mode override (null = inherit from strategy global setting)
        if (row.exec_mode) {
          this.epicExecModes.set(`${row.strategy_id}:${row.epic}`, row.exec_mode as StrategyExecMode);
        }
      }
    } catch {
      // DB not ready yet
    }
  }

  /** Set the currently focused epic from the UI.
   *  When switching epics, all strategies are reset to 'disabled' — user must re-enable. */
  setFocusedEpic(epic: string): void {
    if (this.focusedEpic !== epic) {
      logger.info(`Focused epic changed: ${this.focusedEpic ?? 'none'} → ${epic}`);
      this.focusedEpic = epic;

      // Reset all strategies to disabled (on first load and epic switch)
      this.resetAllStrategiesToDisabled();
    }
  }

  /** Reset all strategy exec_modes to 'disabled' (in-memory + DB) and emit event */
  private resetAllStrategiesToDisabled(): void {
    // Reset in-memory maps
    for (const key of this.execModes.keys()) {
      this.execModes.set(key, 'disabled');
    }

    // Reset DB
    try {
      const db = getDb();
      db.prepare(`UPDATE strategy_configs SET exec_mode = 'disabled', enabled = 0, updated_at = ?`).run(Date.now());
    } catch (err) {
      logger.error(`Failed to reset strategies in DB: ${String(err)}`);
    }

    logger.info('All strategies reset to disabled on epic switch');
    this.emit('strategies:reset');
  }

  /** Immediately update a strategy's exec mode in memory (called from REST API) */
  setExecMode(strategyId: string, mode: StrategyExecMode): void {
    this.execModes.set(strategyId, mode);
    logger.info(`Strategy ${strategyId} exec mode set to ${mode} (in-memory)`);
  }

  getFocusedEpic(): string | null {
    return this.focusedEpic;
  }

  /** Get the effective exec mode for a strategy, with optional per-epic override */
  getExecMode(strategyId: string, epic?: string): StrategyExecMode {
    // Check per-epic override first
    if (epic) {
      const epicMode = this.epicExecModes.get(`${strategyId}:${epic}`);
      if (epicMode) return epicMode;
    }
    return this.execModes.get(strategyId) ?? 'disabled';
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    this.marketData.on('candle:closed', (event: CandleClosedEvent) => {
      this.onCandleClosed(event);
    });

    this.marketData.on('tick', (event: TickEvent) => {
      this.emit('tick', event);

      // Position monitoring: check breakeven stops on focused epic ticks
      if (this.focusedEpic && event.epic === this.focusedEpic) {
        const positions = this.positionTracker.getPositions().filter(p => p.epic === event.epic);
        if (positions.length > 0) {
          const indicators = this.indicatorManager.getValues(event.epic, 'MINUTE');
          this.positionMonitor.checkPositions(positions, event.tick, indicators.atr14);
        }
      }
    });

    this.marketData.on('candle:update', (data: { epic: string; candle: Candle }) => {
      this.emit('candle:update', data);
    });

    // Sync positions periodically and update risk state
    this.positionTracker.startAutoSync();
    this.intervals.push(setInterval(() => {
      const unrealized = this.positionTracker.getTotalUnrealizedPnL();
      this.riskManager.updateUnrealizedPnL(unrealized);
      this.emit('risk:update', this.riskManager.getState());
    }, 10_000));

    // Strategy configs are refreshed on-demand via REST API (no polling needed)

    logger.info('Trading engine started');
  }

  stop(): void {
    this.isRunning = false;
    this.positionTracker.stopAutoSync();
    for (const iv of this.intervals) clearInterval(iv);
    this.intervals = [];
    this.marketData.removeAllListeners('candle:closed');
    this.marketData.removeAllListeners('tick');
    this.marketData.removeAllListeners('candle:update');
    logger.info('Trading engine stopped');
  }

  /** Track last processed candle timestamp per epic to prevent duplicate evaluation */
  private lastProcessedCandleTs = new Map<string, number>();
  /** Signal cooldown: prevent same strategy+epic from firing within SIGNAL_COOLDOWN_MS */
  private lastSignalTs = new Map<string, number>();
  private static readonly SIGNAL_COOLDOWN_MS = 15_000; // 15 seconds
  /** Concurrency lock: prevent overlapping onCandleClosed executions for the same epic */
  private processingEpics = new Set<string>();

  private async onCandleClosed(event: CandleClosedEvent): Promise<void> {
    if (!this.isRunning) return;

    // Concurrency guard: prevent overlapping processing for the same epic
    if (this.processingEpics.has(event.epic)) {
      return;
    }
    this.processingEpics.add(event.epic);

    try {
    const { epic, resolution, candle, candles } = event;

    // Deduplicate: skip if we already processed this exact candle
    const dedupeKey = `${epic}:${resolution}`;
    const lastTs = this.lastProcessedCandleTs.get(dedupeKey);
    if (lastTs && lastTs >= candle.timestamp) {
      return;
    }
    this.lastProcessedCandleTs.set(dedupeKey, candle.timestamp);

    // Update indicators with the closed candle
    this.indicatorManager.updateWithCandle(epic, resolution, candle);
    const indicators = this.indicatorManager.getValues(epic, resolution);

    // Emit indicator update for frontend
    this.emit('indicator:update', { epic, indicators });

    // Build strategy context
    const hourUtc = new Date().getUTCHours();
    const context: StrategyContext = {
      epic,
      candles,
      currentTick: this.marketData.getLatestTick(epic),
      indicators,
      timeOfDayUtc: hourUtc,
    };

    // Only run strategies for the focused epic — other epics only get indicators updated
    if (this.focusedEpic && epic !== this.focusedEpic) return;

    // Get per-epic params for this epic
    const epicParamMap = this.epicParams.get(epic);

    // Run strategies that are not disabled
    const signals: TradeSignal[] = [];
    const autoTradeSignals: TradeSignal[] = [];

    for (const strategy of this.strategies) {
      const mode = this.getExecMode(strategy.id, epic);
      if (mode === 'disabled') continue;

      // Reset to defaults, then apply epic-specific params
      const defaults = this.strategyDefaults.get(strategy.id);
      if (defaults) applyStrategyParams(strategy, defaults);
      const epicSpecificParams = epicParamMap?.get(strategy.id);
      if (epicSpecificParams) applyStrategyParams(strategy, epicSpecificParams);

      try {
        const signal = strategy.evaluate(context);
        if (signal) {
          // Cooldown: skip if same strategy+epic+direction fired recently (direction-aware)
          const cooldownKey = `${signal.strategyId}:${signal.epic}:${signal.direction}`;
          const lastTs = this.lastSignalTs.get(cooldownKey) ?? 0;
          const now = Date.now();
          if (now - lastTs < TradingEngine.SIGNAL_COOLDOWN_MS) {
            continue; // Still in cooldown
          }
          this.lastSignalTs.set(cooldownKey, now);

          signals.push(signal);
          this.emit('signal:new', { ...signal, execMode: mode });
          logger.info(`Signal: ${signal.strategyId} ${signal.direction} ${signal.epic}`, {
            entry: signal.entryPrice.toFixed(4),
            stop: signal.stopPrice.toFixed(4),
            target: signal.targetPrice.toFixed(4),
            confidence: signal.confidence.toFixed(2),
            mode,
          });
          if (mode === 'auto-trade' && epic === this.focusedEpic) {
            autoTradeSignals.push(signal);
          }
        }
      } catch (err) {
        logger.error(`Strategy ${strategy.id} error`, { error: String(err) });
      }
    }

    if (autoTradeSignals.length === 0) return;

    // Select best signal from auto-trade eligible signals
    const bestSignal = this.signalProcessor.selectBestSignal(autoTradeSignals, hourUtc);
    if (!bestSignal) return;

    // Market hours check (allow when status unknown, block when known non-tradeable)
    const status = this.marketData.getMarketStatus(bestSignal.epic);
    if (status && status !== 'TRADEABLE') {
      logger.info(`Trade skipped: ${bestSignal.epic} market is ${status}`, {
        strategy: bestSignal.strategyId,
      });
      return;
    }

    // Check existing positions on this epic — prevent conflicting trades
    const existingPositions = this.positionTracker.getPositions().filter(
      (p) => p.epic === bestSignal.epic,
    );
    if (existingPositions.length > 0) {
      const sameDirection = existingPositions.filter((p) => p.direction === bestSignal.direction);
      const oppositeDirection = existingPositions.filter((p) => p.direction !== bestSignal.direction);

      if (sameDirection.length >= 2) {
        // Already have 2 positions in the same direction — skip
        logger.info(`Trade skipped: already have ${sameDirection.length} ${bestSignal.direction} positions on ${bestSignal.epic}`, {
          strategy: bestSignal.strategyId,
          existingDealIds: sameDirection.map(p => p.dealId),
        });
        return;
      }

      if (oppositeDirection.length > 0) {
        // Close opposing position(s) before opening new one
        for (const pos of oppositeDirection) {
          logger.info(`Auto-closing opposite position ${pos.dealId} (${pos.direction} ${pos.epic}) before opening ${bestSignal.direction}`);
          const closed = await this.orderManager.closePosition(pos.dealId, pos.unrealizedPnL);
          if (closed) {
            this.riskManager.recordTradeClose(pos.unrealizedPnL);
            this.emit('trade:closed', {
              dealId: pos.dealId, epic: pos.epic, direction: pos.direction,
              size: pos.size, pnl: pos.unrealizedPnL, status: 'closed',
            });
          }
        }
        // Re-sync positions after closing
        await this.positionTracker.sync();
      }
    }

    // Risk check
    const accountEquity = await this.getAccountEquity();
    const riskCheck = this.riskManager.checkTrade(bestSignal, accountEquity);

    if (!riskCheck.allowed) {
      logger.info(`Trade rejected by risk manager: ${riskCheck.reason}`, {
        strategy: bestSignal.strategyId,
        epic: bestSignal.epic,
      });
      return;
    }

    // LLM double-check (fail-open with 5s timeout)
    if (this.aiAgent) {
      const tick = this.marketData.getLatestTick(bestSignal.epic);
      const currentPrice = tick?.mid ?? bestSignal.entryPrice;
      const riskState = this.riskManager.getState();
      const latestIndicators = this.indicatorManager.getValues(bestSignal.epic, resolution);

      try {
        const validationPromise = this.aiAgent.validateSignal(bestSignal, {
          epic: bestSignal.epic,
          currentPrice,
          riskState,
          indicators: latestIndicators,
        }).catch((err): LLMValidation => {
          logger.warn(`LLM validation error: ${String(err)}`);
          return { approved: true, reason: `LLM error, auto-approved` };
        });

        const validation = await Promise.race([
          validationPromise,
          new Promise<LLMValidation>((resolve) =>
            setTimeout(() => resolve({ approved: true, reason: 'LLM timeout, auto-approved' }), 5000),
          ),
        ]);

        if (!validation.approved) {
          logger.info(`Trade rejected by LLM: ${validation.reason}`, {
            strategy: bestSignal.strategyId,
            epic: bestSignal.epic,
          });
          return;
        }

        logger.info(`Trade approved by LLM: ${validation.reason}`, {
          strategy: bestSignal.strategyId,
        });
      } catch (err) {
        logger.warn(`LLM validation failed, proceeding with trade: ${String(err)}`);
      }
    }

    // Calculate position size
    const size = this.riskManager.calculatePositionSize(bestSignal, accountEquity);
    if (size <= 0) {
      logger.info('Position size too small, skipping trade');
      return;
    }

    // Execute!
    const trade = await this.orderManager.executeSignal(bestSignal, size);
    if (trade) {
      this.riskManager.recordTradeOpen();
      this.emit('trade:executed', trade);
      // Immediately sync positions after trade execution
      this.positionTracker.sync().catch(() => {});
    } else {
      // Notify UI that auto-trade execution failed
      this.emit('trade:failed', {
        signal: bestSignal,
        epic: bestSignal.epic,
        reason: `Order execution failed for ${bestSignal.direction} ${bestSignal.epic}`,
      });
    }
    } finally {
      this.processingEpics.delete(event.epic);
    }
  }

  private async getAccountEquity(): Promise<number> {
    const state = this.riskManager.getState();
    if (state.startOfDayEquity > 0) {
      return state.startOfDayEquity + state.realizedPnL;
    }
    return this.marketData.getAccountEquity();
  }

  getSignalProcessor(): SignalProcessor {
    return this.signalProcessor;
  }

  getOrderManager(): OrderManager {
    return this.orderManager;
  }

  getStrategies(): IStrategy[] {
    return this.strategies;
  }

  /** Get cached market status for an epic (delegates to MarketDataService) */
  getMarketStatus(epic: string): string | undefined {
    return this.marketData.getMarketStatus(epic);
  }

  /** Get latest tick for an epic (delegates to MarketDataService) */
  getLatestTick(epic: string): Tick | undefined {
    return this.marketData.getLatestTick(epic);
  }

  /** Get the MarketDataService instance */
  getMarketDataService(): MarketDataService {
    return this.marketData;
  }

  getRiskManager(): RiskManager {
    return this.riskManager;
  }

  getPositionTracker(): PositionTracker {
    return this.positionTracker;
  }
}
