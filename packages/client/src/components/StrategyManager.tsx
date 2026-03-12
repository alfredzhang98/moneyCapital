import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { StrategyExecMode } from '@capital-trader/shared';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';
import { StrategyEditModal } from './StrategyEditModal';

interface StrategyConfig {
  id: string;
  enabled: boolean;
  execMode: StrategyExecMode;
  params: Record<string, any>;
  sortOrder: number;
}

const STRATEGY_NAMES: Record<string, string> = {
  'mean-reversion': '均值回归',
  'rsi-reversal': 'RSI 反转',
  'bollinger-bounce': '布林带反弹',
  'macd-crossover': 'MACD 交叉',
  'ema-scalping': 'EMA 剥头皮',
  'momentum-acceleration': '动量加速度',
  'deceleration-fade': '区间过冲回归',
};

const STRATEGY_DESCS: Record<string, string> = {
  'mean-reversion': '价格快速偏离后回归均值，适合震荡行情',
  'rsi-reversal': 'RSI 超买超卖反转信号，趋势末端捕捉转折',
  'bollinger-bounce': '价格触及布林带边界后反弹，带宽挤压过滤',
  'macd-crossover': 'MACD/信号线交叉+柱状图确认，趋势跟随',
  'ema-scalping': 'EMA 快慢线交叉+趋势过滤，短线快进快出',
  'momentum-acceleration': '监测连续3-4根K线的价格加速度，确认持续加速后顺势入场',
  'deceleration-fade': '3阶段算法：稳定区间检测(σ/ATR) → 速度/加速度突破检测 → 影线衰竭确认后反向入场回归区间中心（推荐5-15min）',
};

const EXEC_MODE_LABELS: Record<StrategyExecMode, string> = {
  'disabled': '关闭',
  'signal-only': '仅信号',
  'auto-trade': '自动交易',
};

const EXEC_MODE_COLORS: Record<StrategyExecMode, string> = {
  'disabled': 'bg-dark-200 text-gray-500',
  'signal-only': 'bg-yellow-600/20 text-yellow-400',
  'auto-trade': 'bg-green-600/20 text-green-400',
};

export const StrategyManager: React.FC = () => {
  const [strategies, setStrategies] = useState<StrategyConfig[]>([]);
  const [editingStrategy, setEditingStrategy] = useState<{ id: string; name: string } | null>(null);
  const backtestScores = useMarketStore((s) => s.backtestScores);
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const mode = useAppStore((s) => s.mode);

  // Drag state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const dragNodeRef = useRef<HTMLDivElement | null>(null);

  const loadStrategies = () => {
    fetch('/api/strategies')
      .then((r) => r.json())
      .then((data) => setStrategies(data.strategies || []))
      .catch(() => {});
  };

  // Reload strategies on mount and whenever the selected epic changes.
  // Server resets all strategies to disabled on epic switch via focus:epic WS message.
  // Small delay on epic change to ensure server processes the reset before we fetch.
  useEffect(() => {
    const delay = strategies.length > 0 ? 300 : 0; // delay only on subsequent loads
    const timer = setTimeout(loadStrategies, delay);
    return () => clearTimeout(timer);
  }, [selectedEpic]);

  const setExecMode = async (id: string, execMode: StrategyExecMode) => {
    if (execMode === 'auto-trade' && mode === 'live') {
      const ok = window.confirm(
        '你正在实盘模式下启用自动交易!\n该策略将使用真实资金自动开仓。\n\n确认继续?'
      );
      if (!ok) return;
    }
    try {
      await fetch(`/api/strategies/${id}/exec-mode`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ execMode }),
      });
      setStrategies((prev) =>
        prev.map((s) => (s.id === id ? { ...s, execMode, enabled: execMode !== 'disabled' } : s))
      );
    } catch {}
  };

  // ---- Drag and Drop ----
  const handleDragStart = useCallback((e: React.DragEvent, index: number) => {
    setDragIndex(index);
    dragNodeRef.current = e.currentTarget as HTMLDivElement;
    e.dataTransfer.effectAllowed = 'move';
    // Slight delay for visual feedback
    requestAnimationFrame(() => {
      if (dragNodeRef.current) dragNodeRef.current.style.opacity = '0.4';
    });
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverIndex(index);
  }, []);

  const handleDragEnd = useCallback(() => {
    if (dragNodeRef.current) dragNodeRef.current.style.opacity = '1';
    if (dragIndex !== null && overIndex !== null && dragIndex !== overIndex) {
      setStrategies((prev) => {
        const newList = [...prev];
        const [removed] = newList.splice(dragIndex, 1);
        newList.splice(overIndex, 0, removed);
        // Persist new order to DB
        const order = newList.map((s) => s.id);
        fetch('/api/strategies/reorder', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order }),
        }).catch(() => {});
        return newList;
      });
    }
    setDragIndex(null);
    setOverIndex(null);
    dragNodeRef.current = null;
  }, [dragIndex, overIndex]);

  const scores = backtestScores.filter((s) => s.epic === selectedEpic);

  return (
    <>
      <div className="bg-panel rounded-lg border border-panel p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-gray-300">策略管理</h3>
          <div className="flex gap-1.5 text-xs text-gray-600">
            <span className="px-1.5 py-0.5 rounded bg-dark-400">关 = 停用</span>
            <span className="px-1.5 py-0.5 rounded bg-dark-400">信号 = 仅提示</span>
            <span className="px-1.5 py-0.5 rounded bg-dark-400">自动 = 自动下单</span>
          </div>
        </div>

        <div className="space-y-2">
          {strategies.map((strategy, index) => {
            const score = scores.find((s) => s.strategyId === strategy.id);
            const isOver = overIndex === index && dragIndex !== null && dragIndex !== index;
            return (
              <div
                key={strategy.id}
                draggable
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDragEnd={handleDragEnd}
                onDragLeave={() => setOverIndex(null)}
                className={`bg-dark-400 rounded p-2.5 cursor-grab active:cursor-grabbing transition-all ${
                  isOver ? 'border-t-2 border-indigo-500' : 'border-t-2 border-transparent'
                } ${dragIndex === index ? 'opacity-40' : ''}`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <div className="flex items-center gap-2">
                    {/* Drag handle */}
                    <span className="text-gray-600 cursor-grab select-none" title="拖拽排序">⠿</span>
                    <span className={`text-xs font-medium ${strategy.execMode !== 'disabled' ? 'text-gray-200' : 'text-gray-500'}`}>
                      {STRATEGY_NAMES[strategy.id] ?? strategy.id}
                    </span>
                    <button
                      onClick={() => setEditingStrategy({ id: strategy.id, name: STRATEGY_NAMES[strategy.id] ?? strategy.id })}
                      className="text-xs text-indigo-400 hover:text-indigo-300 transition-colors"
                      title="编辑策略参数"
                    >
                      配置
                    </button>
                  </div>

                  {/* Exec mode selector */}
                  <div className="flex rounded-md overflow-hidden border border-panel text-xs">
                    {(['disabled', 'signal-only', 'auto-trade'] as StrategyExecMode[]).map((em) => (
                      <button
                        key={em}
                        onClick={() => setExecMode(strategy.id, em)}
                        className={`px-2 py-0.5 transition-colors ${
                          strategy.execMode === em
                            ? EXEC_MODE_COLORS[em]
                            : 'bg-dark-300 text-gray-600 hover:text-gray-400'
                        }`}
                      >
                        {EXEC_MODE_LABELS[em]}
                      </button>
                    ))}
                  </div>
                </div>

                <p className="text-xs text-gray-600 mb-1">{STRATEGY_DESCS[strategy.id] ?? ''}</p>

                {score && (
                  <>
                    <div className="flex gap-3 text-xs text-gray-500">
                      <span>胜率: {(score.winRate * 100).toFixed(0)}%</span>
                      <span>盈亏比: {score.profitFactor.toFixed(2)}</span>
                      <span>交易数: {score.totalTrades}</span>
                    </div>
                    <div className="mt-1.5 h-1 bg-dark-500 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${strategy.execMode !== 'disabled' ? 'bg-indigo-500' : 'bg-gray-600'}`}
                        style={{ width: `${Math.min(100, score.compositeScore * 100)}%` }}
                      />
                    </div>
                  </>
                )}

                {strategy.execMode === 'auto-trade' && mode === 'live' && (
                  <div className="mt-1.5 flex items-center gap-1 text-xs text-red-400">
                    <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                    实盘自动交易中
                  </div>
                )}
              </div>
            );
          })}

          {strategies.length === 0 && (
            <p className="text-xs text-gray-500">加载策略中...</p>
          )}
        </div>
      </div>

      {/* Strategy Edit Modal */}
      {editingStrategy && (
        <StrategyEditModal
          isOpen={true}
          onClose={() => { setEditingStrategy(null); loadStrategies(); }}
          strategyId={editingStrategy.id}
          strategyName={editingStrategy.name}
        />
      )}
    </>
  );
};
