import React, { useState } from 'react';
import { useAccount } from '../hooks/useAccount';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';
import { formatCurrency, formatPnL, formatPercent } from '../utils/formatters';
import { INSTRUMENTS, type Epic } from '@capital-trader/shared';

export const AccountPanel: React.FC = () => {
  const { data: account } = useAccount();
  const riskState = useMarketStore((s) => s.riskState);
  const positions = useMarketStore((s) => s.positions);
  const mode = useAppStore((s) => s.mode);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closeMsg, setCloseMsg] = useState('');

  const balance = account?.balance ?? 0;
  // Calculate unrealized P&L from actual open positions (real-time via WS, updated every 5s)
  const unrealizedPnL = positions.reduce((sum, p) => sum + (p.unrealizedPnL ?? 0), 0);
  // Use positions-based unrealized P&L when available, fall back to broker-reported
  const pnl = positions.length > 0 ? unrealizedPnL : (account?.pnl ?? 0);

  const closePosition = async (dealId: string, epic: string) => {
    if (mode === 'live') {
      const ok = window.confirm(`确认平仓 ${INSTRUMENTS[epic as Epic]?.label ?? epic}?\n这将使用真实资金!`);
      if (!ok) return;
    }
    setClosingId(dealId);
    setCloseMsg('');
    try {
      const res = await fetch(`/api/positions/${dealId}`, { method: 'DELETE' });
      const text = await res.text();
      const data = text ? JSON.parse(text) : { success: res.ok };
      if (data.success) {
        // Optimistic update: remove closed position from UI immediately
        useMarketStore.getState().updatePositions(
          positions.filter((p) => p.dealId !== dealId),
        );
        setCloseMsg('已平仓');
      } else {
        setCloseMsg(data.error || '平仓失败');
      }
    } catch (err) {
      setCloseMsg(`请求失败: ${String(err)}`);
    }
    setClosingId(null);
    setTimeout(() => setCloseMsg(''), 3000);
  };

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <h3 className="text-sm font-semibold text-gray-300 mb-3">账户</h3>
      <div className="space-y-2">
        <div className="flex justify-between">
          <span className="text-xs text-gray-500">余额</span>
          <span className="text-sm font-mono">{formatCurrency(balance)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-xs text-gray-500">净值</span>
          <span className="text-sm font-mono">{formatCurrency(account?.equity ?? 0)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-xs text-gray-500">浮动盈亏</span>
          <span className={`text-sm font-mono font-bold ${pnl >= 0 ? 'text-profit' : 'text-loss'}`}>
            {formatPnL(pnl)}
          </span>
        </div>
        {riskState && riskState.realizedPnL !== 0 && (
          <div className="flex justify-between">
            <span className="text-xs text-gray-500">已实现盈亏</span>
            <span className={`text-sm font-mono ${riskState.realizedPnL >= 0 ? 'text-profit' : 'text-loss'}`}>
              {formatPnL(riskState.realizedPnL)}
            </span>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-xs text-gray-500">持仓数</span>
          <span className="text-sm font-mono">{positions.length}</span>
        </div>

        {riskState && (
          <>
            <hr className="border-panel" />
            <div className="flex justify-between">
              <span className="text-xs text-gray-500">当日回撤</span>
              <span className={`text-sm font-mono ${riskState.currentDrawdownPct < -3 ? 'text-loss' : 'text-gray-300'}`}>
                {formatPercent(riskState.currentDrawdownPct)}
              </span>
            </div>
            {riskState.isTradingHalted && (
              <div className="bg-red-900/30 border border-red-700 rounded px-2 py-1 text-xs text-red-400 font-bold text-center">
                交易已暂停 — 达到每日亏损上限
              </div>
            )}
          </>
        )}

        {/* Open positions list with close buttons */}
        {positions.length > 0 && (
          <>
            <hr className="border-panel" />
            <div className="space-y-1.5">
              <span className="text-xs text-gray-500 font-medium">持仓明细</span>
              {positions.map((pos) => (
                <div key={pos.dealId} className="bg-dark-400 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-1.5">
                      <span className={`text-xs font-bold ${pos.direction === 'BUY' ? 'text-green-400' : 'text-red-400'}`}>
                        {pos.direction === 'BUY' ? '多' : '空'}
                      </span>
                      <span className="text-xs text-gray-300">
                        {INSTRUMENTS[pos.epic as Epic]?.label ?? pos.epic}
                      </span>
                      <span className="text-xs text-gray-500 font-mono">×{pos.size}</span>
                    </div>
                    <button
                      onClick={() => closePosition(pos.dealId, pos.epic)}
                      disabled={closingId === pos.dealId}
                      className="px-2 py-0.5 text-xs rounded bg-red-600/20 text-red-400 hover:bg-red-600/40 transition-colors disabled:opacity-40"
                    >
                      {closingId === pos.dealId ? '...' : '平仓'}
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-gray-500 font-mono">
                      {pos.openLevel.toFixed(2)} → {pos.currentLevel.toFixed(2)}
                    </span>
                    <span className={`font-mono font-bold ${pos.unrealizedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                      {pos.unrealizedPnL >= 0 ? '+' : ''}{pos.unrealizedPnL.toFixed(2)}
                    </span>
                  </div>
                  {(pos.stopLevel || pos.profitLevel) && (
                    <div className="flex gap-3 mt-0.5 text-xs text-gray-600">
                      {pos.stopLevel && <span>SL: {pos.stopLevel.toFixed(2)}</span>}
                      {pos.profitLevel && <span>TP: {pos.profitLevel.toFixed(2)}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {closeMsg && (
          <div className="text-xs text-center text-indigo-400">{closeMsg}</div>
        )}
      </div>
    </div>
  );
};
