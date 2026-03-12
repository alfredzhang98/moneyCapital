import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAppStore } from '../store/app-store';
import { useMarketStore } from '../store/market-store';
import type { SuggestedTrade } from '../store/market-store';
import { INSTRUMENTS, type Epic } from '@capital-trader/shared';

type OrderType = 'MARKET' | 'LIMIT' | 'STOP';
type SizeMode = 'size' | 'amount';

// Default max leverage by instrument type (matches Capital.com account settings)
const LEVERAGE_BY_TYPE: Record<string, number> = {
  CURRENCIES: 30,
  INDICES: 20,
  COMMODITIES: 20,
  SHARES: 5,
  BONDS: 200,
  INTEREST_RATES: 200,
};

// Available leverage options per asset class (Capital.com allows reducing from max)
const LEVERAGE_OPTIONS_BY_TYPE: Record<string, number[]> = {
  CURRENCIES: [1, 2, 5, 10, 20, 30],
  INDICES: [1, 2, 5, 10, 20],
  COMMODITIES: [1, 2, 5, 10, 20],
  SHARES: [1, 2, 5],
  BONDS: [1, 5, 10, 20, 50, 100, 200],
  INTEREST_RATES: [1, 5, 10, 20, 50, 100, 200],
};

export const ManualTradePanel: React.FC = () => {
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const setSelectedEpic = useAppStore((s) => s.setSelectedEpic);
  const mode = useAppStore((s) => s.mode);
  const currentTick = useMarketStore((s) => s.currentTick.get(selectedEpic));
  const suggestedTrade = useMarketStore((s) => s.suggestedTrade);
  const setSuggestedTrade = useMarketStore((s) => s.setSuggestedTrade);

  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [sizeMode, setSizeMode] = useState<SizeMode>('amount');
  const [sizeInput, setSizeInput] = useState('100');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null);

  // Track last applied suggestion to avoid re-applying
  const lastAppliedRef = useRef<number>(0);

  // Market details (for leverage / instrument type)
  const [marketInfo, setMarketInfo] = useState<{
    type: string;
    maxLeverage: number;
    minSize: number;
    marketStatus: string;
  } | null>(null);
  const [selectedLeverage, setSelectedLeverage] = useState<number>(20);
  // Fallback price from REST API when no WebSocket tick data
  const [fallbackPrice, setFallbackPrice] = useState<number>(0);

  // Fetch market details + fallback price when epic changes
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/markets/${selectedEpic}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const type = data?.instrument?.type || 'COMMODITIES';
        const maxLev = LEVERAGE_BY_TYPE[type] ?? 20;
        const minSize = data?.instrument?.minDealSize?.value ?? 0.01;
        const marketStatus = data?.snapshot?.marketStatus || 'TRADEABLE';
        setMarketInfo({ type, maxLeverage: maxLev, minSize, marketStatus });
        setSelectedLeverage(maxLev);
      })
      .catch(() => {
        if (!cancelled) {
          setMarketInfo({ type: 'COMMODITIES', maxLeverage: 20, minSize: 0.01, marketStatus: 'TRADEABLE' });
          setSelectedLeverage(20);
        }
      });
    // Also fetch current price as fallback
    fetch(`/api/prices/${selectedEpic}?resolution=MINUTE`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !data.candles?.length) return;
        const lastCandle = data.candles[data.candles.length - 1];
        setFallbackPrice(lastCandle.close);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedEpic]);

  const epicLabel = INSTRUMENTS[selectedEpic as Epic]?.label ?? selectedEpic;
  const midPrice = currentTick ? (currentTick.bid + currentTick.ask) / 2 : fallbackPrice;
  const leverage = selectedLeverage;
  const isMarketClosed = marketInfo?.marketStatus !== undefined && marketInfo.marketStatus !== 'TRADEABLE';
  const leverageOptions = LEVERAGE_OPTIONS_BY_TYPE[marketInfo?.type || 'COMMODITIES'] ?? [1, 5, 10, 20];

  // Round price to sensible decimal places based on magnitude
  const roundPrice = (price: number): string => {
    if (price >= 1000) return price.toFixed(2);
    if (price >= 10) return price.toFixed(2);
    if (price >= 1) return price.toFixed(3);
    return price.toFixed(4);
  };

  // Apply suggested trade from strategy/agent
  const applySuggestion = (suggestion: SuggestedTrade) => {
    // Switch to the suggested epic if different
    if (suggestion.epic !== selectedEpic) {
      setSelectedEpic(suggestion.epic);
    }
    setDirection(suggestion.direction);
    if (suggestion.entryPrice) {
      setOrderType('LIMIT');
      setLimitPrice(roundPrice(suggestion.entryPrice));
    } else {
      setOrderType('MARKET');
      setLimitPrice('');
    }
    if (suggestion.stopLoss) setStopLoss(roundPrice(suggestion.stopLoss));
    if (suggestion.takeProfit) setTakeProfit(roundPrice(suggestion.takeProfit));
    if (suggestion.size) {
      setSizeMode('size');
      setSizeInput(String(Math.round(suggestion.size * 100) / 100));
    }
    lastAppliedRef.current = suggestion.timestamp;
    setSuggestedTrade(null);
  };

  // Calculate actual size from input
  const actualSize = useMemo(() => {
    const val = Number(sizeInput);
    if (!val || val <= 0) return 0;
    if (sizeMode === 'size') return val;
    if (!midPrice) return 0;
    const exposure = val * leverage;
    return Math.round((exposure / midPrice) * 100) / 100;
  }, [sizeInput, sizeMode, midPrice, leverage]);

  // Trade summary info
  const tradeInfo = useMemo(() => {
    if (!midPrice || !actualSize) return null;
    const exposure = actualSize * midPrice;
    const margin = exposure / leverage;
    return { exposure, margin, size: actualSize };
  }, [actualSize, midPrice, leverage]);

  const handleSubmit = async () => {
    if (mode === 'backtest') {
      setResult({ success: false, message: '回测模式不支持手动交易' });
      setTimeout(() => setResult(null), 3000);
      return;
    }

    if (isMarketClosed) {
      setResult({ success: false, message: `市场已关闭 (${marketInfo?.marketStatus})` });
      setTimeout(() => setResult(null), 3000);
      return;
    }

    if (!actualSize || actualSize <= 0) {
      setResult({ success: false, message: '请输入有效的数量或金额' });
      setTimeout(() => setResult(null), 3000);
      return;
    }

    if (mode === 'live') {
      const ok = window.confirm(
        `确认在实盘模式下手动${direction === 'BUY' ? '买入' : '卖出'} ${epicLabel}?\n` +
        `数量: ${actualSize} (杠杆 ${leverage}:1, 保证金 $${tradeInfo?.margin.toFixed(2)})\n` +
        `实际敞口: $${tradeInfo?.exposure.toFixed(2)}\n` +
        `这将使用真实资金!`
      );
      if (!ok) return;
    }

    setSubmitting(true);
    setResult(null);

    try {
      const body: any = {
        epic: selectedEpic,
        direction,
        size: actualSize,
        orderType,
      };

      if (orderType !== 'MARKET' && limitPrice) {
        body.level = Number(limitPrice);
      }
      if (stopLoss) body.stopLevel = Number(stopLoss);
      if (takeProfit) body.profitLevel = Number(takeProfit);

      const res = await fetch('/api/trade/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      if (data.success) {
        setResult({ success: true, message: `订单已提交! Ref: ${data.dealReference}` });
        setLimitPrice('');
        setStopLoss('');
        setTakeProfit('');
      } else {
        setResult({ success: false, message: data.error || '订单失败' });
      }
    } catch (err) {
      setResult({ success: false, message: `请求失败: ${String(err)}` });
    }

    setSubmitting(false);
    setTimeout(() => setResult(null), 5000);
  };

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <h3 className="text-sm font-semibold text-gray-300 mb-3">手动交易</h3>

      {/* Suggestion banner from strategy/agent */}
      {suggestedTrade && suggestedTrade.timestamp !== lastAppliedRef.current && (
        <div className="mb-3 p-2 rounded border border-yellow-600/50 bg-yellow-600/10">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-medium text-yellow-400">
              {suggestedTrade.source} 建议
            </span>
            <span className="text-xs text-gray-500">
              {new Date(suggestedTrade.timestamp).toLocaleTimeString()}
            </span>
          </div>
          <div className="text-xs text-gray-300 mb-1.5">
            <span className={suggestedTrade.direction === 'BUY' ? 'text-green-400' : 'text-red-400'}>
              {suggestedTrade.direction}
            </span>
            {' '}{suggestedTrade.epic}
            {suggestedTrade.entryPrice && <span className="text-gray-500"> @ {suggestedTrade.entryPrice}</span>}
            {suggestedTrade.stopLoss && <span className="text-gray-500"> SL:{suggestedTrade.stopLoss}</span>}
            {suggestedTrade.takeProfit && <span className="text-gray-500"> TP:{suggestedTrade.takeProfit}</span>}
          </div>
          {suggestedTrade.reason && (
            <p className="text-xs text-gray-500 mb-1.5 truncate" title={suggestedTrade.reason}>
              {suggestedTrade.reason}
            </p>
          )}
          <div className="flex gap-1.5">
            <button
              onClick={() => applySuggestion(suggestedTrade)}
              className="flex-1 py-1 text-xs font-medium rounded bg-yellow-600 hover:bg-yellow-700 text-white transition-colors"
            >
              应用到交易面板
            </button>
            <button
              onClick={() => setSuggestedTrade(null)}
              className="px-2 py-1 text-xs rounded bg-dark-400 text-gray-500 hover:text-gray-300 transition-colors"
            >
              忽略
            </button>
          </div>
        </div>
      )}

      {/* Market closed warning */}
      {isMarketClosed && (
        <div className="mb-3 px-2 py-1.5 rounded border border-red-600/40 bg-red-600/10 text-xs text-red-400 text-center">
          市场已关闭 ({marketInfo?.marketStatus}) — 无法交易
        </div>
      )}

      {/* Epic + price info */}
      <div className="flex items-center justify-between mb-2 pb-2 border-b border-panel">
        <span className="text-xs font-medium text-indigo-400">{epicLabel}</span>
        {currentTick && (
          <div className="text-xs font-mono text-gray-400">
            <span className="text-green-400">{currentTick.bid.toFixed(2)}</span>
            <span className="text-gray-600 mx-1">/</span>
            <span className="text-red-400">{currentTick.ask.toFixed(2)}</span>
          </div>
        )}
      </div>

      {/* Leverage selector */}
      <div className="mb-3">
        <label className="text-xs text-gray-500 block mb-1">杠杆倍数</label>
        <div className="flex flex-wrap gap-1">
          {leverageOptions.map((lev) => (
            <button
              key={lev}
              onClick={() => setSelectedLeverage(lev)}
              className={`px-2 py-1 text-xs font-mono rounded transition-colors ${
                selectedLeverage === lev
                  ? 'bg-indigo-600 text-white'
                  : 'bg-dark-400 text-gray-500 hover:text-gray-300'
              }`}
            >
              {lev}x
            </button>
          ))}
        </div>
      </div>

      {/* Direction selector */}
      <div className="flex gap-1 mb-3">
        <button
          onClick={() => setDirection('BUY')}
          className={`flex-1 py-2 text-xs font-bold rounded-l transition-colors ${
            direction === 'BUY'
              ? 'bg-green-600 text-white'
              : 'bg-dark-400 text-gray-500 hover:text-green-400'
          }`}
        >
          BUY 买入
        </button>
        <button
          onClick={() => setDirection('SELL')}
          className={`flex-1 py-2 text-xs font-bold rounded-r transition-colors ${
            direction === 'SELL'
              ? 'bg-red-600 text-white'
              : 'bg-dark-400 text-gray-500 hover:text-red-400'
          }`}
        >
          SELL 卖出
        </button>
      </div>

      {/* Order type */}
      <div className="flex gap-1 mb-3">
        {(['MARKET', 'LIMIT', 'STOP'] as OrderType[]).map((ot) => (
          <button
            key={ot}
            onClick={() => setOrderType(ot)}
            className={`flex-1 py-1 text-xs rounded transition-colors ${
              orderType === ot
                ? 'bg-indigo-600/20 text-indigo-400 border border-indigo-500/50'
                : 'bg-dark-400 text-gray-500 hover:text-gray-300 border border-transparent'
            }`}
          >
            {ot === 'MARKET' ? '市价' : ot === 'LIMIT' ? '限价' : '止损触发'}
          </button>
        ))}
      </div>

      {/* Form fields */}
      <div className="space-y-2">
        {/* Size input with mode toggle */}
        <div>
          <div className="flex items-center justify-between mb-0.5">
            <label className="text-xs text-gray-500">
              {sizeMode === 'amount' ? '保证金 (USD)' : '数量 (手)'}
            </label>
            <button
              onClick={() => {
                if (sizeMode === 'amount' && midPrice) {
                  setSizeInput(String(actualSize || ''));
                } else if (sizeMode === 'size' && midPrice) {
                  const margin = (Number(sizeInput) * midPrice) / leverage;
                  setSizeInput(String(Math.round(margin) || ''));
                }
                setSizeMode(sizeMode === 'amount' ? 'size' : 'amount');
              }}
              className="text-xs text-indigo-400 hover:text-indigo-300 transition-colors"
            >
              切换为{sizeMode === 'amount' ? '手数' : '保证金'}
            </button>
          </div>
          <input
            type="number"
            value={sizeInput}
            onChange={(e) => setSizeInput(e.target.value)}
            placeholder={sizeMode === 'amount' ? '输入保证金金额' : '输入合约数量'}
            className="w-full px-2 py-1.5 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none focus:border-indigo-500"
            min={0.01}
            step={sizeMode === 'amount' ? 10 : 0.01}
          />
        </div>

        {/* Trade summary info */}
        {tradeInfo && (
          <div className="bg-dark-400 rounded p-2 space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">合约数量</span>
              <span className="text-gray-300 font-mono">{tradeInfo.size}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">实际敞口</span>
              <span className="text-gray-300 font-mono">${tradeInfo.exposure.toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">所需保证金</span>
              <span className="text-indigo-400 font-mono">${tradeInfo.margin.toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-gray-500">杠杆</span>
              <span className="text-indigo-400 font-mono">{leverage}:1</span>
            </div>
          </div>
        )}

        {orderType !== 'MARKET' && (
          <div>
            <label className="text-xs text-gray-500 block mb-0.5">
              {orderType === 'LIMIT' ? '限价 (Limit Price)' : '触发价 (Stop Price)'}
            </label>
            <input
              type="number"
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
              placeholder={midPrice ? midPrice.toFixed(2) : '价格'}
              className="w-full px-2 py-1.5 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none focus:border-indigo-500"
              step={0.01}
            />
          </div>
        )}

        <div>
          <label className="text-xs text-gray-500 block mb-0.5">止损 (Stop Loss)</label>
          <input
            type="number"
            value={stopLoss}
            onChange={(e) => setStopLoss(e.target.value)}
            placeholder="可选"
            className="w-full px-2 py-1.5 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none focus:border-indigo-500"
            step={0.01}
          />
        </div>

        <div>
          <label className="text-xs text-gray-500 block mb-0.5">止盈 (Take Profit)</label>
          <input
            type="number"
            value={takeProfit}
            onChange={(e) => setTakeProfit(e.target.value)}
            placeholder="可选"
            className="w-full px-2 py-1.5 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none focus:border-indigo-500"
            step={0.01}
          />
        </div>
      </div>

      {/* Submit button */}
      <button
        onClick={handleSubmit}
        disabled={submitting || mode === 'backtest' || !actualSize || isMarketClosed}
        className={`w-full mt-3 py-2 text-xs font-bold rounded transition-colors disabled:opacity-40 ${
          direction === 'BUY'
            ? 'bg-green-600 hover:bg-green-700 text-white'
            : 'bg-red-600 hover:bg-red-700 text-white'
        }`}
      >
        {submitting
          ? '提交中...'
          : `${direction === 'BUY' ? '买入' : '卖出'} ${epicLabel} × ${actualSize} (${orderType === 'MARKET' ? '市价' : orderType === 'LIMIT' ? '限价' : '止损触发'})`
        }
      </button>

      {/* Mode warning */}
      {mode === 'backtest' && (
        <p className="text-xs text-yellow-500 mt-2 text-center">回测模式下不可手动交易</p>
      )}
      {mode === 'live' && (
        <p className="text-xs text-red-400 mt-2 text-center flex items-center justify-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
          实盘模式 — 真实资金
        </p>
      )}

      {/* Result feedback */}
      {result && (
        <div className={`mt-2 px-2 py-1.5 rounded text-xs text-center ${
          result.success ? 'bg-green-900/30 text-green-400 border border-green-700' : 'bg-red-900/30 text-red-400 border border-red-700'
        }`}>
          {result.message}
        </div>
      )}
    </div>
  );
};
