import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, '../../../data/trading.db');

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

export function initDatabase(): Database.Database {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  createTables(db);
  logger.info(`Database initialized at ${DB_PATH}`);
  return db;
}

function createTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      epic TEXT NOT NULL,
      direction TEXT NOT NULL,
      size REAL NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      stop_level REAL,
      profit_level REAL,
      pnl REAL,
      strategy_id TEXT NOT NULL,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER,
      status TEXT NOT NULL DEFAULT 'open'
    );

    CREATE TABLE IF NOT EXISTS backtest_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id TEXT NOT NULL,
      epic TEXT NOT NULL,
      date TEXT NOT NULL,
      win_rate REAL NOT NULL,
      profit_factor REAL NOT NULL,
      sharpe_ratio REAL NOT NULL,
      max_drawdown REAL NOT NULL,
      total_trades INTEGER NOT NULL,
      composite_score REAL NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
    );

    CREATE TABLE IF NOT EXISTS candle_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      epic TEXT NOT NULL,
      resolution TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL,
      UNIQUE(epic, resolution, timestamp)
    );

    CREATE TABLE IF NOT EXISTS strategy_configs (
      strategy_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      params TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
    );

    CREATE TABLE IF NOT EXISTS agent_decisions (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      epic TEXT NOT NULL,
      action TEXT NOT NULL,
      confidence REAL NOT NULL,
      reasoning TEXT NOT NULL,
      suggested_stop REAL,
      suggested_target REAL,
      suggested_size REAL,
      strategy_overrides TEXT
    );

    CREATE TABLE IF NOT EXISTS watchlist (
      epic TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      added_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
      notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_trades_epic ON trades(epic);
    CREATE INDEX IF NOT EXISTS idx_trades_strategy ON trades(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_date ON backtest_results(date, epic);
    CREATE INDEX IF NOT EXISTS idx_candle_cache ON candle_cache(epic, resolution, timestamp);
    CREATE TABLE IF NOT EXISTS strategy_epic_params (
      strategy_id TEXT NOT NULL,
      epic TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '{}',
      optimized_at INTEGER,
      optimization_info TEXT,
      updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
      PRIMARY KEY (strategy_id, epic)
    );

    CREATE INDEX IF NOT EXISTS idx_agent_decisions_ts ON agent_decisions(timestamp);
  `);

  // Migration: seed strategy_epic_params from existing strategy_configs.params
  try {
    const existingEpicParams = db.prepare('SELECT COUNT(*) as cnt FROM strategy_epic_params').get() as any;
    if (existingEpicParams.cnt === 0) {
      const configs = db.prepare('SELECT strategy_id, params FROM strategy_configs').all() as any[];
      const epics = db.prepare('SELECT epic FROM watchlist').all() as any[];
      if (configs.length > 0 && epics.length > 0) {
        const insert = db.prepare('INSERT OR IGNORE INTO strategy_epic_params (strategy_id, epic, params) VALUES (?, ?, ?)');
        for (const cfg of configs) {
          const params = cfg.params || '{}';
          if (params === '{}') continue;
          for (const e of epics) {
            insert.run(cfg.strategy_id, e.epic, params);
          }
        }
        logger.info(`Migrated strategy params to per-epic table (${configs.length} strategies × ${epics.length} epics)`);
      }
    }
  } catch {}

  // Migration: add exec_mode column to strategy_configs if missing
  try {
    db.exec(`ALTER TABLE strategy_configs ADD COLUMN exec_mode TEXT NOT NULL DEFAULT 'signal-only'`);
  } catch {
    // Column already exists
  }

  // Migration: add optimization tracking columns to strategy_configs
  try {
    db.exec(`ALTER TABLE strategy_configs ADD COLUMN optimized_at INTEGER`);
  } catch {}
  try {
    db.exec(`ALTER TABLE strategy_configs ADD COLUMN optimization_info TEXT`);
  } catch {}

  // Migration: add sort_order column to strategy_configs for drag-reorder
  try {
    db.exec(`ALTER TABLE strategy_configs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
  } catch {}

  // Migration: add exec_mode column to strategy_epic_params for per-epic mode override
  try {
    db.exec(`ALTER TABLE strategy_epic_params ADD COLUMN exec_mode TEXT`);
  } catch {}

  // Migration: add outcome tracking columns to agent_decisions
  try {
    db.exec(`ALTER TABLE agent_decisions ADD COLUMN deal_id TEXT`);
  } catch {}
  try {
    db.exec(`ALTER TABLE agent_decisions ADD COLUMN outcome_pnl REAL`);
  } catch {}
  try {
    db.exec(`ALTER TABLE agent_decisions ADD COLUMN outcome_status TEXT`);
  } catch {}
  try {
    db.exec(`ALTER TABLE agent_decisions ADD COLUMN outcome_recorded_at INTEGER`);
  } catch {}
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
    logger.info('Database closed');
  }
}
