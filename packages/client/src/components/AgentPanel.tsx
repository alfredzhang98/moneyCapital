import React, { useState, useEffect } from 'react';
import type { AgentConfig, AgentDecision, AgentStatus, TriggerMode } from '@capital-trader/shared';
import { DEFAULT_AGENT_CONFIG } from '@capital-trader/shared';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';
import { useWebSocket } from '../hooks/useWebSocket';

const MODE_LABELS: Record<TriggerMode, string> = {
  periodic: '定时',
  manual: '手动',
  auto: '全自动',
};

const STATUS_COLORS: Record<AgentStatus, string> = {
  idle: 'bg-gray-500',
  thinking: 'bg-yellow-500 animate-pulse',
  cooldown: 'bg-blue-500',
  error: 'bg-red-500',
};

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: '待命',
  thinking: '分析中...',
  cooldown: '冷却中',
  error: '错误',
};

export const AgentPanel: React.FC = () => {
  const { send } = useWebSocket();
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const agentDecisions = useMarketStore((s) => s.agentDecisions);
  const agentStatus = useMarketStore((s) => s.agentStatus);
  const [config, setConfig] = useState<AgentConfig>(DEFAULT_AGENT_CONFIG);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    fetch('/api/agent/config')
      .then((r) => r.json())
      .then((data) => { if (data.triggerMode) setConfig(data); })
      .catch(() => {});
  }, []);

  const updateConfig = (partial: Partial<AgentConfig>) => {
    const updated = { ...config, ...partial };
    setConfig(updated);
    send({ type: 'agent:config', config: partial });
    fetch('/api/agent/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    }).catch(() => {});
  };

  const triggerNow = () => {
    send({ type: 'agent:trigger', epic: selectedEpic });
  };

  const recentDecisions = agentDecisions.slice(0, 5);

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-gray-300">AI Agent</h3>
          <div className={`w-2 h-2 rounded-full ${STATUS_COLORS[agentStatus]}`} />
          <span className="text-xs text-gray-500">{STATUS_LABELS[agentStatus]}</span>
        </div>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <span className="text-xs text-gray-500">{config.enabled ? 'ON' : 'OFF'}</span>
          <div
            onClick={() => updateConfig({ enabled: !config.enabled })}
            className={`w-8 h-4 rounded-full transition-colors flex items-center px-0.5 cursor-pointer ${
              config.enabled ? 'bg-indigo-600' : 'bg-dark-300'
            }`}
          >
            <div className={`w-3 h-3 rounded-full bg-white transition-transform ${config.enabled ? 'translate-x-4' : ''}`} />
          </div>
        </label>
      </div>

      {/* Trigger mode */}
      <div className="flex rounded-lg overflow-hidden border border-panel mb-3">
        {(['periodic', 'manual', 'auto'] as TriggerMode[]).map((mode) => (
          <button
            key={mode}
            onClick={() => updateConfig({ triggerMode: mode })}
            className={`flex-1 px-2 py-1 text-xs font-medium transition-colors ${
              config.triggerMode === mode
                ? 'bg-indigo-600 text-white'
                : 'bg-dark-300 text-gray-400 hover:text-white'
            }`}
          >
            {MODE_LABELS[mode]}
          </button>
        ))}
      </div>

      {/* Auto-trade warning for periodic/auto modes */}
      {config.triggerMode !== 'manual' && config.enabled && (
        <div className="mb-3 px-2 py-1.5 rounded border border-yellow-600/40 bg-yellow-600/10 text-xs text-yellow-400">
          {config.triggerMode === 'auto' ? '全自动模式：AI 决策将自动下单执行' : '定时模式：AI 决策将自动下单执行'}
        </div>
      )}

      {/* Interval config (only for periodic) */}
      {config.triggerMode === 'periodic' && (
        <div className="mb-3">
          <div className="flex justify-between text-xs mb-1">
            <span className="text-gray-500">触发间隔</span>
            <span className="text-gray-300 font-mono">{config.intervalMinutes} 分钟</span>
          </div>
          <input
            type="range"
            min={5} max={120} step={5}
            value={config.intervalMinutes}
            onChange={(e) => updateConfig({ intervalMinutes: Number(e.target.value) })}
            className="w-full h-1 bg-dark-400 rounded-lg appearance-none cursor-pointer accent-indigo-500"
          />
        </div>
      )}

      {/* Manual trigger button */}
      <button
        onClick={triggerNow}
        disabled={agentStatus === 'thinking'}
        className="w-full py-2 text-xs font-medium rounded bg-indigo-600 hover:bg-indigo-700 text-white transition-colors disabled:opacity-50 mb-3"
      >
        {agentStatus === 'thinking' ? '分析中...' : '立即决策'}
      </button>

      {/* Recent decisions */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="text-xs text-gray-500 hover:text-gray-300 mb-2 flex items-center gap-1"
      >
        <span>{expanded ? '▼' : '▶'}</span>
        最近决策 ({agentDecisions.length})
      </button>

      {expanded && recentDecisions.length > 0 && (
        <div className="space-y-1.5 max-h-40 overflow-y-auto">
          {recentDecisions.map((d) => (
            <div key={d.id} className="bg-dark-400 rounded p-2 text-xs">
              <div className="flex items-center gap-2 mb-1">
                <span className={`font-bold ${
                  d.action === 'BUY' ? 'text-green-400' : d.action === 'SELL' ? 'text-red-400' : 'text-gray-400'
                }`}>
                  {d.action}
                </span>
                <span className="text-gray-400">{d.epic}</span>
                <span className="text-indigo-400">{(d.confidence * 100).toFixed(0)}%</span>
                <span className="text-gray-600 ml-auto">
                  {new Date(d.timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <p className="text-gray-500 text-xs leading-relaxed">{d.reasoning}</p>
            </div>
          ))}
        </div>
      )}

      {expanded && recentDecisions.length === 0 && (
        <p className="text-xs text-gray-600">暂无决策记录</p>
      )}
    </div>
  );
};
