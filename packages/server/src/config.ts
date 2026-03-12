import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const configSchema = z.object({
  capitalApiKey: z.string().min(1, 'CAPITAL_API_KEY is required'),
  capitalIdentifier: z.string().min(1, 'CAPITAL_IDENTIFIER is required'),
  capitalPassword: z.string().min(1, 'CAPITAL_PASSWORD is required'),
  capitalEnv: z.enum(['demo', 'live']).default('demo'),
  serverPort: z.coerce.number().default(7001),
  wsPort: z.coerce.number().default(7002),
  logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  defaultRiskPerTrade: z.coerce.number().default(1),
  defaultMaxDailyLoss: z.coerce.number().default(5),
  defaultMaxPositions: z.coerce.number().default(3),
  openaiApiKey: z.string().default(''),
  openaiModel: z.string().default('gpt-5-mini'),
});

export type Config = z.infer<typeof configSchema>;

function loadConfig(): Config {
  return configSchema.parse({
    capitalApiKey: process.env.CAPITAL_API_KEY,
    capitalIdentifier: process.env.CAPITAL_IDENTIFIER,
    capitalPassword: process.env.CAPITAL_PASSWORD,
    capitalEnv: process.env.CAPITAL_ENV,
    serverPort: process.env.SERVER_PORT,
    wsPort: process.env.WS_PORT,
    logLevel: process.env.LOG_LEVEL,
    defaultRiskPerTrade: process.env.DEFAULT_RISK_PER_TRADE,
    defaultMaxDailyLoss: process.env.DEFAULT_MAX_DAILY_LOSS,
    defaultMaxPositions: process.env.DEFAULT_MAX_POSITIONS,
    openaiApiKey: process.env.OPENAI_API_KEY,
    openaiModel: process.env.OPENAI_MODEL,
  });
}

export const config = loadConfig();

export type CapitalEnv = 'demo' | 'live';

export function setCapitalEnv(env: CapitalEnv): void {
  (config as any).capitalEnv = env;
}

export function getRestBaseUrl(): string {
  return config.capitalEnv === 'live'
    ? 'https://api-capital.backend-capital.com'
    : 'https://demo-api-capital.backend-capital.com';
}

export function getWsBaseUrl(): string {
  return config.capitalEnv === 'live'
    ? 'wss://api-streaming-capital.backend-capital.com/connect'
    : 'wss://demo-api-streaming-capital.backend-capital.com/connect';
}
