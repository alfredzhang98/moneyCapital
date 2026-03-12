import { create } from 'zustand';
import type {
  Candle, Tick, IndicatorValues, TradeSignal,
  Position, TradeRecord, RiskState, StrategyWeight, StrategyScore,
  AgentDecision, AgentStatus,
} from '@capital-trader/shared';

// Pre-filled trade suggestion from strategy signal or AI agent
export interface SuggestedTrade {
  epic: string;
  direction: 'BUY' | 'SELL';
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  size?: number;
  source: string; // strategy id or 'agent'
  reason?: string;
  timestamp: number;
}

interface MarketState {
  // Market data
  candles: Map<string, Candle[]>; // keyed by epic
  currentTick: Map<string, Tick>;
  indicators: Map<string, IndicatorValues>;

  // Signals and trades
  signals: TradeSignal[];
  trades: TradeRecord[];
  positions: Position[];

  // Risk
  riskState: RiskState | null;
  strategyWeights: StrategyWeight[];
  backtestScores: StrategyScore[];

  // Account
  account: { balance: number; equity: number; pnl: number } | null;

  // Agent
  agentDecisions: AgentDecision[];
  agentStatus: AgentStatus;

  // Suggested trade (auto-fill manual trade panel)
  suggestedTrade: SuggestedTrade | null;

  // Actions
  addCandle: (epic: string, candle: Candle) => void;
  updateTick: (epic: string, tick: Tick) => void;
  updateIndicators: (epic: string, indicators: IndicatorValues) => void;
  addSignal: (signal: TradeSignal) => void;
  addTrade: (trade: TradeRecord) => void;
  updatePositions: (positions: Position[]) => void;
  updateRiskState: (state: RiskState) => void;
  updateStrategyWeights: (weights: StrategyWeight[]) => void;
  setBacktestScores: (scores: StrategyScore[]) => void;
  updateAccount: (account: { balance: number; equity: number; pnl: number }) => void;
  setCandles: (epic: string, candles: Candle[]) => void;
  addAgentDecision: (decision: AgentDecision) => void;
  setAgentStatus: (status: AgentStatus) => void;
  setSuggestedTrade: (trade: SuggestedTrade | null) => void;
}

export const useMarketStore = create<MarketState>((set) => ({
  candles: new Map(),
  currentTick: new Map(),
  indicators: new Map(),
  signals: [],
  trades: [],
  positions: [],
  riskState: null,
  strategyWeights: [],
  backtestScores: [],
  account: null,
  agentDecisions: [],
  agentStatus: 'idle' as AgentStatus,
  suggestedTrade: null,

  addCandle: (epic, candle) =>
    set((state) => {
      const newCandles = new Map(state.candles);
      const arr = [...(newCandles.get(epic) ?? [])];
      // Update last candle if same timestamp, otherwise push
      if (arr.length > 0 && arr[arr.length - 1].timestamp === candle.timestamp) {
        arr[arr.length - 1] = candle;
      } else {
        arr.push(candle);
        if (arr.length > 500) arr.shift();
      }
      newCandles.set(epic, arr);
      return { candles: newCandles };
    }),

  updateTick: (epic, tick) =>
    set((state) => {
      const newTicks = new Map(state.currentTick);
      newTicks.set(epic, tick);
      return { currentTick: newTicks };
    }),

  updateIndicators: (epic, indicators) =>
    set((state) => {
      const newInd = new Map(state.indicators);
      newInd.set(epic, indicators);
      return { indicators: newInd };
    }),

  addSignal: (signal) =>
    set((state) => {
      // Deduplicate: skip if same strategy+epic+direction within 5s
      const dominated = state.signals.some(
        (s) =>
          s.strategyId === signal.strategyId &&
          s.epic === signal.epic &&
          s.direction === signal.direction &&
          Math.abs(s.timestamp - signal.timestamp) < 5000,
      );
      if (dominated) return state;
      return { signals: [...state.signals.slice(-99), signal] };
    }),

  addTrade: (trade) =>
    set((state) => ({
      trades: [trade, ...state.trades.slice(0, 99)],
    })),

  updatePositions: (positions) => set({ positions }),

  updateRiskState: (riskState) => set({ riskState }),

  updateStrategyWeights: (strategyWeights) => set({ strategyWeights }),

  setBacktestScores: (backtestScores) => set({ backtestScores }),

  updateAccount: (account) => set({ account }),

  setCandles: (epic, candles) =>
    set((state) => {
      const newCandles = new Map(state.candles);
      newCandles.set(epic, candles);
      return { candles: newCandles };
    }),

  addAgentDecision: (decision) =>
    set((state) => ({
      agentDecisions: [decision, ...state.agentDecisions.slice(0, 49)],
    })),

  setAgentStatus: (agentStatus) => set({ agentStatus }),
  setSuggestedTrade: (suggestedTrade) => set({ suggestedTrade }),
}));
