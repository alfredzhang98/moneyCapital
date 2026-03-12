import React, { useEffect, useRef, useMemo } from 'react';
import { createChart, type IChartApi, type ISeriesApi, ColorType } from 'lightweight-charts';
import { INSTRUMENTS, type Epic } from '@capital-trader/shared';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';

const EMPTY_CANDLES: any[] = [];

const TIMEFRAMES = [
  { value: 'MINUTE', label: '1m' },
  { value: 'MINUTE_5', label: '5m' },
  { value: 'MINUTE_15', label: '15m' },
  { value: 'MINUTE_30', label: '30m' },
  { value: 'HOUR', label: '1H' },
  { value: 'HOUR_4', label: '4H' },
  { value: 'DAY', label: '1D' },
] as const;

export const CandlestickChart: React.FC = () => {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const ema9SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbMiddleRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  // Track last candle state for real-time tick updates
  const lastCandleRef = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);

  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const selectedTimeframe = useAppStore((s) => s.selectedTimeframe);
  const setSelectedTimeframe = useAppStore((s) => s.setSelectedTimeframe);
  const candles = useMarketStore((s) => s.candles.get(selectedEpic)) ?? EMPTY_CANDLES;
  const indicators = useMarketStore((s) => s.indicators.get(selectedEpic));
  const currentTick = useMarketStore((s) => s.currentTick.get(selectedEpic));
  const signalCount = useMarketStore((s) => s.signals.length);

  const signals = useMemo(
    () => useMarketStore.getState().signals.filter((sg) => sg.epic === selectedEpic),
    [selectedEpic, signalCount],
  );

  // Compute OHLC header from last candle + current tick
  const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const prevCandle = candles.length > 1 ? candles[candles.length - 2] : null;
  // Use tick mid as the "live close" if available
  const liveClose = currentTick ? currentTick.mid : latestCandle?.close ?? 0;
  const liveHigh = latestCandle ? Math.max(latestCandle.high, liveClose) : liveClose;
  const liveLow = latestCandle ? Math.min(latestCandle.low, liveClose) : liveClose;
  const priceChange = prevCandle ? liveClose - prevCandle.close : 0;
  const priceChangePct = prevCandle && prevCandle.close > 0 ? (priceChange / prevCandle.close) * 100 : 0;
  const isUp = priceChange >= 0;

  // Initialize chart
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#8b949e',
      },
      grid: {
        vertLines: { color: '#1a2332' },
        horzLines: { color: '#1a2332' },
      },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: '#30363d' },
      timeScale: {
        borderColor: '#30363d',
        timeVisible: true,
        secondsVisible: false,
      },
      width: chartContainerRef.current.clientWidth,
      height: 420,
    });

    chartRef.current = chart;

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderDownColor: '#ef4444',
      borderUpColor: '#22c55e',
      wickDownColor: '#ef4444',
      wickUpColor: '#22c55e',
    });
    candleSeriesRef.current = candleSeries;

    ema9SeriesRef.current = chart.addLineSeries({ color: '#3b82f6', lineWidth: 1, title: 'EMA9' });
    ema21SeriesRef.current = chart.addLineSeries({ color: '#f59e0b', lineWidth: 1, title: 'EMA21' });

    bbUpperRef.current = chart.addLineSeries({ color: '#6b7280', lineWidth: 1, lineStyle: 2, title: 'BB Upper' });
    bbMiddleRef.current = chart.addLineSeries({ color: '#6b7280', lineWidth: 1, title: 'BB Mid' });
    bbLowerRef.current = chart.addLineSeries({ color: '#6b7280', lineWidth: 1, lineStyle: 2, title: 'BB Lower' });

    const resizeObserver = new ResizeObserver((entries) => {
      const { width } = entries[0].contentRect;
      chart.applyOptions({ width });
    });
    resizeObserver.observe(chartContainerRef.current);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
    };
  }, []);

  // Load full candle data when candles array changes (initial load / new candle)
  useEffect(() => {
    if (!candleSeriesRef.current || candles.length === 0) return;

    try {
      const chartData = candles.map((c) => ({
        time: Math.floor(c.timestamp / 1000) as any,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }));

      chartData.sort((a, b) => a.time - b.time);
      candleSeriesRef.current.setData(chartData);

      // Track the last candle for tick updates
      if (chartData.length > 0) {
        lastCandleRef.current = chartData[chartData.length - 1];
      }

      // Auto-scroll to latest
      chartRef.current?.timeScale().scrollToRealTime();

      // Signal markers
      if (signals.length > 0) {
        const markers = signals
          .slice(-20)
          .map((s) => ({
            time: Math.floor(s.timestamp / 1000) as any,
            position: s.direction === 'BUY' ? ('belowBar' as const) : ('aboveBar' as const),
            color: s.direction === 'BUY' ? '#22c55e' : '#ef4444',
            shape: s.direction === 'BUY' ? ('arrowUp' as const) : ('arrowDown' as const),
            text: `${s.strategyId.slice(0, 3).toUpperCase()}`,
          }))
          .sort((a, b) => a.time - b.time);
        candleSeriesRef.current.setMarkers(markers);
      }
    } catch (err) {
      console.error('Chart data update error:', err);
    }
  }, [candles, signals]);

  // Real-time tick update: use lightweight-charts update() to move the last candle
  // This is fast — only updates one data point, no full redraw
  useEffect(() => {
    if (!candleSeriesRef.current || !currentTick || !lastCandleRef.current) return;

    const mid = currentTick.mid;
    if (mid <= 0) return;

    const last = lastCandleRef.current;
    const updated = {
      time: last.time,
      open: last.open,
      high: Math.max(last.high, mid),
      low: Math.min(last.low, mid),
      close: mid,
    };

    try {
      candleSeriesRef.current.update(updated as any);
      lastCandleRef.current = updated;
    } catch {}
  }, [currentTick]);

  // Update indicator overlays (EMA, BB) computed from candle data
  useEffect(() => {
    if (candles.length < 10) return;

    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
    const closes = sorted.map((c) => c.close);

    // EMA helper
    const computeEma = (data: number[], period: number): (number | null)[] => {
      const result: (number | null)[] = [];
      const k = 2 / (period + 1);
      let ema = 0;
      for (let i = 0; i < data.length; i++) {
        if (i < period - 1) {
          result.push(null);
        } else if (i === period - 1) {
          ema = data.slice(0, period).reduce((s, v) => s + v, 0) / period;
          result.push(ema);
        } else {
          ema = data[i] * k + ema * (1 - k);
          result.push(ema);
        }
      }
      return result;
    };

    // Bollinger Bands helper
    const computeBB = (data: number[], period: number, mult: number) => {
      const upper: (number | null)[] = [];
      const middle: (number | null)[] = [];
      const lower: (number | null)[] = [];
      for (let i = 0; i < data.length; i++) {
        if (i < period - 1) {
          upper.push(null);
          middle.push(null);
          lower.push(null);
        } else {
          const slice = data.slice(i - period + 1, i + 1);
          const mean = slice.reduce((s, v) => s + v, 0) / period;
          const std = Math.sqrt(slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period);
          middle.push(mean);
          upper.push(mean + mult * std);
          lower.push(mean - mult * std);
        }
      }
      return { upper, middle, lower };
    };

    const ema9 = computeEma(closes, 9);
    const ema21 = computeEma(closes, 21);
    const bb = computeBB(closes, 20, 2);

    const toSeries = (vals: (number | null)[]) =>
      vals
        .map((v, i) => (v !== null ? { time: Math.floor(sorted[i].timestamp / 1000) as any, value: v } : null))
        .filter(Boolean) as { time: any; value: number }[];

    try {
      ema9SeriesRef.current?.setData(toSeries(ema9));
      ema21SeriesRef.current?.setData(toSeries(ema21));
      bbUpperRef.current?.setData(toSeries(bb.upper));
      bbMiddleRef.current?.setData(toSeries(bb.middle));
      bbLowerRef.current?.setData(toSeries(bb.lower));
    } catch (err) {
      console.error('Indicator overlay error:', err);
    }
  }, [candles]);

  // Determine decimal places based on price magnitude
  const dp = liveClose > 0 ? (liveClose < 10 ? 4 : liveClose < 100 ? 3 : 2) : 2;

  return (
    <div className="bg-panel rounded-lg border border-panel p-2">
      {/* Header with OHLC + Live price */}
      <div className="flex items-center justify-between mb-1 px-2">
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-gray-200">
            {INSTRUMENTS[selectedEpic as Epic]?.label ?? selectedEpic}
          </span>
          <div className="flex rounded overflow-hidden border border-panel">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.value}
                onClick={() => setSelectedTimeframe(tf.value)}
                className={`px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  selectedTimeframe === tf.value
                    ? 'bg-indigo-600/30 text-indigo-400'
                    : 'text-gray-500 hover:text-gray-300 hover:bg-dark-400'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>

          {latestCandle && (
            <div className="flex items-center gap-3 text-xs font-mono">
              <span className="text-gray-500">O <span className="text-gray-300">{latestCandle.open.toFixed(dp)}</span></span>
              <span className="text-gray-500">H <span className="text-green-400">{liveHigh.toFixed(dp)}</span></span>
              <span className="text-gray-500">L <span className="text-red-400">{liveLow.toFixed(dp)}</span></span>
              <span className="text-gray-500">C <span className={isUp ? 'text-green-400' : 'text-red-400'}>{liveClose.toFixed(dp)}</span></span>
              <span className={`font-bold ${isUp ? 'text-green-400' : 'text-red-400'}`}>
                {isUp ? '+' : ''}{priceChange.toFixed(dp)} ({isUp ? '+' : ''}{priceChangePct.toFixed(2)}%)
              </span>
            </div>
          )}

          {currentTick && (
            <div className="text-xs font-mono text-gray-500">
              Bid: <span className="text-gray-300">{currentTick.bid.toFixed(dp)}</span>
              <span className="mx-1">/</span>
              Ask: <span className="text-gray-300">{currentTick.ask.toFixed(dp)}</span>
            </div>
          )}
        </div>

        <div className="flex gap-2 text-xs">
          {indicators && (
            <>
              {indicators.ema9 !== undefined && (
                <span className="text-blue-400">EMA9: {indicators.ema9.toFixed(dp)}</span>
              )}
              {indicators.ema21 !== undefined && (
                <span className="text-amber-400">EMA21: {indicators.ema21.toFixed(dp)}</span>
              )}
              {indicators.rsi14 !== undefined && (
                <span className={indicators.rsi14 > 70 ? 'text-red-400' : indicators.rsi14 < 30 ? 'text-green-400' : 'text-gray-400'}>
                  RSI: {indicators.rsi14.toFixed(1)}
                </span>
              )}
            </>
          )}
        </div>
      </div>

      <div ref={chartContainerRef} className="relative">
        {candles.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center z-10" style={{ height: 420 }}>
            <div className="text-gray-500 text-sm mb-2">暂无K线数据</div>
            <div className="text-gray-600 text-xs">API 未连接或正在加载中...</div>
          </div>
        )}
      </div>
    </div>
  );
};
