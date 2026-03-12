import React, { useEffect, useState } from 'react';
import { useWebSocket } from './hooks/useWebSocket';
import { useAppStore } from './store/app-store';
import { ModeSelector } from './components/ModeSelector';
import { CandlestickChart } from './charts/CandlestickChart';
import { AccountPanel } from './components/AccountPanel';
import { StrategyDashboard } from './components/StrategyDashboard';
import { TradeHistory } from './components/TradeHistory';
import { SignalLog } from './components/SignalLog';
import { RiskConfigPanel } from './components/RiskConfigPanel';
import { AgentPanel } from './components/AgentPanel';
import { StrategyManager } from './components/StrategyManager';
import { WatchlistPanel } from './components/WatchlistPanel';
import { HelpDocs } from './components/HelpDocs';
import { DebugPanel } from './components/DebugPanel';
import { ManualTradePanel } from './components/ManualTradePanel';
import { useMarketStore } from './store/market-store';
import { INSTRUMENTS, type Epic } from '@capital-trader/shared';

const App: React.FC = () => {
  const { send } = useWebSocket();
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const mode = useAppStore((s) => s.mode);
  const helpOpen = useAppStore((s) => s.helpOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const currentTick = useMarketStore((s) => s.currentTick.get(selectedEpic));
  const [debugOpen, setDebugOpen] = useState(false);

  // Apply theme class to <html> element
  useEffect(() => {
    document.documentElement.className = theme;
  }, [theme]);

  // Fetch server mode info on mount
  useEffect(() => {
    fetch('/api/mode')
      .then((res) => res.json())
      .then((info) => {
        useAppStore.getState().setServerMode(info);
        if (info.mode === 'demo') useAppStore.getState().setMode('paper');
        else if (info.mode === 'live') useAppStore.getState().setMode('live');
      })
      .catch(() => {});
  }, []);

  // Subscribe to selected epic on change + notify server of focused epic
  useEffect(() => {
    send({ type: 'subscribe', epic: selectedEpic });
    send({ type: 'focus:epic', epic: selectedEpic });
  }, [selectedEpic, send]);

  // Subscribe to ALL watchlist epics once on mount
  useEffect(() => {
    fetch('/api/watchlist')
      .then((r) => r.json())
      .then((data) => {
        const items = data.items || [];
        for (const item of items) {
          send({ type: 'subscribe', epic: item.epic });
        }
      })
      .catch(() => {});
  }, [send]);

  const selectedTimeframe = useAppStore((s) => s.selectedTimeframe);

  // Load initial chart data + periodic refresh
  useEffect(() => {
    const loadHistory = async () => {
      try {
        const res = await fetch(
          `/api/prices/${selectedEpic}?resolution=${selectedTimeframe}`
        );
        if (res.ok) {
          const { candles } = await res.json();
          if (candles && candles.length > 0) {
            useMarketStore.getState().setCandles(selectedEpic, candles);
          }
        }
      } catch {}
    };
    loadHistory();
    const iv = setInterval(loadHistory, 60_000);
    return () => clearInterval(iv);
  }, [selectedEpic, selectedTimeframe]);

  return (
    <div className="min-h-screen bg-dark-500">
      {/* Live mode warning banner */}
      {mode === 'live' && (
        <div className="bg-red-900/60 border-b border-red-700 px-6 py-1.5 flex items-center justify-center gap-2">
          <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
          <span className="text-xs text-red-300 font-bold">
            LIVE TRADING — 正在使用真实资金! 请确认风控参数已正确设置。
          </span>
        </div>
      )}

      {/* Header */}
      <header className="border-b border-panel px-6 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <h1 className="text-lg font-bold text-white">Capital Trader</h1>
            <ModeSelector />
          </div>

          <div className="flex items-center gap-3">
            {/* Current epic + Bid/Ask */}
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-indigo-400">
                {INSTRUMENTS[selectedEpic as Epic]?.label ?? selectedEpic}
              </span>
              {currentTick && (
                <div className="text-sm font-mono">
                  <span className="text-gray-500">Bid:</span>
                  <span className="text-gray-200 ml-1">{currentTick.bid.toFixed(2)}</span>
                  <span className="text-gray-500 ml-3">Ask:</span>
                  <span className="text-gray-200 ml-1">{currentTick.ask.toFixed(2)}</span>
                </div>
              )}
            </div>

            {/* Theme toggle */}
            <button
              onClick={toggleTheme}
              className="w-7 h-7 rounded-full border border-panel text-gray-500 hover:text-yellow-400 hover:border-yellow-500 text-sm transition-colors flex items-center justify-center"
              title={theme === 'dark' ? '切换到日间模式' : '切换到夜间模式'}
            >
              {theme === 'dark' ? (
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-7 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z" clipRule="evenodd" />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z" />
                </svg>
              )}
            </button>

            {/* Debug button */}
            <button
              onClick={() => setDebugOpen(true)}
              className="w-7 h-7 rounded-full border border-panel text-gray-500 hover:text-orange-400 hover:border-orange-500 text-xs font-mono font-bold transition-colors"
              title="Debug Log"
            >
              &gt;_
            </button>

            {/* Help button */}
            <button
              onClick={() => setHelpOpen(true)}
              className="w-7 h-7 rounded-full border border-panel text-gray-400 hover:text-white hover:border-indigo-500 text-sm font-bold transition-colors"
            >
              ?
            </button>
          </div>
        </div>
      </header>

      {/* Main content */}
      <div className="p-4 grid grid-cols-12 gap-4">
        {/* Left: Watchlist + Chart + Indicators + Trade/Signal logs */}
        <div className="col-span-9 space-y-4">
          <WatchlistPanel />
          <CandlestickChart />
          <IndicatorBar />

          <div className="grid grid-cols-2 gap-4">
            <TradeHistory />
            <SignalLog />
          </div>
        </div>

        {/* Right: Panels */}
        <div className="col-span-3 space-y-4">
          <AccountPanel />
          <AgentPanel />

          {mode !== 'backtest' && <ManualTradePanel />}
          <StrategyManager />
          <StrategyDashboard />
          <RiskConfigPanel />
        </div>
      </div>

      {/* Modals */}
      <HelpDocs isOpen={helpOpen} onClose={() => setHelpOpen(false)} />
      <DebugPanel isOpen={debugOpen} onClose={() => setDebugOpen(false)} />
    </div>
  );
};

const IndicatorBar: React.FC = () => {
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const indicators = useMarketStore((s) => s.indicators.get(selectedEpic));
  const currentTick = useMarketStore((s) => s.currentTick.get(selectedEpic));

  if (!indicators && !currentTick) {
    return (
      <div className="bg-panel rounded-lg border border-panel p-3 text-xs text-gray-600">
        等待实时数据...（指标将在K线关闭时更新）
      </div>
    );
  }

  if (!indicators) return null;

  return (
    <div className="bg-panel rounded-lg border border-panel p-3 flex flex-wrap gap-x-6 gap-y-2 text-xs">
      {/* Live Bid / Ask / Spread */}
      {currentTick && (
        <div>
          <span className="text-gray-500">Bid: </span>
          <span className="text-green-400 font-mono">{currentTick.bid.toFixed(2)}</span>
          <span className="text-gray-600 mx-1">|</span>
          <span className="text-gray-500">Ask: </span>
          <span className="text-red-400 font-mono">{currentTick.ask.toFixed(2)}</span>
          <span className="text-gray-600 mx-1">|</span>
          <span className="text-gray-500">Last: </span>
          <span className="text-gray-200 font-mono">{currentTick.mid.toFixed(2)}</span>
          <span className="text-gray-600 mx-1">|</span>
          <span className="text-gray-500">Spread: </span>
          <span className="text-gray-400 font-mono">{(currentTick.ask - currentTick.bid).toFixed(3)}</span>
        </div>
      )}

      {/* Separator */}
      {currentTick && indicators && <div className="text-gray-700">|</div>}

      {indicators?.rsi14 !== undefined && (
        <div>
          <span className="text-gray-500">RSI(14): </span>
          <span className={
            indicators.rsi14 > 70 ? 'text-red-400 font-bold' :
            indicators.rsi14 < 30 ? 'text-green-400 font-bold' :
            'text-gray-300'
          }>
            {indicators.rsi14.toFixed(1)}
          </span>
          <div className="mt-1 h-1 w-24 bg-dark-400 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full ${
                indicators.rsi14 > 70 ? 'bg-red-500' :
                indicators.rsi14 < 30 ? 'bg-green-500' : 'bg-gray-500'
              }`}
              style={{ width: `${indicators.rsi14}%` }}
            />
          </div>
        </div>
      )}

      {indicators?.macd && (
        <div>
          <span className="text-gray-500">MACD: </span>
          <span className={indicators.macd.histogram > 0 ? 'text-green-400' : 'text-red-400'}>
            {indicators.macd.histogram.toFixed(4)}
          </span>
          <span className="text-gray-600 ml-1">
            (S: {indicators.macd.signal.toFixed(4)})
          </span>
        </div>
      )}

      {indicators?.bollingerBands && (
        <div>
          <span className="text-gray-500">BB: </span>
          <span className="text-gray-400">
            {indicators.bollingerBands.lower.toFixed(2)} — {indicators.bollingerBands.middle.toFixed(2)} — {indicators.bollingerBands.upper.toFixed(2)}
          </span>
        </div>
      )}

      {indicators?.atr14 !== undefined && (
        <div>
          <span className="text-gray-500">ATR(14): </span>
          <span className="text-gray-300">{indicators.atr14.toFixed(4)}</span>
        </div>
      )}

      {indicators?.ema9 !== undefined && (
        <div>
          <span className="text-blue-400">EMA(9): </span>
          <span className="text-gray-300">{indicators.ema9.toFixed(2)}</span>
        </div>
      )}

      {indicators?.ema21 !== undefined && (
        <div>
          <span className="text-amber-400">EMA(21): </span>
          <span className="text-gray-300">{indicators.ema21.toFixed(2)}</span>
        </div>
      )}

      {indicators?.ema50 !== undefined && (
        <div>
          <span className="text-gray-500">EMA(50): </span>
          <span className="text-gray-300">{indicators.ema50.toFixed(2)}</span>
        </div>
      )}
    </div>
  );
};

export default App;
