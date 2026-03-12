import { EventEmitter } from 'events';
import type { CapitalWsClient } from '../api/ws-client.js';
import { CandleStore } from './candle-store.js';
import { logger } from '../logger.js';
import type { Candle, Tick, Resolution } from '@capital-trader/shared';

export interface CandleClosedEvent {
  epic: string;
  resolution: Resolution;
  candle: Candle;
  candles: Candle[];
}

export interface TickEvent {
  epic: string;
  tick: Tick;
}

/**
 * Consumes events from Capital.com WebSocket,
 * manages the candle store, and emits events when candles close.
 */
export class PriceFeed extends EventEmitter {
  constructor(
    private wsClient: CapitalWsClient,
    private candleStore: CandleStore,
  ) {
    super();
    this.bindEvents();
  }

  private bindEvents(): void {
    this.wsClient.on('ohlc', (data: { epic: string; candle: Candle; resolution: string }) => {
      const resolution = (data.resolution || 'MINUTE') as Resolution;
      const isNew = this.candleStore.addOrUpdate(data.epic, resolution, data.candle);

      this.emit('candle:update', { epic: data.epic, candle: data.candle });

      if (isNew) {
        const candles = this.candleStore.getCandles(data.epic, resolution);
        const closedCandle = candles.length >= 2 ? candles[candles.length - 2] : undefined;

        if (closedCandle) {
          logger.debug(`Candle closed: ${data.epic} ${resolution}`, {
            o: closedCandle.open, h: closedCandle.high, l: closedCandle.low, c: closedCandle.close,
          });

          this.emit('candle:closed', {
            epic: data.epic,
            resolution,
            candle: closedCandle,
            candles: candles.slice(0, -1),
          } satisfies CandleClosedEvent);
        }
      }
    });

    this.wsClient.on('tick', (data: { epic: string; tick: Tick }) => {
      this.emit('tick', { epic: data.epic, tick: data.tick } satisfies TickEvent);
    });
  }

  subscribeEpic(epic: string): void {
    this.wsClient.subscribeOhlc(epic);
    this.wsClient.subscribeQuote(epic);
    logger.info(`Subscribed to price feed: ${epic}`);
  }
}
