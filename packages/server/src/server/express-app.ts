import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { TradingEngine } from '../engine/trading-engine.js';
import type { PositionTracker } from '../engine/position-tracker.js';
import type { RiskManager } from '../risk/risk-manager.js';
import type { BacktestRunner } from '../backtest/backtest-runner.js';
import type { MarketDataService } from '../data/market-data-service.js';
import type { AgentScheduler } from '../agent/agent-scheduler.js';
import { config, setCapitalEnv, type CapitalEnv } from '../config.js';
import { createSession, clearSession } from '../api/session.js';
import * as api from '../api/rest-client.js';
import { getDb } from '../db/database.js';
import { logger } from '../logger.js';
import type { Resolution } from '@capital-trader/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STRATEGIES_DIR = path.resolve(__dirname, '../strategies');

// Strategy class imports for extracting default params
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

/** Extract numeric tunable params from a fresh strategy instance */
function extractNumericParams(instance: any): Record<string, number> {
  const params: Record<string, number> = {};
  for (const key of Object.keys(instance)) {
    if (key === 'id' || key === 'name') continue;
    const val = instance[key];
    if (typeof val === 'number') {
      params[key] = val;
    }
  }
  return params;
}

/** Get default params for a strategy by instantiating its class */
function getStrategyDefaultParams(strategyId: string): Record<string, number> {
  const Ctor = STRATEGY_CONSTRUCTORS[strategyId];
  if (!Ctor) return {};
  return extractNumericParams(new Ctor());
}

export function createExpressApp(
  engine: TradingEngine,
  positionTracker: PositionTracker,
  riskManager: RiskManager,
  backtestRunner: BacktestRunner,
  marketData: MarketDataService,
  agentScheduler?: AgentScheduler,
): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json());

  // ---- Account ----
  app.get('/api/account', async (_req, res) => {
    try {
      const account = await marketData.getAccountInfo();
      res.json({
        balance: account?.balance?.balance ?? 0,
        equity: account?.balance?.deposit ?? 0,
        pnl: account?.balance?.profitLoss ?? 0,
        available: account?.balance?.available ?? 0,
        currency: account?.currency ?? 'GBP',
      });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Positions (use PositionTracker as single source of truth) ----
  app.get('/api/positions', (_req, res) => {
    res.json({ positions: positionTracker.getPositions() });
  });

  // ---- Trade history (local DB + cached broker activity) ----
  let brokerActivityCache: { data: any[]; expiresAt: number } = { data: [], expiresAt: 0 };

  app.get('/api/trades', async (_req, res) => {
    const localTrades = engine.getOrderManager().getRecentTrades(100);
    // Use cached broker activity (60s TTL)
    if (Date.now() > brokerActivityCache.expiresAt) {
      try {
        const formatDate = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '');
        const to = formatDate(new Date());
        const from = formatDate(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
        const activity = await marketData.getActivityHistory(from, to);
        brokerActivityCache = { data: activity.activities || [], expiresAt: Date.now() + 60_000 };
      } catch {}
    }
    res.json({ trades: localTrades, brokerActivity: brokerActivityCache.data });
  });

  // ---- Risk ----
  app.get('/api/risk/config', (_req, res) => {
    res.json(riskManager.getConfig());
  });

  app.put('/api/risk/config', (req, res) => {
    riskManager.updateConfig(req.body);
    res.json(riskManager.getConfig());
  });

  app.get('/api/risk/state', (_req, res) => {
    res.json(riskManager.getState());
  });

  // ---- Dashboard (batched endpoint) ----
  app.get('/api/dashboard', async (_req, res) => {
    try {
      const [account] = await Promise.all([
        marketData.getAccountInfo().catch(() => null),
      ]);
      res.json({
        account: account ? {
          balance: account.balance?.balance ?? 0,
          equity: account.balance?.deposit ?? 0,
          pnl: account.balance?.profitLoss ?? 0,
          available: account.balance?.available ?? 0,
          currency: account.currency ?? 'GBP',
        } : null,
        positions: positionTracker.getPositions(),
        riskState: riskManager.getState(),
        focusedEpic: engine.getFocusedEpic(),
        agentStatus: agentScheduler?.getStatus() ?? 'idle',
      });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Mode switching ----
  app.post('/api/mode/switch', async (req, res) => {
    const { env } = req.body as { env: CapitalEnv };
    if (env !== 'demo' && env !== 'live') {
      res.status(400).json({ error: 'Invalid env, must be "demo" or "live"' });
      return;
    }
    if (env === config.capitalEnv) {
      res.json({ mode: env, message: 'Already in this mode' });
      return;
    }
    try {
      // Switch config and re-authenticate
      setCapitalEnv(env);
      clearSession();
      await createSession();
      // Verify by fetching account
      const account = await marketData.getAccountInfo();
      res.json({
        mode: env,
        balance: account?.balance?.balance ?? 0,
        currency: account?.currency ?? 'GBP',
        message: env === 'live' ? 'WARNING: Now using REAL money!' : 'Switched to demo mode',
      });
    } catch (err) {
      // Revert to demo on failure
      setCapitalEnv('demo');
      clearSession();
      res.status(500).json({ error: `Failed to switch to ${env}: ${String(err)}` });
    }
  });

  // ---- Strategies ----
  app.get('/api/strategies', (_req, res) => {
    try {
      const db = getDb();
      const configs = db.prepare('SELECT * FROM strategy_configs').all() as any[];
      const strategies = engine.getStrategies().map((s) => {
        const dbConfig = configs.find((c: any) => c.strategy_id === s.id);
        return {
          id: s.id,
          enabled: dbConfig ? !!dbConfig.enabled : true,
          execMode: dbConfig?.exec_mode ?? 'disabled',
          params: dbConfig ? JSON.parse(dbConfig.params) : {},
          sortOrder: dbConfig?.sort_order ?? 999,
        };
      });
      // Sort by sort_order
      strategies.sort((a, b) => a.sortOrder - b.sortOrder);
      res.json({ strategies });
    } catch {
      const strategies = engine.getStrategies().map((s) => ({ id: s.id, enabled: false, execMode: 'disabled', params: {}, sortOrder: 999 }));
      res.json({ strategies });
    }
  });

  // ---- Strategy reorder (drag-and-drop persistence) ----
  app.put('/api/strategies/reorder', (req, res) => {
    try {
      const { order } = req.body as { order: string[] };
      if (!Array.isArray(order)) {
        res.status(400).json({ error: 'order must be an array of strategy IDs' });
        return;
      }
      const db = getDb();
      const stmt = db.prepare(`
        INSERT INTO strategy_configs (strategy_id, enabled, params, sort_order) VALUES (?, 1, '{}', ?)
        ON CONFLICT(strategy_id) DO UPDATE SET sort_order = ?, updated_at = ?
      `);
      const now = Date.now();
      for (let i = 0; i < order.length; i++) {
        stmt.run(order[i], i, i, now);
      }
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Manual trade (place order via Capital.com API) ----
  app.post('/api/trade/manual', async (req, res) => {
    try {
      const { epic, direction, size, level, stopLevel, profitLevel, orderType } = req.body;
      if (!epic || !direction || !size) {
        res.status(400).json({ error: 'epic, direction, and size are required' });
        return;
      }

      // Fetch min stop distance and clamp levels
      let minDist = await api.getMinStopDistance(epic);
      const refPrice = level ? Number(level) : (await api.getMarketDetails(epic)).snapshot.offer;
      // Safety fallback: if API returned 0, use 0.5% of price as minimum
      if (minDist <= 0) {
        minDist = refPrice * 0.005;
        logger.warn(`minStopDistance is 0 for ${epic}, using fallback: ${minDist.toFixed(4)}`);
      }
      const clamped = api.clampStopLevels(
        direction,
        refPrice,
        stopLevel ? Number(stopLevel) : undefined,
        profitLevel ? Number(profitLevel) : undefined,
        minDist,
      );

      if (orderType === 'LIMIT' || orderType === 'STOP') {
        // Working order (pending order with a specific entry price)
        const body: api.CreateWorkingOrderBody = {
          epic,
          direction,
          size: Number(size),
          level: Number(level),
          type: orderType,
          stopLevel: clamped.stopLevel,
          profitLevel: clamped.profitLevel,
        };
        const result = await api.createWorkingOrder(body);
        let confirmation;
        try { confirmation = await api.getDealConfirmation(result.dealReference); } catch {}
        res.json({ success: true, dealReference: result.dealReference, confirmation });
      } else {
        // Market order (immediate execution)
        const body: api.CreatePositionBody = {
          epic,
          direction,
          size: Number(size),
          stopLevel: clamped.stopLevel,
          profitLevel: clamped.profitLevel,
          guaranteedStop: false,
        };
        const result = await api.createPosition(body);
        let confirmation;
        try { confirmation = await api.getDealConfirmation(result.dealReference); } catch {}
        res.json({ success: true, dealReference: result.dealReference, confirmation });
      }
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Close position ----
  app.delete('/api/positions/:dealId', async (req, res) => {
    try {
      const result = await api.closePosition(req.params.dealId);
      let confirmation;
      try { confirmation = await api.getDealConfirmation(result.dealReference); } catch {}
      res.json({ success: true, dealReference: result.dealReference, confirmation });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Working Orders (pending limit/stop orders) ----
  app.get('/api/working-orders', async (_req, res) => {
    try {
      const data = await api.getWorkingOrders();
      res.json(data);
    } catch (err) {
      res.json({ workingOrders: [] });
    }
  });

  app.delete('/api/working-orders/:dealId', async (req, res) => {
    try {
      const result = await api.deleteWorkingOrder(req.params.dealId);
      let confirmation;
      try { confirmation = await api.getDealConfirmation(result.dealReference); } catch {}
      res.json({ success: true, dealReference: result.dealReference, confirmation });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Update position (modify SL/TP) ----
  app.put('/api/positions/:dealId', async (req, res) => {
    try {
      const { stopLevel, profitLevel } = req.body;
      const result = await api.updatePosition(req.params.dealId, { stopLevel, profitLevel });
      res.json({ success: true, dealReference: result.dealReference });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // Static routes MUST come before :id wildcard routes
  // List all strategy source files
  app.get('/api/strategies/sources/list', (_req, res) => {
    try {
      const files = fs.readdirSync(STRATEGIES_DIR)
        .filter((f) => f.endsWith('.ts') && !f.includes('.backup') && f !== 'strategy.interface.ts' && f !== 'strategy-params.ts')
        .map((f) => ({
          id: f.replace('.ts', ''),
          filename: f,
          size: fs.statSync(path.join(STRATEGIES_DIR, f)).size,
        }));
      res.json({ files });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // Strategy interface template (for creating new strategies)
  app.get('/api/strategies/template', (_req, res) => {
    try {
      const interfacePath = path.join(STRATEGIES_DIR, 'strategy.interface.ts');
      const interfaceSource = fs.existsSync(interfacePath) ? fs.readFileSync(interfacePath, 'utf-8') : '';
      res.json({ interface: interfaceSource });
    } catch {
      res.json({ interface: '' });
    }
  });

  app.get('/api/strategies/:epic', (req, res) => {
    const weights = backtestRunner.getStrategyWeights(req.params.epic);
    res.json({ weights });
  });

  app.put('/api/strategies/:id/toggle', (req, res) => {
    try {
      const db = getDb();
      const { enabled } = req.body;
      db.prepare(`
        INSERT INTO strategy_configs (strategy_id, enabled, params) VALUES (?, ?, '{}')
        ON CONFLICT(strategy_id) DO UPDATE SET enabled = ?, updated_at = ?
      `).run(req.params.id, enabled ? 1 : 0, enabled ? 1 : 0, Date.now());
      engine.refreshStrategyConfigs();
      res.json({ id: req.params.id, enabled });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.put('/api/strategies/:id/exec-mode', (req, res) => {
    try {
      const db = getDb();
      const { execMode } = req.body;
      if (!['disabled', 'signal-only', 'auto-trade'].includes(execMode)) {
        res.status(400).json({ error: 'Invalid exec mode' });
        return;
      }
      db.prepare(`
        INSERT INTO strategy_configs (strategy_id, enabled, params, exec_mode) VALUES (?, 1, '{}', ?)
        ON CONFLICT(strategy_id) DO UPDATE SET exec_mode = ?, enabled = CASE WHEN ? = 'disabled' THEN 0 ELSE 1 END, updated_at = ?
      `).run(req.params.id, execMode, execMode, execMode, Date.now());
      engine.refreshStrategyConfigs();
      res.json({ id: req.params.id, execMode });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.put('/api/strategies/:id/config', (req, res) => {
    try {
      const db = getDb();
      const params = JSON.stringify(req.body.params ?? {});
      db.prepare(`
        INSERT INTO strategy_configs (strategy_id, enabled, params) VALUES (?, 1, ?)
        ON CONFLICT(strategy_id) DO UPDATE SET params = ?, updated_at = ?
      `).run(req.params.id, params, params, Date.now());
      engine.refreshStrategyConfigs();
      res.json({ id: req.params.id, params: req.body.params });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Strategy params (per-epic) ----
  app.get('/api/strategies/:id/params', (req, res) => {
    try {
      const strategyId = req.params.id;
      const epic = req.query.epic as string | undefined;
      const defaults = getStrategyDefaultParams(strategyId);
      const db = getDb();

      if (epic) {
        // Per-epic params: strategy_epic_params → fallback to defaults
        const row = db.prepare('SELECT params FROM strategy_epic_params WHERE strategy_id = ? AND epic = ?').get(strategyId, epic) as any;
        const epicParams = row ? JSON.parse(row.params || '{}') : {};
        res.json({ params: { ...defaults, ...epicParams }, epic });
      } else {
        // Legacy: global params from strategy_configs
        const row = db.prepare('SELECT params FROM strategy_configs WHERE strategy_id = ?').get(strategyId) as any;
        const dbParams = row ? JSON.parse(row.params || '{}') : {};
        res.json({ params: { ...defaults, ...dbParams } });
      }
    } catch {
      res.json({ params: {} });
    }
  });

  app.put('/api/strategies/:id/params', (req, res) => {
    try {
      const db = getDb();
      const strategyId = req.params.id;
      const epic = req.body.epic as string | undefined;
      const params = JSON.stringify(req.body.params ?? {});
      const now = Date.now();

      if (epic) {
        // Per-epic params
        db.prepare(`
          INSERT INTO strategy_epic_params (strategy_id, epic, params, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(strategy_id, epic) DO UPDATE SET params = ?, updated_at = ?
        `).run(strategyId, epic, params, now, params, now);
        engine.refreshStrategyConfigs();
        res.json({ id: strategyId, epic, params: req.body.params });
      } else {
        // Legacy global params
        db.prepare(`
          INSERT INTO strategy_configs (strategy_id, enabled, params) VALUES (?, 1, ?)
          ON CONFLICT(strategy_id) DO UPDATE SET params = ?, updated_at = ?
        `).run(strategyId, params, params, now);
        engine.refreshStrategyConfigs();
        res.json({ id: strategyId, params: req.body.params });
      }
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Strategy source code ----
  // Map strategy ID to filename
  function strategyFile(id: string): string {
    return path.join(STRATEGIES_DIR, `${id}.ts`);
  }

  app.get('/api/strategies/:id/source', (req, res) => {
    try {
      const filePath = strategyFile(req.params.id);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: '策略源文件不存在' });
        return;
      }
      const source = fs.readFileSync(filePath, 'utf-8');
      res.json({ source, filePath: path.relative(path.resolve(STRATEGIES_DIR, '../../..'), filePath) });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.put('/api/strategies/:id/source', (req, res) => {
    try {
      const { source } = req.body;
      if (typeof source !== 'string' || source.length < 10) {
        res.status(400).json({ error: '源码内容无效' });
        return;
      }
      const filePath = strategyFile(req.params.id);
      // Backup before overwrite
      if (fs.existsSync(filePath)) {
        const backupPath = filePath.replace('.ts', `.backup-${Date.now()}.ts`);
        fs.copyFileSync(filePath, backupPath);
      }
      fs.writeFileSync(filePath, source, 'utf-8');
      res.json({ success: true, message: '源码已保存 (需要重启服务器生效)' });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Agent strategy chat (with source code context) ----
  app.post('/api/agent/strategy-chat', async (req, res) => {
    try {
      const { strategyId, message, currentParams, includeSource } = req.body;
      const { config: appConfig } = await import('../config.js');

      if (!appConfig.openaiApiKey) {
        res.json({ reply: 'OpenAI API Key 未配置。请在 .env 文件中设置 OPENAI_API_KEY。' });
        return;
      }

      // Read strategy source code if available
      let sourceCode = '';
      const filePath = strategyFile(strategyId);
      if (fs.existsSync(filePath)) {
        sourceCode = fs.readFileSync(filePath, 'utf-8');
      }

      // Read interface definition
      let interfaceCode = '';
      const interfacePath = path.join(STRATEGIES_DIR, 'strategy.interface.ts');
      if (fs.existsSync(interfacePath)) {
        interfaceCode = fs.readFileSync(interfacePath, 'utf-8');
      }

      const { default: OpenAI } = await import('openai');
      const openai = new OpenAI({ apiKey: appConfig.openaiApiKey });

      const systemPrompt = `你是一个量化交易策略开发顾问。用户正在管理策略 "${strategyId}"。

## 策略接口定义
\`\`\`typescript
${interfaceCode}
\`\`\`

## 当前策略源码 (${strategyId}.ts)
\`\`\`typescript
${sourceCode}
\`\`\`

## 当前配置参数
${JSON.stringify(currentParams, null, 2)}

## 你的能力
1. **解释策略逻辑** — 解释源码中的交易规则、入场条件、出场条件
2. **建议参数修改** — 根据用户需求调整策略参数
3. **修改源码** — 用户要求时，生成修改后的完整源码
4. **创建新策略** — 基于策略接口创建新的策略文件

## 回复格式
- 用中文回复，简洁专业
- 如果建议修改参数，在回复末尾附加:
\`\`\`json
{"suggestedParams": {"paramKey": newValue}}
\`\`\`
- 如果建议修改源码，在回复末尾附加完整的新源码:
\`\`\`source
// 完整的策略源码...
\`\`\`

## 重要规则
- 修改源码时必须保持 IStrategy 接口兼容
- 源码必须是完整可编译的 TypeScript
- 不要删除 import 语句
- 保持 export class 和 id/name 属性`;

      const completion = await openai.chat.completions.create({
        model: appConfig.openaiModel || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: message },
        ],
        max_completion_tokens: 2048,
      });

      const reply = completion.choices[0]?.message?.content || '无法获取回复';

      // Extract suggested params
      let suggestedParams = null;
      const jsonMatch = reply.match(/```json\s*(\{[\s\S]*?\})\s*```/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[1]);
          suggestedParams = parsed.suggestedParams || null;
        } catch {}
      }

      // Extract suggested source code
      let suggestedSource = null;
      const sourceMatch = reply.match(/```source\s*([\s\S]*?)```/);
      if (sourceMatch) {
        suggestedSource = sourceMatch[1].trim();
      }

      // Clean reply (remove json/source blocks from display text)
      const cleanReply = reply
        .replace(/```json[\s\S]*?```/g, '')
        .replace(/```source[\s\S]*?```/g, '')
        .trim();

      res.json({ reply: cleanReply, suggestedParams, suggestedSource });
    } catch (err) {
      res.status(500).json({ reply: `AI Agent 错误: ${String(err)}` });
    }
  });

  // ---- Backtest (static routes MUST come before :epic wildcard) ----

  // Backtest report for ALL watchlist epics
  app.post('/api/backtest/report/all', async (req, res) => {
    try {
      const { resolution = 'MINUTE', hours = 24 } = req.body || {};
      const { BacktestEngine } = await import('../backtest/backtest-engine.js');
      const btEngine = new BacktestEngine();

      const db = getDb();
      const watchlistItems = db.prepare('SELECT epic FROM watchlist').all() as any[];
      const epics = watchlistItems.length > 0
        ? watchlistItems.map((w: any) => w.epic)
        : ['OIL_CRUDE', 'GOLD', 'SILVER'];

      const results: any[] = [];
      for (const epic of epics) {
        try {
          const now = new Date();
          const from = new Date(now.getTime() - hours * 60 * 60 * 1000);
          const candles = await marketData.fetchAndCacheCandlesSafe(epic, resolution as Resolution, from.toISOString(), now.toISOString(), 1000);
          results.push(btEngine.runDetailed(epic, candles, resolution as Resolution));
        } catch (err) {
          results.push({ epic, error: String(err), scores: [], trades: [] });
        }
      }

      res.json({ results, epics });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Greedy optimization: iterative backtest + AI agent param tuning ----
  // Uses NDJSON streaming so the frontend can show real-time progress
  // NOTE: must be registered before /api/backtest/:epic to avoid route conflict
  app.post('/api/backtest/greedy-optimize', async (req, res) => {
    try {
      const {
        resolution = 'MINUTE_5',
        hours = 24,
        strategies: strategyFilter,
        epics: epicFilter,
        maxIterations = 5,
        targetReturn = 0.03,
        initialBalance = 1000,
      } = req.body || {};

      const { BacktestEngine } = await import('../backtest/backtest-engine.js');
      const { config: appConfig } = await import('../config.js');

      if (!appConfig.openaiApiKey) {
        res.status(400).json({ error: 'OpenAI API Key 未配置' });
        return;
      }

      // Set up NDJSON streaming response
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader('Transfer-Encoding', 'chunked');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders();

      const sendEvent = (event: any) => {
        res.write(JSON.stringify(event) + '\n');
      };

      const db = getDb();
      let epics: string[];
      if (epicFilter && epicFilter.length > 0) {
        epics = epicFilter;
      } else {
        const watchlistItems = db.prepare('SELECT epic FROM watchlist').all() as any[];
        epics = watchlistItems.length > 0 ? watchlistItems.map((w: any) => w.epic) : ['OIL_CRUDE', 'GOLD', 'SILVER'];
      }

      // Per-epic params: { epic: { strategyId: params } }
      const perEpicParams: Record<string, Record<string, any>> = {};
      const strategyIds = Object.keys(STRATEGY_CONSTRUCTORS).filter(
        (sid) => !strategyFilter || strategyFilter.length === 0 || strategyFilter.includes(sid),
      );

      // Build defaults for each epic
      for (const epic of epics) {
        perEpicParams[epic] = {};
        for (const sid of strategyIds) {
          perEpicParams[epic][sid] = getStrategyDefaultParams(sid);
        }
      }

      // Merge per-epic DB overrides
      const epicParamRows = db.prepare('SELECT strategy_id, epic, params FROM strategy_epic_params').all() as any[];
      for (const row of epicParamRows) {
        if (!perEpicParams[row.epic] || !strategyIds.includes(row.strategy_id)) continue;
        const dbParams = JSON.parse(row.params || '{}');
        if (Object.keys(dbParams).length > 0) {
          perEpicParams[row.epic][row.strategy_id] = { ...perEpicParams[row.epic][row.strategy_id], ...dbParams };
        }
      }

      // currentParams used for AI prompt display (flatten first epic as reference)
      const currentParams = perEpicParams[epics[0]] || {};

      const strategySources: Record<string, string> = {};
      if (strategyFilter) {
        for (const sid of strategyFilter) {
          const filePath = path.join(STRATEGIES_DIR, `${sid}.ts`);
          if (fs.existsSync(filePath)) { strategySources[sid] = fs.readFileSync(filePath, 'utf-8'); }
        }
      }

      const { default: OpenAI } = await import('openai');
      const openai = new OpenAI({ apiKey: appConfig.openaiApiKey });

      sendEvent({ type: 'log', message: '正在获取历史K线数据...' });

      const candleCache: Record<string, any[]> = {};
      for (const epic of epics) {
        try {
          const now = new Date();
          const from = new Date(now.getTime() - hours * 60 * 60 * 1000);
          const candles = await marketData.fetchAndCacheCandlesSafe(epic, resolution as Resolution, from.toISOString(), now.toISOString(), 1000);
          candleCache[epic] = candles;
          sendEvent({ type: 'log', message: `${epic}: ${candles.length} 根K线已加载` });
        } catch (err) {
          sendEvent({ type: 'log', message: `${epic}: 数据获取失败 - ${String(err)}` });
        }
      }

      const iterations: any[] = [];
      let bestReturn = -Infinity;
      let bestParams = JSON.parse(JSON.stringify(perEpicParams));
      let consecutiveDeclines = 0;

      // Track failed attempts so AI doesn't repeat the same mistakes
      const failedAttempts: Array<{
        iteration: number;
        paramChanges: Record<string, Record<string, string>>; // sid -> { param: "old→new" }
        result: number;
        aiAnalysis: string;
      }> = [];
      let lastAiSuggestion: Record<string, any> | null = null;
      let lastAiAnalysis = '';
      let paramsBeforeAi: Record<string, any> = {}; // snapshot before AI applies changes

      for (let iter = 0; iter < maxIterations; iter++) {
        sendEvent({ type: 'log', message: `\n--- 第 ${iter + 1}/${maxIterations} 轮回测开始 ---` });

        const btEngine = new BacktestEngine();
        const epicResults: any[] = [];
        let totalPnL = 0;
        let totalTrades = 0;

        for (const epic of epics) {
          const candles = candleCache[epic];
          if (!candles || candles.length < 60) continue;
          // Pass per-epic params for this specific epic
          const epicSpecificParams = perEpicParams[epic] || currentParams;
          const result = btEngine.runDetailedFiltered(epic, candles, resolution as Resolution, { initialBalance }, strategyFilter, epicSpecificParams);
          epicResults.push(result);

          // Accumulate trade-weighted stats
          for (const sp of result.perStrategyPnL) {
            totalPnL += sp.totalReturn * sp.tradeCount;
            totalTrades += sp.tradeCount;
          }

          // Stream per-epic results
          for (const sp of result.perStrategyPnL) {
            if (sp.tradeCount > 0) {
              sendEvent({ type: 'log', message: `  ${epic} / ${sp.strategyId}: ${(sp.totalReturn * 100).toFixed(2)}% (${sp.tradeCount} 笔)` });
            }
          }
        }
        // Trade-weighted average return (not simple average across epics)
        const totalAvgReturn = totalTrades > 0 ? totalPnL / totalTrades : 0;

        sendEvent({ type: 'log', message: `第 ${iter + 1} 轮结果: 加权平均收益率 ${(totalAvgReturn * 100).toFixed(2)}% (${totalTrades} 笔交易)` });

        let summary = `## 第 ${iter + 1} 轮回测结果\n\n**平均收益率**: ${(totalAvgReturn * 100).toFixed(2)}%\n\n`;
        for (const r of epicResults) {
          summary += `### ${r.epic}\n`;
          for (const sp of r.perStrategyPnL) {
            summary += `- ${sp.strategyId}: 收益 ${(sp.totalReturn * 100).toFixed(2)}%, 交易 ${sp.tradeCount} 笔\n`;
          }
          for (const sc of r.scores) {
            if (sc.totalTrades > 0) {
              summary += `  评分 ${sc.strategyId}: 胜率=${(sc.winRate * 100).toFixed(0)}%, 盈亏比=${sc.profitFactor.toFixed(2)}, Sharpe=${sc.sharpeRatio.toFixed(2)}\n`;
            }
          }
          summary += `\n`;
        }

        const iterationData: any = {
          iteration: iter + 1,
          avgReturn: totalAvgReturn,
          params: JSON.parse(JSON.stringify(perEpicParams)),
          epicResults: epicResults.map((r) => ({ epic: r.epic, perStrategyPnL: r.perStrategyPnL, scores: r.scores })),
        };

        if (totalAvgReturn > bestReturn) {
          bestReturn = totalAvgReturn;
          bestParams = JSON.parse(JSON.stringify(perEpicParams));
          consecutiveDeclines = 0;
        } else {
          consecutiveDeclines++;

          // Record this as a failed attempt (if we have AI suggestion data from previous round)
          if (lastAiSuggestion && iter > 0) {
            const paramChanges: Record<string, Record<string, string>> = {};
            for (const [sid, params] of Object.entries(lastAiSuggestion)) {
              if (typeof params === 'object' && params !== null) {
                paramChanges[sid] = {};
                for (const [key, newVal] of Object.entries(params as Record<string, any>)) {
                  const oldVal = paramsBeforeAi[sid]?.[key];
                  if (oldVal !== undefined) {
                    paramChanges[sid][key] = `${oldVal}→${newVal}`;
                  } else {
                    paramChanges[sid][key] = `?→${newVal}`;
                  }
                }
              }
            }
            failedAttempts.push({
              iteration: iter + 1,
              paramChanges,
              result: totalAvgReturn,
              aiAnalysis: lastAiAnalysis.slice(0, 150),
            });
          }

          // Revert to best known params after 2 consecutive declines
          if (consecutiveDeclines >= 2) {
            sendEvent({ type: 'log', message: `连续 ${consecutiveDeclines} 轮下降，回退到最优参数 (收益率 ${(bestReturn * 100).toFixed(2)}%)` });
            // Deep copy best params back into working params
            for (const epic of epics) {
              if (bestParams[epic]) {
                perEpicParams[epic] = JSON.parse(JSON.stringify(bestParams[epic]));
              }
            }
            // Apply small random perturbation to escape local optimum
            for (const epic of epics) {
              if (!perEpicParams[epic]) continue;
              for (const [, params] of Object.entries(perEpicParams[epic])) {
                if (typeof params !== 'object' || params === null) continue;
                for (const [key, val] of Object.entries(params as Record<string, any>)) {
                  if (typeof val === 'number') {
                    const perturbation = 1 + (Math.random() * 0.1 - 0.05); // ±5%
                    (params as any)[key] = Number((val * perturbation).toPrecision(6));
                  }
                }
              }
            }
            sendEvent({ type: 'log', message: `已施加 ±5% 随机扰动避免重复循环` });
            consecutiveDeclines = 0;
          }
        }

        // Stream the iteration result
        sendEvent({ type: 'iteration', data: iterationData });

        if (totalAvgReturn >= targetReturn) {
          sendEvent({ type: 'log', message: `目标收益率 ${(targetReturn * 100).toFixed(2)}% 已达成!` });
          iterations.push(iterationData);
          break;
        }
        if (iter === maxIterations - 1) {
          iterations.push(iterationData);
          break;
        }

        // Call AI for param suggestions
        sendEvent({ type: 'log', message: `正在调用 AI (${appConfig.openaiModel || 'gpt-4o-mini'}) 分析并调参...` });

        let sourceContext = '';
        for (const [sid, src] of Object.entries(strategySources)) {
          sourceContext += `\n### ${sid}.ts\n\`\`\`typescript\n${src}\n\`\`\`\n`;
        }

        // Use actual current params (not initial), and include best result for reference
        const actualCurrentParams: Record<string, any> = {};
        for (const sid of strategyIds) {
          actualCurrentParams[sid] = perEpicParams[epics[0]]?.[sid] || {};
        }

        // Snapshot current params before AI changes (for failure tracking)
        paramsBeforeAi = JSON.parse(JSON.stringify(actualCurrentParams));

        // === Build enriched data for AI ===

        // 1. Trade details per strategy (up to 10 per strategy)
        let tradeDetailsSection = '## 逐笔交易明细（按策略分组）\n\n';
        const tradesByStrategy: Record<string, any[]> = {};
        for (const r of epicResults) {
          for (const t of (r.trades || [])) {
            if (!tradesByStrategy[t.strategyId]) tradesByStrategy[t.strategyId] = [];
            tradesByStrategy[t.strategyId].push({ ...t, epic: r.epic });
          }
        }
        for (const [sid, trades] of Object.entries(tradesByStrategy)) {
          const sample = trades.slice(0, 10);
          tradeDetailsSection += `### ${sid} (共${trades.length}笔，显示前${sample.length}笔)\n`;
          tradeDetailsSection += `| # | Epic | 方向 | 入场 | 出场 | 盈亏 | 胜负 | 原因 |\n|---|------|------|------|------|------|------|------|\n`;
          sample.forEach((t: any, i: number) => {
            tradeDetailsSection += `| ${i + 1} | ${t.epic} | ${t.direction} | ${t.entryPrice?.toFixed(3)} | ${t.exitPrice?.toFixed(3)} | ${t.pnl?.toFixed(2)} | ${t.won ? '✅' : '❌'} | ${(t.signalReason || '-').slice(0, 60)} |\n`;
          });
          // Loss analysis
          const losses = trades.filter((t: any) => !t.won);
          if (losses.length > 0) {
            const avgLoss = losses.reduce((s: number, t: any) => s + t.pnl, 0) / losses.length;
            tradeDetailsSection += `\n**亏损分析**: ${losses.length}/${trades.length}笔亏损, 平均亏损=${avgLoss.toFixed(2)}\n`;
          }
          tradeDetailsSection += '\n';
        }
        if (Object.keys(tradesByStrategy).length === 0) {
          tradeDetailsSection += '（本轮无交易）\n\n';
        }

        // 2. Market overview per epic (from candleCache)
        let marketSection = '## 市场概况\n\n';
        for (const epic of epics) {
          const eCandles = candleCache[epic];
          if (!eCandles || eCandles.length < 10) continue;
          const highs = eCandles.map((c: any) => c.high);
          const lows = eCandles.map((c: any) => c.low);
          const closes = eCandles.map((c: any) => c.close);
          const priceHigh = Math.max(...highs);
          const priceLow = Math.min(...lows);
          const avgRange = eCandles.reduce((s: number, c: any) => s + (c.high - c.low), 0) / eCandles.length;
          const firstClose = closes[0];
          const lastClose = closes[closes.length - 1];
          const trendPct = ((lastClose - firstClose) / firstClose) * 100;
          const meanClose = closes.reduce((s: number, c: number) => s + c, 0) / closes.length;
          const variance = closes.reduce((s: number, c: number) => s + (c - meanClose) ** 2, 0) / closes.length;
          const stdev = Math.sqrt(variance);
          marketSection += `### ${epic}\n`;
          marketSection += `- K线数: ${eCandles.length}, 价格区间: ${priceLow.toFixed(3)} - ${priceHigh.toFixed(3)}\n`;
          marketSection += `- 平均波幅(ATR近似): ${avgRange.toFixed(4)}, 波动率(σ): ${stdev.toFixed(4)}\n`;
          marketSection += `- 趋势: ${trendPct > 0 ? '上涨' : '下跌'} ${trendPct.toFixed(2)}% (${firstClose.toFixed(3)} → ${lastClose.toFixed(3)})\n\n`;
        }

        // 3. Candle sampling (last 15 + 15 evenly spaced) per epic
        let candleSection = '## K线数据采样\n\n';
        for (const epic of epics) {
          const eCandles = candleCache[epic];
          if (!eCandles || eCandles.length < 10) continue;
          candleSection += `### ${epic} (共${eCandles.length}根)\n`;
          candleSection += `| 序号 | O | H | L | C |\n|------|---|---|---|---|\n`;
          const tail = eCandles.slice(-15);
          const mainPart = eCandles.slice(0, -15);
          const step = Math.max(1, Math.floor(mainPart.length / 15));
          const sampled: any[] = [];
          for (let si = 0; si < mainPart.length && sampled.length < 15; si += step) {
            sampled.push({ idx: si, ...mainPart[si] });
          }
          for (const c of sampled) {
            candleSection += `| ${c.idx} | ${c.open?.toFixed(3)} | ${c.high?.toFixed(3)} | ${c.low?.toFixed(3)} | ${c.close?.toFixed(3)} |\n`;
          }
          if (sampled.length > 0) candleSection += `| --- | **最近15根** | --- | --- | --- |\n`;
          tail.forEach((c: any, i: number) => {
            candleSection += `| ${eCandles.length - 15 + i} | ${c.open?.toFixed(3)} | ${c.high?.toFixed(3)} | ${c.low?.toFixed(3)} | ${c.close?.toFixed(3)} |\n`;
          });
          candleSection += '\n';
        }

        // === Build K-line technical analysis ===
        let technicalSection = '## K线技术分析\n\n';
        for (const epic of epics) {
          const eCandles = candleCache[epic];
          if (!eCandles || eCandles.length < 20) continue;
          const recent = eCandles.slice(-30);
          // Consecutive bullish/bearish candles
          let bullish = 0, bearish = 0, maxBullish = 0, maxBearish = 0;
          let bigBullish = 0, bigBearish = 0;
          let upperWickTotal = 0, lowerWickTotal = 0, bodyTotal = 0;
          const avgRange = recent.reduce((s: number, c: any) => s + (c.high - c.low), 0) / recent.length;
          for (const c of recent) {
            const body = Math.abs(c.close - c.open);
            const range = c.high - c.low;
            const upperWick = c.high - Math.max(c.open, c.close);
            const lowerWick = Math.min(c.open, c.close) - c.low;
            upperWickTotal += upperWick;
            lowerWickTotal += lowerWick;
            bodyTotal += body;
            if (c.close > c.open) {
              bullish++; bearish = 0;
              if (bullish > maxBullish) maxBullish = bullish;
              if (body > avgRange * 0.7) bigBullish++;
            } else {
              bearish++; bullish = 0;
              if (bearish > maxBearish) maxBearish = bearish;
              if (body > avgRange * 0.7) bigBearish++;
            }
          }
          // Volatility trend: first half vs second half
          const half = Math.floor(eCandles.length / 2);
          const firstHalf = eCandles.slice(0, half);
          const secondHalf = eCandles.slice(half);
          const avgRange1 = firstHalf.reduce((s: number, c: any) => s + (c.high - c.low), 0) / firstHalf.length;
          const avgRange2 = secondHalf.reduce((s: number, c: any) => s + (c.high - c.low), 0) / secondHalf.length;
          const volTrend = ((avgRange2 - avgRange1) / avgRange1 * 100).toFixed(1);
          // Price distribution
          const allCloses = eCandles.map((c: any) => c.close);
          const pHigh = Math.max(...allCloses);
          const pLow = Math.min(...allCloses);
          const pMid = (pHigh + pLow) / 2;
          const inUpper = allCloses.filter((c: number) => c > pMid).length;
          const inLower = allCloses.length - inUpper;

          technicalSection += `### ${epic}\n`;
          technicalSection += `- 最近30根K线: ${bigBullish}根大阳线, ${bigBearish}根大阴线\n`;
          technicalSection += `- 最大连续阳线: ${maxBullish}, 最大连续阴线: ${maxBearish}\n`;
          technicalSection += `- 影线比: 上影线占比=${(upperWickTotal / (bodyTotal + 0.001) * 100).toFixed(0)}%, 下影线占比=${(lowerWickTotal / (bodyTotal + 0.001) * 100).toFixed(0)}%\n`;
          technicalSection += `- 波动率趋势: 后半段 vs 前半段 ${volTrend}% (${Number(volTrend) > 10 ? '波动加大' : Number(volTrend) < -10 ? '波动收窄' : '波动稳定'})\n`;
          technicalSection += `- 价格分布: ${(inUpper / allCloses.length * 100).toFixed(0)}%在上半区, ${(inLower / allCloses.length * 100).toFixed(0)}%在下半区\n`;
          technicalSection += `- 支撑: ${pLow.toFixed(3)}, 阻力: ${pHigh.toFixed(3)}, 中位: ${pMid.toFixed(3)}\n\n`;
        }

        // === Build failure history section ===
        let failureSection = '';
        if (failedAttempts.length > 0) {
          failureSection = '## ⚠️ 已失败的调参尝试（禁止重复这些方向！）\n\n';
          for (const fa of failedAttempts) {
            failureSection += `第${fa.iteration}轮: `;
            for (const [sid, changes] of Object.entries(fa.paramChanges)) {
              for (const [param, change] of Object.entries(changes)) {
                failureSection += `${sid}.${param} ${change}, `;
              }
            }
            failureSection += `→ 收益 ${(fa.result * 100).toFixed(2)}% ❌\n`;
            if (fa.aiAnalysis) failureSection += `  AI当时分析: "${fa.aiAnalysis.slice(0, 100)}"\n`;
          }
          // Summarize repeated failure patterns
          const failedParamDirs: Record<string, number> = {};
          for (const fa of failedAttempts) {
            for (const [sid, changes] of Object.entries(fa.paramChanges)) {
              for (const [param, change] of Object.entries(changes)) {
                const parts = change.split('→');
                if (parts.length === 2) {
                  const oldV = parseFloat(parts[0]);
                  const newV = parseFloat(parts[1]);
                  if (!isNaN(oldV) && !isNaN(newV)) {
                    const dir = newV > oldV ? '提高' : '降低';
                    const key = `${dir} ${sid}.${param}`;
                    failedParamDirs[key] = (failedParamDirs[key] || 0) + 1;
                  }
                }
              }
            }
          }
          for (const [dir, count] of Object.entries(failedParamDirs)) {
            if (count >= 2) {
              failureSection += `\n🚫 "${dir}" 已失败 ${count} 次！必须尝试完全不同的方向或参数维度！\n`;
            }
          }
          failureSection += '\n';
        }

        // === Build parameter diff section ===
        let diffSection = '';
        const bestParamsFlat = bestParams[epics[0]] || {};
        const hasDiff = JSON.stringify(actualCurrentParams) !== JSON.stringify(bestParamsFlat);
        if (hasDiff && bestReturn > -Infinity) {
          diffSection = '## 当前参数 vs 历史最优参数\n| 策略 | 参数 | 当前值 | 最优值 | 差异 |\n|------|------|--------|--------|------|\n';
          for (const [sid, curParams] of Object.entries(actualCurrentParams)) {
            const bestP = bestParamsFlat[sid] || {};
            for (const [key, curVal] of Object.entries(curParams as Record<string, any>)) {
              const bestVal = (bestP as any)[key];
              if (bestVal !== undefined && curVal !== bestVal && typeof curVal === 'number' && typeof bestVal === 'number') {
                const pctDiff = ((curVal - bestVal) / bestVal * 100).toFixed(1);
                diffSection += `| ${sid} | ${key} | ${curVal} | ${bestVal} | ${Number(pctDiff) > 0 ? '+' : ''}${pctDiff}% |\n`;
              }
            }
          }
          diffSection += '\n';
        }

        const aiPrompt = `## 当前参数（本轮使用的）
${JSON.stringify(actualCurrentParams, null, 2)}

## 历史最优收益率: ${(bestReturn > -Infinity ? (bestReturn * 100).toFixed(2) : 'N/A')}% (来自第 ${iterations.length > 0 ? iterations.reduce((best: any, it: any) => it.avgReturn > best.avgReturn ? it : best).iteration : 1} 轮)
## 历史最优参数
${JSON.stringify(bestParamsFlat, null, 2)}

${diffSection}

## 策略源码（包含可调参数的 private 字段）
${sourceContext}

## 本轮回测结果
${summary}

${marketSection}
${technicalSection}
${candleSection}
${tradeDetailsSection}

${failureSection}

## 历史轮次表现
${iterations.map((it: any) => `第${it.iteration}轮: 收益${(it.avgReturn * 100).toFixed(2)}%`).join(' → ') || '(首轮)'}
${totalAvgReturn < bestReturn ? `⚠️ 本轮收益 ${(totalAvgReturn * 100).toFixed(2)}% 低于历史最优 ${(bestReturn * 100).toFixed(2)}%。` : '✅ 本轮是目前最优。'}

## 目标
当前收益率 ${(totalAvgReturn * 100).toFixed(2)}%（${totalTrades}笔交易），目标 ${(targetReturn * 100).toFixed(2)}%。

## 可调参数清单（字段名必须完全匹配）
| 策略ID | 可调参数 |
|--------|----------|
| mean-reversion | moveRatioThreshold(0.8), stopBufferMult(0.1), targetBufferMult(0.1), minRR(0.5) |
| rsi-reversal | oversoldThreshold(30), overboughtThreshold(70), stopAtrMult(1.5), targetAtrMult(2) |
| bollinger-bounce | squeezeThreshold(0.02), stopAtrMult(0.5), minRR(1.0) |
| macd-crossover | zeroFilterPct(0.0001), stopAtrMult(0.2), rrMultiplier(1.5) |
| ema-scalping | stopAtrMult(0.5), targetAtrMult(1.0) |
| momentum-acceleration | confirmBars(3), minAccelPct(0.0002), stopAtrMult(0.3), targetAtrMult(1.5), entryOffsetMult(0.1) |
| deceleration-fade | formationBars(10), execBars(3), minRangeAtr(0.4), maxRangeAtr(2.0), maxCloseStdevAtr(0.35), maxAvgBodyRatio(0.5), minVelocity(0.1), entryOffsetAtr(0.08), stopAtr(0.6), targetOffsetAtr(0.05), minRewardRisk(1.0) |

## 输出格式（严格按此格式！）
先写3-5句专业分析（必须包含：市场状态判断、亏损模式识别、参数调整理由），然后写一个JSON代码块：

\`\`\`json
{
  "mean-reversion": {"moveRatioThreshold": 0.65, "minRR": 0.4},
  "rsi-reversal": {"oversoldThreshold": 25}
}
\`\`\``;

        try {
          const completion = await openai.chat.completions.create({
            model: appConfig.openaiModel || 'gpt-4o-mini',
            messages: [
              { role: 'system', content: `你是一位拥有15年经验的量化交易策略优化专家，精通CFD、期货、大宗商品(原油、黄金、白银)交易。

你的专业领域：
- K线形态分析（吞没形态、锤子线、十字星、连续阳线/阴线趋势）
- 市场微结构分析（波动率状态、趋势强度、支撑阻力位、均值回归条件）
- 策略参数调优（基于历史回测数据的系统化调参）

你的分析框架（必须按此顺序思考）：
1. **市场状态判断**：根据K线数据判断趋势/震荡/突破。趋势市中均值回归应收紧入场，震荡市应放宽。
2. **亏损模式识别**：逐笔分析亏损交易的共同特征：
   - 止损太紧（频繁扫损后价格反转）→ 放宽stopBufferMult
   - 止损太松（单笔亏损过大）→ 收紧stopBufferMult
   - 入场太早/过于频繁 → 提高入场阈值
   - 目标太远（反弹不到目标就回头）→ 收紧targetBufferMult
   - 目标太近（过早止盈）→ 放宽targetBufferMult
3. **参数组合思维**：参数有联动关系，不要只调1个参数：
   - 放宽入场 + 收紧止损 = 更多交易但更快止损
   - 收紧入场 + 放宽止损 = 更少但更高质量的交易
4. **失败历史**：查看"已失败的调参尝试"，绝对不重复已证明失败的方向。如果某方向失败了，尝试相反方向或完全不同的参数维度。
5. **多维度探索**：如果主参数已接近最优（如moveRatioThreshold），必须探索其他维度（stopBufferMult、targetBufferMult等）。

调参幅度规则：
- 正常调整：≤15%
- 0交易策略：可调20-40%
- 连续失败后探索新方向：可调≤25%

输出格式：先写3-5句专业分析，然后返回一个\`\`\`json\`\`\`代码块。JSON格式: {"strategy-id": {"paramName": value}}。不要返回其他代码块。` },
              { role: 'user', content: aiPrompt },
            ],
            max_completion_tokens: 2000,
          });
          const aiReply = completion.choices[0]?.message?.content || '';

          sendEvent({ type: 'log', message: `AI 原始回复长度: ${aiReply.length} 字符` });

          // Extract analysis text (before JSON block)
          const analysisText = aiReply.replace(/```json[\s\S]*?```/g, '').replace(/```[\s\S]*?```/g, '').trim();
          lastAiAnalysis = analysisText;
          if (analysisText) {
            sendEvent({ type: 'ai_reply', message: analysisText });
            iterationData.aiReply = analysisText;
          }

          // Try multiple patterns to extract JSON
          let suggestedParams: Record<string, any> | null = null;
          const jsonMatch = aiReply.match(/```json\s*([\s\S]*?)```/);
          if (jsonMatch) {
            try { suggestedParams = JSON.parse(jsonMatch[1]); } catch {}
          }
          if (!suggestedParams) {
            // Try matching any code block
            const codeMatch = aiReply.match(/```\s*([\s\S]*?)```/);
            if (codeMatch) {
              try { suggestedParams = JSON.parse(codeMatch[1]); } catch {}
            }
          }
          if (!suggestedParams) {
            // Try matching raw JSON object (greedy, last resort)
            const rawMatch = aiReply.match(/\{[\s\S]*\}/);
            if (rawMatch) {
              try { suggestedParams = JSON.parse(rawMatch[0]); } catch {}
            }
          }

          if (suggestedParams && typeof suggestedParams === 'object') {
            lastAiSuggestion = suggestedParams;
            sendEvent({ type: 'log', message: `AI 建议参数调整: ${JSON.stringify(suggestedParams)}` });
            // Apply AI suggestions to all epics being optimized
            for (const [sid, params] of Object.entries(suggestedParams)) {
              if (typeof params === 'object' && params !== null) {
                for (const epic of epics) {
                  if (perEpicParams[epic]) {
                    perEpicParams[epic][sid] = { ...(perEpicParams[epic][sid] || {}), ...(params as Record<string, any>) };
                  }
                }
              }
            }
          } else {
            sendEvent({ type: 'log', message: `AI 未返回有效JSON。原始回复: ${aiReply.slice(0, 300)}` });
          }
        } catch (aiErr) {
          iterationData.aiError = String(aiErr);
          sendEvent({ type: 'log', message: `AI 错误: ${String(aiErr)}` });
          iterations.push(iterationData);
          break;
        }

        iterations.push(iterationData);
      }

      // Send final summary event
      sendEvent({
        type: 'done',
        data: {
          iterations, bestReturn, bestParams,
          totalIterations: iterations.length,
          targetReached: bestReturn >= targetReturn,
          resolution, hours, epics,
          strategies: strategyFilter || [],
        },
      });

      res.end();
    } catch (err) {
      // If headers already sent, write error as NDJSON
      if (res.headersSent) {
        res.write(JSON.stringify({ type: 'error', message: String(err) }) + '\n');
        res.end();
      } else {
        res.status(500).json({ error: String(err) });
      }
    }
  });

  // ---- Apply greedy optimization params (per-epic) ----
  // NOTE: must be registered before /api/backtest/:epic to avoid route conflict
  app.post('/api/backtest/greedy-optimize/apply', (req, res) => {
    try {
      const { params, resolution, hours, epics, bestReturn } = req.body;
      if (!params || typeof params !== 'object') {
        res.status(400).json({ error: 'params is required' });
        return;
      }
      const db = getDb();
      const now = Date.now();
      const optimizationInfo = JSON.stringify({
        appliedAt: new Date(now).toISOString(), resolution, hours, epics, bestReturn, source: 'greedy-optimize',
      });

      // Support two formats:
      // 1. Per-epic: { "GOLD": { "mean-reversion": {...} }, "SILVER": { ... } }
      // 2. Legacy global: { "mean-reversion": {...}, "rsi-reversal": {...} }
      const firstValue = Object.values(params)[0];
      const isPerEpic = firstValue && typeof firstValue === 'object' && !Array.isArray(firstValue)
        && Object.values(firstValue).every((v: any) => typeof v === 'object' && v !== null);

      if (isPerEpic) {
        // Per-epic format
        const epicStmt = db.prepare(`
          INSERT INTO strategy_epic_params (strategy_id, epic, params, optimized_at, optimization_info, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(strategy_id, epic) DO UPDATE SET params = ?, optimized_at = ?, optimization_info = ?, updated_at = ?
        `);
        for (const [epic, strategies] of Object.entries(params)) {
          for (const [strategyId, strategyParams] of Object.entries(strategies as Record<string, any>)) {
            const paramsJson = JSON.stringify(strategyParams);
            epicStmt.run(strategyId, epic, paramsJson, now, optimizationInfo, now, paramsJson, now, optimizationInfo, now);
          }
        }
      } else {
        // Legacy global format — save to all provided epics
        const targetEpics = epics && epics.length > 0 ? epics : ['OIL_CRUDE', 'GOLD', 'SILVER'];
        const epicStmt = db.prepare(`
          INSERT INTO strategy_epic_params (strategy_id, epic, params, optimized_at, optimization_info, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(strategy_id, epic) DO UPDATE SET params = ?, optimized_at = ?, optimization_info = ?, updated_at = ?
        `);
        for (const [strategyId, strategyParams] of Object.entries(params)) {
          const paramsJson = JSON.stringify(strategyParams);
          for (const epic of targetEpics) {
            epicStmt.run(strategyId, epic, paramsJson, now, optimizationInfo, now, paramsJson, now, optimizationInfo, now);
          }
        }
      }
      res.json({ success: true, appliedStrategies: Object.keys(params), optimizedAt: new Date(now).toISOString() });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Backtest :epic wildcard ----
  app.post('/api/backtest/:epic', async (req, res) => {
    try {
      // Try local candle cache first, fall back to API
      {
        const candles = marketData.getCandles(req.params.epic, 'MINUTE');
        if (candles.length >= 60) {
          const { BacktestEngine } = await import('../backtest/backtest-engine.js');
          const btEngine = new BacktestEngine();
          const scores = btEngine.run(req.params.epic, candles);
          res.json({ scores });
          return;
        }
      }
      const scores = await backtestRunner.runForEpic(req.params.epic);
      res.json({ scores });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Prices ----
  app.get('/api/prices/:epic', async (req, res) => {
    try {
      const { resolution, from, to } = req.query;
      const res_type = ((resolution as string) || 'MINUTE') as Resolution;
      const candles = await marketData.fetchAndCacheCandlesSafe(
        req.params.epic,
        res_type,
        from as string | undefined,
        to as string | undefined,
        200,
      );
      res.json({ candles });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Markets ----
  app.get('/api/markets/search', async (req, res) => {
    try {
      const term = req.query.term as string;
      const result = await marketData.searchMarkets(term || '');
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get('/api/markets/:epic', async (req, res) => {
    try {
      const details = await marketData.getMarketDetails(req.params.epic);
      res.json(details);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Watchlist ----
  app.get('/api/watchlist', (_req, res) => {
    try {
      const db = getDb();
      const items = db.prepare('SELECT * FROM watchlist ORDER BY added_at DESC').all();
      res.json({ items });
    } catch {
      res.json({ items: [] });
    }
  });

  app.post('/api/watchlist', (req, res) => {
    try {
      const db = getDb();
      const { epic, name, notes } = req.body;
      db.prepare('INSERT OR IGNORE INTO watchlist (epic, name, notes) VALUES (?, ?, ?)').run(epic, name, notes ?? null);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.delete('/api/watchlist/:epic', (req, res) => {
    try {
      const db = getDb();
      db.prepare('DELETE FROM watchlist WHERE epic = ?').run(req.params.epic);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Agent ----
  app.get('/api/agent/decisions', (_req, res) => {
    try {
      const db = getDb();
      const decisions = db.prepare('SELECT * FROM agent_decisions ORDER BY timestamp DESC LIMIT 50').all();
      res.json({ decisions });
    } catch {
      res.json({ decisions: [] });
    }
  });

  app.get('/api/agent/config', (_req, res) => {
    if (agentScheduler) {
      res.json(agentScheduler.getConfig());
    } else {
      res.json({ enabled: false, triggerMode: 'manual', intervalMinutes: 20, model: 'gpt-5-mini', temperature: 0.3, maxTokens: 1024 });
    }
  });

  app.put('/api/agent/config', (req, res) => {
    if (agentScheduler) {
      agentScheduler.updateConfig(req.body);
      res.json(agentScheduler.getConfig());
    } else {
      res.status(400).json({ error: 'Agent not available' });
    }
  });

  app.get('/api/agent/status', (_req, res) => {
    res.json({ status: agentScheduler?.getStatus() ?? 'idle' });
  });

  app.post('/api/agent/trigger', async (req, res) => {
    if (!agentScheduler) {
      res.status(400).json({ error: 'Agent not available' });
      return;
    }
    try {
      const decision = await agentScheduler.trigger(req.body?.epic);
      res.json({ decision });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get('/api/agent/performance', (_req, res) => {
    if (!agentScheduler) {
      res.json({ totalDecisions: 0, tradesExecuted: 0, winRate: 0, avgPnl: 0, bestTrade: 0, worstTrade: 0 });
      return;
    }
    const epic = (_req as any).query?.epic as string | undefined;
    res.json(agentScheduler.getAgent().getPerformanceSummary(epic));
  });

  // ---- Server restart ----
  app.post('/api/server/restart', (_req, res) => {
    res.json({ success: true, message: 'Server restarting...' });
    // tsx watch will detect file changes and restart automatically
    // Touch the index file to trigger restart
    setTimeout(() => {
      try {
        const indexPath = path.resolve(__dirname, '../index.ts');
        const content = fs.readFileSync(indexPath, 'utf-8');
        fs.writeFileSync(indexPath, content, 'utf-8');
      } catch {
        // fallback: just exit and let process manager restart
        process.exit(0);
      }
    }, 500);
  });

  // ---- Backtest detailed report ----
  app.post('/api/backtest/:epic/report', async (req, res) => {
    try {
      const { resolution = 'MINUTE', hours = 24 } = req.body || {};
      const { BacktestEngine } = await import('../backtest/backtest-engine.js');
      const btEngine = new BacktestEngine();

      // Fetch candles
      const now = new Date();
      const from = new Date(now.getTime() - hours * 60 * 60 * 1000);
      const candles = await marketData.fetchAndCacheCandlesSafe(req.params.epic, resolution as Resolution, from.toISOString(), now.toISOString(), 1000);

      const result = btEngine.runDetailed(req.params.epic, candles, resolution as Resolution);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Generate Markdown report (with strategy/epic filtering + per-strategy P&L) ----
  app.post('/api/backtest/report/markdown', async (req, res) => {
    try {
      const { resolution = 'MINUTE', hours = 24, strategies: strategyFilter, epics: epicFilter, initialBalance = 1000 } = req.body || {};
      const { BacktestEngine } = await import('../backtest/backtest-engine.js');
      const btEngine = new BacktestEngine();

      const db = getDb();

      // Determine epics
      let epics: string[];
      if (epicFilter && epicFilter.length > 0) {
        epics = epicFilter;
      } else {
        const watchlistItems = db.prepare('SELECT epic FROM watchlist').all() as any[];
        epics = watchlistItems.length > 0
          ? watchlistItems.map((w: any) => w.epic)
          : ['OIL_CRUDE', 'GOLD', 'SILVER'];
      }

      // Strategy param configs from DB
      const strategyConfigs = db.prepare('SELECT * FROM strategy_configs').all() as any[];
      const paramMap: Record<string, any> = {};
      for (const cfg of strategyConfigs) {
        paramMap[cfg.strategy_id] = { params: JSON.parse(cfg.params || '{}'), execMode: cfg.exec_mode };
      }

      const STRATEGY_NAMES: Record<string, string> = {
        'mean-reversion': '均值回归 (Mean Reversion)',
        'rsi-reversal': 'RSI 反转 (RSI Reversal)',
        'bollinger-bounce': '布林带反弹 (Bollinger Bounce)',
        'macd-crossover': 'MACD 交叉 (MACD Crossover)',
        'ema-scalping': 'EMA 剥头皮 (EMA Scalping)',
        'momentum-acceleration': '动量加速度 (Momentum Acceleration)',
        'deceleration-fade': '区间过冲回归 (Range-Center Overshoot Reversion)',
      };

      const STRATEGY_DESCS: Record<string, string> = {
        'mean-reversion': '价格快速偏离后回归均值。基于前一根K线的OHLC区间，当价格快速冲向High/Low时反向入场，目标回归Open。',
        'rsi-reversal': 'RSI(14)超买(>70)/超卖(<30)反转策略。等待RSI从极端区域回穿阈值线时入场。',
        'bollinger-bounce': '价格触及布林带(20,2)边界后反弹至中轨。带宽挤压时过滤信号。',
        'macd-crossover': 'MACD(12,26,9)金叉/死叉+柱状图连续递增确认。趋势跟随策略。',
        'ema-scalping': 'EMA(9)与EMA(21)交叉，EMA(50)趋势过滤。短线剥头皮。',
        'momentum-acceleration': '监测连续K线的价格加速度(Δv > 0)，确认持续加速后顺势入场。',
        'deceleration-fade': '3阶段算法：(1)稳定区间检测(σ/ATR+体/区间比) → (2)速度/加速度突破检测 → (3)影线衰竭确认后反向入场回归区间中心。推荐5-15min级别。',
      };

      // Determine which strategies to show in descriptions
      const selectedStrategies = strategyFilter && strategyFilter.length > 0
        ? Object.entries(STRATEGY_NAMES).filter(([id]) => strategyFilter.includes(id))
        : Object.entries(STRATEGY_NAMES);

      let md = `# 回测报告 — Backtest Report\n\n`;
      md += `**生成时间**: ${new Date().toISOString()}\n`;
      md += `**回测周期**: ${hours} 小时\n`;
      md += `**K线级别**: ${resolution}\n`;
      md += `**初始资金**: $${initialBalance.toLocaleString()}\n`;
      md += `**品种列表**: ${epics.join(', ')}\n`;
      md += `**策略列表**: ${selectedStrategies.map(([, name]) => name).join(', ')}\n\n`;
      md += `---\n\n`;

      // Strategy descriptions section
      md += `## 策略说明\n\n`;
      for (const [id, name] of selectedStrategies) {
        md += `### ${name}\n`;
        md += `- **ID**: \`${id}\`\n`;
        md += `- **描述**: ${STRATEGY_DESCS[id] || ''}\n`;
        md += `- **运行模式**: ${paramMap[id]?.execMode || 'signal-only'}\n`;
        const params = paramMap[id]?.params;
        if (params && Object.keys(params).length > 0) {
          md += `- **当前参数**:\n`;
          for (const [k, v] of Object.entries(params)) {
            md += `  - \`${k}\`: ${v}\n`;
          }
        }
        md += `\n`;
      }

      md += `---\n\n`;

      // Per-epic results using filtered engine
      for (const epic of epics) {
        try {
          const now = new Date();
          const from = new Date(now.getTime() - hours * 60 * 60 * 1000);
          const candles = await marketData.fetchAndCacheCandlesSafe(epic, resolution as Resolution, from.toISOString(), now.toISOString(), 1000);

          const result = btEngine.runDetailedFiltered(epic, candles, resolution as Resolution, { initialBalance }, strategyFilter);

          md += `## ${epic}\n\n`;
          md += `- **K线数量**: ${result.candleCount}\n\n`;

          // Per-strategy P&L table
          md += `### 策略独立收益\n\n`;
          md += `| 策略 | 初始余额 | 最终余额 | 盈亏 | 收益率 | 交易数 |\n`;
          md += `|------|----------|----------|------|--------|--------|\n`;
          for (const sp of result.perStrategyPnL) {
            const pnlStr = sp.totalPnL >= 0 ? `+${sp.totalPnL.toFixed(2)}` : sp.totalPnL.toFixed(2);
            const retStr = `${(sp.totalReturn * 100).toFixed(2)}%`;
            md += `| ${STRATEGY_NAMES[sp.strategyId] || sp.strategyId} | ${sp.initialBalance.toFixed(2)} | ${sp.finalBalance.toFixed(2)} | ${pnlStr} | ${retStr} | ${sp.tradeCount} |\n`;
          }
          md += `\n`;

          // Strategy scores table
          md += `### 策略评分\n\n`;
          md += `| 策略 | 胜率 | 盈亏比 | Sharpe | 最大回撤 | 交易数 | 综合评分 |\n`;
          md += `|------|------|--------|--------|----------|--------|----------|\n`;
          for (const score of result.scores) {
            if (score.totalTrades === 0) {
              md += `| ${STRATEGY_NAMES[score.strategyId] || score.strategyId} | - | - | - | - | 0 | 0.000 |\n`;
            } else {
              md += `| ${STRATEGY_NAMES[score.strategyId] || score.strategyId} | ${(score.winRate * 100).toFixed(0)}% | ${score.profitFactor.toFixed(2)} | ${score.sharpeRatio.toFixed(2)} | ${(score.maxDrawdown * 100).toFixed(1)}% | ${score.totalTrades} | ${score.compositeScore.toFixed(3)} |\n`;
            }
          }
          md += `\n`;

          // Trade details
          if (result.trades.length > 0) {
            md += `### 交易明细 (${result.trades.length} 笔)\n\n`;
            md += `| # | 策略 | 方向 | 入场价(Limit) | 止损(SL) | 止盈(TP) | 实际出场 | 盈亏 | 置信度 | 原因 |\n`;
            md += `|---|------|------|--------------|----------|----------|----------|------|--------|------|\n`;
            result.trades.forEach((t, idx) => {
              const dp = t.entryPrice < 10 ? 4 : t.entryPrice < 100 ? 3 : 2;
              const dir = t.direction === 'BUY' ? 'BUY(做多)' : 'SELL(做空)';
              const pnlStr = t.pnl >= 0 ? `+${t.pnl.toFixed(2)}` : t.pnl.toFixed(2);
              const result_emoji = t.won ? 'WIN' : 'LOSS';
              const reason = (t.signalReason || '-').replace(/\|/g, '/');
              md += `| ${idx + 1} | ${t.strategyId} | ${dir} | ${(t.signalEntry ?? t.entryPrice).toFixed(dp)} | ${(t.signalStop ?? 0).toFixed(dp)} | ${(t.signalTarget ?? 0).toFixed(dp)} | ${t.exitPrice.toFixed(dp)} | ${pnlStr} (${result_emoji}) | ${((t.signalConfidence ?? 0) * 100).toFixed(0)}% | ${reason.length > 60 ? reason.slice(0, 60) + '...' : reason} |\n`;
            });
            md += `\n`;
          } else {
            md += `### 交易明细\n\n无交易信号触发。\n\n`;
          }

          md += `---\n\n`;
        } catch (err) {
          md += `## ${epic}\n\n回测失败: ${String(err)}\n\n---\n\n`;
        }
      }

      // Summary
      md += `## 总结\n\n`;
      md += `- **回测配置**: 初始余额 1000, 单笔风险 1%, 最大持仓 3, 点差 0.05\n\n`;
      md += `## AI 参数优化建议\n\n`;
      md += `请将此报告发送给 AI Agent，AI 将基于回测数据分析各策略的表现，并给出参数调整建议。\n`;
      md += `重点关注：\n`;
      md += `1. 胜率低于 40% 的策略 → 考虑调整入场条件或过滤器\n`;
      md += `2. 盈亏比低于 1.0 的策略 → 调整止损/止盈距离\n`;
      md += `3. Sharpe ratio 为负的策略 → 考虑禁用或重大参数调整\n`;
      md += `4. 0 交易数的策略 → 参数可能过严，建议放宽\n`;

      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="backtest-report-${new Date().toISOString().slice(0, 10)}.md"`);
      res.send(md);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // ---- Debug logs (recent server log lines) ----
  app.get('/api/debug/logs', (_req, res) => {
    try {
      const logFile = path.resolve(process.cwd(), 'trading.log');
      if (!fs.existsSync(logFile)) {
        res.json({ lines: [] });
        return;
      }
      const content = fs.readFileSync(logFile, 'utf-8');
      const lines = content.split('\n').filter(Boolean).slice(-200);
      res.json({ lines });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  return app;
}
