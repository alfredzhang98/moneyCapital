import type { Direction } from './order.js';

export interface TradeSignal {
  strategyId: string;
  epic: string;
  direction: Direction;
  confidence: number; // 0-1
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  useTrailingStop: boolean;
  reason: string;
  timestamp: number;
}
