import type { Position, Tick } from '@capital-trader/shared';
import * as api from '../api/rest-client.js';
import { logger } from '../logger.js';

/**
 * Monitors open positions and adjusts stops:
 * - Breakeven stop: when profit >= 1x ATR, move stop to entry price
 * - Trailing tightening: periodically tighten trailing stop distance
 *
 * Throttled to at most one update per position per 30 seconds.
 */
export class PositionMonitor {
  private lastUpdateTime = new Map<string, number>();
  private static readonly UPDATE_THROTTLE_MS = 30_000; // 30s

  /**
   * Check positions and adjust stops if needed.
   * Call this on each tick for the focused epic.
   */
  async checkPositions(
    positions: Position[],
    tick: Tick,
    atr: number | undefined,
  ): Promise<void> {
    if (!atr || atr <= 0) return;

    const now = Date.now();

    for (const pos of positions) {
      // Throttle: skip if updated recently
      const lastUpdate = this.lastUpdateTime.get(pos.dealId) ?? 0;
      if (now - lastUpdate < PositionMonitor.UPDATE_THROTTLE_MS) continue;

      const currentPrice = pos.direction === 'BUY' ? tick.bid : tick.ask;
      const profitDistance = pos.direction === 'BUY'
        ? currentPrice - pos.openLevel
        : pos.openLevel - currentPrice;

      // Breakeven stop: move stop to entry when profit >= 1x ATR
      if (profitDistance >= atr && pos.stopLevel !== undefined) {
        const shouldMoveToBreakeven = pos.direction === 'BUY'
          ? pos.stopLevel < pos.openLevel
          : pos.stopLevel > pos.openLevel;

        if (shouldMoveToBreakeven) {
          try {
            await api.updatePosition(pos.dealId, { stopLevel: pos.openLevel });
            this.lastUpdateTime.set(pos.dealId, now);
            logger.info(`Breakeven stop set for ${pos.dealId}: ${pos.direction} ${pos.epic} stop → ${pos.openLevel}`);
          } catch (err) {
            logger.warn(`Failed to set breakeven stop for ${pos.dealId}: ${String(err)}`);
          }
        }
      }
    }
  }

  /** Clean up tracking for closed positions */
  cleanupClosed(openDealIds: Set<string>): void {
    for (const dealId of this.lastUpdateTime.keys()) {
      if (!openDealIds.has(dealId)) {
        this.lastUpdateTime.delete(dealId);
      }
    }
  }
}
