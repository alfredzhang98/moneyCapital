import type { Resolution } from './types/candle.js';

export const DEFAULT_RESOLUTION: Resolution = 'MINUTE';
export const CANDLE_BUFFER_SIZE = 500;

// Volatile time windows (UTC hours) where mean-reversion is favored
export const VOLATILE_WINDOWS = [
  { start: 22, end: 1 },   // UK midnight / market open
  { start: 13, end: 15 },  // US market open (London time)
];

// Strategy weight multipliers during volatile windows
export const VOLATILE_MEAN_REVERSION_MULT = 1.2;
export const VOLATILE_TREND_MULT = 0.8;

// Backtest scoring weights
export const SCORE_WEIGHTS = {
  winRate: 0.3,
  profitFactor: 0.3,
  sharpeRatio: 0.2,
  maxDrawdown: 0.2, // weight for (1 - maxDrawdown)
};

// Strategy selection composite weights
export const STRATEGY_SELECTION = {
  backtestWeight: 0.4,
  signalWeight: 0.6,
};
