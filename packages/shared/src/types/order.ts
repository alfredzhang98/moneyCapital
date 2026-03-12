export type Direction = 'BUY' | 'SELL';

export interface OrderRequest {
  epic: string;
  direction: Direction;
  size: number;
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
  profitDistance?: number;
  trailingStopDistance?: number;
  guaranteedStop?: boolean;
}

export interface WorkingOrderRequest {
  epic: string;
  direction: Direction;
  size: number;
  level: number; // trigger price
  type: 'LIMIT' | 'STOP';
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
  profitDistance?: number;
  goodTillDate?: string; // ISO date
}

export interface Position {
  dealId: string;
  epic: string;
  direction: Direction;
  size: number;
  openLevel: number;
  currentLevel: number;
  stopLevel?: number;
  profitLevel?: number;
  unrealizedPnL: number;
  createdAt: number;
}

export interface TradeRecord {
  id: string;
  dealId: string;
  epic: string;
  direction: Direction;
  size: number;
  entryPrice: number;
  exitPrice?: number;
  stopLevel?: number;
  profitLevel?: number;
  pnl?: number;
  strategyId: string;
  openedAt: number;
  closedAt?: number;
  status: 'open' | 'closed';
}
