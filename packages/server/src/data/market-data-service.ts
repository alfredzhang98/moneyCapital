import { EventEmitter } from 'events';
import type { Candle, Tick, Resolution, Position } from '@capital-trader/shared';
import { CandleStore } from './candle-store.js';
import { PriceFeed } from './price-feed.js';
import { TtlCache } from './cache.js';
import type { CapitalWsClient } from '../api/ws-client.js';
import * as api from '../api/rest-client.js';
import { getDb } from '../db/database.js';
import { logger } from '../logger.js';

/**
 * Single entry point for all Capital.com market data.
 *
 * Memory (CandleStore) → SQLite (candle_cache) → REST API
 *
 * All consumers should use this service instead of importing rest-client directly for data reads.
 * Trading operations (createPosition, closePosition, etc.) remain in OrderManager via rest-client.
 */
export class MarketDataService extends EventEmitter {
  private candleStore: CandleStore;
  private priceFeed: PriceFeed;
  private latestTicks = new Map<string, Tick>();
  private marketStatus = new Map<string, string>();
  private intervals: ReturnType<typeof setInterval>[] = [];
  private pollBackoff = 0;
  private consecutiveFails = 0;
  private candlePollingActive = false;
  private tickPollingActive = false;
  /** Track last emitted candle:closed timestamp per epic:resolution to prevent duplicates */
  private lastEmittedCloseTs = new Map<string, number>();

  // ── TTL Caches ──────────────────────────────────────────
  private accountCache = new TtlCache<any>();
  private positionsCache = new TtlCache<any>();
  private marketDetailsCache = new TtlCache<any>();

  private static readonly ACCOUNT_TTL = 10_000;      // 10s
  private static readonly POSITIONS_TTL = 5_000;      // 5s
  private static readonly MARKET_DETAILS_TTL = 86_400_000; // 24h

  constructor(
    private wsClient: CapitalWsClient,
  ) {
    super();
    this.candleStore = new CandleStore();
    this.priceFeed = new PriceFeed(wsClient, this.candleStore);

    // Forward PriceFeed events (and track timestamps for dedup with REST polling)
    this.priceFeed.on('candle:closed', (event) => {
      const closeKey = `${event.epic}:${event.resolution}`;
      this.lastEmittedCloseTs.set(closeKey, event.candle.timestamp);
      this.emit('candle:closed', event);
    });
    this.priceFeed.on('candle:update', (event) => this.emit('candle:update', event));
    this.priceFeed.on('tick', (event: { epic: string; tick: Tick }) => {
      const isFirst = !this.latestTicks.has(event.epic);
      this.latestTicks.set(event.epic, event.tick);
      this.emit('tick', event);
      if (isFirst) {
        logger.info(`First WS tick for ${event.epic}: bid=${event.tick.bid} ask=${event.tick.ask}`);
      }
    });
  }

  // ── Candle Data (memory → DB → API) ────────────────────────

  /**
   * Get candles from the fastest available source.
   * 1. In-memory CandleStore
   * 2. SQLite candle_cache
   * 3. Capital.com REST API (fetches and caches)
   */
  getCandles(epic: string, resolution: Resolution, count?: number): Candle[] {
    // 1. Check in-memory first
    const memCandles = this.candleStore.getCandles(epic, resolution, count);
    if (memCandles.length > 0) {
      return count ? memCandles.slice(-count) : memCandles;
    }

    // 2. Check SQLite
    const dbCandles = this.loadCandlesFromDb(epic, resolution, count);
    if (dbCandles.length > 0) {
      // Load into memory for future fast access
      this.candleStore.loadCandles(epic, resolution, dbCandles);
      return count ? dbCandles.slice(-count) : dbCandles;
    }

    return [];
  }

  /**
   * Fetch candles from Capital.com REST API, persist to DB and memory.
   * Use this for explicit history loading (warmup, backtest, chart data).
   */
  async fetchAndCacheCandles(
    epic: string,
    resolution: Resolution,
    from?: string,
    to?: string,
    max = 1000,
  ): Promise<Candle[]> {
    const priceData = await api.getPrices(epic, resolution, from, to, max);
    const candles = api.mapPricesToCandles(priceData.prices);

    if (candles.length > 0) {
      // Persist to SQLite
      this.persistCandlesToDb(epic, resolution, candles);
      // Load into memory
      this.candleStore.loadCandles(epic, resolution, candles);
    }

    return candles;
  }

  /**
   * Fetch candles with date range fallback (handles weekends/market closed).
   * Tries date range first, falls back to latest N candles.
   */
  async fetchAndCacheCandlesSafe(
    epic: string,
    resolution: Resolution,
    from?: string,
    to?: string,
    fallbackMax = 200,
  ): Promise<Candle[]> {
    try {
      if (from && to) {
        return await this.fetchAndCacheCandles(epic, resolution, from, to);
      }
    } catch {
      // Fall through to fallback
    }
    return this.fetchAndCacheCandles(epic, resolution, undefined, undefined, fallbackMax);
  }

  /** Direct access to CandleStore for PriceFeed integration */
  getCandleStore(): CandleStore {
    return this.candleStore;
  }

  /** Direct access to PriceFeed for event binding */
  getPriceFeed(): PriceFeed {
    return this.priceFeed;
  }

  // ── Tick Data & Market Status ──────────────────────────────

  getLatestTick(epic: string): Tick | undefined {
    return this.latestTicks.get(epic);
  }

  getMarketStatus(epic: string): string | undefined {
    return this.marketStatus.get(epic);
  }

  // ── Account & Position Data ────────────────────────────────

  async getAccountInfo() {
    const cached = this.accountCache.get('account');
    if (cached) return cached;

    const accounts = await api.getAccounts();
    const account = accounts.accounts[0] ?? null;
    if (account) {
      this.accountCache.set('account', account, MarketDataService.ACCOUNT_TTL);
    }
    return account;
  }

  async getAccountEquity(): Promise<number> {
    try {
      const account = await this.getAccountInfo();
      return account?.balance?.balance ?? 1000;
    } catch {
      return 1000;
    }
  }

  async getPositions() {
    const cached = this.positionsCache.get('positions');
    if (cached) return cached;

    const result = await api.getPositions();
    this.positionsCache.set('positions', result, MarketDataService.POSITIONS_TTL);
    return result;
  }

  // ── Market Search & Details ────────────────────────────────

  async searchMarkets(term: string) {
    return api.searchMarkets(term);
  }

  async getMarketDetails(epic: string) {
    const cached = this.marketDetailsCache.get(epic);
    if (cached) return cached;

    const details = await api.getMarketDetails(epic);
    this.marketDetailsCache.set(epic, details, MarketDataService.MARKET_DETAILS_TTL);
    return details;
  }

  /** Get minimum stop distance for an epic (cached via marketDetails) */
  async getMinStopDistance(epic: string): Promise<number> {
    try {
      const details = await this.getMarketDetails(epic);
      const rules = details?.dealingRules;
      return rules?.minNormalStopOrLimitDistance?.value
        ?? rules?.minStopOrLimitDistance?.value
        ?? 0;
    } catch {
      return 0;
    }
  }

  async getMarketsBatch(epics: string[]) {
    return api.getMarketsBatch(epics);
  }

  // ── History ────────────────────────────────────────────────

  async getActivityHistory(from: string, to: string) {
    return api.getActivityHistory(from, to);
  }

  // ── Subscription ───────────────────────────────────────────

  subscribeEpic(epic: string): void {
    this.priceFeed.subscribeEpic(epic);
  }

  // ── REST Candle Polling (fallback for WS OHLC) ────────────

  /**
   * Poll REST API for latest candles every ~60s.
   * This ensures `candle:closed` events fire even when WS OHLC isn't streaming.
   */
  startCandlePolling(): void {
    if (this.candlePollingActive) return;
    this.candlePollingActive = true;
    logger.info('MarketDataService: candle polling started (fallback for WS OHLC)');

    const pollCandles = async () => {
      // Get all epics from watchlist + defaults
      const epicSet = new Set(['OIL_CRUDE', 'GOLD', 'SILVER']);
      try {
        const db = getDb();
        const rows = db.prepare('SELECT epic FROM watchlist').all() as { epic: string }[];
        for (const r of rows) epicSet.add(r.epic);
      } catch {}

      for (const epic of epicSet) {
        // Skip if market is closed
        const status = this.marketStatus.get(epic);
        if (status && status !== 'TRADEABLE') continue;

        try {
          const resolution: Resolution = 'MINUTE';
          const priceData = await api.getPrices(epic, resolution, undefined, undefined, 3);
          const candles = api.mapPricesToCandles(priceData.prices);

          if (candles.length === 0) continue;

          // Feed each candle through CandleStore — it will detect new candles
          for (const candle of candles) {
            const isNew = this.candleStore.addOrUpdate(epic, resolution, candle);
            this.emit('candle:update', { epic, candle });

            if (isNew) {
              const allCandles = this.candleStore.getCandles(epic, resolution);
              const closedCandle = allCandles.length >= 2 ? allCandles[allCandles.length - 2] : undefined;
              if (closedCandle) {
                // Deduplicate: skip if WS already emitted this candle:closed
                const closeKey = `${epic}:${resolution}`;
                if (closedCandle.timestamp === this.lastEmittedCloseTs.get(closeKey)) continue;
                this.lastEmittedCloseTs.set(closeKey, closedCandle.timestamp);

                logger.info(`Candle closed (REST poll): ${epic} ${resolution} O:${closedCandle.open} H:${closedCandle.high} L:${closedCandle.low} C:${closedCandle.close}`);
                this.emit('candle:closed', {
                  epic,
                  resolution,
                  candle: closedCandle,
                  candles: allCandles.slice(0, -1),
                });
              }
            }
          }

          // Also persist to DB
          this.persistCandlesToDb(epic, resolution, candles);
        } catch (err) {
          logger.debug(`REST candle poll failed for ${epic}: ${String(err)}`);
        }
      }
    };

    // Poll every 60 seconds (aligned to MINUTE candles)
    setTimeout(pollCandles, 10_000); // initial delay
    this.intervals.push(setInterval(pollCandles, 60_000));
  }

  // ── REST Tick Polling ──────────────────────────────────────

  /**
   * Start polling REST API for tick data when WS quotes are absent.
   * Also caches market status (TRADEABLE, CLOSED, etc.)
   */
  startTickPolling(): void {
    if (this.tickPollingActive) return;
    this.tickPollingActive = true;
    logger.info('MarketDataService: tick polling started');
    const pollEpics = async () => {
      if (Date.now() < this.pollBackoff) return;

      // Get all epics from watchlist + defaults
      const epicSet = new Set(['OIL_CRUDE', 'GOLD', 'SILVER']);
      try {
        const db = getDb();
        const rows = db.prepare('SELECT epic FROM watchlist').all() as { epic: string }[];
        for (const r of rows) epicSet.add(r.epic);
      } catch {}

      // Filter out epics with fresh WS ticks (< 5s old)
      const staleEpics = [...epicSet].filter((epic) => {
        const lastTick = this.latestTicks.get(epic);
        return !lastTick || Date.now() - lastTick.timestamp > 5_000;
      });

      if (staleEpics.length === 0) {
        logger.debug('Tick poll: all epics have fresh WS ticks, skipping');
        return;
      }
      logger.info(`Tick poll: fetching ${staleEpics.length} stale epics: ${staleEpics.join(',')}`);

      try {
        const result = await api.getMarketsBatch(staleEpics);
        const markets = result?.markets ?? [];
        if (!Array.isArray(markets)) return;
        const now = Date.now();
        for (const m of markets) {
          const epic = m.instrument?.epic;
          const snap = m.snapshot;
          if (!epic || !snap) continue;
          if (snap.marketStatus) {
            this.marketStatus.set(epic, snap.marketStatus);
          }
          if (snap.bid > 0 || snap.offer > 0) {
            const tick: Tick = {
              timestamp: now,
              bid: snap.bid,
              ask: snap.offer,
              mid: (snap.bid + snap.offer) / 2,
            };
            this.latestTicks.set(epic, tick);
            this.emit('tick', { epic, tick });
          }
        }
        this.consecutiveFails = 0;
      } catch {
        this.consecutiveFails++;
        const wait = Math.min(10_000 * Math.pow(2, this.consecutiveFails - 1), 60_000);
        this.pollBackoff = Date.now() + wait;
        logger.warn(`REST tick poll: backing off ${wait / 1000}s after ${this.consecutiveFails} failures`);
      }
    };

    setTimeout(pollEpics, 2_000);
    this.intervals.push(setInterval(pollEpics, 10_000)); // 10s (WS is primary, REST is fallback)
  }

  // ── SQLite Persistence ─────────────────────────────────────

  private persistCandlesToDb(epic: string, resolution: Resolution, candles: Candle[]): void {
    try {
      const db = getDb();
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO candle_cache (epic, resolution, timestamp, open, high, low, close, volume)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const transaction = db.transaction(() => {
        for (const c of candles) {
          stmt.run(epic, resolution, c.timestamp, c.open, c.high, c.low, c.close, c.volume ?? 0);
        }
      });

      transaction();
      logger.debug(`Persisted ${candles.length} candles for ${epic}:${resolution} to DB`);
    } catch (err) {
      logger.warn(`Failed to persist candles to DB: ${String(err)}`);
    }
  }

  private loadCandlesFromDb(epic: string, resolution: Resolution, count?: number): Candle[] {
    try {
      const db = getDb();
      const limit = count ?? 1000;
      const rows = db.prepare(`
        SELECT timestamp, open, high, low, close, volume
        FROM candle_cache
        WHERE epic = ? AND resolution = ?
        ORDER BY timestamp DESC
        LIMIT ?
      `).all(epic, resolution, limit) as Array<{
        timestamp: number; open: number; high: number; low: number; close: number; volume: number;
      }>;

      // Reverse to chronological order
      return rows.reverse().map((r) => ({
        timestamp: r.timestamp,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: r.volume,
      }));
    } catch {
      return [];
    }
  }

  // ── Lifecycle ──────────────────────────────────────────────

  stop(): void {
    for (const iv of this.intervals) clearInterval(iv);
    this.intervals = [];
    this.candlePollingActive = false;
    this.tickPollingActive = false;
  }
}
