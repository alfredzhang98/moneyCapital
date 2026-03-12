import { getRestBaseUrl } from '../config.js';
import { getSessionHeaders } from './session.js';
import { generalLimiter, tradeLimiter } from './rate-limiter.js';
import { logger } from '../logger.js';
import type { Candle, Resolution, Position, Direction } from '@capital-trader/shared';

// ---- Generic request helper ----

async function apiRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  useTradeLimiter = false,
): Promise<T> {
  if (useTradeLimiter) await tradeLimiter.acquire();
  await generalLimiter.acquire();

  const headers = await getSessionHeaders();
  const url = `${getRestBaseUrl()}${path}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text();
    // Downgrade known non-critical errors to debug level
    const isDateRangeError = text.includes('error.invalid.daterange');
    if (isDateRangeError) {
      logger.debug(`API ${method} ${path} daterange error (${res.status})`);
    } else {
      logger.error(`API ${method} ${path} failed (${res.status}): ${text}`);
    }
    throw new Error(`API ${method} ${path} failed (${res.status}): ${text}`);
  }

  const contentType = res.headers.get('content-type');
  if (contentType?.includes('application/json')) {
    return (await res.json()) as T;
  }
  return undefined as T;
}

// ---- Account ----

export interface AccountInfo {
  accounts: Array<{
    accountId: string;
    accountName: string;
    balance: { balance: number; deposit: number; profitLoss: number; available: number };
    currency: string;
  }>;
}

export async function getAccounts(): Promise<AccountInfo> {
  return apiRequest<AccountInfo>('GET', '/api/v1/accounts');
}

// ---- Instruments ----

export interface MarketSearchResult {
  markets: Array<{
    epic: string;
    instrumentName: string;
    instrumentType: string;
    expiry: string;
  }>;
}

export async function searchMarkets(term: string): Promise<MarketSearchResult> {
  return apiRequest<MarketSearchResult>('GET', `/api/v1/markets?searchTerm=${encodeURIComponent(term)}`);
}

export interface MarketDetails {
  instrument: {
    epic: string;
    name: string;
    type: string;
    minDealSize: { value: number };
    currencies: Array<{ code: string }>;
  };
  dealingRules?: {
    minStopOrLimitDistance?: { value: number; unit: string };
    minDealSize?: { value: number; unit: string };
    minSizeIncrement?: { value: number; unit: string };
    minControlledRiskStopDistance?: { value: number; unit: string };
    minNormalStopOrLimitDistance?: { value: number; unit: string };
  };
  snapshot: {
    bid: number;
    offer: number;
    high: number;
    low: number;
    marketStatus: string;
  };
}

export async function getMarketDetails(epic: string): Promise<MarketDetails> {
  return apiRequest<MarketDetails>('GET', `/api/v1/markets/${epic}`);
}

/**
 * Get minimum stop/limit distance for an epic.
 * Returns the minimum absolute price distance required by the broker.
 */
export async function getMinStopDistance(epic: string): Promise<number> {
  try {
    const details = await getMarketDetails(epic);
    const rules = details.dealingRules;
    // Capital.com may return the value in different fields
    const dist = rules?.minNormalStopOrLimitDistance?.value
      ?? rules?.minStopOrLimitDistance?.value
      ?? 0;
    return dist;
  } catch (err) {
    logger.warn(`Failed to get min stop distance for ${epic}: ${String(err)}`);
    return 0;
  }
}

/**
 * Round a price to a sensible number of decimal places to avoid floating-point artifacts.
 * Capital.com rejects prices like 88.52199999999999.
 */
function roundPrice(price: number): number {
  // Use 2 decimals for most instruments, 4 for very small prices
  const decimals = price >= 10 ? 2 : price >= 1 ? 3 : 4;
  return Math.round(price * Math.pow(10, decimals)) / Math.pow(10, decimals);
}

/**
 * Clamp stop/profit levels to respect broker minimum distance from current price.
 * Adjusts levels outward (further from price) if they are too close.
 * Also rounds prices to avoid floating-point artifacts.
 */
export function clampStopLevels(
  direction: Direction,
  currentPrice: number,
  stopLevel: number | undefined,
  profitLevel: number | undefined,
  minDistance: number,
): { stopLevel?: number; profitLevel?: number } {
  const result: { stopLevel?: number; profitLevel?: number } = {};

  if (stopLevel !== undefined) {
    const stopDist = Math.abs(currentPrice - stopLevel);
    if (stopDist < minDistance) {
      result.stopLevel = roundPrice(direction === 'BUY'
        ? currentPrice - minDistance
        : currentPrice + minDistance);
      logger.info(`Stop level clamped: ${stopLevel} → ${result.stopLevel} (min distance: ${minDistance})`);
    } else {
      result.stopLevel = roundPrice(stopLevel);
    }
  }

  if (profitLevel !== undefined) {
    const profitDist = Math.abs(currentPrice - profitLevel);
    if (profitDist < minDistance) {
      result.profitLevel = roundPrice(direction === 'BUY'
        ? currentPrice + minDistance
        : currentPrice - minDistance);
      logger.info(`Profit level clamped: ${profitLevel} → ${result.profitLevel} (min distance: ${minDistance})`);
    } else {
      result.profitLevel = roundPrice(profitLevel);
    }
  }

  // Direction validation: ensure stop/profit are on the correct side of price
  const safeMin = minDistance || currentPrice * 0.001; // fallback if minDistance is 0
  if (result.stopLevel !== undefined) {
    if (direction === 'BUY' && result.stopLevel >= currentPrice) {
      logger.warn(`BUY stop ${result.stopLevel} >= price ${currentPrice}, forcing below`);
      result.stopLevel = roundPrice(currentPrice - safeMin);
    } else if (direction === 'SELL' && result.stopLevel <= currentPrice) {
      logger.warn(`SELL stop ${result.stopLevel} <= price ${currentPrice}, forcing above`);
      result.stopLevel = roundPrice(currentPrice + safeMin);
    }
  }
  if (result.profitLevel !== undefined) {
    if (direction === 'BUY' && result.profitLevel <= currentPrice) {
      logger.warn(`BUY profit ${result.profitLevel} <= price ${currentPrice}, forcing above`);
      result.profitLevel = roundPrice(currentPrice + safeMin);
    } else if (direction === 'SELL' && result.profitLevel >= currentPrice) {
      logger.warn(`SELL profit ${result.profitLevel} >= price ${currentPrice}, forcing below`);
      result.profitLevel = roundPrice(currentPrice - safeMin);
    }
  }

  return result;
}

/** Batch fetch market details for up to 50 epics in one call */
export async function getMarketsBatch(epics: string[]): Promise<{ markets: MarketDetails[] }> {
  const joined = epics.slice(0, 50).join(',');
  return apiRequest<{ markets: MarketDetails[] }>('GET', `/api/v1/markets?epics=${joined}`);
}

// ---- Prices / OHLC ----

export interface PriceResponse {
  prices: Array<{
    snapshotTime: string;
    snapshotTimeUTC: string;
    openPrice: { bid: number; ask: number };
    highPrice: { bid: number; ask: number };
    lowPrice: { bid: number; ask: number };
    closePrice: { bid: number; ask: number };
    lastTradedVolume: number;
  }>;
}

export async function getPrices(
  epic: string,
  resolution: Resolution,
  from?: string,
  to?: string,
  max = 1000,
): Promise<PriceResponse> {
  // Capital.com requires date format: 2026-03-09T14:06:18 (no milliseconds, no Z)
  const formatDate = (iso: string) => iso.replace(/\.\d{3}Z$/, '').replace(/Z$/, '');
  const params = new URLSearchParams({
    resolution,
    max: String(max),
  });
  if (from) params.set('from', formatDate(from));
  if (to) params.set('to', formatDate(to));
  return apiRequest<PriceResponse>('GET', `/api/v1/prices/${epic}?${params}`);
}

export function mapPricesToCandles(prices: PriceResponse['prices']): Candle[] {
  // Round mid-prices to avoid floating-point artifacts from (bid+ask)/2
  const mid = (a: number, b: number) => roundPrice((a + b) / 2);
  return prices.map((p) => ({
    timestamp: new Date(p.snapshotTimeUTC).getTime(),
    open: mid(p.openPrice.bid, p.openPrice.ask),
    high: mid(p.highPrice.bid, p.highPrice.ask),
    low: mid(p.lowPrice.bid, p.lowPrice.ask),
    close: mid(p.closePrice.bid, p.closePrice.ask),
    volume: p.lastTradedVolume,
  }));
}

// ---- Positions (Trading) ----

export interface CreatePositionBody {
  epic: string;
  direction: Direction;
  size: number;
  guaranteedStop?: boolean;
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
  profitDistance?: number;
  trailingStopDistance?: number;
}

export interface DealConfirmation {
  dealId: string;
  dealReference: string;
  dealStatus: string;
  status?: string;
  reason?: string;
  direction: Direction;
  epic: string;
  size: number;
  level: number;
  profit?: number;
  stopLevel?: number;
  profitLevel?: number;
  affectedDeals?: Array<{ dealId: string; status: string }>;
}

export async function createPosition(body: CreatePositionBody): Promise<{ dealReference: string }> {
  return apiRequest<{ dealReference: string }>('POST', '/api/v1/positions', body, true);
}

export async function closePosition(dealId: string): Promise<{ dealReference: string }> {
  return apiRequest<{ dealReference: string }>('DELETE', `/api/v1/positions/${dealId}`, undefined, true);
}

export async function updatePosition(
  dealId: string,
  body: { stopLevel?: number; profitLevel?: number; trailingStopDistance?: number },
): Promise<{ dealReference: string }> {
  return apiRequest<{ dealReference: string }>('PUT', `/api/v1/positions/${dealId}`, body, true);
}

export interface PositionsResponse {
  positions: Array<{
    position: {
      dealId: string;
      direction: Direction;
      size: number;
      level: number;
      stopLevel?: number;
      profitLevel?: number;
      createdDateUTC: string;
    };
    market: {
      epic: string;
      instrumentName: string;
      bid: number;
      offer: number;
    };
  }>;
}

export async function getPositions(): Promise<PositionsResponse> {
  return apiRequest<PositionsResponse>('GET', '/api/v1/positions');
}

// ---- Working Orders ----

export interface CreateWorkingOrderBody {
  epic: string;
  direction: Direction;
  size: number;
  level: number;
  type: 'LIMIT' | 'STOP';
  stopLevel?: number;
  stopDistance?: number;
  profitLevel?: number;
  profitDistance?: number;
  goodTillDate?: string;
}

export async function createWorkingOrder(body: CreateWorkingOrderBody): Promise<{ dealReference: string }> {
  return apiRequest<{ dealReference: string }>('POST', '/api/v1/workingorders', body, true);
}

export async function getWorkingOrders(): Promise<{ workingOrders: any[] }> {
  return apiRequest<{ workingOrders: any[] }>('GET', '/api/v1/workingorders');
}

export async function deleteWorkingOrder(dealId: string): Promise<{ dealReference: string }> {
  return apiRequest<{ dealReference: string }>('DELETE', `/api/v1/workingorders/${dealId}`, undefined, true);
}

// ---- Deal Confirmation ----

export async function getDealConfirmation(dealReference: string): Promise<DealConfirmation> {
  return apiRequest<DealConfirmation>('GET', `/api/v1/confirms/${dealReference}`);
}

// ---- History ----

export interface ActivityHistory {
  activities: Array<{
    date: string;
    type: string;
    epic: string;
    dealId: string;
    details: { direction: Direction; size: number; level: number; actions: Array<{ actionType: string }> };
  }>;
}

export async function getActivityHistory(from: string, to: string): Promise<ActivityHistory> {
  return apiRequest<ActivityHistory>('GET', `/api/v1/history/activity?from=${from}&to=${to}`);
}
