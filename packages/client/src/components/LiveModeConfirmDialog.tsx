import React, { useState, useEffect } from 'react';

interface Props {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const LiveModeConfirmDialog: React.FC<Props> = ({ isOpen, onConfirm, onCancel }) => {
  const [confirmText, setConfirmText] = useState('');
  const [balance, setBalance] = useState<number | null>(null);
  const [currency, setCurrency] = useState('GBP');
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setConfirmText('');
      setSwitching(false);
      fetch('/api/account')
        .then((r) => r.json())
        .then((data) => {
          setBalance(data.balance ?? null);
          setCurrency(data.currency ?? 'GBP');
        })
        .catch(() => {});
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    setSwitching(true);
    try {
      const res = await fetch('/api/mode/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ env: 'live' }),
      });
      if (res.ok) {
        const data = await res.json();
        setBalance(data.balance);
        onConfirm();
      } else {
        const data = await res.json();
        alert(`切换失败: ${data.error}`);
      }
    } catch (err) {
      alert(`切换失败: ${String(err)}`);
    } finally {
      setSwitching(false);
    }
  };

  const isConfirmed = confirmText === 'CONFIRM';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70" onClick={onCancel}>
      <div
        className="bg-dark-400 rounded-xl border-2 border-red-600 w-[500px] p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-red-600/20 flex items-center justify-center">
            <span className="text-red-500 text-xl font-bold">!</span>
          </div>
          <div>
            <h2 className="text-lg font-bold text-red-400">切换到实盘模式</h2>
            <p className="text-xs text-gray-500">Switch to LIVE Trading</p>
          </div>
        </div>

        <div className="bg-red-950/30 border border-red-800/50 rounded-lg p-4 mb-4 space-y-2">
          <p className="text-sm text-red-300 font-semibold">
            WARNING: 你即将使用真实资金进行交易!
          </p>
          <ul className="text-xs text-gray-300 space-y-1.5 list-disc list-inside">
            <li>所有交易将使用你 Capital.com 账户中的<span className="text-red-400 font-bold">真实资金</span></li>
            <li>CFD 交易涉及杠杆，亏损可能超过你的初始投入</li>
            <li>确保风控参数已正确设置（止损、最大亏损限制等）</li>
            <li>建议先在模拟盘中验证策略，确认盈利后再使用实盘</li>
            <li>自动交易策略可能在市场剧烈波动时造成连续亏损</li>
          </ul>
        </div>

        {balance !== null && (
          <div className="bg-dark-500 rounded-lg p-3 mb-4 flex items-center justify-between">
            <span className="text-xs text-gray-500">当前账户余额</span>
            <span className="text-lg font-bold text-white font-mono">
              {currency} {balance.toFixed(2)}
            </span>
          </div>
        )}

        <div className="mb-4">
          <label className="text-xs text-gray-400 block mb-1.5">
            输入 <span className="text-red-400 font-bold font-mono">CONFIRM</span> 确认切换到实盘:
          </label>
          <input
            type="text"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="输入 CONFIRM"
            className="w-full px-3 py-2 text-sm bg-dark-500 border border-panel rounded text-white placeholder-gray-600 focus:outline-none focus:border-red-500 font-mono"
            autoFocus
          />
        </div>

        <div className="flex gap-3">
          <button
            onClick={onCancel}
            className="flex-1 py-2 text-sm font-medium rounded bg-dark-300 text-gray-300 hover:bg-dark-200 transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleConfirm}
            disabled={!isConfirmed || switching}
            className="flex-1 py-2 text-sm font-bold rounded bg-red-600 text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed hover:bg-red-700"
          >
            {switching ? '切换中...' : '确认切换到实盘'}
          </button>
        </div>
      </div>
    </div>
  );
};
