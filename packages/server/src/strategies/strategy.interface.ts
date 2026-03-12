import type { Candle, Tick, IndicatorValues, TradeSignal, StrategyId } from '@capital-trader/shared';

export interface StrategyContext {
  epic: string;
  candles: Candle[];           // Closed candles, newest last
  currentTick?: Tick;          // Latest bid/ask (for intra-candle strategies)
  indicators: IndicatorValues;
  timeOfDayUtc: number;        // Current hour in UTC (0-23)
}

export interface IStrategy {
  readonly id: StrategyId;
  readonly name: string;
  evaluate(context: StrategyContext): TradeSignal | null;
}
