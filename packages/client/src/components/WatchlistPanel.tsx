import React, { useState, useEffect, useRef, useMemo } from 'react';
import type { WatchlistItem } from '@capital-trader/shared';
import { useAppStore } from '../store/app-store';
import { useMarketStore } from '../store/market-store';
import type { Candle } from '@capital-trader/shared';

export const WatchlistPanel: React.FC = () => {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [showSearch, setShowSearch] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const selectedEpic = useAppStore((s) => s.selectedEpic);
  const setSelectedEpic = useAppStore((s) => s.setSelectedEpic);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const loadWatchlist = () => {
    fetch('/api/watchlist')
      .then((r) => r.json())
      .then((data) => setItems(data.items || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadWatchlist();
    return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); };
  }, []);

  useEffect(() => {
    if (showSearch && searchRef.current) searchRef.current.focus();
  }, [showSearch]);

  const searchMarkets = (term: string) => {
    setSearchTerm(term);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (term.length < 2) { setSearchResults([]); setIsSearching(false); return; }
    setIsSearching(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/markets/search?term=${encodeURIComponent(term)}`);
        const data = await res.json();
        setSearchResults(data.markets || []);
      } catch {
        setSearchResults([]);
      }
      setIsSearching(false);
    }, 300);
  };

  const addToWatchlist = async (epic: string, name: string) => {
    try {
      await fetch('/api/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ epic, name }),
      });
      loadWatchlist();
      setSelectedEpic(epic);
      setShowSearch(false);
      setSearchTerm('');
      setSearchResults([]);
    } catch {}
  };

  const removeFromWatchlist = async (epic: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await fetch(`/api/watchlist/${epic}`, { method: 'DELETE' });
      const remaining = items.filter((i) => i.epic !== epic);
      setItems(remaining);
      if (epic === selectedEpic && remaining.length > 0) {
        setSelectedEpic(remaining[0].epic);
      }
      loadWatchlist();
    } catch {}
  };

  return (
    <div className="bg-panel rounded-lg border border-panel p-3">
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Favourites</h3>
        <button
          onClick={() => setShowSearch(!showSearch)}
          className={`w-5 h-5 flex items-center justify-center rounded text-xs font-bold transition-colors ${
            showSearch
              ? 'bg-indigo-600 text-white'
              : 'bg-dark-400 text-gray-500 hover:text-indigo-400 hover:bg-dark-300'
          }`}
        >
          {showSearch ? '−' : '+'}
        </button>
      </div>

      {/* Favourite chips */}
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <FavouriteChip
            key={item.epic}
            item={item}
            isSelected={item.epic === selectedEpic}
            onSelect={() => setSelectedEpic(item.epic)}
            onRemove={(e) => removeFromWatchlist(item.epic, e)}
          />
        ))}
        {items.length === 0 && !showSearch && (
          <span className="text-xs text-gray-600">
            点击 <span className="text-indigo-400 font-bold">+</span> 搜索添加交易品种
          </span>
        )}
      </div>

      {/* Search panel */}
      {showSearch && (
        <div className="border-t border-dark-400 mt-2 pt-2">
          <div className="relative">
            <input
              ref={searchRef}
              type="text"
              value={searchTerm}
              onChange={(e) => searchMarkets(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setShowSearch(false); setSearchTerm(''); setSearchResults([]); }
              }}
              placeholder="搜索品种... (GOLD, EUR/USD, AAPL...)"
              className="w-full px-3 py-2 text-sm bg-dark-400 border border-panel rounded-md text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500"
            />
            {isSearching && (
              <div className="absolute right-3 top-1/2 -translate-y-1/2">
                <div className="w-3.5 h-3.5 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              </div>
            )}
          </div>

          {searchResults.length > 0 && (
            <div className="mt-2 bg-dark-500 rounded-md border border-panel max-h-48 overflow-y-auto">
              {searchResults.slice(0, 12).map((m: any) => {
                const alreadyAdded = items.some((i) => i.epic === m.epic);
                return (
                  <button
                    key={m.epic}
                    onClick={() => !alreadyAdded && addToWatchlist(m.epic, m.instrumentName)}
                    disabled={alreadyAdded}
                    className={`w-full flex items-center justify-between px-3 py-2 text-sm border-b border-dark-400 last:border-0 text-left transition-colors ${
                      alreadyAdded ? 'text-gray-600 cursor-default' : 'hover:bg-dark-300 text-gray-200'
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <span className="block truncate">{m.instrumentName}</span>
                      <span className="text-xs text-gray-500">{m.epic}</span>
                    </div>
                    {alreadyAdded ? (
                      <span className="text-xs text-gray-600 ml-2">已添加</span>
                    ) : (
                      <span className="text-xs text-indigo-400 ml-2 whitespace-nowrap">+ 添加</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {searchTerm.length >= 2 && !isSearching && searchResults.length === 0 && (
            <div className="mt-2 text-xs text-gray-600 text-center py-2">
              未找到匹配品种 (需要 API 连接)
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/** Tiny SVG sparkline from close prices */
const Sparkline: React.FC<{ candles: Candle[]; width?: number; height?: number }> = ({
  candles,
  width = 48,
  height = 20,
}) => {
  const path = useMemo(() => {
    if (candles.length < 2) return '';
    const closes = candles.map((c) => c.close);
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const range = max - min || 1;
    const step = width / (closes.length - 1);
    return closes
      .map((v, i) => {
        const x = i * step;
        const y = height - ((v - min) / range) * (height - 2) - 1;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [candles, width, height]);

  if (!path) return null;

  const isUp = candles.length >= 2 && candles[candles.length - 1].close >= candles[0].close;

  return (
    <svg width={width} height={height} className="flex-shrink-0">
      <path d={path} fill="none" stroke={isUp ? '#22c55e' : '#ef4444'} strokeWidth="1.2" />
    </svg>
  );
};

const FavouriteChip: React.FC<{
  item: WatchlistItem;
  isSelected: boolean;
  onSelect: () => void;
  onRemove: (e: React.MouseEvent) => void;
}> = ({ item, isSelected, onSelect, onRemove }) => {
  const tick = useMarketStore((s) => s.currentTick.get(item.epic));
  const storeCandles = useMarketStore((s) => s.candles.get(item.epic));
  const [miniCandles, setMiniCandles] = useState<Candle[]>([]);

  // Use store candles if available, otherwise fetch a small set
  useEffect(() => {
    if (storeCandles && storeCandles.length > 0) {
      setMiniCandles(storeCandles.slice(-30));
      return;
    }
    // Fetch a small history for the sparkline
    fetch(`/api/prices/${item.epic}?resolution=MINUTE_15`)
      .then((r) => r.json())
      .then((data) => {
        if (data.candles && data.candles.length > 0) {
          setMiniCandles(data.candles.slice(-30));
        }
      })
      .catch(() => {});
  }, [item.epic, storeCandles]);

  // Fallback: use last candle close when no live tick
  const lastCandle = miniCandles.length > 0 ? miniCandles[miniCandles.length - 1] : null;
  const displayPrice = tick ? tick.mid : lastCandle?.close ?? 0;
  const dp = displayPrice > 0 ? (displayPrice < 10 ? 4 : displayPrice < 100 ? 3 : 2) : 2;

  return (
    <div
      onClick={onSelect}
      className={`group relative flex items-center gap-2 px-2.5 py-1.5 rounded-md cursor-pointer transition-all text-xs ${
        isSelected
          ? 'bg-indigo-600/20 border border-indigo-500/50 text-indigo-300'
          : 'bg-dark-400 border border-transparent text-gray-300 hover:bg-dark-300 hover:text-gray-100'
      }`}
    >
      <span className="font-medium whitespace-nowrap">{item.name || item.epic}</span>
      <Sparkline candles={miniCandles} />
      {tick ? (
        <div className="flex items-center gap-1.5 font-mono">
          <span className="text-green-400">{tick.bid.toFixed(dp)}</span>
          <span className="text-gray-600">/</span>
          <span className="text-red-400">{tick.ask.toFixed(dp)}</span>
        </div>
      ) : lastCandle ? (
        <span className="text-gray-400 font-mono">{lastCandle.close.toFixed(dp)}</span>
      ) : (
        <span className="text-gray-600 font-mono">--</span>
      )}
      <button
        onClick={onRemove}
        className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 transition-opacity ml-0.5"
        title="移除"
      >
        &times;
      </button>
    </div>
  );
};
