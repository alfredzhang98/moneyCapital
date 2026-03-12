import React, { useState, useEffect } from 'react';
import { useMarketStore } from '../store/market-store';
import { formatPrice, formatPnL, formatTime } from '../utils/formatters';

const STRATEGY_SHORT: Record<string, string> = {
  'mean-reversion': 'MR',
  'rsi-reversal': 'RSI',
  'bollinger-bounce': 'BB',
  'macd-crossover': 'MACD',
  'ema-scalping': 'EMA',
  'momentum-acceleration': 'MOM',
};

type TabId = 'positions' | 'orders' | 'history';

export const TradeHistory: React.FC = () => {
  const [tab, setTab] = useState<TabId>('positions');
  const [brokerActivity, setBrokerActivity] = useState<any[]>([]);
  const [workingOrders, setWorkingOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const realtimeTrades = useMarketStore((s) => s.trades);
  // Use WS-pushed positions for real-time P&L (updated every 5s via WebSocket)
  const wsPositions = useMarketStore((s) => s.positions);

  const loadData = async () => {
    setLoading(true);
    try {
      const [tradeRes, ordersRes] = await Promise.all([
        fetch('/api/trades'),
        fetch('/api/working-orders').catch(() => null),
      ]);
      if (tradeRes.ok) {
        const tradeData = await tradeRes.json();
        setBrokerActivity(tradeData.brokerActivity || []);
      }
      if (ordersRes?.ok) {
        const ordersData = await ordersRes.json();
        setWorkingOrders(ordersData.workingOrders || []);
      }
    } catch {}
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);
  // Refresh trade history and working orders every 10s
  useEffect(() => {
    const iv = setInterval(loadData, 10_000);
    return () => clearInterval(iv);
  }, []);

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <div className="flex items-center gap-3 mb-3">
        <h3 className="text-sm font-semibold text-gray-300">交易记录</h3>
        <div className="flex rounded-md overflow-hidden border border-panel text-xs">
          {([['positions', '持仓'], ['orders', '挂单'], ['history', '历史']] as [TabId, string][]).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`px-2.5 py-0.5 transition-colors ${
                tab === id ? 'bg-indigo-600/30 text-indigo-300' : 'bg-dark-300 text-gray-500 hover:text-gray-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button onClick={loadData} className="ml-auto text-xs text-gray-600 hover:text-gray-400">
          刷新
        </button>
      </div>

      {loading && brokerActivity.length === 0 ? (
        <p className="text-xs text-gray-500">加载中...</p>
      ) : tab === 'positions' ? (
        <PositionsTable positions={wsPositions.length > 0 ? wsPositions : []} />
      ) : tab === 'orders' ? (
        <WorkingOrdersTable orders={workingOrders} onRefresh={loadData} />
      ) : (
        <ActivityTable activities={brokerActivity} systemTrades={realtimeTrades} />
      )}
    </div>
  );
};

const PositionsTable: React.FC<{ positions: any[] }> = ({ positions }) => {
  if (positions.length === 0) {
    return <p className="text-xs text-gray-500">暂无持仓</p>;
  }

  return (
    <div className="overflow-x-auto max-h-48 overflow-y-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-panel sticky top-0 bg-panel">
            <th className="text-left py-1 px-1">品种</th>
            <th className="text-left py-1 px-1">方向</th>
            <th className="text-right py-1 px-1">数量</th>
            <th className="text-right py-1 px-1">开仓价</th>
            <th className="text-right py-1 px-1">当前价</th>
            <th className="text-right py-1 px-1">止损</th>
            <th className="text-right py-1 px-1">止盈</th>
            <th className="text-right py-1 px-1">盈亏</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((p: any, i: number) => {
            // Support both WS Position shape and broker API shape
            const epic = p.epic || p.market?.epic || '-';
            const dir = p.direction || p.position?.direction || 'BUY';
            const size = p.size || p.position?.size || 0;
            const entryPrice = p.openLevel || p.position?.level || p.entryPrice || 0;
            const currentPrice = p.currentLevel || p.market?.bid || 0;
            const pnlNum = p.unrealizedPnL ?? ((dir === 'BUY' ? currentPrice - entryPrice : entryPrice - currentPrice) * size);
            const stopLevel = p.stopLevel || p.position?.stopLevel;
            const profitLevel = p.profitLevel || p.position?.profitLevel;

            return (
              <tr key={p.dealId || i} className="border-b border-dark-400 hover:bg-dark-400">
                <td className="py-1 px-1 text-gray-200">{epic}</td>
                <td className={`py-1 px-1 font-bold ${dir === 'BUY' ? 'text-green-400' : 'text-red-400'}`}>
                  {dir === 'BUY' ? '买入' : '卖出'}
                </td>
                <td className="py-1 px-1 text-right font-mono text-gray-300">{size}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-300">{formatPrice(entryPrice)}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-300">{currentPrice > 0 ? formatPrice(currentPrice) : '-'}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-500">{stopLevel ? formatPrice(stopLevel) : '-'}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-500">{profitLevel ? formatPrice(profitLevel) : '-'}</td>
                <td className={`py-1 px-1 text-right font-mono font-bold ${pnlNum >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                  {formatPnL(pnlNum)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const WorkingOrdersTable: React.FC<{ orders: any[]; onRefresh: () => void }> = ({ orders, onRefresh }) => {
  if (orders.length === 0) {
    return <p className="text-xs text-gray-500">暂无挂单</p>;
  }

  const cancelOrder = async (dealId: string) => {
    try {
      const res = await fetch(`/api/working-orders/${dealId}`, { method: 'DELETE' });
      if (res.ok) onRefresh();
    } catch {}
  };

  return (
    <div className="overflow-x-auto max-h-48 overflow-y-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-panel sticky top-0 bg-panel">
            <th className="text-left py-1 px-1">品种</th>
            <th className="text-left py-1 px-1">类型</th>
            <th className="text-left py-1 px-1">方向</th>
            <th className="text-right py-1 px-1">数量</th>
            <th className="text-right py-1 px-1">限价</th>
            <th className="text-right py-1 px-1">止损</th>
            <th className="text-right py-1 px-1">止盈</th>
            <th className="text-right py-1 px-1">操作</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o: any, i: number) => {
            const order = o.workingOrderData || o;
            const market = o.marketData || {};
            const epic = market.epic || order.epic || '-';
            const dir = order.direction || 'BUY';
            return (
              <tr key={order.dealId || i} className="border-b border-dark-400 hover:bg-dark-400">
                <td className="py-1 px-1 text-gray-200">{market.instrumentName || epic}</td>
                <td className="py-1 px-1 text-indigo-400">{order.type || 'LIMIT'}</td>
                <td className={`py-1 px-1 font-bold ${dir === 'BUY' ? 'text-green-400' : 'text-red-400'}`}>
                  {dir === 'BUY' ? '买入' : '卖出'}
                </td>
                <td className="py-1 px-1 text-right font-mono text-gray-300">{order.orderSize || order.size || '-'}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-300">{order.orderLevel ? formatPrice(order.orderLevel) : '-'}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-500">{order.stopLevel ? formatPrice(order.stopLevel) : '-'}</td>
                <td className="py-1 px-1 text-right font-mono text-gray-500">{order.profitLevel ? formatPrice(order.profitLevel) : '-'}</td>
                <td className="py-1 px-1 text-right">
                  <button
                    onClick={() => cancelOrder(order.dealId)}
                    className="px-1.5 py-0.5 text-xs rounded bg-red-600/20 text-red-400 hover:bg-red-600/40 transition-colors"
                  >
                    取消
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const ActivityTable: React.FC<{ activities: any[]; systemTrades: any[] }> = ({ activities, systemTrades }) => {
  // Merge broker activity with system trades
  const allItems = [
    ...activities.map((a: any) => ({
      id: a.dealId || a.date,
      time: new Date(a.date || a.timestamp || 0).getTime(),
      epic: a.epic || a.details?.epic || '-',
      direction: a.details?.direction || a.type || '-',
      size: a.details?.size || a.size || 0,
      price: a.details?.level || a.level || 0,
      status: a.status || a.actionStatus || '-',
      source: 'broker' as const,
      type: a.type || a.activity || '-',
    })),
    ...systemTrades.map((t) => ({
      id: t.id,
      time: t.openedAt,
      epic: t.epic,
      direction: t.direction,
      size: t.size,
      price: t.entryPrice,
      status: t.status,
      source: 'system' as const,
      type: t.strategyId ? STRATEGY_SHORT[t.strategyId] || t.strategyId : '-',
    })),
  ].sort((a, b) => b.time - a.time).slice(0, 50);

  if (allItems.length === 0) {
    return <p className="text-xs text-gray-500">暂无交易历史</p>;
  }

  return (
    <div className="overflow-x-auto max-h-48 overflow-y-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-panel sticky top-0 bg-panel">
            <th className="text-left py-1 px-1">时间</th>
            <th className="text-left py-1 px-1">品种</th>
            <th className="text-left py-1 px-1">方向</th>
            <th className="text-right py-1 px-1">数量</th>
            <th className="text-right py-1 px-1">价格</th>
            <th className="text-left py-1 px-1">来源</th>
            <th className="text-left py-1 px-1">状态</th>
          </tr>
        </thead>
        <tbody>
          {allItems.map((item) => (
            <tr key={item.id} className="border-b border-dark-400 hover:bg-dark-400">
              <td className="py-1 px-1 text-gray-400">{item.time > 0 ? formatTime(item.time) : '-'}</td>
              <td className="py-1 px-1 text-gray-200">{item.epic}</td>
              <td className={`py-1 px-1 font-bold ${
                item.direction === 'BUY' ? 'text-green-400' : item.direction === 'SELL' ? 'text-red-400' : 'text-gray-400'
              }`}>
                {item.direction === 'BUY' ? '买入' : item.direction === 'SELL' ? '卖出' : item.direction}
              </td>
              <td className="py-1 px-1 text-right font-mono text-gray-300">{item.size || '-'}</td>
              <td className="py-1 px-1 text-right font-mono text-gray-300">{item.price > 0 ? formatPrice(item.price) : '-'}</td>
              <td className="py-1 px-1 text-gray-400">
                {item.source === 'broker' ? (
                  <span className="text-indigo-400">{item.type}</span>
                ) : (
                  <span className="text-yellow-400">{item.type}</span>
                )}
              </td>
              <td className="py-1 px-1 text-gray-500">{item.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
