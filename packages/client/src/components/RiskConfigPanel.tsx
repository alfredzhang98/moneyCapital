import React, { useState, useEffect } from 'react';
import type { RiskConfig } from '@capital-trader/shared';
import { DEFAULT_RISK_CONFIG } from '@capital-trader/shared';
import { useAppStore } from '../store/app-store';

export const RiskConfigPanel: React.FC = () => {
  const [config, setConfig] = useState<RiskConfig>(DEFAULT_RISK_CONFIG);
  const [saving, setSaving] = useState(false);
  const mode = useAppStore((s) => s.mode);

  useEffect(() => {
    fetch('/api/risk/config')
      .then((res) => res.json())
      .then((data) => setConfig(data))
      .catch(() => {});
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/risk/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const updated = await res.json();
      setConfig(updated);
    } finally {
      setSaving(false);
    }
  };

  const update = (key: keyof RiskConfig, value: number) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="bg-panel rounded-lg border border-panel p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-gray-300">风控配置</h3>
        {mode === 'live' && (
          <span className="text-xs text-red-400 font-bold">LIVE</span>
        )}
      </div>
      <div className="space-y-3">
        <RiskInput
          label="单笔风险 %"
          value={config.riskPerTradePct}
          onChange={(v) => update('riskPerTradePct', v)}
          min={0.1} max={5} step={0.1}
        />
        <RiskInput
          label="每日最大亏损 %"
          value={config.maxDailyLossPct}
          onChange={(v) => update('maxDailyLossPct', v)}
          min={1} max={20} step={0.5}
        />
        <RiskInput
          label="最大同时持仓"
          value={config.maxPositions}
          onChange={(v) => update('maxPositions', v)}
          min={1} max={10} step={1}
        />
        <RiskInput
          label="最小盈亏比 R:R"
          value={config.minRewardToRisk}
          onChange={(v) => update('minRewardToRisk', v)}
          min={0.5} max={5} step={0.1}
        />
        <RiskInput
          label="最大杠杆利用率 %"
          value={config.maxLeverageUtilPct}
          onChange={(v) => update('maxLeverageUtilPct', v)}
          min={10} max={100} step={5}
          warn={config.maxLeverageUtilPct > 70}
          warnMsg="高杠杆利用率风险极大!"
        />
        <RiskInput
          label="亏损冷却期 (秒)"
          value={config.cooldownAfterLossMs / 1000}
          onChange={(v) => update('cooldownAfterLossMs', v * 1000)}
          min={0} max={300} step={10}
        />

        <button
          onClick={save}
          disabled={saving}
          className="w-full py-1.5 text-xs font-medium rounded bg-indigo-600 hover:bg-indigo-700 text-white transition-colors disabled:opacity-50"
        >
          {saving ? '保存中...' : '保存'}
        </button>
      </div>
    </div>
  );
};

const RiskInput: React.FC<{
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  warn?: boolean;
  warnMsg?: string;
}> = ({ label, value, onChange, min, max, step, warn, warnMsg }) => (
  <div>
    <div className="flex justify-between text-xs mb-1">
      <span className="text-gray-500">{label}</span>
      <span className={`font-mono ${warn ? 'text-red-400 font-bold' : 'text-gray-300'}`}>{value}</span>
    </div>
    <input
      type="range"
      min={min} max={max} step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full h-1 bg-dark-400 rounded-lg appearance-none cursor-pointer accent-indigo-500"
    />
    {warn && warnMsg && (
      <p className="text-xs text-red-400 mt-0.5">{warnMsg}</p>
    )}
  </div>
);
