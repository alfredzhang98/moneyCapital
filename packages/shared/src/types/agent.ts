export type TriggerMode = 'periodic' | 'manual' | 'auto';

export interface AgentConfig {
  enabled: boolean;
  triggerMode: TriggerMode;
  intervalMinutes: number;
  model: string;
  temperature: number;
  maxTokens: number;
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  enabled: false,
  triggerMode: 'manual',
  intervalMinutes: 20,
  model: 'gpt-5-mini',
  temperature: 0.3,
  maxTokens: 1024,
};

export type AgentAction = 'BUY' | 'SELL' | 'HOLD';
export type AgentStatus = 'idle' | 'thinking' | 'cooldown' | 'error';

export interface AgentDecision {
  id: string;
  timestamp: number;
  epic: string;
  action: AgentAction;
  confidence: number;
  reasoning: string;
  suggestedStop?: number;
  suggestedTarget?: number;
  strategyOverrides?: Record<string, number>;
  /** Outcome tracking (populated after trade resolves) */
  outcomePnl?: number;
  outcomeStatus?: 'pending' | 'won' | 'lost' | 'expired';
}
