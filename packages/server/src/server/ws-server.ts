import { WebSocketServer, WebSocket } from 'ws';
import type { ServerMessage, ClientMessage } from '@capital-trader/shared';
import type { TradingEngine } from '../engine/trading-engine.js';
import type { RiskManager } from '../risk/risk-manager.js';
import type { BacktestRunner } from '../backtest/backtest-runner.js';
import type { MarketDataService } from '../data/market-data-service.js';
import type { AgentScheduler } from '../agent/agent-scheduler.js';
import type { IndicatorManager } from '../indicators/indicator-manager.js';
import { getDb } from '../db/database.js';
import { logger } from '../logger.js';

export class FrontendWsServer {
  private wss: WebSocketServer;
  private clients = new Set<WebSocket>();
  private agentScheduler: AgentScheduler | null = null;
  private indicatorManager: IndicatorManager | null = null;
  private intervals: ReturnType<typeof setInterval>[] = [];

  constructor(
    port: number,
    private engine: TradingEngine,
    private riskManager: RiskManager,
    private backtestRunner: BacktestRunner,
    private marketData: MarketDataService,
  ) {
    this.wss = new WebSocketServer({ port });
    this.wss.on('error', (err) => {
      logger.error(`WebSocket server error: ${err.message}`);
    });
    this.setupServer();
    this.bindEngineEvents();
    this.startPeriodicBroadcasts();
    logger.info(`Frontend WebSocket server started on port ${port}`);
  }

  setIndicatorManager(manager: IndicatorManager): void {
    this.indicatorManager = manager;
  }

  private agentListeners: Array<{ event: string; fn: (...args: any[]) => void }> = [];

  setAgentScheduler(scheduler: AgentScheduler): void {
    // Remove old listeners to prevent accumulation
    if (this.agentScheduler) {
      for (const { event, fn } of this.agentListeners) {
        this.agentScheduler.removeListener(event, fn);
      }
    }
    this.agentScheduler = scheduler;

    const onDecision = (decision: any) => this.broadcast({ type: 'agent:decision', decision });
    const onStatus = (status: any) => this.broadcast({ type: 'agent:status', status });
    const onConfig = (config: any) => this.broadcast({ type: 'agent:config', config });

    scheduler.on('decision', onDecision);
    scheduler.on('status', onStatus);
    scheduler.on('config', onConfig);

    this.agentListeners = [
      { event: 'decision', fn: onDecision },
      { event: 'status', fn: onStatus },
      { event: 'config', fn: onConfig },
    ];
  }

  private setupServer(): void {
    this.wss.on('connection', (ws) => {
      this.clients.add(ws);
      logger.info(`Frontend client connected (${this.clients.size} total)`);

      // Push initial state to new client
      this.sendInitialState(ws);

      ws.on('message', (data) => {
        try {
          const msg: ClientMessage = JSON.parse(data.toString());
          this.handleClientMessage(msg, ws);
        } catch (err) {
          logger.error('Failed to parse client message', { error: String(err) });
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
        logger.info(`Frontend client disconnected (${this.clients.size} total)`);
      });
    });
  }

  private handleClientMessage(msg: ClientMessage, ws: WebSocket): void {
    switch (msg.type) {
      case 'subscribe':
        this.marketData.subscribeEpic(msg.epic);
        // Push current indicators for the subscribed epic
        if (this.indicatorManager) {
          try {
            const indicators = this.indicatorManager.getValues(msg.epic, 'MINUTE');
            if (indicators && Object.keys(indicators).length > 0) {
              ws.send(JSON.stringify({ type: 'indicator:update', epic: msg.epic, indicators }));
            }
          } catch {}
        }
        break;
      case 'focus:epic':
        logger.info(`Client focused epic: ${msg.epic}`);
        this.engine.setFocusedEpic(msg.epic);
        break;
      case 'risk:config':
        this.riskManager.updateConfig(msg.config);
        break;
      case 'trading:start':
        this.engine.start();
        break;
      case 'trading:stop':
        this.engine.stop();
        break;
      case 'backtest:run':
        this.backtestRunner.runForEpic(msg.epic).then((scores) => {
          this.broadcast({ type: 'backtest:complete', scores });
        });
        break;
      case 'agent:trigger':
        if (this.agentScheduler) {
          this.agentScheduler.trigger(msg.epic);
        }
        break;
      case 'agent:config':
        if (this.agentScheduler) {
          this.agentScheduler.updateConfig(msg.config);
        }
        break;
    }
  }

  private bindEngineEvents(): void {
    this.engine.on('candle:update', (data: { epic: string; candle: any }) => {
      this.broadcast({ type: 'candle:update', epic: data.epic, candle: data.candle });
    });

    this.engine.on('tick', (data: { epic: string; tick: any }) => {
      this.broadcast({ type: 'tick:update', epic: data.epic, tick: data.tick });
    });

    this.engine.on('indicator:update', (data: { epic: string; indicators: any }) => {
      this.broadcast({ type: 'indicator:update', epic: data.epic, indicators: data.indicators });
    });

    this.engine.on('signal:new', (signal: any) => {
      this.broadcast({ type: 'signal:new', signal });
    });

    this.engine.on('strategies:reset', () => {
      // Notify frontend that all strategies have been reset to disabled
      this.broadcast({ type: 'strategies:reset' } as any);
    });

    this.engine.on('trade:executed', (trade: any) => {
      this.broadcast({ type: 'trade:executed', trade });
    });

    this.engine.on('trade:failed', (data: any) => {
      this.broadcast({ type: 'trade:failed', signal: data.signal, epic: data.epic, reason: data.reason } as any);
    });

    this.engine.on('risk:update', (state: any) => {
      this.broadcast({ type: 'risk:update', state });
    });
  }

  /** Periodically broadcast position and account updates */
  private startPeriodicBroadcasts(): void {
    // Broadcast positions every 5s for near real-time P&L
    this.intervals.push(setInterval(async () => {
      if (this.clients.size === 0) return;
      try {
        const positions = this.engine.getPositionTracker().getPositions();
        this.broadcast({ type: 'position:update', positions });
      } catch {}
    }, 5_000));

    // Broadcast account info every 10s
    this.intervals.push(setInterval(async () => {
      if (this.clients.size === 0) return;
      try {
        const acc = await this.marketData.getAccountInfo();
        if (acc) {
          this.broadcast({
            type: 'account:update',
            balance: acc.balance.balance,
            equity: acc.balance.balance + acc.balance.profitLoss,
            pnl: acc.balance.profitLoss,
          });
        }
      } catch {}
    }, 10_000));
  }

  /** Get all watched epics from DB */
  private getWatchedEpics(): string[] {
    const defaults = ['OIL_CRUDE', 'GOLD', 'SILVER'];
    try {
      const db = getDb();
      const rows = db.prepare('SELECT epic FROM watchlist').all() as { epic: string }[];
      const epics = new Set(rows.map((r) => r.epic));
      for (const d of defaults) epics.add(d);
      return [...epics];
    } catch {
      return defaults;
    }
  }

  private sendInitialState(ws: WebSocket): void {
    const send = (msg: ServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    };

    // Send current risk state
    try {
      const riskState = this.riskManager.getState();
      if (riskState) send({ type: 'risk:update', state: riskState });
    } catch {}

    // Send current indicator values for all watched epics
    if (this.indicatorManager) {
      const epics = this.getWatchedEpics();
      for (const epic of epics) {
        try {
          const indicators = this.indicatorManager.getValues(epic, 'MINUTE');
          if (indicators && Object.keys(indicators).length > 0) {
            send({ type: 'indicator:update', epic, indicators });
          }
        } catch {}
      }
    }

    // Send current positions
    try {
      const positions = this.engine.getPositionTracker().getPositions();
      if (positions.length > 0) {
        send({ type: 'position:update', positions });
      }
    } catch {}

    // Send agent status
    if (this.agentScheduler) {
      try {
        send({ type: 'agent:status', status: this.agentScheduler.getStatus() });
      } catch {}
    }
  }

  private broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  close(): void {
    for (const iv of this.intervals) clearInterval(iv);
    this.intervals = [];
    this.wss.close();
  }
}
