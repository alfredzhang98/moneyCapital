import React, { useState } from 'react';
import { useMarketStore } from '../store/market-store';
import { formatTime } from '../utils/formatters';

const STRATEGY_LABELS: Record<string, string> = {
  'mean-reversion': 'MR',
  'rsi-reversal': 'RSI',
  'bollinger-bounce': 'BB',
  'macd-crossover': 'MACD',
  'ema-scalping': 'EMA',
  'momentum-acceleration': 'MA',
  'deceleration-fade': 'DF',
};

export const SignalLog: React.FC = () => {
  const signals = useMarketStore((s) => s.signals);
  const recent = [...signals].reverse().slice(0, 50);
  const [expanded, setExpanded] = useState<number | null>(null);

  const dp = (price: number) => (price < 10 ? 4 : price < 100 ? 3 : 2);

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-gray-300">信号日志</h3>
        <span className="text-xs text-gray-600">{signals.length} 条</span>
      </div>

      {recent.length === 0 ? (
        <div className="text-center py-6">
          <p className="text-xs text-gray-500 mb-1">等待策略信号...</p>
          <p className="text-xs text-gray-600">确认至少一个策略设为「仅信号」或「自动交易」</p>
        </div>
      ) : (
        <div className="space-y-1 max-h-64 overflow-y-auto">
          {recent.map((signal, i) => {
            const isExpanded = expanded === i;
            const d = dp(signal.entryPrice);
            const profit = signal.direction === 'BUY'
              ? signal.targetPrice - signal.entryPrice
              : signal.entryPrice - signal.targetPrice;
            const risk = Math.abs(signal.entryPrice - signal.stopPrice);
            const rr = risk > 0 ? (profit / risk).toFixed(1) : '-';

            return (
              <div key={`${signal.strategyId}-${signal.epic}-${signal.timestamp}`}>
                <div
                  className="flex items-center gap-1.5 text-xs bg-dark-400 rounded px-2 py-1.5 cursor-pointer hover:bg-dark-300 transition-colors"
                  onClick={() => setExpanded(isExpanded ? null : i)}
                >
                  <span className="text-gray-500 w-12 shrink-0">{formatTime(signal.timestamp)}</span>
                  <span className={`font-bold w-8 shrink-0 ${signal.direction === 'BUY' ? 'text-profit' : 'text-loss'}`}>
                    {signal.direction === 'BUY' ? '买入' : '卖出'}
                  </span>
                  <span className="text-gray-400 w-10 shrink-0">{STRATEGY_LABELS[signal.strategyId] ?? signal.strategyId.slice(0, 4).toUpperCase()}</span>
                  <span className="text-gray-300 w-16 shrink-0">{signal.epic}</span>
                  <span className="text-indigo-400 w-8 shrink-0">{(signal.confidence * 100).toFixed(0)}%</span>
                  <span className="text-gray-300 font-mono w-16 shrink-0">{signal.entryPrice.toFixed(d)}</span>
                  <span className="text-gray-600 flex-1 truncate">{signal.reason.split('(')[0].trim()}</span>
                  <span className="text-gray-600 shrink-0">{isExpanded ? '\u25B2' : '\u25BC'}</span>
                </div>

                {isExpanded && (
                  <div className="bg-dark-500 border border-panel rounded-b mx-1 px-3 py-2 -mt-0.5 space-y-2">
                    <div className="grid grid-cols-3 gap-3 text-xs">
                      <div className="bg-dark-400 rounded p-2">
                        <div className="text-gray-500 mb-0.5">入场价 (Limit)</div>
                        <div className="text-gray-200 font-mono font-bold">{signal.entryPrice.toFixed(d)}</div>
                      </div>
                      <div className="bg-dark-400 rounded p-2">
                        <div className="text-red-400/70 mb-0.5">止损 (Stop Loss)</div>
                        <div className="text-red-400 font-mono font-bold">{signal.stopPrice.toFixed(d)}</div>
                        <div className="text-gray-600 text-[10px]">
                          距离: {Math.abs(signal.entryPrice - signal.stopPrice).toFixed(d)}
                        </div>
                      </div>
                      <div className="bg-dark-400 rounded p-2">
                        <div className="text-green-400/70 mb-0.5">止盈 (Take Profit)</div>
                        <div className="text-green-400 font-mono font-bold">{signal.targetPrice.toFixed(d)}</div>
                        <div className="text-gray-600 text-[10px]">
                          距离: {Math.abs(signal.targetPrice - signal.entryPrice).toFixed(d)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 text-xs">
                      <span className="text-gray-500">
                        盈亏比: <span className="text-indigo-400 font-bold">{rr}:1</span>
                      </span>
                      <span className="text-gray-500">
                        止损类型: <span className="text-gray-300">{signal.useTrailingStop ? '移动止损' : '固定止损'}</span>
                      </span>
                      <span className="text-gray-500">
                        策略: <span className="text-gray-300">{signal.strategyId}</span>
                      </span>
                    </div>

                    <div className="text-xs text-gray-500 bg-dark-400 rounded p-2">
                      <span className="text-gray-600">理由: </span>{signal.reason}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
