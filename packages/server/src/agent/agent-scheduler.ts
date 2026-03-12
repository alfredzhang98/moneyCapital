import { EventEmitter } from 'events';
import type { AgentConfig, AgentDecision, TradeSignal } from '@capital-trader/shared';
import { DEFAULT_AGENT_CONFIG } from '@capital-trader/shared';
import { AIAgent } from './ai-agent.js';
import type { AgentContext } from './context-builder.js';
import type { OrderManager } from '../engine/order-manager.js';
import type { RiskManager } from '../risk/risk-manager.js';
import { PerformanceMonitor } from './performance-monitor.js';
import { OptimizationOrchestrator } from './optimization-orchestrator.js';
import { logger } from '../logger.js';

export interface AutoTradeDeps {
  orderManager: OrderManager;
  riskManager: RiskManager;
  getAccountEquity: () => Promise<number>;
  getMarketStatus: (epic: string) => string | undefined;
}

export interface SmartTriggerDeps {
  getATR: (epic: string) => number | undefined;
  getLastPrice: (epic: string) => number | undefined;
}

export class AgentScheduler extends EventEmitter {
  private agent: AIAgent;
  private config: AgentConfig;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  /** Mutex: prevents concurrent trigger() executions */
  private isTriggering = false;
  private contextProvider: ((epic?: string) => AgentContext | null) | null = null;
  private tradeDeps: AutoTradeDeps | null = null;
  private smartDeps: SmartTriggerDeps | null = null;
  /** Track last auto-trigger price per epic for smart triggering */
  private lastAutoPrice = new Map<string, number>();
  /** Minimum interval between auto triggers (3 minutes) */
  private static readonly MIN_AUTO_INTERVAL_MS = 3 * 60 * 1000;
  private lastAutoTriggerTime = 0;
  /** Performance monitoring and auto-optimization */
  private perfMonitor = new PerformanceMonitor();
  private orchestrator = new OptimizationOrchestrator();
  private isOptimizing = false;
  private perfCheckTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    super();
    this.agent = new AIAgent();
    this.config = { ...DEFAULT_AGENT_CONFIG };
  }

  setContextProvider(provider: (epic?: string) => AgentContext | null): void {
    this.contextProvider = provider;
  }

  /** Set dependencies for auto-trade execution (periodic/auto modes) */
  setAutoTradeDeps(deps: AutoTradeDeps): void {
    this.tradeDeps = deps;
  }

  /** Set dependencies for smart auto-mode triggering */
  setSmartTriggerDeps(deps: SmartTriggerDeps): void {
    this.smartDeps = deps;
  }

  /** Called on candle:closed events for smart auto-mode triggering */
  onCandleClosed(epic: string): void {
    if (!this.isRunning || this.config.triggerMode !== 'auto') return;
    if (!this.smartDeps) return;

    const now = Date.now();
    if (now - this.lastAutoTriggerTime < AgentScheduler.MIN_AUTO_INTERVAL_MS) return;

    const currentPrice = this.smartDeps.getLastPrice(epic);
    const atr = this.smartDeps.getATR(epic);
    if (!currentPrice || !atr || atr <= 0) return;

    const lastPrice = this.lastAutoPrice.get(epic);
    this.lastAutoPrice.set(epic, currentPrice);

    if (!lastPrice) return; // First candle, just record price

    const priceMove = Math.abs(currentPrice - lastPrice);
    if (priceMove > 0.5 * atr) {
      this.lastAutoTriggerTime = now;
      logger.info(`Smart auto-trigger: ${epic} moved ${priceMove.toFixed(4)} > 0.5*ATR (${(0.5 * atr).toFixed(4)})`);
      this.trigger(epic);
    }
  }

  getConfig(): AgentConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<AgentConfig>): void {
    this.config = { ...this.config, ...partial };

    // Restart timer if mode changed
    if (this.isRunning) {
      this.stop();
      this.start();
    }

    this.emit('config', this.config);
    logger.info(`Agent config updated: mode=${this.config.triggerMode}, interval=${this.config.intervalMinutes}min`);
  }

  private outcomeTimer: ReturnType<typeof setInterval> | null = null;

  start(): void {
    if (!this.config.enabled) return;
    this.isRunning = true;

    if (this.config.triggerMode === 'periodic') {
      const ms = this.config.intervalMinutes * 60 * 1000;
      this.timer = setInterval(() => this.trigger(), ms);
      logger.info(`Agent scheduler started: periodic every ${this.config.intervalMinutes}min`);
    } else if (this.config.triggerMode === 'auto') {
      // Auto mode: triggered by candle:closed via onCandleClosed() when price moves significantly
      // No fixed polling — smart trigger based on ATR-relative price movement
      logger.info('Agent scheduler started: smart auto mode (triggers on significant price movement)');
    } else {
      logger.info('Agent scheduler started: manual mode (waiting for trigger)');
    }

    // Periodically resolve pending decision outcomes (every 60s)
    this.outcomeTimer = setInterval(() => this.agent.resolvePendingOutcomes(), 60_000);

    // Performance check every 15 minutes — auto-trigger optimization if needed
    this.perfCheckTimer = setInterval(() => this.checkPerformance(), 15 * 60_000);
  }

  stop(): void {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.outcomeTimer) {
      clearInterval(this.outcomeTimer);
      this.outcomeTimer = null;
    }
    if (this.perfCheckTimer) {
      clearInterval(this.perfCheckTimer);
      this.perfCheckTimer = null;
    }
  }

  async trigger(epic?: string): Promise<AgentDecision | null> {
    if (!this.agent.isConfigured) {
      logger.warn('Agent trigger skipped: OpenAI API key not configured');
      return null;
    }

    // Concurrency mutex: prevent overlapping triggers
    if (this.isTriggering) {
      logger.info('Agent trigger skipped: another trigger is in progress');
      return null;
    }

    this.isTriggering = true;
    try {
      const context = this.contextProvider?.(epic);
      if (!context) {
        logger.warn('Agent trigger skipped: no context available');
        return null;
      }

      this.emit('status', 'thinking');
      const decision = await this.agent.makeDecision(context);

      if (decision) {
        this.emit('decision', decision);

        // Auto-execute in periodic/auto modes
        if (
          this.config.triggerMode !== 'manual' &&
          decision.action !== 'HOLD' &&
          this.tradeDeps
        ) {
          await this.executeDecision(decision);
        }
      }

      this.emit('status', this.agent.status);
      return decision;
    } finally {
      this.isTriggering = false;
    }
  }

  /** Execute an agent decision as a real trade */
  private async executeDecision(decision: AgentDecision): Promise<void> {
    if (!this.tradeDeps) return;

    const { orderManager, riskManager, getAccountEquity, getMarketStatus } = this.tradeDeps;

    // Market hours check (allow when status unknown, block when known non-tradeable)
    const status = getMarketStatus(decision.epic);
    if (status && status !== 'TRADEABLE') {
      logger.info(`Agent auto-trade skipped: ${decision.epic} market is ${status}`);
      return;
    }

    // Build a TradeSignal from the decision
    const signal: TradeSignal = {
      strategyId: 'ai-agent',
      epic: decision.epic,
      direction: decision.action as 'BUY' | 'SELL',
      entryPrice: 0, // market order
      stopPrice: decision.suggestedStop ?? 0,
      targetPrice: decision.suggestedTarget ?? 0,
      confidence: decision.confidence,
      reason: decision.reasoning,
      timestamp: decision.timestamp,
      useTrailingStop: false,
    };

    // Risk check
    const equity = await getAccountEquity();
    const riskCheck = riskManager.checkTrade(signal, equity);
    if (!riskCheck.allowed) {
      logger.info(`Agent auto-trade rejected by risk: ${riskCheck.reason}`, {
        epic: decision.epic,
      });
      return;
    }

    const size = riskManager.calculatePositionSize(signal, equity);
    if (size <= 0) {
      logger.info('Agent auto-trade: position size too small');
      return;
    }

    logger.info(`Agent auto-trading: ${decision.action} ${decision.epic} size=${size}`, {
      confidence: decision.confidence,
      mode: this.config.triggerMode,
    });

    const trade = await orderManager.executeSignal(signal, size);
    if (trade) {
      riskManager.recordTradeOpen();
      this.agent.recordDecisionOutcome(decision.id, trade.dealId, undefined, 'pending');
      this.emit('trade:executed', trade);
    }
  }

  private async autoCheck(): Promise<void> {
    // In auto mode, always trigger — the AI system prompt tells it to HOLD if uncertain
    await this.trigger();
  }

  getAgent(): AIAgent {
    return this.agent;
  }

  getStatus() {
    return this.agent.status;
  }

  getRecentDecisions(limit?: number) {
    return this.agent.getRecentDecisions(limit);
  }

  getOrchestrator(): OptimizationOrchestrator {
    return this.orchestrator;
  }

  getPerformanceMonitor(): PerformanceMonitor {
    return this.perfMonitor;
  }

  get optimizing(): boolean {
    return this.isOptimizing;
  }

  /** Evaluate recent performance and trigger auto-optimization if needed */
  private checkPerformance(): void {
    if (this.isOptimizing) return;

    const outcomes = this.agent.getRecentDecisionOutcomes(20);
    if (outcomes.length === 0) return;

    // Use the most common epic from recent outcomes
    const epicCounts = new Map<string, number>();
    for (const o of outcomes) {
      epicCounts.set(o.epic, (epicCounts.get(o.epic) ?? 0) + 1);
    }
    let topEpic = outcomes[0].epic;
    let topCount = 0;
    for (const [epic, count] of epicCounts) {
      if (count > topCount) { topEpic = epic; topCount = count; }
    }

    const trigger = this.perfMonitor.evaluate(topEpic, outcomes);
    if (!trigger?.shouldOptimize) return;

    this.isOptimizing = true;
    logger.info(`Auto-optimization triggered: ${trigger.reason}`);
    this.emit('optimization:started', trigger);

    this.orchestrator.runCycle(topEpic, trigger, (event) => {
      if (event.type === 'log') logger.info(`[AutoOpt] ${event.message}`);
    })
      .then(result => {
        this.emit('optimization:completed', result);
        logger.info(`Auto-optimization completed: ${result.reason} (${(result.duration / 1000).toFixed(0)}s)`);
      })
      .catch(err => {
        logger.error(`Auto-optimization error: ${String(err)}`);
      })
      .finally(() => {
        this.isOptimizing = false;
      });
  }
}
