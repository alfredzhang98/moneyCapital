import type { Direction } from '@capital-trader/shared';

interface VirtualPosition {
  id: number;
  epic: string;
  direction: Direction;
  size: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  strategyId: string;
  signalMeta?: {
    signalEntry?: number;
    signalStop?: number;
    signalTarget?: number;
    confidence?: number;
    reason?: string;
    timestamp?: number;
  };
}

interface VirtualTradeResult {
  strategyId: string;
  epic: string;
  direction: Direction;
  entryPrice: number;
  exitPrice: number;
  size: number;
  pnl: number;
  won: boolean;
  /** Signal details captured at open time */
  signalEntry?: number;
  signalStop?: number;
  signalTarget?: number;
  signalConfidence?: number;
  signalReason?: string;
  openTimestamp?: number;
  closeTimestamp?: number;
}

export class VirtualAccount {
  private balance: number;
  private startBalance: number;
  private positions: VirtualPosition[] = [];
  private trades: VirtualTradeResult[] = [];
  private nextId = 1;
  private peakBalance: number;
  private maxDrawdown = 0;

  constructor(
    initialBalance: number,
    private spread: number = 0,
  ) {
    this.balance = initialBalance;
    this.startBalance = initialBalance;
    this.peakBalance = initialBalance;
  }

  openPosition(
    epic: string,
    direction: Direction,
    size: number,
    price: number,
    stopPrice: number,
    targetPrice: number,
    strategyId: string,
    signalMeta?: {
      signalEntry?: number;
      signalStop?: number;
      signalTarget?: number;
      confidence?: number;
      reason?: string;
      timestamp?: number;
    },
  ): void {
    // Apply spread to entry
    const entryPrice = direction === 'BUY'
      ? price + this.spread / 2
      : price - this.spread / 2;

    this.positions.push({
      id: this.nextId++,
      epic,
      direction,
      size,
      entryPrice,
      stopPrice,
      targetPrice,
      strategyId,
      signalMeta,
    });
  }

  /**
   * Check if any positions hit stop or target using the candle's high/low.
   */
  processCandle(epic: string, high: number, low: number, close: number): void {
    const toClose: VirtualPosition[] = [];

    for (const pos of this.positions) {
      if (pos.epic !== epic) continue;

      if (pos.direction === 'BUY') {
        // Check stop-loss (hit the low)
        if (low <= pos.stopPrice) {
          this.closeTrade(pos, pos.stopPrice);
          toClose.push(pos);
        }
        // Check take-profit (hit the high)
        else if (high >= pos.targetPrice) {
          this.closeTrade(pos, pos.targetPrice);
          toClose.push(pos);
        }
      } else {
        // SELL
        if (high >= pos.stopPrice) {
          this.closeTrade(pos, pos.stopPrice);
          toClose.push(pos);
        } else if (low <= pos.targetPrice) {
          this.closeTrade(pos, pos.targetPrice);
          toClose.push(pos);
        }
      }
    }

    this.positions = this.positions.filter((p) => !toClose.includes(p));
  }

  private closeTrade(pos: VirtualPosition, exitPrice: number): void {
    // Apply spread to exit
    const adjExit = pos.direction === 'BUY'
      ? exitPrice - this.spread / 2
      : exitPrice + this.spread / 2;

    const pnl = pos.direction === 'BUY'
      ? (adjExit - pos.entryPrice) * pos.size
      : (pos.entryPrice - adjExit) * pos.size;

    this.balance += pnl;

    // Track drawdown
    if (this.balance > this.peakBalance) {
      this.peakBalance = this.balance;
    }
    const dd = this.peakBalance > 0 ? (this.peakBalance - this.balance) / this.peakBalance : 0;
    if (dd > this.maxDrawdown) {
      this.maxDrawdown = dd;
    }

    this.trades.push({
      strategyId: pos.strategyId,
      epic: pos.epic,
      direction: pos.direction,
      entryPrice: pos.entryPrice,
      exitPrice: adjExit,
      size: pos.size,
      pnl,
      won: pnl > 0,
      signalEntry: pos.signalMeta?.signalEntry,
      signalStop: pos.signalMeta?.signalStop,
      signalTarget: pos.signalMeta?.signalTarget,
      signalConfidence: pos.signalMeta?.confidence,
      signalReason: pos.signalMeta?.reason,
      openTimestamp: pos.signalMeta?.timestamp,
      closeTimestamp: Date.now(),
    });
  }

  getBalance(): number {
    return this.balance;
  }

  getTrades(): VirtualTradeResult[] {
    return this.trades;
  }

  getTradesByStrategy(strategyId: string): VirtualTradeResult[] {
    return this.trades.filter((t) => t.strategyId === strategyId);
  }

  getMaxDrawdown(): number {
    return this.maxDrawdown;
  }

  getOpenPositionCount(): number {
    return this.positions.length;
  }

  reset(): void {
    this.balance = this.startBalance;
    this.peakBalance = this.startBalance;
    this.maxDrawdown = 0;
    this.positions = [];
    this.trades = [];
    this.nextId = 1;
  }
}
