/** Built-in strategy IDs */
export type BuiltinStrategyId =
  | 'mean-reversion'
  | 'rsi-reversal'
  | 'bollinger-bounce'
  | 'macd-crossover'
  | 'ema-scalping'
  | 'momentum-acceleration'
  | 'deceleration-fade';

/** Strategy ID — includes built-in + any custom string IDs */
export type StrategyId = BuiltinStrategyId | (string & {});

export interface StrategyScore {
  strategyId: StrategyId;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  totalTrades: number;
  compositeScore: number;
  date: string; // ISO date
  epic: string;
}

export interface StrategyWeight {
  strategyId: StrategyId;
  backtestScore: number;
  currentWeight: number;
}

export type StrategyExecMode = 'disabled' | 'signal-only' | 'auto-trade';
