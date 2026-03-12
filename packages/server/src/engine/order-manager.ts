import { v4 as uuid } from 'uuid';
import type { TradeSignal, TradeRecord } from '@capital-trader/shared';
import type { MarketDataService } from '../data/market-data-service.js';
import * as api from '../api/rest-client.js';
import { logger } from '../logger.js';
import { getDb } from '../db/database.js';

export class OrderManager {
  private marketData: MarketDataService | null = null;

  setMarketDataService(service: MarketDataService): void {
    this.marketData = service;
  }

  async executeSignal(signal: TradeSignal, size: number): Promise<TradeRecord | null> {
    try {
      // Fetch minimum stop distance (cached via MarketDataService, or direct API fallback)
      let minDist = this.marketData
        ? await this.marketData.getMinStopDistance(signal.epic)
        : await api.getMinStopDistance(signal.epic);
      // Safety fallback: if API returned 0, use 0.5% of price as minimum
      if (minDist <= 0) {
        minDist = signal.entryPrice * 0.005;
        logger.warn(`minStopDistance is 0 for ${signal.epic}, using fallback: ${minDist.toFixed(4)}`);
      }

      const clamped = api.clampStopLevels(
        signal.direction,
        signal.entryPrice,
        signal.stopPrice,
        signal.targetPrice,
        minDist,
      );

      // Final safety check: stop must be on the correct side of entry
      if (signal.direction === 'BUY' && clamped.stopLevel !== undefined && clamped.stopLevel >= signal.entryPrice) {
        logger.error(`BUY stop ${clamped.stopLevel} >= entry ${signal.entryPrice} after clamping, aborting order`);
        return null;
      }
      if (signal.direction === 'SELL' && clamped.stopLevel !== undefined && clamped.stopLevel <= signal.entryPrice) {
        logger.error(`SELL stop ${clamped.stopLevel} <= entry ${signal.entryPrice} after clamping, aborting order`);
        return null;
      }

      logger.info(`Placing ${signal.direction} order: ${signal.epic} size=${size}`, {
        stop: clamped.stopLevel,
        target: clamped.profitLevel,
        strategy: signal.strategyId,
        minDist,
      });

      const body: api.CreatePositionBody = {
        epic: signal.epic,
        direction: signal.direction,
        size,
        stopLevel: clamped.stopLevel,
        profitLevel: clamped.profitLevel,
        guaranteedStop: false,
      };

      if (signal.useTrailingStop) {
        const trailingDist = Math.abs(signal.entryPrice - (clamped.stopLevel ?? signal.stopPrice));
        body.trailingStopDistance = Math.max(trailingDist, minDist);
        delete body.stopLevel;
        body.stopDistance = Math.max(trailingDist, minDist);
      }

      const result = await api.createPosition(body);
      let dealId = result.dealReference;
      let confirmedEntryPrice = signal.entryPrice;

      // Retry deal confirmation up to 3 times (Capital.com may delay confirmation)
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const confirmation = await api.getDealConfirmation(result.dealReference);
          if (confirmation.dealStatus === 'REJECTED') {
            logger.error(`Order REJECTED: ${confirmation.reason ?? 'unknown reason'}`, {
              epic: signal.epic, dealReference: result.dealReference,
            });
            return null;
          }
          dealId = confirmation.dealId;
          if (confirmation.level) confirmedEntryPrice = confirmation.level;
          break;
        } catch {
          if (attempt < 3) {
            await new Promise(r => setTimeout(r, 1000));
          } else {
            logger.warn(`Deal confirmation failed after 3 attempts, using dealReference: ${result.dealReference}`);
          }
        }
      }

      const trade: TradeRecord = {
        id: uuid(),
        dealId,
        epic: signal.epic,
        direction: signal.direction,
        size,
        entryPrice: confirmedEntryPrice,
        stopLevel: clamped.stopLevel ?? signal.stopPrice,
        profitLevel: clamped.profitLevel ?? signal.targetPrice,
        strategyId: signal.strategyId,
        openedAt: Date.now(),
        status: 'open',
      };

      this.saveTrade(trade);

      logger.info(`Order executed: ${trade.dealId}`, {
        epic: trade.epic,
        direction: trade.direction,
        size: trade.size,
        strategy: trade.strategyId,
      });

      return trade;
    } catch (err) {
      const errStr = String(err);
      if (errStr.includes('currently closed') || errStr.includes('MARKET_CLOSED')) {
        logger.info(`Order skipped (market closed): ${signal.epic}`, {
          strategy: signal.strategyId,
        });
      } else {
        logger.error(`Order execution failed: ${errStr}`, {
          epic: signal.epic,
          direction: signal.direction,
          strategy: signal.strategyId,
        });
      }
      return null;
    }
  }

  async closePosition(dealId: string, pnl?: number): Promise<boolean> {
    try {
      const result = await api.closePosition(dealId);

      // Try to capture exit price from deal confirmation
      let exitPrice: number | null = null;
      try {
        if (result.dealReference) {
          const confirmation = await api.getDealConfirmation(result.dealReference);
          if (confirmation.level) exitPrice = confirmation.level;
          if (confirmation.profit !== undefined) pnl = confirmation.profit;
        }
      } catch {
        // Exit price capture is best-effort
      }

      const db = getDb();
      db.prepare(`
        UPDATE trades SET status = 'closed', closed_at = ?, pnl = ?, exit_price = ?
        WHERE deal_id = ?
      `).run(Date.now(), pnl ?? null, exitPrice, dealId);

      logger.info(`Position closed: ${dealId}, PnL: ${pnl?.toFixed(2) ?? 'unknown'}, exitPrice: ${exitPrice ?? 'unknown'}`);
      return true;
    } catch (err) {
      logger.error(`Failed to close position ${dealId}: ${String(err)}`);
      return false;
    }
  }

  private saveTrade(trade: TradeRecord): void {
    try {
      const db = getDb();
      db.prepare(`
        INSERT INTO trades (id, deal_id, epic, direction, size, entry_price, stop_level, profit_level, strategy_id, opened_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        trade.id,
        trade.dealId,
        trade.epic,
        trade.direction,
        trade.size,
        trade.entryPrice,
        trade.stopLevel ?? null,
        trade.profitLevel ?? null,
        trade.strategyId,
        trade.openedAt,
        trade.status,
      );
    } catch (err) {
      logger.error(`Failed to save trade: ${String(err)}`);
    }
  }

  getRecentTrades(limit = 50): TradeRecord[] {
    try {
      const db = getDb();
      const rows = db.prepare(`
        SELECT * FROM trades ORDER BY opened_at DESC LIMIT ?
      `).all(limit) as any[];

      return rows.map((r) => ({
        id: r.id,
        dealId: r.deal_id,
        epic: r.epic,
        direction: r.direction,
        size: r.size,
        entryPrice: r.entry_price,
        exitPrice: r.exit_price ?? undefined,
        stopLevel: r.stop_level ?? undefined,
        profitLevel: r.profit_level ?? undefined,
        pnl: r.pnl ?? undefined,
        strategyId: r.strategy_id,
        openedAt: r.opened_at,
        closedAt: r.closed_at ?? undefined,
        status: r.status,
      }));
    } catch {
      return [];
    }
  }
}
