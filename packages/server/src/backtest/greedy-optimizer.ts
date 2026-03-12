import OpenAI from 'openai';
import * as fs from 'fs';
import * as path from 'path';
import { BacktestEngine } from './backtest-engine.js';
import type { Resolution } from '@capital-trader/shared';
import type { Candle } from '@capital-trader/shared';
import { logger } from '../logger.js';

// Strategy constructors for param extraction
import { MeanReversionStrategy } from '../strategies/mean-reversion.js';
import { RsiReversalStrategy } from '../strategies/rsi-reversal.js';
import { BollingerBounceStrategy } from '../strategies/bollinger-bounce.js';
import { MacdCrossoverStrategy } from '../strategies/macd-crossover.js';
import { EmaScalpingStrategy } from '../strategies/ema-scalping.js';
import { MomentumAccelerationStrategy } from '../strategies/momentum-acceleration.js';
import { DecelerationFadeStrategy } from '../strategies/deceleration-fade.js';

const STRATEGY_CONSTRUCTORS: Record<string, new () => any> = {
  'mean-reversion': MeanReversionStrategy,
  'rsi-reversal': RsiReversalStrategy,
  'bollinger-bounce': BollingerBounceStrategy,
  'macd-crossover': MacdCrossoverStrategy,
  'ema-scalping': EmaScalpingStrategy,
  'momentum-acceleration': MomentumAccelerationStrategy,
  'deceleration-fade': DecelerationFadeStrategy,
};

function getStrategyDefaultParams(strategyId: string): Record<string, number> {
  const Ctor = STRATEGY_CONSTRUCTORS[strategyId];
  if (!Ctor) return {};
  const instance = new Ctor();
  const params: Record<string, number> = {};
  for (const key of Object.keys(instance)) {
    if (key === 'id' || key === 'name') continue;
    const val = instance[key];
    if (typeof val === 'number') params[key] = val;
  }
  return params;
}

export interface GreedyOptimizeConfig {
  resolution: Resolution;
  maxIterations: number;
  targetReturn: number;
  initialBalance: number;
  strategyFilter?: string[];
  /** OpenAI API key */
  openaiApiKey: string;
  /** OpenAI model */
  openaiModel?: string;
  /** Path to strategy source files (for AI context) */
  strategiesDir?: string;
}

export interface OptimizeProgress {
  type: 'log' | 'iteration' | 'ai_reply' | 'done' | 'error';
  message?: string;
  data?: any;
}

export interface OptimizeResult {
  bestReturn: number;
  bestParams: Record<string, Record<string, any>>;
  totalIterations: number;
  targetReached: boolean;
}

/**
 * Runs a greedy optimization cycle: iterate backtest → AI suggest params → apply → repeat.
 * Extracted from express-app.ts to be reusable by both HTTP endpoint and OptimizationOrchestrator.
 */
export async function runGreedyOptimization(
  candlesByEpic: Record<string, Candle[]>,
  perEpicParams: Record<string, Record<string, any>>,
  config: GreedyOptimizeConfig,
  onProgress?: (event: OptimizeProgress) => void,
): Promise<OptimizeResult> {
  const send = onProgress ?? (() => {});
  const epics = Object.keys(candlesByEpic);
  const strategyIds = Object.keys(STRATEGY_CONSTRUCTORS).filter(
    sid => !config.strategyFilter || config.strategyFilter.length === 0 || config.strategyFilter.includes(sid),
  );

  // Load strategy source code for AI context
  const strategySources: Record<string, string> = {};
  if (config.strategiesDir) {
    for (const sid of strategyIds) {
      const filePath = path.join(config.strategiesDir, `${sid}.ts`);
      if (fs.existsSync(filePath)) {
        strategySources[sid] = fs.readFileSync(filePath, 'utf-8');
      }
    }
  }

  const openai = new OpenAI({ apiKey: config.openaiApiKey });

  let bestReturn = -Infinity;
  let bestParams = JSON.parse(JSON.stringify(perEpicParams));
  let consecutiveDeclines = 0;
  const failedAttempts: Array<{
    iteration: number;
    paramChanges: Record<string, Record<string, string>>;
    result: number;
    aiAnalysis: string;
  }> = [];
  let lastAiSuggestion: Record<string, any> | null = null;
  let lastAiAnalysis = '';
  let paramsBeforeAi: Record<string, any> = {};
  const iterations: any[] = [];

  for (let iter = 0; iter < config.maxIterations; iter++) {
    send({ type: 'log', message: `--- Iteration ${iter + 1}/${config.maxIterations} ---` });

    // Run backtest
    const btEngine = new BacktestEngine();
    const epicResults: any[] = [];
    let totalPnL = 0;
    let totalTrades = 0;

    for (const epic of epics) {
      const candles = candlesByEpic[epic];
      if (!candles || candles.length < 60) continue;
      const epicSpecificParams = perEpicParams[epic] || {};
      const result = btEngine.runDetailedFiltered(
        epic, candles, config.resolution,
        { initialBalance: config.initialBalance },
        config.strategyFilter, epicSpecificParams,
      );
      epicResults.push(result);
      for (const sp of result.perStrategyPnL) {
        totalPnL += sp.totalReturn * sp.tradeCount;
        totalTrades += sp.tradeCount;
      }
    }

    const totalAvgReturn = totalTrades > 0 ? totalPnL / totalTrades : 0;
    send({ type: 'log', message: `Iteration ${iter + 1} result: ${(totalAvgReturn * 100).toFixed(2)}% (${totalTrades} trades)` });

    const iterationData: any = {
      iteration: iter + 1,
      avgReturn: totalAvgReturn,
      params: JSON.parse(JSON.stringify(perEpicParams)),
      epicResults: epicResults.map(r => ({ epic: r.epic, perStrategyPnL: r.perStrategyPnL, scores: r.scores })),
    };

    // Track best
    if (totalAvgReturn > bestReturn) {
      bestReturn = totalAvgReturn;
      bestParams = JSON.parse(JSON.stringify(perEpicParams));
      consecutiveDeclines = 0;
    } else {
      consecutiveDeclines++;

      if (lastAiSuggestion && iter > 0) {
        const paramChanges: Record<string, Record<string, string>> = {};
        for (const [sid, params] of Object.entries(lastAiSuggestion)) {
          if (typeof params === 'object' && params !== null) {
            paramChanges[sid] = {};
            for (const [key, newVal] of Object.entries(params as Record<string, any>)) {
              const oldVal = paramsBeforeAi[sid]?.[key];
              paramChanges[sid][key] = oldVal !== undefined ? `${oldVal}→${newVal}` : `?→${newVal}`;
            }
          }
        }
        failedAttempts.push({
          iteration: iter + 1, paramChanges,
          result: totalAvgReturn,
          aiAnalysis: lastAiAnalysis.slice(0, 150),
        });
      }

      if (consecutiveDeclines >= 2) {
        send({ type: 'log', message: `${consecutiveDeclines} consecutive declines, reverting to best params (${(bestReturn * 100).toFixed(2)}%)` });
        for (const epic of epics) {
          if (bestParams[epic]) {
            perEpicParams[epic] = JSON.parse(JSON.stringify(bestParams[epic]));
          }
        }
        // Random perturbation ±5%
        for (const epic of epics) {
          if (!perEpicParams[epic]) continue;
          for (const [, params] of Object.entries(perEpicParams[epic])) {
            if (typeof params !== 'object' || params === null) continue;
            for (const [key, val] of Object.entries(params as Record<string, any>)) {
              if (typeof val === 'number') {
                const perturbation = 1 + (Math.random() * 0.1 - 0.05);
                (params as any)[key] = Number((val * perturbation).toPrecision(6));
              }
            }
          }
        }
        consecutiveDeclines = 0;
      }
    }

    send({ type: 'iteration', data: iterationData });

    if (totalAvgReturn >= config.targetReturn) {
      send({ type: 'log', message: `Target return ${(config.targetReturn * 100).toFixed(2)}% reached!` });
      iterations.push(iterationData);
      break;
    }
    if (iter === config.maxIterations - 1) {
      iterations.push(iterationData);
      break;
    }

    // Build AI prompt
    const actualCurrentParams: Record<string, any> = {};
    for (const sid of strategyIds) {
      actualCurrentParams[sid] = perEpicParams[epics[0]]?.[sid] || {};
    }
    paramsBeforeAi = JSON.parse(JSON.stringify(actualCurrentParams));

    let sourceContext = '';
    for (const [sid, src] of Object.entries(strategySources)) {
      sourceContext += `\n### ${sid}.ts\n\`\`\`typescript\n${src}\n\`\`\`\n`;
    }

    // Build summary
    let summary = `## Iteration ${iter + 1} Results\n\n**Avg Return**: ${(totalAvgReturn * 100).toFixed(2)}%\n\n`;
    for (const r of epicResults) {
      summary += `### ${r.epic}\n`;
      for (const sp of r.perStrategyPnL) {
        summary += `- ${sp.strategyId}: return ${(sp.totalReturn * 100).toFixed(2)}%, trades ${sp.tradeCount}\n`;
      }
    }

    // Trade details
    let tradeDetailsSection = '';
    const tradesByStrategy: Record<string, any[]> = {};
    for (const r of epicResults) {
      for (const t of (r.trades || [])) {
        if (!tradesByStrategy[t.strategyId]) tradesByStrategy[t.strategyId] = [];
        tradesByStrategy[t.strategyId].push({ ...t, epic: r.epic });
      }
    }
    for (const [sid, trades] of Object.entries(tradesByStrategy)) {
      const sample = trades.slice(0, 10);
      tradeDetailsSection += `### ${sid} (${trades.length} trades, showing first ${sample.length})\n`;
      for (const t of sample) {
        tradeDetailsSection += `${t.epic} ${t.direction} entry=${t.entryPrice?.toFixed(3)} exit=${t.exitPrice?.toFixed(3)} pnl=${t.pnl?.toFixed(2)} ${t.won ? 'WIN' : 'LOSS'}\n`;
      }
    }

    // Failure history
    let failureSection = '';
    if (failedAttempts.length > 0) {
      failureSection = '## Failed Attempts (do NOT repeat these!)\n\n';
      for (const fa of failedAttempts) {
        failureSection += `Iter ${fa.iteration}: `;
        for (const [sid, changes] of Object.entries(fa.paramChanges)) {
          for (const [param, change] of Object.entries(changes)) {
            failureSection += `${sid}.${param} ${change}, `;
          }
        }
        failureSection += `→ return ${(fa.result * 100).toFixed(2)}%\n`;
      }
    }

    const aiPrompt = `## Current Params\n${JSON.stringify(actualCurrentParams, null, 2)}\n\n## Best Return: ${(bestReturn > -Infinity ? (bestReturn * 100).toFixed(2) : 'N/A')}%\n## Best Params\n${JSON.stringify(bestParams[epics[0]] || {}, null, 2)}\n\n${sourceContext}\n\n## Backtest Results\n${summary}\n\n${tradeDetailsSection}\n\n${failureSection}\n\nTarget: ${(config.targetReturn * 100).toFixed(2)}%. Adjust parameters to improve returns.\n\nOutput: analysis text then a \`\`\`json\`\`\` block with {"strategy-id": {"paramName": value}}.`;

    try {
      send({ type: 'log', message: `Calling AI (${config.openaiModel || 'gpt-4o-mini'})...` });
      const completion = await openai.chat.completions.create({
        model: config.openaiModel || 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: `You are a quantitative trading strategy optimization expert. Analyze backtest results and suggest parameter adjustments to improve returns. Output analysis text then a JSON code block. Adjustment range: ≤15% normally, up to 40% for 0-trade strategies. Never repeat failed directions.`,
          },
          { role: 'user', content: aiPrompt },
        ],
        max_completion_tokens: 2000,
      });

      const aiReply = completion.choices[0]?.message?.content || '';
      const analysisText = aiReply.replace(/```json[\s\S]*?```/g, '').replace(/```[\s\S]*?```/g, '').trim();
      lastAiAnalysis = analysisText;
      if (analysisText) send({ type: 'ai_reply', message: analysisText });

      // Extract JSON
      let suggestedParams: Record<string, any> | null = null;
      const jsonMatch = aiReply.match(/```json\s*([\s\S]*?)```/);
      if (jsonMatch) try { suggestedParams = JSON.parse(jsonMatch[1]); } catch {}
      if (!suggestedParams) {
        const codeMatch = aiReply.match(/```\s*([\s\S]*?)```/);
        if (codeMatch) try { suggestedParams = JSON.parse(codeMatch[1]); } catch {}
      }
      if (!suggestedParams) {
        const rawMatch = aiReply.match(/\{[\s\S]*\}/);
        if (rawMatch) try { suggestedParams = JSON.parse(rawMatch[0]); } catch {}
      }

      if (suggestedParams && typeof suggestedParams === 'object') {
        lastAiSuggestion = suggestedParams;
        for (const [sid, params] of Object.entries(suggestedParams)) {
          if (typeof params === 'object' && params !== null) {
            for (const epic of epics) {
              if (perEpicParams[epic]) {
                perEpicParams[epic][sid] = { ...(perEpicParams[epic][sid] || {}), ...(params as Record<string, any>) };
              }
            }
          }
        }
      }
    } catch (aiErr) {
      send({ type: 'error', message: `AI error: ${String(aiErr)}` });
      iterations.push(iterationData);
      break;
    }

    iterations.push(iterationData);
  }

  const result: OptimizeResult = {
    bestReturn,
    bestParams,
    totalIterations: iterations.length,
    targetReached: bestReturn >= config.targetReturn,
  };

  send({ type: 'done', data: result });
  return result;
}

/**
 * Build initial per-epic params from defaults + DB overrides.
 */
export function buildInitialParams(
  epics: string[],
  strategyFilter: string[] | undefined,
  dbParamRows: Array<{ strategy_id: string; epic: string; params: string }>,
): Record<string, Record<string, any>> {
  const strategyIds = Object.keys(STRATEGY_CONSTRUCTORS).filter(
    sid => !strategyFilter || strategyFilter.length === 0 || strategyFilter.includes(sid),
  );

  const perEpicParams: Record<string, Record<string, any>> = {};
  for (const epic of epics) {
    perEpicParams[epic] = {};
    for (const sid of strategyIds) {
      perEpicParams[epic][sid] = getStrategyDefaultParams(sid);
    }
  }

  for (const row of dbParamRows) {
    if (!perEpicParams[row.epic] || !strategyIds.includes(row.strategy_id)) continue;
    const dbParams = JSON.parse(row.params || '{}');
    if (Object.keys(dbParams).length > 0) {
      perEpicParams[row.epic][row.strategy_id] = { ...perEpicParams[row.epic][row.strategy_id], ...dbParams };
    }
  }

  return perEpicParams;
}
