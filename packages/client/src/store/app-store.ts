import { create } from 'zustand';

export type AppMode = 'backtest' | 'paper' | 'live';
export type Theme = 'dark' | 'light';

interface ServerModeInfo {
  mode: string;
  epics: string[];
}

interface AppState {
  mode: AppMode;
  selectedEpic: string;
  selectedTimeframe: string;
  isTradingActive: boolean;
  serverMode: ServerModeInfo | null;
  helpOpen: boolean;
  theme: Theme;
  setMode: (mode: AppMode) => void;
  setSelectedEpic: (epic: string) => void;
  setSelectedTimeframe: (tf: string) => void;
  setTradingActive: (active: boolean) => void;
  setServerMode: (info: ServerModeInfo) => void;
  setHelpOpen: (open: boolean) => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

// Read saved theme from localStorage
const getSavedTheme = (): Theme => {
  try {
    const saved = localStorage.getItem('capital-trader-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'dark';
};

export const useAppStore = create<AppState>((set) => ({
  mode: 'paper',
  selectedEpic: 'OIL_CRUDE',
  selectedTimeframe: 'MINUTE',
  isTradingActive: false,
  serverMode: null,
  helpOpen: false,
  theme: getSavedTheme(),
  setMode: (mode) => set({ mode }),
  setSelectedEpic: (epic) => set({ selectedEpic: epic }),
  setSelectedTimeframe: (tf) => set({ selectedTimeframe: tf }),
  setTradingActive: (active) => set({ isTradingActive: active }),
  setServerMode: (info) => set({ serverMode: info }),
  setHelpOpen: (open) => set({ helpOpen: open }),
  setTheme: (theme) => {
    localStorage.setItem('capital-trader-theme', theme);
    set({ theme });
  },
  toggleTheme: () => set((state) => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('capital-trader-theme', next);
    return { theme: next };
  }),
}));
