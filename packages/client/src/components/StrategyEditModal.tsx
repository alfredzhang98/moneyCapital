import React, { useState, useEffect, useRef } from 'react';
import { useAppStore } from '../store/app-store';

interface StrategyEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  strategyId: string;
  strategyName: string;
  epic?: string;
}

interface ParamDef {
  key: string;
  label: string;
  value: any;
  type: 'number' | 'boolean' | 'string';
  description?: string;
}

// Key names MUST match the actual private fields in each strategy class
// so that applyStrategyParams() in backtest-engine.ts can set them correctly.
const STRATEGY_PARAM_DEFS: Record<string, ParamDef[]> = {
  'mean-reversion': [
    { key: 'moveRatioThreshold', label: '移动比率阈值', value: 0.8, type: 'number', description: '价格移动/前K线范围的比率（越低越容易触发）' },
    { key: 'stopBufferMult', label: '止损缓冲倍数', value: 0.1, type: 'number', description: '止损额外距离 = 前K线范围 × 此值' },
    { key: 'targetBufferMult', label: '目标缓冲倍数', value: 0.1, type: 'number', description: '目标偏离开盘价距离 = 前K线范围 × 此值' },
    { key: 'minRR', label: '最小盈亏比', value: 0.5, type: 'number', description: '最小回报/风险比率' },
  ],
  'rsi-reversal': [
    { key: 'oversoldThreshold', label: '超卖线', value: 30, type: 'number', description: 'RSI低于此值视为超卖（做多）' },
    { key: 'overboughtThreshold', label: '超买线', value: 70, type: 'number', description: 'RSI高于此值视为超买（做空）' },
    { key: 'stopAtrMult', label: '止损ATR倍数', value: 1.5, type: 'number', description: '止损距离 = ATR × 此值' },
    { key: 'targetAtrMult', label: '止盈ATR倍数', value: 2, type: 'number', description: '止盈距离 = ATR × 此值' },
  ],
  'bollinger-bounce': [
    { key: 'squeezeThreshold', label: '挤压阈值', value: 0.02, type: 'number', description: '布林带宽度/价格低于此值视为挤压' },
    { key: 'stopAtrMult', label: '止损ATR倍数', value: 0.5, type: 'number', description: '止损距离 = ATR × 此值' },
    { key: 'minRR', label: '最小盈亏比', value: 1.0, type: 'number', description: '最小回报/风险比率' },
  ],
  'macd-crossover': [
    { key: 'zeroFilterPct', label: '零轴过滤%', value: 0.0001, type: 'number', description: 'MACD柱状图必须超过此值才确认交叉' },
    { key: 'stopAtrMult', label: '止损ATR倍数', value: 0.2, type: 'number', description: '止损距离 = ATR × 此值' },
    { key: 'rrMultiplier', label: '盈亏比倍数', value: 1.5, type: 'number', description: '止盈 = 止损距离 × 此值' },
  ],
  'ema-scalping': [
    { key: 'stopAtrMult', label: '止损ATR倍数', value: 0.5, type: 'number', description: '止损距离 = ATR × 此值' },
    { key: 'targetAtrMult', label: '止盈ATR倍数', value: 1.0, type: 'number', description: '止盈距离 = ATR × 此值' },
  ],
  'momentum-acceleration': [
    { key: 'confirmBars', label: '确认K线数', value: 3, type: 'number', description: '需要连续N根K线确认加速' },
    { key: 'minAccelPct', label: '最小加速度%', value: 0.0002, type: 'number', description: '连续K线间价格变化差需超过此值' },
    { key: 'entryOffsetMult', label: '入场偏移倍数', value: 0.1, type: 'number', description: '入场价偏移 = ATR × 此值' },
    { key: 'stopAtrMult', label: '止损ATR倍数', value: 0.3, type: 'number', description: '止损距离 = ATR × 此值' },
    { key: 'targetAtrMult', label: '止盈ATR倍数', value: 1.5, type: 'number', description: '止盈距离 = ATR × 此值' },
  ],
  'deceleration-fade': [
    // Phase 1 — Formation Window
    { key: 'formationBars', label: '区间形成K线数', value: 10, type: 'number', description: '用多少根K线建立OHLC参考区间（推荐5-30）' },
    { key: 'minRangeAtr', label: '最小区间/ATR', value: 0.40, type: 'number', description: '区间太窄不交易（市场死寂）' },
    { key: 'maxRangeAtr', label: '最大区间/ATR', value: 2.00, type: 'number', description: '区间太宽不交易（市场混乱）' },
    { key: 'maxCloseStdevAtr', label: '最大σ(C)/ATR', value: 0.35, type: 'number', description: '收盘价标准差/ATR，衡量区间稳定性' },
    { key: 'maxAvgBodyRatio', label: '最大体/区间比', value: 0.50, type: 'number', description: '平均实体/区间比，过大说明不是盘整' },
    // Phase 2 — Execution Window
    { key: 'execBars', label: '执行窗口K线', value: 3, type: 'number', description: '检测动量的K线数量（推荐2-6）' },
    { key: 'minVelocity', label: '最小速度/ATR', value: 0.10, type: 'number', description: '最小平均|速度|/ATR阈值' },
    { key: 'wickExhaustionRatio', label: '影线衰竭比', value: 2.0, type: 'number', description: '影线/实体比 ≥ 此值视为衰竭信号' },
    // Phase 3 — Trade Parameters
    { key: 'entryOffsetAtr', label: '入场ATR偏移', value: 0.08, type: 'number', description: '在突破价基础上再偏移多少ATR挂单' },
    { key: 'stopAtr', label: '止损ATR距离', value: 0.60, type: 'number', description: '止损距入场极值的ATR倍数' },
    { key: 'targetOffsetAtr', label: '目标ATR偏移', value: 0.05, type: 'number', description: '回归目标偏离均值C的ATR倍数' },
    { key: 'minRewardRisk', label: '最小盈亏比', value: 1.00, type: 'number', description: '盈利/风险 ≥ 此值才允许交易' },
    { key: 'velocityConfScale', label: '速度置信度系数', value: 1.20, type: 'number', description: '速度对置信度的缩放因子' },
    { key: 'breakoutConfScale', label: '突破置信度系数', value: 0.15, type: 'number', description: '突破深度对置信度的缩放因子' },
  ],
};

type TabId = 'params' | 'source' | 'agent';

export const StrategyEditModal: React.FC<StrategyEditModalProps> = ({
  isOpen,
  onClose,
  strategyId,
  strategyName,
  epic: epicProp,
}) => {
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const [currentEpic, setCurrentEpic] = useState(epicProp || selectedEpic || 'GOLD');
  const [tab, setTab] = useState<TabId>('params');
  // Params state
  const [params, setParams] = useState<ParamDef[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  // Source code state
  const [source, setSource] = useState('');
  const [sourceOriginal, setSourceOriginal] = useState('');
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourcePath, setSourcePath] = useState('');
  // Agent chat state
  const [agentInput, setAgentInput] = useState('');
  const [agentMessages, setAgentMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string; suggestedSource?: string }>>([]);
  const [agentThinking, setAgentThinking] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  // Available epics from watchlist
  const [availableEpics, setAvailableEpics] = useState<string[]>(['OIL_CRUDE', 'GOLD', 'SILVER']);

  // Sync selectedEpic from app store
  useEffect(() => {
    if (isOpen && !epicProp) {
      setCurrentEpic(selectedEpic || 'GOLD');
    }
  }, [isOpen, selectedEpic, epicProp]);

  // Load available epics
  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/watchlist')
      .then((r) => r.json())
      .then((data) => {
        const epics = (data.items || data || []).map((w: any) => w.epic).filter(Boolean);
        if (epics.length > 0) setAvailableEpics(epics);
      })
      .catch(() => {});
  }, [isOpen]);

  // Load params (per-epic)
  useEffect(() => {
    if (!isOpen) return;
    const defaults = STRATEGY_PARAM_DEFS[strategyId] || [];
    fetch(`/api/strategies/${strategyId}/params?epic=${currentEpic}`)
      .then((r) => r.json())
      .then((data) => {
        const serverParams = data.params || {};
        setParams(defaults.map((d) => ({
          ...d,
          value: serverParams[d.key] !== undefined ? serverParams[d.key] : d.value,
        })));
      })
      .catch(() => setParams(defaults));
  }, [isOpen, strategyId, currentEpic]);

  // Load source code when tab switches to source
  useEffect(() => {
    if (!isOpen || tab !== 'source' || source) return;
    loadSource();
  }, [isOpen, tab]);

  const loadSource = async () => {
    setSourceLoading(true);
    try {
      const res = await fetch(`/api/strategies/${strategyId}/source`);
      if (res.ok) {
        const data = await res.json();
        setSource(data.source);
        setSourceOriginal(data.source);
        setSourcePath(data.filePath || '');
      } else {
        setSource('// 策略源文件不存在');
      }
    } catch {
      setSource('// 无法加载策略源码');
    }
    setSourceLoading(false);
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [agentMessages]);

  const updateParam = (key: string, value: any) => {
    setParams((prev) => prev.map((p) => (p.key === key ? { ...p, value } : p)));
  };

  const saveParams = async () => {
    setSaving(true);
    setSaveMsg('');
    try {
      const paramObj: Record<string, any> = {};
      for (const p of params) paramObj[p.key] = p.type === 'number' ? Number(p.value) : p.value;
      await fetch(`/api/strategies/${strategyId}/params`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ params: paramObj, epic: currentEpic }),
      });
      setSaveMsg(`${currentEpic} 参数已保存`);
    } catch { setSaveMsg('保存失败'); }
    setSaving(false);
    setTimeout(() => setSaveMsg(''), 2000);
  };

  const saveSource = async () => {
    setSaving(true);
    setSaveMsg('');
    try {
      const res = await fetch(`/api/strategies/${strategyId}/source`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      const data = await res.json();
      if (res.ok) {
        setSourceOriginal(source);
        setSaveMsg(data.message || '源码已保存');
      } else {
        setSaveMsg(data.error || '保存失败');
      }
    } catch { setSaveMsg('保存失败'); }
    setSaving(false);
    setTimeout(() => setSaveMsg(''), 3000);
  };

  const restartServer = async () => {
    setSaveMsg('正在重启服务器...');
    try {
      await fetch('/api/server/restart', { method: 'POST' });
      setSaveMsg('服务器重启中，请稍候...');
      // Wait for server to come back
      setTimeout(async () => {
        for (let i = 0; i < 10; i++) {
          try {
            const r = await fetch('/api/mode');
            if (r.ok) { setSaveMsg('服务器已重启'); setTimeout(() => setSaveMsg(''), 2000); return; }
          } catch {}
          await new Promise((r) => setTimeout(r, 2000));
        }
        setSaveMsg('服务器重启超时，请手动刷新');
      }, 3000);
    } catch { setSaveMsg('重启请求失败'); }
  };

  const sendAgentMessage = async () => {
    if (!agentInput.trim() || agentThinking) return;
    const userMsg = agentInput.trim();
    setAgentInput('');
    setAgentMessages((prev) => [...prev, { role: 'user', text: userMsg }]);
    setAgentThinking(true);

    try {
      const res = await fetch('/api/agent/strategy-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategyId,
          message: userMsg,
          currentParams: Object.fromEntries(params.map((p) => [p.key, p.value])),
          includeSource: true,
        }),
      });
      const data = await res.json();
      const msg: { role: 'user' | 'assistant'; text: string; suggestedSource?: string } = {
        role: 'assistant' as const,
        text: data.reply || '无法获取回复',
      };

      // If agent suggests source code changes
      if (data.suggestedSource) {
        msg.suggestedSource = data.suggestedSource;
        msg.text += '\n\n(AI 建议了源码修改，点击下方按钮应用)';
      }

      setAgentMessages((prev) => [...prev, msg]);

      // Apply suggested param changes
      if (data.suggestedParams) {
        setParams((prev) =>
          prev.map((p) => ({
            ...p,
            value: data.suggestedParams[p.key] !== undefined ? data.suggestedParams[p.key] : p.value,
          }))
        );
      }
    } catch {
      setAgentMessages((prev) => [...prev, { role: 'assistant', text: 'AI Agent 连接失败，请检查配置' }]);
    }
    setAgentThinking(false);
  };

  const applySourceFromAgent = (suggestedSource: string) => {
    setSource(suggestedSource);
    setTab('source');
  };

  if (!isOpen) return null;

  const sourceModified = source !== sourceOriginal && source.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className="bg-dark-500 border border-panel rounded-lg shadow-2xl w-[780px] max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-panel">
          <div>
            <h2 className="text-sm font-bold text-gray-200">策略管理 — {strategyName}</h2>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-xs text-gray-500">品种:</span>
              <div className="flex gap-1">
                {availableEpics.map((ep) => (
                  <button
                    key={ep}
                    onClick={() => setCurrentEpic(ep)}
                    className={`px-2 py-0.5 text-xs rounded transition-colors ${
                      currentEpic === ep
                        ? 'bg-indigo-600 text-white'
                        : 'bg-dark-400 text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    {ep}
                  </button>
                ))}
              </div>
              {sourcePath && <span className="text-xs text-gray-600 font-mono ml-2">{sourcePath}</span>}
            </div>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300 text-lg">&times;</button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-panel">
          {([
            ['params', '参数配置'],
            ['source', '源码编辑'],
            ['agent', 'AI 对话'],
          ] as [TabId, string][]).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`flex-1 py-2 text-xs font-medium transition-colors relative ${
                tab === id
                  ? 'text-indigo-400 border-b-2 border-indigo-500'
                  : 'text-gray-500 hover:text-gray-300'
              }`}
            >
              {label}
              {id === 'source' && sourceModified && (
                <span className="absolute top-1 right-1/4 w-1.5 h-1.5 rounded-full bg-yellow-500" />
              )}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5" style={{ minHeight: 360 }}>
          {tab === 'params' && <ParamsTab params={params} updateParam={updateParam} />}
          {tab === 'source' && (
            <SourceTab
              source={source}
              setSource={setSource}
              loading={sourceLoading}
              onReload={loadSource}
            />
          )}
          {tab === 'agent' && (
            <AgentTab
              messages={agentMessages}
              thinking={agentThinking}
              input={agentInput}
              setInput={setAgentInput}
              onSend={sendAgentMessage}
              onApplySource={applySourceFromAgent}
              chatEndRef={chatEndRef}
            />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-panel">
          <div className="flex items-center gap-3">
            {tab === 'params' && (
              <button
                onClick={() => setParams(STRATEGY_PARAM_DEFS[strategyId] || [])}
                className="text-xs text-gray-500 hover:text-gray-300"
              >
                恢复默认值
              </button>
            )}
            {tab === 'source' && sourceModified && (
              <button
                onClick={() => setSource(sourceOriginal)}
                className="text-xs text-gray-500 hover:text-gray-300"
              >
                撤销修改
              </button>
            )}
            {saveMsg && (
              <span className="text-xs text-indigo-400">{saveMsg}</span>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-1.5 text-xs text-gray-400 hover:text-gray-200">
              关闭
            </button>
            {tab === 'source' && (
              <button
                onClick={restartServer}
                disabled={saving}
                className="px-4 py-1.5 bg-orange-600 hover:bg-orange-700 text-white text-xs font-medium rounded transition-colors disabled:opacity-40"
                title="保存源码后重启服务器使修改生效"
              >
                重启服务器
              </button>
            )}
            {(tab === 'params' || tab === 'source') && (
              <button
                onClick={tab === 'params' ? saveParams : saveSource}
                disabled={saving || (tab === 'source' && !sourceModified)}
                className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded transition-colors disabled:opacity-40"
              >
                {saving ? '保存中...' : tab === 'params' ? '保存参数' : '保存源码'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// ---- Sub-components ----

const ParamsTab: React.FC<{ params: ParamDef[]; updateParam: (key: string, value: any) => void }> = ({ params, updateParam }) => {
  if (params.length === 0) return <p className="text-xs text-gray-500">该策略暂无可配置参数</p>;
  return (
    <div className="space-y-3">
      {params.map((param) => (
        <div key={param.key} className="bg-dark-400 rounded-lg p-3">
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-medium text-gray-300">{param.label}</label>
            <span className="text-xs text-gray-600 font-mono">{param.key}</span>
          </div>
          {param.description && <p className="text-xs text-gray-500 mb-2">{param.description}</p>}
          <input
            type={param.type === 'number' ? 'number' : 'text'}
            step="any"
            value={param.value}
            onChange={(e) => updateParam(param.key, e.target.value)}
            className="w-full px-3 py-1.5 bg-dark-500 border border-panel rounded text-sm text-gray-200 font-mono focus:outline-none focus:border-indigo-500"
          />
        </div>
      ))}
    </div>
  );
};

const SourceTab: React.FC<{
  source: string;
  setSource: (s: string) => void;
  loading: boolean;
  onReload: () => void;
}> = ({ source, setSource, loading, onReload }) => {
  if (loading) return <p className="text-xs text-gray-500">加载源码中...</p>;
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-gray-500">直接编辑策略 TypeScript 源码 (保存后需重启服务器生效)</span>
        <button onClick={onReload} className="text-xs text-gray-600 hover:text-gray-400">重新加载</button>
      </div>
      <textarea
        value={source}
        onChange={(e) => setSource(e.target.value)}
        spellCheck={false}
        className="flex-1 w-full px-3 py-2 border border-panel rounded font-mono text-xs leading-5 resize-none focus:outline-none focus:border-indigo-500"
        style={{ minHeight: 320, tabSize: 2, backgroundColor: '#0d1117', color: '#e6edf3', caretColor: '#58a6ff' }}
        onKeyDown={(e) => {
          // Tab inserts spaces instead of switching focus
          if (e.key === 'Tab') {
            e.preventDefault();
            const textarea = e.currentTarget;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const newValue = source.substring(0, start) + '  ' + source.substring(end);
            setSource(newValue);
            requestAnimationFrame(() => {
              textarea.selectionStart = textarea.selectionEnd = start + 2;
            });
          }
        }}
      />
    </div>
  );
};

const AgentTab: React.FC<{
  messages: Array<{ role: 'user' | 'assistant'; text: string; suggestedSource?: string }>;
  thinking: boolean;
  input: string;
  setInput: (s: string) => void;
  onSend: () => void;
  onApplySource: (source: string) => void;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
}> = ({ messages, thinking, input, setInput, onSend, onApplySource, chatEndRef }) => {
  return (
    <div className="flex flex-col h-full" style={{ minHeight: 320 }}>
      {/* Messages */}
      <div className="flex-1 overflow-y-auto space-y-3 mb-3">
        {messages.length === 0 && (
          <div className="text-center py-8">
            <p className="text-xs text-gray-500 mb-3">通过 AI 对话管理策略</p>
            <div className="space-y-1.5 text-xs text-gray-600">
              <p>"解释这个策略的入场逻辑"</p>
              <p>"把止损距离改为 2 倍 ATR"</p>
              <p>"帮我修改源码，增加一个成交量过滤条件"</p>
              <p>"基于当前策略创建一个变种，用RSI替代MACD做确认"</p>
            </div>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
              msg.role === 'user' ? 'bg-indigo-600/30 text-indigo-200' : 'bg-dark-400 text-gray-300'
            }`}>
              <pre className="whitespace-pre-wrap font-sans leading-relaxed">{msg.text}</pre>
              {msg.suggestedSource && (
                <button
                  onClick={() => onApplySource(msg.suggestedSource!)}
                  className="mt-2 px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-xs font-medium transition-colors"
                >
                  应用源码修改 →
                </button>
              )}
            </div>
          </div>
        ))}
        {thinking && (
          <div className="flex justify-start">
            <div className="bg-dark-400 rounded-lg px-3 py-2 text-xs text-gray-500 flex items-center gap-2">
              <div className="w-3 h-3 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              AI 分析策略源码中...
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Input */}
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSend()}
          placeholder="输入指令... (修改参数 / 解释逻辑 / 修改源码)"
          className="flex-1 px-3 py-2 bg-dark-400 border border-panel rounded text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500"
        />
        <button
          onClick={onSend}
          disabled={thinking || !input.trim()}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-dark-300 disabled:text-gray-600 text-white text-xs font-medium rounded transition-colors"
        >
          发送
        </button>
      </div>
    </div>
  );
};
