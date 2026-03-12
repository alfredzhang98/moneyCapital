import { useEffect, useCallback } from 'react';
import ReconnectingWebSocket from 'reconnecting-websocket';
import type { ServerMessage, ClientMessage } from '@capital-trader/shared';
import { useMarketStore } from '../store/market-store';
import { useAppStore } from '../store/app-store';

const WS_URL = `ws://${window.location.hostname}:7002`;

// ── Module-level singleton ──────────────────────────────────────────
let sharedWs: ReconnectingWebSocket | null = null;
let refCount = 0;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

function getSharedWs(): ReconnectingWebSocket {
  if (!sharedWs) {
    sharedWs = new ReconnectingWebSocket(WS_URL);

    sharedWs.onopen = () => {
      const selectedEpic = useAppStore.getState().selectedEpic;
      if (selectedEpic && sharedWs?.readyState === WebSocket.OPEN) {
        sharedWs.send(JSON.stringify({ type: 'focus:epic', epic: selectedEpic }));
        sharedWs.send(JSON.stringify({ type: 'subscribe', epic: selectedEpic }));
      }
    };

    sharedWs.onerror = (event) => {
      console.warn('WebSocket error:', event);
    };

    sharedWs.onmessage = (event) => {
      try {
        const msg: ServerMessage = JSON.parse(event.data);
        const actions = useMarketStore.getState();

        switch (msg.type) {
          case 'candle:update':
            actions.addCandle(msg.epic, msg.candle);
            break;
          case 'tick:update':
            actions.updateTick(msg.epic, msg.tick);
            break;
          case 'indicator:update':
            actions.updateIndicators(msg.epic, msg.indicators);
            break;
          case 'signal:new':
            actions.addSignal(msg.signal);
            if (msg.signal.execMode === 'signal-only') {
              actions.setSuggestedTrade({
                epic: msg.signal.epic,
                direction: msg.signal.direction,
                entryPrice: msg.signal.entryPrice,
                stopLoss: msg.signal.stopPrice,
                takeProfit: msg.signal.targetPrice,
                source: msg.signal.strategyId,
                reason: msg.signal.reason,
                timestamp: msg.signal.timestamp,
              });
            }
            break;
          case 'trade:executed':
            actions.addTrade(msg.trade);
            break;
          case 'trade:closed':
            actions.addTrade(msg.trade);
            break;
          case 'trade:failed' as any: {
            // Show trade failure notification in signal log
            const failMsg = msg as any;
            console.warn('Trade execution failed:', failMsg.reason, failMsg.epic);
            // Add a failed signal marker so the user can see it
            if (failMsg.signal) {
              actions.addSignal({ ...failMsg.signal, failed: true, failReason: failMsg.reason });
            }
            break;
          }
          case 'position:update':
            actions.updatePositions(msg.positions);
            break;
          case 'account:update':
            actions.updateAccount({ balance: msg.balance, equity: msg.equity, pnl: msg.pnl });
            break;
          case 'risk:update':
            actions.updateRiskState(msg.state);
            break;
          case 'strategy:weights':
            actions.updateStrategyWeights(msg.weights);
            break;
          case 'backtest:complete':
            actions.setBacktestScores(msg.scores);
            break;
          case 'agent:decision':
            actions.addAgentDecision(msg.decision);
            if (msg.decision.action !== 'HOLD') {
              actions.setSuggestedTrade({
                epic: msg.decision.epic,
                direction: msg.decision.action as 'BUY' | 'SELL',
                stopLoss: msg.decision.suggestedStop,
                takeProfit: msg.decision.suggestedTarget,
                size: undefined,
                source: 'AI Agent',
                reason: msg.decision.reasoning,
                timestamp: msg.decision.timestamp,
              });
            }
            break;
          case 'agent:status':
            actions.setAgentStatus(msg.status);
            break;
        }
      } catch (err) {
        console.error('WebSocket message parse error:', err);
      }
    };
  }
  return sharedWs;
}

export function useWebSocket() {
  useEffect(() => {
    // Cancel any pending close from StrictMode unmount
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }

    getSharedWs();
    refCount++;

    return () => {
      refCount--;
      // Defer close to survive React 18 StrictMode double-mount cycle
      closeTimer = setTimeout(() => {
        if (refCount <= 0 && sharedWs) {
          sharedWs.close();
          sharedWs = null;
          refCount = 0;
        }
        closeTimer = null;
      }, 200);
    };
  }, []);

  const send = useCallback((msg: ClientMessage) => {
    const ws = sharedWs;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  return { send };
}
