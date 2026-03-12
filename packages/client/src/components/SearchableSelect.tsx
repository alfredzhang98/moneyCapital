import React, { useState, useRef, useEffect, useMemo } from 'react';

interface Option {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  options: Option[];
  selected: string[];
  onChange: (selected: string[]) => void;
  placeholder?: string;
  label?: string;
  selectAllLabel?: string;
  clearLabel?: string;
}

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  options,
  selected,
  onChange,
  placeholder = '搜索...',
  label,
  selectAllLabel = '全选',
  clearLabel = '清空',
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => {
    if (open && inputRef.current) inputRef.current.focus();
  }, [open]);

  const filtered = useMemo(() => {
    if (!search.trim()) return options;
    const term = search.toLowerCase();
    return options.filter(
      (o) => o.label.toLowerCase().includes(term) || o.value.toLowerCase().includes(term)
    );
  }, [options, search]);

  const toggleItem = (value: string) => {
    onChange(
      selected.includes(value)
        ? selected.filter((s) => s !== value)
        : [...selected, value]
    );
  };

  const selectAll = () => onChange(options.map((o) => o.value));
  const clearAll = () => onChange([]);

  const selectedLabels = selected
    .map((v) => options.find((o) => o.value === v)?.label ?? v)
    .join(', ');

  return (
    <div ref={containerRef} className="relative">
      {label && <span className="text-xs text-gray-500 block mb-1">{label}</span>}

      {/* Trigger button */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 bg-dark-400 border border-panel rounded text-xs text-gray-300 hover:border-indigo-500/50 transition-colors text-left min-h-[30px]"
      >
        <span className="truncate flex-1">
          {selected.length === 0
            ? <span className="text-gray-600">{placeholder}</span>
            : selected.length === options.length
              ? <span className="text-indigo-400">全部已选 ({options.length})</span>
              : <span>{selected.length} 项已选</span>
          }
        </span>
        <svg className={`w-3 h-3 text-gray-500 ml-1 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* Dropdown */}
      {open && (
        <div className="absolute z-50 mt-1 w-full bg-dark-500 border border-panel rounded-md shadow-xl max-h-56 flex flex-col">
          {/* Search + actions */}
          <div className="p-2 border-b border-panel">
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={placeholder}
              className="w-full px-2 py-1 bg-dark-400 border border-panel rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:border-indigo-500"
            />
            <div className="flex justify-between mt-1.5">
              <button onClick={selectAll} className="text-xs text-indigo-400 hover:text-indigo-300">{selectAllLabel}</button>
              <button onClick={clearAll} className="text-xs text-indigo-400 hover:text-indigo-300">{clearLabel}</button>
            </div>
          </div>

          {/* Options list */}
          <div className="flex-1 overflow-y-auto">
            {filtered.map((opt) => {
              const isSelected = selected.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  onClick={() => toggleItem(opt.value)}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left transition-colors ${
                    isSelected ? 'bg-indigo-600/10 text-indigo-300' : 'text-gray-300 hover:bg-dark-400'
                  }`}
                >
                  <span className={`w-3.5 h-3.5 rounded border flex-shrink-0 flex items-center justify-center ${
                    isSelected ? 'bg-indigo-600 border-indigo-600' : 'border-gray-600'
                  }`}>
                    {isSelected && (
                      <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </span>
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="px-3 py-2 text-xs text-gray-600 text-center">无匹配项</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
