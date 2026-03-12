import type { Candle, Tick } from './candle.js';
import type { TradeSignal } from './signal.js';
import type { Position, TradeRecord } from './order.js';
import type { RiskState, RiskConfig } from './risk.js';
import type { StrategyWeight, StrategyScore } from './strategy.js';
import type { AgentDecision, AgentConfig, AgentStatus } from './agent.js';

// Server → Client messages
export type ServerMessage =
  | { type: 'candle:update'; epic: string; candle: Candle }
  | { type: 'tick:update'; epic: string; tick: Tick }
  | { type: 'indicator:update'; epic: string; indicators: IndicatorValues }
  | { type: 'signal:new'; signal: TradeSignal & { execMode?: string } }
  | { type: 'trade:executed'; trade: TradeRecord }
  | { type: 'trade:closed'; trade: TradeRecord }
  | { type: 'position:update'; positions: Position[] }
  | { type: 'account:update'; balance: number; equity: number; pnl: number }
  | { type: 'risk:update'; state: RiskState }
  | { type: 'risk:alert'; message: string }
  | { type: 'strategy:weights'; weights: StrategyWeight[] }
  | { type: 'backtest:complete'; scores: StrategyScore[] }
  | { type: 'agent:decision'; decision: AgentDecision }
  | { type: 'agent:status'; status: AgentStatus }
  | { type: 'agent:config'; config: AgentConfig };

// Client → Server messages
export type ClientMessage =
  | { type: 'subscribe'; epic: string }
  | { type: 'unsubscribe'; epic: string }
  | { type: 'focus:epic'; epic: string }
  | { type: 'risk:config'; config: RiskConfig }
  | { type: 'trading:start' }
  | { type: 'trading:stop' }
  | { type: 'backtest:run'; epic: string }
  | { type: 'agent:trigger'; epic: string }
  | { type: 'agent:config'; config: Partial<AgentConfig> };

export interface IndicatorValues {
  rsi14?: number;
  macd?: { macd: number; signal: number; histogram: number };
  bollingerBands?: { upper: number; middle: number; lower: number };
  ema9?: number;
  ema21?: number;
  ema50?: number;
  atr14?: number;
}
