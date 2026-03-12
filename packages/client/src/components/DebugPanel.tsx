import React, { useState, useEffect, useRef } from 'react';

interface DebugPanelProps {
  isOpen: boolean;
  onClose: () => void;
}

const LOG_LEVEL_COLORS: Record<string, string> = {
  ERROR: 'text-red-400',
  WARN: 'text-yellow-400',
  INFO: 'text-blue-400',
  DEBUG: 'text-gray-500',
};

function getLogLevel(line: string): string {
  const match = line.match(/\[(ERROR|WARN|INFO|DEBUG)\]/);
  return match ? match[1] : 'INFO';
}

export const DebugPanel: React.FC<DebugPanelProps> = ({ isOpen, onClose }) => {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [filter, setFilter] = useState('all');
  const bottomRef = useRef<HTMLDivElement>(null);

  const fetchLogs = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/debug/logs');
      const data = await res.json();
      setLines(data.lines || []);
    } catch {
      setLines(['Failed to fetch logs']);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    fetchLogs();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !autoRefresh) return;
    const iv = setInterval(fetchLogs, 5000);
    return () => clearInterval(iv);
  }, [isOpen, autoRefresh]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines]);

  if (!isOpen) return null;

  const filtered = filter === 'all'
    ? lines
    : lines.filter((l) => l.includes(`[${filter}]`));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className="bg-dark-500 border border-panel rounded-lg shadow-2xl w-[900px] max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-panel">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-bold text-gray-200">Debug Log</h2>
            <span className="text-xs text-gray-600">{filtered.length} 行</span>
          </div>
          <div className="flex items-center gap-2">
            {/* Level filter */}
            {['all', 'ERROR', 'WARN', 'INFO'].map((level) => (
              <button
                key={level}
                onClick={() => setFilter(level)}
                className={`px-2 py-0.5 text-xs rounded transition-colors ${
                  filter === level
                    ? 'bg-indigo-600/30 text-indigo-400'
                    : 'text-gray-500 hover:text-gray-300'
                }`}
              >
                {level === 'all' ? 'ALL' : level}
              </button>
            ))}
            <span className="text-gray-600 mx-1">|</span>
            <button
              onClick={() => setAutoRefresh(!autoRefresh)}
              className={`px-2 py-0.5 text-xs rounded transition-colors ${
                autoRefresh ? 'bg-green-600/20 text-green-400' : 'text-gray-500'
              }`}
            >
              {autoRefresh ? 'Auto' : 'Paused'}
            </button>
            <button
              onClick={fetchLogs}
              disabled={loading}
              className="px-2 py-0.5 text-xs text-gray-400 hover:text-gray-200 transition-colors"
            >
              {loading ? '...' : 'Refresh'}
            </button>
            <button onClick={onClose} className="text-gray-500 hover:text-gray-300 text-lg ml-2">&times;</button>
          </div>
        </div>

        {/* Log content */}
        <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] leading-5 bg-dark-600">
          {filtered.length === 0 ? (
            <p className="text-gray-600 text-center py-8">No logs</p>
          ) : (
            filtered.map((line, i) => {
              const level = getLogLevel(line);
              const colorClass = LOG_LEVEL_COLORS[level] || 'text-gray-400';
              const isError = level === 'ERROR';
              return (
                <div
                  key={i}
                  className={`${isError ? 'bg-red-900/15 border-l-2 border-red-500 pl-2' : ''} hover:bg-dark-500/50`}
                >
                  <span className={colorClass}>{line}</span>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
};
