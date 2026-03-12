export interface Candle {
  timestamp: number; // Unix ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface Tick {
  timestamp: number;
  bid: number;
  ask: number;
  mid: number;
}

export type Resolution =
  | 'MINUTE'
  | 'MINUTE_5'
  | 'MINUTE_15'
  | 'MINUTE_30'
  | 'HOUR'
  | 'HOUR_4'
  | 'DAY'
  | 'WEEK';

export function resolutionToMs(resolution: Resolution): number {
  const map: Record<Resolution, number> = {
    MINUTE: 60_000,
    MINUTE_5: 300_000,
    MINUTE_15: 900_000,
    MINUTE_30: 1_800_000,
    HOUR: 3_600_000,
    HOUR_4: 14_400_000,
    DAY: 86_400_000,
    WEEK: 604_800_000,
  };
  return map[resolution];
}
