import { useQuery } from '@tanstack/react-query';
import type { TradeRecord } from '@capital-trader/shared';

export function useTrades() {
  return useQuery<{ trades: TradeRecord[] }>({
    queryKey: ['trades'],
    queryFn: async () => {
      const res = await fetch('/api/trades');
      if (!res.ok) throw new Error('Failed to fetch trades');
      return res.json();
    },
    refetchInterval: 30_000, // Reduced: WS pushes trade:executed/trade:closed in real-time
  });
}
