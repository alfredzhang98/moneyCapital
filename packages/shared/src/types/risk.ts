export interface RiskConfig {
  riskPerTradePct: number;      // default 1%
  maxDailyLossPct: number;      // default 5%
  maxPositions: number;         // default 3
  minRewardToRisk: number;      // default 1.0
  maxLeverageUtilPct: number;   // default 50%
  cooldownAfterLossMs: number;  // default 60000 (60s)
}

export interface RiskState {
  startOfDayEquity: number;
  realizedPnL: number;
  unrealizedPnL: number;
  currentDrawdownPct: number;
  openPositions: number;
  isTradingHalted: boolean;
  lastLossTime: number | null;
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  riskPerTradePct: 1,
  maxDailyLossPct: 5,
  maxPositions: 5,
  minRewardToRisk: 0.8,
  maxLeverageUtilPct: 50,
  cooldownAfterLossMs: 15_000,
};
