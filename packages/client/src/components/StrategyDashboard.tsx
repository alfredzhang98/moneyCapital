import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';
import { SearchableSelect } from './SearchableSelect';

const ALL_STRATEGIES: { id: string; name: string }[] = [
  { id: 'mean-reversion', name: '均值回归' },
  { id: 'rsi-reversal', name: 'RSI 反转' },
  { id: 'bollinger-bounce', name: '布林带反弹' },
  { id: 'macd-crossover', name: 'MACD 交叉' },
  { id: 'ema-scalping', name: 'EMA 剥头皮' },
  { id: 'momentum-acceleration', name: '动量加速度' },
  { id: 'deceleration-fade', name: '区间过冲回归' },
];

const STRATEGY_NAMES: Record<string, string> = Object.fromEntries(
  ALL_STRATEGIES.map((s) => [s.id, s.name]),
);

const RESOLUTIONS = [
  { value: 'MINUTE', label: '1min' },
  { value: 'MINUTE_5', label: '5min' },
  { value: 'MINUTE_15', label: '15min' },
  { value: 'MINUTE_30', label: '30min' },
  { value: 'HOUR', label: '1H' },
] as const;

const DEFAULT_EPICS = ['OIL_CRUDE', 'GOLD', 'SILVER'];

export const StrategyDashboard: React.FC = () => {
  const backtestScores = useMarketStore((s) => s.backtestScores);
  const selectedEpic = useAppStore((s) => s.selectedEpic);

  const [running, setRunning] = useState(false);
  const [reportRes, setReportRes] = useState('MINUTE_5');
  const [reportHours, setReportHours] = useState(24);
  const [backtestBalance, setBacktestBalance] = useState(1000);
  const [reportStatus, setReportStatus] = useState('');
  const [reportMarkdown, setReportMarkdown] = useState('');
  const [showReport, setShowReport] = useState(false);
  const [sendingToAgent, setSendingToAgent] = useState(false);

  // Strategy & epic selection
  const [selectedStrategies, setSelectedStrategies] = useState<string[]>(
    ALL_STRATEGIES.map((s) => s.id),
  );
  const [availableEpics, setAvailableEpics] = useState<string[]>(DEFAULT_EPICS);
  const [selectedEpics, setSelectedEpics] = useState<string[]>(DEFAULT_EPICS);

  // Greedy optimization state
  const [greedyMode, setGreedyMode] = useState(false);
  const [greedyRunning, setGreedyRunning] = useState(false);
  const [greedyMaxIter, setGreedyMaxIter] = useState(5);
  const [greedyTargetReturn, setGreedyTargetReturn] = useState(3);
  const [greedyResult, setGreedyResult] = useState<any>(null);
  const [greedyLog, setGreedyLog] = useState<string[]>([]);
  const [showGreedyResult, setShowGreedyResult] = useState(false);
  const greedyLogRef = useRef<HTMLDivElement>(null);
  const greedyAbortRef = useRef<AbortController | null>(null);

  // Fetch watchlist epics on mount
  useEffect(() => {
    fetch('/api/watchlist')
      .then((r) => r.json())
      .then((data) => {
        const epics = data.items?.map((i: any) => i.epic) || [];
        if (epics.length > 0) {
          setAvailableEpics(epics);
          setSelectedEpics(epics);
        }
      })
      .catch(() => {});
  }, []);

  const scores = backtestScores.filter((s) => s.epic === selectedEpic);
  const sortedScores = [...scores].sort((a, b) => b.compositeScore - a.compositeScore);

  // Options for SearchableSelect
  const strategyOptions = useMemo(() =>
    ALL_STRATEGIES.map((s) => ({ value: s.id, label: s.name })),
  []);

  const epicOptions = useMemo(() =>
    availableEpics.map((e) => ({ value: e, label: e })),
  [availableEpics]);

  const generateReport = async () => {
    if (selectedStrategies.length === 0 || selectedEpics.length === 0) {
      setReportStatus('请至少选择一个策略和一个品种');
      setTimeout(() => setReportStatus(''), 3000);
      return;
    }
    setRunning(true);
    setReportStatus(`正在生成报告 (${selectedEpics.length} 品种, ${selectedStrategies.length} 策略)...`);
    try {
      const res = await fetch('/api/backtest/report/markdown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resolution: reportRes,
          hours: reportHours,
          strategies: selectedStrategies,
          epics: selectedEpics,
          initialBalance: backtestBalance,
        }),
      });
      if (res.ok) {
        const text = await res.text();
        setReportMarkdown(text);
        setShowReport(true);
        setReportStatus('报告已生成');
      } else {
        setReportStatus('报告生成失败');
      }
    } catch {
      setReportStatus('请求失败');
    }
    setRunning(false);
    setTimeout(() => setReportStatus(''), 3000);
  };

  const downloadReport = () => {
    const blob = new Blob([reportMarkdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backtest-report-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sendToAgent = async () => {
    if (!reportMarkdown) return;
    setSendingToAgent(true);
    setReportStatus('正在发送报告给 AI Agent...');
    try {
      const res = await fetch('/api/agent/strategy-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategyId: 'all',
          message: `以下是最新的回测报告，请分析所有策略的表现，给出每个策略的参数调整建议。重点关注胜率、盈亏比和Sharpe ratio。对于表现差的策略，具体指出哪些参数需要调整、调整到什么值、调整理由。\n\n${reportMarkdown}`,
          currentParams: {},
          includeSource: false,
        }),
      });
      const data = await res.json();
      setReportMarkdown((prev) => prev + `\n\n---\n\n## AI Agent 分析结果\n\n${data.reply || '无回复'}`);
      setReportStatus('AI 分析完成');
    } catch {
      setReportStatus('AI Agent 连接失败');
    }
    setSendingToAgent(false);
    setTimeout(() => setReportStatus(''), 3000);
  };

  // ---- Greedy optimization (streaming NDJSON) ----
  const stopGreedyOptimize = () => {
    if (greedyAbortRef.current) {
      greedyAbortRef.current.abort();
      greedyAbortRef.current = null;
    }
  };

  const runGreedyOptimize = async () => {
    if (selectedStrategies.length === 0 || selectedEpics.length === 0) {
      setReportStatus('请至少选择一个策略和一个品种');
      setTimeout(() => setReportStatus(''), 3000);
      return;
    }

    const abortController = new AbortController();
    greedyAbortRef.current = abortController;

    setGreedyRunning(true);
    setGreedyResult(null);
    setGreedyLog(['贪心优化启动...']);
    setShowGreedyResult(true);

    try {
      const addLog = (msg: string) => setGreedyLog((prev) => [...prev, msg]);

      addLog(`参数: ${selectedStrategies.length} 策略, ${selectedEpics.length} 品种, 最多 ${greedyMaxIter} 轮, 目标收益 ${greedyTargetReturn}%`);
      addLog(`K线级别: ${reportRes}, 回测周期: ${reportHours}h`);
      addLog('正在运行贪心优化循环 (backtest → AI → 参数调整 → 重复)...');

      const response = await fetch('/api/backtest/greedy-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resolution: reportRes,
          hours: reportHours,
          strategies: selectedStrategies,
          epics: selectedEpics,
          maxIterations: greedyMaxIter,
          targetReturn: greedyTargetReturn / 100,
          initialBalance: backtestBalance,
        }),
        signal: abortController.signal,
      });

      if (!response.ok) {
        const err = await response.json();
        addLog(`错误: ${err.error || '请求失败'}`);
        setGreedyRunning(false);
        greedyAbortRef.current = null;
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        addLog('错误: 无法读取响应流');
        setGreedyRunning(false);
        greedyAbortRef.current = null;
        return;
      }

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            switch (event.type) {
              case 'log':
                addLog(event.message);
                break;
              case 'ai_reply':
                addLog(`[AI 分析] ${event.message}`);
                break;
              case 'iteration':
                break;
              case 'done':
                setGreedyResult(event.data);
                addLog(`--- 优化完成 ---`);
                addLog(`总轮数: ${event.data.totalIterations}`);
                addLog(`最佳收益率: ${(event.data.bestReturn * 100).toFixed(2)}%`);
                addLog(`目标达成: ${event.data.targetReached ? 'YES' : 'NO'}`);
                break;
              case 'error':
                addLog(`错误: ${event.message}`);
                break;
            }
          } catch {
            // Ignore malformed JSON lines
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setGreedyLog((prev) => [...prev, '--- 优化已手动中断 ---']);
      } else {
        setGreedyLog((prev) => [...prev, `请求异常: ${String(err)}`]);
      }
    }

    greedyAbortRef.current = null;
    setGreedyRunning(false);
  };

  const applyGreedyParams = async () => {
    if (!greedyResult?.bestParams) return;

    try {
      const res = await fetch('/api/backtest/greedy-optimize/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          params: greedyResult.bestParams,
          resolution: greedyResult.resolution,
          hours: greedyResult.hours,
          epics: greedyResult.epics,
          bestReturn: greedyResult.bestReturn,
        }),
      });
      const text = await res.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        setGreedyLog((prev) => [...prev, `服务器响应解析失败 (HTTP ${res.status}): ${text.slice(0, 200)}`]);
        return;
      }
      if (data.success) {
        setGreedyLog((prev) => [
          ...prev,
          `参数已写入! 策略: ${data.appliedStrategies.join(', ')}`,
          `更新时间: ${data.optimizedAt}`,
        ]);
        setReportStatus('贪心优化参数已应用');
      } else {
        setGreedyLog((prev) => [...prev, `写入失败: ${data.error}`]);
      }
    } catch (err) {
      setGreedyLog((prev) => [...prev, `写入异常: ${String(err)}`]);
    }
    setTimeout(() => setReportStatus(''), 3000);
  };

  // Auto-scroll greedy log
  useEffect(() => {
    if (greedyLogRef.current) {
      greedyLogRef.current.scrollTop = greedyLogRef.current.scrollHeight;
    }
  }, [greedyLog]);

  return (
    <>
      <div className="bg-panel rounded-lg border border-panel p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-gray-300">回测 & 报告</h3>
          {reportStatus && (
            <span className="text-xs text-indigo-400">{reportStatus}</span>
          )}
        </div>

        {/* Strategy selection (searchable dropdown) */}
        <div className="mb-3">
          <SearchableSelect
            label="策略选择"
            options={strategyOptions}
            selected={selectedStrategies}
            onChange={setSelectedStrategies}
            placeholder="搜索策略..."
          />
        </div>

        {/* Epic selection (searchable dropdown) */}
        <div className="mb-3">
          <SearchableSelect
            label="品种选择"
            options={epicOptions}
            selected={selectedEpics}
            onChange={setSelectedEpics}
            placeholder="搜索品种..."
          />
        </div>

        {/* Scores for current epic */}
        {sortedScores.length > 0 && (
          <div className="space-y-1.5 mb-3">
            {sortedScores.map((score, i) => (
              <div key={score.strategyId} className="bg-dark-400 rounded p-2">
                <div className="flex justify-between items-center mb-0.5">
                  <span className="text-xs font-medium text-gray-300">
                    {i === 0 && <span className="text-yellow-400 mr-1">*</span>}
                    {STRATEGY_NAMES[score.strategyId] ?? score.strategyId}
                  </span>
                  <span className="text-xs font-mono text-indigo-400">
                    {(score.compositeScore * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="flex gap-3 text-xs text-gray-500">
                  <span>胜率: {(score.winRate * 100).toFixed(0)}%</span>
                  <span>盈亏比: {score.profitFactor.toFixed(2)}</span>
                  <span>交易: {score.totalTrades}</span>
                </div>
                <div className="mt-1 h-1 bg-dark-500 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 rounded-full"
                    style={{ width: `${Math.min(100, score.compositeScore * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Report generation */}
        <div className="border-t border-panel pt-3">
          <div className="flex gap-2 mb-2">
            <select
              value={reportRes}
              onChange={(e) => setReportRes(e.target.value)}
              className="flex-1 px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none"
            >
              {RESOLUTIONS.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
            <select
              value={reportHours}
              onChange={(e) => setReportHours(Number(e.target.value))}
              className="flex-1 px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none"
            >
              <option value={6}>6小时</option>
              <option value={12}>12小时</option>
              <option value={24}>24小时</option>
              <option value={48}>48小时</option>
              <option value={72}>72小时</option>
            </select>
            <select
              value={backtestBalance}
              onChange={(e) => setBacktestBalance(Number(e.target.value))}
              className="flex-1 px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none"
              title="回测初始资金"
            >
              <option value={50}>$50</option>
              <option value={100}>$100</option>
              <option value={500}>$500</option>
              <option value={1000}>$1,000</option>
              <option value={5000}>$5,000</option>
              <option value={10000}>$10,000</option>
              <option value={50000}>$50,000</option>
              <option value={100000}>$100,000</option>
            </select>
          </div>
          <button
            onClick={generateReport}
            disabled={running || selectedStrategies.length === 0 || selectedEpics.length === 0}
            className="w-full py-1.5 text-xs font-medium rounded bg-indigo-600 hover:bg-indigo-700 text-white transition-colors disabled:opacity-40 mb-2"
          >
            {running ? '生成中...' : `生成回测报告 (${selectedStrategies.length} 策略 x ${selectedEpics.length} 品种)`}
          </button>

          {/* Greedy mode toggle */}
          <div className="border-t border-panel pt-2 mt-2">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-orange-400">贪心优化模式</span>
              <button
                onClick={() => setGreedyMode(!greedyMode)}
                className={`px-2 py-0.5 text-xs rounded transition-colors ${
                  greedyMode ? 'bg-orange-600 text-white' : 'bg-dark-400 text-gray-500'
                }`}
              >
                {greedyMode ? 'ON' : 'OFF'}
              </button>
            </div>

            {greedyMode && (
              <div className="space-y-2">
                <p className="text-xs text-gray-500">
                  自动循环: 回测 → AI分析 → 调参 → 再回测, 直到收益达标
                </p>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <label className="text-xs text-gray-500 block mb-0.5">最大轮数</label>
                    <input
                      type="number"
                      value={greedyMaxIter}
                      onChange={(e) => setGreedyMaxIter(Math.max(1, Math.min(20, Number(e.target.value))))}
                      className="w-full px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none"
                      min={1}
                      max={20}
                    />
                  </div>
                  <div className="flex-1">
                    <label className="text-xs text-gray-500 block mb-0.5">目标收益率 %</label>
                    <input
                      type="number"
                      value={greedyTargetReturn}
                      onChange={(e) => setGreedyTargetReturn(Math.max(0.1, Number(e.target.value)))}
                      className="w-full px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-300 focus:outline-none"
                      min={0.1}
                      step={0.5}
                    />
                  </div>
                </div>
                <button
                  onClick={runGreedyOptimize}
                  disabled={greedyRunning || selectedStrategies.length === 0 || selectedEpics.length === 0}
                  className="w-full py-1.5 text-xs font-medium rounded bg-orange-600 hover:bg-orange-700 text-white transition-colors disabled:opacity-40"
                >
                  {greedyRunning ? '优化运行中...' : '启动贪心优化'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Report modal */}
      {showReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowReport(false)}>
          <div
            className="bg-dark-500 border border-panel rounded-lg shadow-2xl w-[950px] max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-panel">
              <h2 className="text-sm font-bold text-gray-200">回测报告</h2>
              <div className="flex gap-2">
                <button
                  onClick={sendToAgent}
                  disabled={sendingToAgent}
                  className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs font-medium rounded transition-colors disabled:opacity-40"
                >
                  {sendingToAgent ? 'AI 分析中...' : '发送给 AI Agent 分析'}
                </button>
                <button
                  onClick={downloadReport}
                  className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded transition-colors"
                >
                  下载 .md
                </button>
                <button onClick={() => setShowReport(false)} className="text-gray-500 hover:text-gray-300 text-lg ml-2">&times;</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              <pre className="whitespace-pre-wrap font-mono text-xs leading-5" style={{ color: '#e6edf3' }}>
                {reportMarkdown}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Greedy optimization result modal */}
      {showGreedyResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => !greedyRunning && setShowGreedyResult(false)}>
          <div
            className="bg-dark-500 border border-panel rounded-lg shadow-2xl w-[800px] max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-panel">
              <h2 className="text-sm font-bold text-orange-400">
                贪心优化 {greedyRunning ? '运行中...' : '结果'}
              </h2>
              <div className="flex gap-2">
                {greedyRunning && (
                  <button
                    onClick={stopGreedyOptimize}
                    className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded transition-colors"
                  >
                    中断优化
                  </button>
                )}
                {greedyResult && !greedyRunning && (
                  <button
                    onClick={applyGreedyParams}
                    className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs font-medium rounded transition-colors"
                  >
                    一键写入最优参数
                  </button>
                )}
                {!greedyRunning && (
                  <button onClick={() => setShowGreedyResult(false)} className="text-gray-500 hover:text-gray-300 text-lg ml-2">&times;</button>
                )}
              </div>
            </div>

            {/* Summary bar */}
            {greedyResult && (
              <div className="px-5 py-2 border-b border-panel bg-dark-400/50 flex gap-4 text-xs">
                <span className="text-gray-400">
                  轮数: <span className="text-gray-200">{greedyResult.totalIterations}</span>
                </span>
                <span className="text-gray-400">
                  最佳收益: <span className={greedyResult.bestReturn >= 0 ? 'text-green-400' : 'text-red-400'}>
                    {(greedyResult.bestReturn * 100).toFixed(2)}%
                  </span>
                </span>
                <span className="text-gray-400">
                  目标达成: <span className={greedyResult.targetReached ? 'text-green-400' : 'text-yellow-400'}>
                    {greedyResult.targetReached ? 'YES' : 'NO'}
                  </span>
                </span>
              </div>
            )}

            {/* Log output */}
            <div ref={greedyLogRef} className="flex-1 overflow-y-auto p-5">
              <div className="font-mono text-xs leading-5 space-y-0.5" style={{ color: '#e6edf3' }}>
                {greedyLog.map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith('---') ? 'text-orange-400 font-bold mt-2' :
                      line.startsWith('[AI 分析]') ? 'text-cyan-400 mt-1 pl-1 border-l-2 border-cyan-600 whitespace-pre-wrap' :
                      line.startsWith('  ') ? 'text-gray-500 pl-2' :
                      line.includes('错误') || line.includes('失败') ? 'text-red-400' :
                      line.includes('YES') ? 'text-green-400' :
                      line.includes('AI 建议') ? 'text-yellow-400' :
                      ''
                    }
                  >
                    {line}
                  </div>
                ))}
                {greedyRunning && (
                  <div className="text-orange-400 animate-pulse mt-1">优化进行中...</div>
                )}
              </div>
            </div>

            {/* Best params preview */}
            {greedyResult?.bestParams && !greedyRunning && (
              <div className="border-t border-panel px-5 py-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-gray-300">最优参数预览</span>
                </div>
                <pre className="text-xs font-mono text-gray-400 max-h-32 overflow-y-auto bg-dark-400 rounded p-2">
                  {JSON.stringify(greedyResult.bestParams, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
