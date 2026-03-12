import { useMarketStore } from '../store/market-store';

/**
 * Account data is pushed via WebSocket (account:update) to the Zustand store.
 * No polling needed — the WS server broadcasts account data every 10s.
 */
export function useAccount() {
  const account = useMarketStore((s) => s.account);
  return {
    data: account ? {
      balance: account.balance,
      equity: account.equity,
      pnl: account.pnl,
      available: 0,
      currency: 'GBP',
    } : undefined,
    isLoading: false,
    error: null,
  };
}
