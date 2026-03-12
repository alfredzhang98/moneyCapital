import type { Candle, Resolution } from '@capital-trader/shared';
import { CANDLE_BUFFER_SIZE } from '@capital-trader/shared';

/**
 * Ring buffer storing recent candles per epic/resolution.
 * Thread-safe for single-writer (event loop).
 */
export class CandleStore {
  private buffers = new Map<string, Candle[]>();

  private key(epic: string, resolution: Resolution): string {
    return `${epic}:${resolution}`;
  }

  /**
   * Add or update a candle.
   * Returns true if this is a new candle (the previous one closed).
   */
  addOrUpdate(epic: string, resolution: Resolution, candle: Candle): boolean {
    const k = this.key(epic, resolution);
    let buf = this.buffers.get(k);
    if (!buf) {
      buf = [];
      this.buffers.set(k, buf);
    }

    const last = buf[buf.length - 1];

    // Same candle (same timestamp) — update in place
    if (last && last.timestamp === candle.timestamp) {
      last.open = candle.open;
      last.high = candle.high;
      last.low = candle.low;
      last.close = candle.close;
      if (candle.volume !== undefined) last.volume = candle.volume;
      return false;
    }

    // New candle — previous one is now closed
    buf.push({ ...candle });
    if (buf.length > CANDLE_BUFFER_SIZE) {
      buf.shift();
    }
    return true;
  }

  getCandles(epic: string, resolution: Resolution, count?: number): Candle[] {
    const k = this.key(epic, resolution);
    const buf = this.buffers.get(k) ?? [];
    if (count && count < buf.length) {
      return buf.slice(-count);
    }
    return buf.slice();
  }

  getLatestCandle(epic: string, resolution: Resolution): Candle | undefined {
    const k = this.key(epic, resolution);
    const buf = this.buffers.get(k);
    return buf?.[buf.length - 1];
  }

  loadCandles(epic: string, resolution: Resolution, candles: Candle[]): void {
    const k = this.key(epic, resolution);
    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
    const trimmed = sorted.length > CANDLE_BUFFER_SIZE
      ? sorted.slice(-CANDLE_BUFFER_SIZE)
      : sorted;
    this.buffers.set(k, trimmed);
  }

  clear(epic?: string): void {
    if (epic) {
      for (const key of this.buffers.keys()) {
        if (key.startsWith(`${epic}:`)) {
          this.buffers.delete(key);
        }
      }
    } else {
      this.buffers.clear();
    }
  }
}
