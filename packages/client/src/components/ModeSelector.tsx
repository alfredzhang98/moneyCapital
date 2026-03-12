import React, { useState } from 'react';
import { useAppStore, type AppMode } from '../store/app-store';
import { LiveModeConfirmDialog } from './LiveModeConfirmDialog';

const MODES: { id: AppMode; label: string; color: string }[] = [
  { id: 'backtest', label: '回测', color: 'bg-blue-600' },
  { id: 'paper', label: '模拟盘', color: 'bg-yellow-600' },
  { id: 'live', label: '实盘', color: 'bg-red-600' },
];

export const ModeSelector: React.FC = () => {
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const [showLiveConfirm, setShowLiveConfirm] = useState(false);

  const handleModeClick = (targetMode: AppMode) => {
    if (targetMode === 'live' && mode !== 'live') {
      setShowLiveConfirm(true);
      return;
    }
    // Switching away from live to demo
    if (targetMode === 'paper' && mode === 'live') {
      fetch('/api/mode/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ env: 'demo' }),
      }).catch(() => {});
    }
    setMode(targetMode);
  };

  return (
    <>
      <div className="flex items-center gap-3">
        <div className="flex rounded-lg overflow-hidden border border-panel">
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => handleModeClick(m.id)}
              className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                mode === m.id
                  ? `${m.color} text-white`
                  : 'bg-dark-300 text-gray-400 hover:text-gray-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'live' && (
          <div className="flex items-center gap-1.5">
            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <span className="text-xs text-red-400 font-bold">LIVE TRADING</span>
          </div>
        )}
        {mode === 'paper' && (
          <div className="flex items-center gap-1.5">
            <div className="w-2 h-2 rounded-full bg-yellow-500 animate-pulse" />
            <span className="text-xs text-yellow-400">DEMO API</span>
          </div>
        )}
        {mode === 'backtest' && (
          <div className="flex items-center gap-1.5">
            <div className="w-2 h-2 rounded-full bg-blue-500" />
            <span className="text-xs text-blue-400">BACKTEST</span>
          </div>
        )}
      </div>

      <LiveModeConfirmDialog
        isOpen={showLiveConfirm}
        onConfirm={() => {
          setShowLiveConfirm(false);
          setMode('live');
        }}
        onCancel={() => setShowLiveConfirm(false)}
      />
    </>
  );
};
