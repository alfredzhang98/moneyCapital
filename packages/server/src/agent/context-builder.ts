import type { Candle, IndicatorValues, Position, TradeRecord, RiskState, StrategyWeight, TradeSignal } from '@capital-trader/shared';

export interface DecisionOutcome {
  action: string;
  epic: string;
  confidence: number;
  outcomePnl: number;
  outcomeStatus: string;
  timestamp: number;
}

export interface AgentContext {
  epic: string;
  recentCandles: Candle[];
  indicators: IndicatorValues;
  positions: Position[];
  riskState: RiskState;
  recentTrades: TradeRecord[];
  strategyScores: StrategyWeight[];
  currentPrice: { bid: number; ask: number } | null;
  /** Recent decision outcomes for self-awareness */
  recentDecisionOutcomes?: DecisionOutcome[];
  /** Higher timeframe trend summaries */
  h1TrendSummary?: string;
  d1TrendSummary?: string;
  /** Today's trade count and target */
  tradesToday?: number;
  tradeTarget?: number;
  /** Current active strategy parameters (agent can understand why strategies fire) */
  strategyParams?: Record<string, Record<string, number>>;
  /** Performance degradation alerts */
  performanceAlerts?: string[];
}

export function buildPrompt(ctx: AgentContext): string {
  const { epic, recentCandles, indicators, positions, riskState, recentTrades, strategyScores, currentPrice } = ctx;

  const lastN = recentCandles.slice(-50);
  const candlesSummary = lastN.map((c) =>
    `${new Date(c.timestamp).toISOString().slice(11, 19)} O:${c.open.toFixed(2)} H:${c.high.toFixed(2)} L:${c.low.toFixed(2)} C:${c.close.toFixed(2)} V:${c.volume}`
  ).join('\n');

  // Format indicators as a structured table for better LLM comprehension
  const indicatorRows: string[] = [];
  indicatorRows.push('| Indicator | Value | Signal |');
  indicatorRows.push('|-----------|-------|--------|');
  if (indicators.rsi14 !== undefined) {
    const rsiSignal = indicators.rsi14 < 30 ? 'Oversold' : indicators.rsi14 > 70 ? 'Overbought' : 'Neutral';
    indicatorRows.push(`| RSI(14) | ${indicators.rsi14.toFixed(1)} | ${rsiSignal} |`);
  }
  if (indicators.macd) {
    const macdSignal = indicators.macd.histogram > 0 ? 'Bullish' : 'Bearish';
    indicatorRows.push(`| MACD | ${indicators.macd.macd.toFixed(4)} | ${macdSignal} |`);
    indicatorRows.push(`| MACD Signal | ${indicators.macd.signal.toFixed(4)} | Hist: ${indicators.macd.histogram.toFixed(4)} |`);
  }
  if (indicators.bollingerBands) {
    const bb = indicators.bollingerBands;
    const price = currentPrice ? (currentPrice.bid + currentPrice.ask) / 2 : 0;
    const bbSignal = price > 0 ? (price > bb.upper ? 'Above Upper' : price < bb.lower ? 'Below Lower' : 'Within Bands') : '';
    indicatorRows.push(`| BB Upper | ${bb.upper.toFixed(2)} | ${bbSignal} |`);
    indicatorRows.push(`| BB Mid | ${bb.middle.toFixed(2)} | |`);
    indicatorRows.push(`| BB Lower | ${bb.lower.toFixed(2)} | |`);
  }
  if (indicators.ema9 !== undefined) indicatorRows.push(`| EMA(9) | ${indicators.ema9.toFixed(2)} | |`);
  if (indicators.ema21 !== undefined) indicatorRows.push(`| EMA(21) | ${indicators.ema21.toFixed(2)} | |`);
  if (indicators.ema50 !== undefined) indicatorRows.push(`| EMA(50) | ${indicators.ema50.toFixed(2)} | |`);
  if (indicators.atr14 !== undefined) indicatorRows.push(`| ATR(14) | ${indicators.atr14.toFixed(4)} | |`);
  const indicatorsSummary = indicatorRows.join('\n');

  const positionsSummary = positions.length > 0
    ? positions.map((p) => `${p.epic} ${p.direction} size=${p.size} entry=${p.openLevel} pnl=${p.unrealizedPnL.toFixed(2)}`).join('\n')
    : 'No open positions';

  const tradesSummary = recentTrades.slice(0, 5).map((t) =>
    `${t.epic} ${t.direction} ${t.status} entry=${t.entryPrice} pnl=${t.pnl?.toFixed(2) ?? 'open'} strategy=${t.strategyId}`
  ).join('\n') || 'No recent trades';

  const scoresSummary = strategyScores
    .sort((a, b) => b.backtestScore - a.backtestScore)
    .map((s) => `${s.strategyId}: score=${(s.backtestScore * 100).toFixed(1)}% weight=${(s.currentWeight * 100).toFixed(0)}%`)
    .join('\n') || 'No backtest data';

  // Decision track record
  let decisionTrackRecord = '';
  if (ctx.recentDecisionOutcomes && ctx.recentDecisionOutcomes.length > 0) {
    const outcomes = ctx.recentDecisionOutcomes;
    const wins = outcomes.filter(o => o.outcomeStatus === 'won').length;
    const avgPnl = outcomes.reduce((s, o) => s + o.outcomePnl, 0) / outcomes.length;
    const lines = outcomes.map(o => {
      const ago = Math.round((Date.now() - o.timestamp) / 60_000);
      const agoStr = ago < 60 ? `${ago}m ago` : `${Math.round(ago / 60)}h ago`;
      const result = o.outcomeStatus === 'won' ? `WON +${o.outcomePnl.toFixed(2)}` : `LOST ${o.outcomePnl.toFixed(2)}`;
      return `${o.action} ${o.epic} conf=${o.confidence.toFixed(2)} → ${result} (${agoStr})`;
    });
    decisionTrackRecord = `\n## Your Recent Decision Track Record
${lines.join('\n')}
Win Rate: ${(wins / outcomes.length * 100).toFixed(0)}%, Avg P&L: ${avgPnl >= 0 ? '+' : ''}${avgPnl.toFixed(2)}`;
  }

  // Higher timeframe trend
  let trendSection = '';
  if (ctx.h1TrendSummary || ctx.d1TrendSummary) {
    trendSection = '\n## Higher Timeframe Trends';
    if (ctx.h1TrendSummary) trendSection += `\nH1: ${ctx.h1TrendSummary}`;
    if (ctx.d1TrendSummary) trendSection += `\nD1: ${ctx.d1TrendSummary}`;
  }

  // Trade target info
  let tradeTargetSection = '';
  if (ctx.tradeTarget !== undefined && ctx.tradesToday !== undefined) {
    const remaining = Math.max(0, ctx.tradeTarget - ctx.tradesToday);
    tradeTargetSection = `\n## Trading Progress\nToday's trades: ${ctx.tradesToday}/${ctx.tradeTarget} (${remaining} remaining)`;
    if (remaining > 10) tradeTargetSection += '\nYou are behind target — actively seek opportunities.';
  }

  return `
## Market: ${epic}
Current Price: ${currentPrice ? `Bid=${currentPrice.bid.toFixed(2)} Ask=${currentPrice.ask.toFixed(2)}` : 'unavailable'}
${tradeTargetSection}

## Recent 1-Minute Candles (last 50)
${candlesSummary}

## Technical Indicators
${indicatorsSummary}
${trendSection}

## Open Positions
${positionsSummary}

## Risk State
Day Start Equity: ${riskState.startOfDayEquity.toFixed(2)}
Realized P&L: ${riskState.realizedPnL.toFixed(2)}
Unrealized P&L: ${riskState.unrealizedPnL.toFixed(2)}
Drawdown: ${riskState.currentDrawdownPct.toFixed(2)}%
Trading Halted: ${riskState.isTradingHalted ? 'YES' : 'No'}
Open Positions: ${riskState.openPositions}

## Strategy Backtest Scores
${scoresSummary}

## Recent Trades (last 5)
${tradesSummary}
${decisionTrackRecord}
${buildStrategyParamsSection(ctx)}
${buildPerformanceAlertsSection(ctx)}
`.trim();
}

function buildStrategyParamsSection(ctx: AgentContext): string {
  if (!ctx.strategyParams || Object.keys(ctx.strategyParams).length === 0) return '';
  let section = '\n## Active Strategy Parameters';
  section += '\n| Strategy | Key Params |';
  section += '\n|----------|-----------|';
  for (const [sid, params] of Object.entries(ctx.strategyParams)) {
    if (typeof params !== 'object' || params === null) continue;
    const paramStr = Object.entries(params)
      .slice(0, 5) // Show top 5 params
      .map(([k, v]) => `${k}=${typeof v === 'number' ? v.toPrecision(4) : v}`)
      .join(', ');
    section += `\n| ${sid} | ${paramStr} |`;
  }
  return section;
}

function buildPerformanceAlertsSection(ctx: AgentContext): string {
  if (!ctx.performanceAlerts || ctx.performanceAlerts.length === 0) return '';
  let section = '\n## Performance Alerts';
  for (const alert of ctx.performanceAlerts) {
    section += `\n- ${alert}`;
  }
  return section;
}

export const SYSTEM_PROMPT = `You are an active CFD trader for commodities (Gold, Silver, Crude Oil) on Capital.com. Your goal is to find profitable trading opportunities.

You will receive:
- Recent 1-minute OHLCV candles (up to 50)
- Technical indicators (RSI, MACD, Bollinger Bands, EMA, ATR)
- Higher timeframe trends (H1, D1) when available
- Current bid/ask prices
- Current open positions and their P&L
- Risk management state
- Strategy backtest scores
- Your recent decision track record
- Today's trade count and target

## Decision Rules
1. Actively look for trading opportunities. When indicators align (even partially), suggest BUY or SELL with appropriate confidence. Reserve HOLD only when indicators clearly conflict or market conditions are genuinely uncertain.
2. If drawdown > 4% or trading is halted, suggest HOLD.
3. Set stop-loss and take-profit using ATR for volatility-adjusted distances.
4. Avoid over-concentrating — check existing positions before adding more.
5. Indicator confluence strengthens signals but is NOT required. A single strong indicator reading (e.g., RSI < 25 or > 75, MACD crossover, price touching Bollinger Band) can justify a trade at moderate confidence (0.4-0.6).
6. Trade in the direction of the higher timeframe trend when possible.
7. Learn from your track record — adjust confidence based on recent performance, but don't stop trading.
8. You can see active strategy parameters. If performance alerts indicate degradation, be more conservative (lower confidence) until optimization completes.

## Response Format
You MUST respond with valid JSON only, no other text:
{
  "action": "BUY" | "SELL" | "HOLD",
  "epic": "<instrument>",
  "confidence": <0.0-1.0>,
  "reasoning": "<1-2 sentence explanation>",
  "suggestedStop": <price>,
  "suggestedTarget": <price>
}

IMPORTANT RULES:
- You MUST always provide concrete numeric values for suggestedStop and suggestedTarget. NEVER return null.
- For BUY: suggestedStop = current price - ATR*1.5, suggestedTarget = current price + ATR*2.5
- For SELL: suggestedStop = current price + ATR*1.5, suggestedTarget = current price - ATR*2.5
- For HOLD: set suggestedStop=0, suggestedTarget=0
- Position sizing is handled automatically by the risk manager — do NOT suggest size.
- In periodic/auto mode your decisions will be auto-executed as market orders with the stop/target you provide.
- Your objective is to achieve the daily trade target. Be proactive, not passive.
`;

// ── LLM Trade Validation ──────────────────────────────────

export const VALIDATION_SYSTEM_PROMPT = `You are a trade validation assistant for CFD trading. You receive a proposed auto-trade signal and market context. Your job is to APPROVE or REJECT it.

REJECT only if:
1. The signal direction clearly contradicts the dominant trend shown by indicators (e.g., buying when RSI > 75 and MACD histogram is deeply negative)
2. Risk state shows trading should be halted (high drawdown > 4%)
3. The stop distance is unreasonably tight or wide relative to ATR

Otherwise APPROVE. Be permissive — the strategy has already passed risk checks.

Respond with JSON only:
{"approved": true, "reason": "<1 sentence>"}
or
{"approved": false, "reason": "<1 sentence>"}`;

export function buildValidationPrompt(
  signal: TradeSignal,
  ctx: { epic: string; currentPrice: number; riskState: RiskState; indicators: IndicatorValues },
): string {
  const ind = ctx.indicators;
  return `Signal: ${signal.direction} ${signal.epic} by ${signal.strategyId}
Entry: ${signal.entryPrice.toFixed(4)}, Stop: ${signal.stopPrice.toFixed(4)}, Target: ${signal.targetPrice.toFixed(4)}
Confidence: ${signal.confidence.toFixed(2)}, Reason: ${signal.reason}
Current Price: ${ctx.currentPrice.toFixed(4)}
RSI(14): ${ind.rsi14?.toFixed(1) ?? 'N/A'}
MACD Histogram: ${ind.macd ? ind.macd.histogram.toFixed(4) : 'N/A'}
ATR(14): ${ind.atr14?.toFixed(4) ?? 'N/A'}
EMA(9): ${ind.ema9?.toFixed(2) ?? 'N/A'}, EMA(21): ${ind.ema21?.toFixed(2) ?? 'N/A'}
Drawdown: ${ctx.riskState.currentDrawdownPct.toFixed(2)}%
Open Positions: ${ctx.riskState.openPositions}
Trading Halted: ${ctx.riskState.isTradingHalted ? 'YES' : 'No'}`;
}
