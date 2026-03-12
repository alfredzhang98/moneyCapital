import { RSI, MACD, BollingerBands, EMA, ATR } from 'trading-signals';
import type { Candle, Resolution } from '@capital-trader/shared';
import type { IndicatorValues } from '@capital-trader/shared';
import { logger } from '../logger.js';

interface IndicatorSet {
  rsi14: RSI;
  macd: MACD;
  bollinger: BollingerBands;
  ema9: EMA;
  ema21: EMA;
  ema50: EMA;
  atr14: ATR;
  candleCount: number;
}

/**
 * Manages streaming indicator instances per epic.
 * Feed candles in, read current values out.
 */
export class IndicatorManager {
  private indicators = new Map<string, IndicatorSet>();

  private key(epic: string, resolution: Resolution): string {
    return `${epic}:${resolution}`;
  }

  private getOrCreate(epic: string, resolution: Resolution): IndicatorSet {
    const k = this.key(epic, resolution);
    let set = this.indicators.get(k);
    if (!set) {
      set = {
        rsi14: new RSI(14),
        macd: new MACD({ indicator: EMA, longInterval: 26, shortInterval: 12, signalInterval: 9 }),
        bollinger: new BollingerBands(20, 2),
        ema9: new EMA(9),
        ema21: new EMA(21),
        ema50: new EMA(50),
        atr14: new ATR(14),
        candleCount: 0,
      };
      this.indicators.set(k, set);
    }
    return set;
  }

  /**
   * Feed a closed candle into all indicators.
   */
  updateWithCandle(epic: string, resolution: Resolution, candle: Candle): void {
    const set = this.getOrCreate(epic, resolution);

    try {
      set.rsi14.update(candle.close);
      set.macd.update(candle.close);
      set.bollinger.update(candle.close);
      set.ema9.update(candle.close);
      set.ema21.update(candle.close);
      set.ema50.update(candle.close);
      set.atr14.update({ high: candle.high, low: candle.low, close: candle.close });
      set.candleCount++;
    } catch (err) {
      logger.error(`Indicator update error for ${epic}`, { error: String(err) });
    }
  }

  /**
   * Bulk load historical candles to warm up indicators.
   */
  warmUp(epic: string, resolution: Resolution, candles: Candle[]): void {
    for (const candle of candles) {
      this.updateWithCandle(epic, resolution, candle);
    }
    logger.info(`Indicators warmed up for ${epic} with ${candles.length} candles`);
  }

  /**
   * Get current indicator values.
   */
  getValues(epic: string, resolution: Resolution): IndicatorValues {
    const set = this.indicators.get(this.key(epic, resolution));
    if (!set) return {};

    const safeGet = (indicator: { isStable: boolean; getResult: () => any }): number | undefined => {
      try {
        return indicator.isStable ? Number(indicator.getResult()) : undefined;
      } catch {
        return undefined;
      }
    };

    const macdResult = (() => {
      try {
        if (set.macd.isStable) {
          const r = set.macd.getResult();
          return {
            macd: Number(r.macd),
            signal: Number(r.signal),
            histogram: Number(r.histogram),
          };
        }
      } catch {}
      return undefined;
    })();

    const bollingerResult = (() => {
      try {
        if (set.bollinger.isStable) {
          const r = set.bollinger.getResult();
          return {
            upper: Number(r.upper),
            middle: Number(r.middle),
            lower: Number(r.lower),
          };
        }
      } catch {}
      return undefined;
    })();

    return {
      rsi14: safeGet(set.rsi14),
      macd: macdResult,
      bollingerBands: bollingerResult,
      ema9: safeGet(set.ema9),
      ema21: safeGet(set.ema21),
      ema50: safeGet(set.ema50),
      atr14: safeGet(set.atr14),
    };
  }

  reset(epic?: string): void {
    if (epic) {
      for (const key of this.indicators.keys()) {
        if (key.startsWith(`${epic}:`)) {
          this.indicators.delete(key);
        }
      }
    } else {
      this.indicators.clear();
    }
  }
}
