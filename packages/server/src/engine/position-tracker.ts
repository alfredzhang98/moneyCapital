import { EventEmitter } from 'events';
import type { Position } from '@capital-trader/shared';
import type { MarketDataService } from '../data/market-data-service.js';
import { logger } from '../logger.js';

/**
 * Periodically syncs position state with Capital.com API.
 * Emits 'positions:updated' after each successful sync.
 */
export class PositionTracker extends EventEmitter {
  private positions: Position[] = [];
  private syncInterval: ReturnType<typeof setInterval> | null = null;
  private marketData: MarketDataService | null = null;

  setMarketDataService(service: MarketDataService): void {
    this.marketData = service;
  }

  async sync(): Promise<Position[]> {
    if (!this.marketData) return this.positions;
    try {
      const response = await this.marketData.getPositions();
      this.positions = response.positions.map((p: any) => ({
        dealId: p.position.dealId,
        epic: p.market.epic,
        direction: p.position.direction,
        size: p.position.size,
        openLevel: p.position.level,
        currentLevel: (p.market.bid + p.market.offer) / 2,
        stopLevel: p.position.stopLevel,
        profitLevel: p.position.profitLevel,
        unrealizedPnL: this.calcPnL(
          p.position.direction, p.position.level,
          (p.market.bid + p.market.offer) / 2, p.position.size,
        ),
        createdAt: new Date(p.position.createdDateUTC).getTime(),
      }));
      this.emit('positions:updated', this.positions);
      return this.positions;
    } catch (err) {
      logger.error(`Position sync failed: ${String(err)}`);
      return this.positions;
    }
  }

  private calcPnL(direction: string, openLevel: number, currentLevel: number, size: number): number {
    return direction === 'BUY'
      ? (currentLevel - openLevel) * size
      : (openLevel - currentLevel) * size;
  }

  startAutoSync(intervalMs = 10_000): void {
    this.stopAutoSync();
    this.sync();
    this.syncInterval = setInterval(() => this.sync(), intervalMs);
  }

  stopAutoSync(): void {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
  }

  getPositions(): Position[] { return [...this.positions]; }
  getTotalUnrealizedPnL(): number { return this.positions.reduce((sum, p) => sum + p.unrealizedPnL, 0); }
  getPositionCount(): number { return this.positions.length; }
}
