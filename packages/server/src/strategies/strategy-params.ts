import type { IStrategy } from './strategy.interface.js';

/**
 * Apply runtime params to a strategy instance by setting matching fields.
 * TypeScript's `private` is compile-time only; at runtime we can set any field.
 */
export function applyStrategyParams(strategy: IStrategy, params: Record<string, any>): void {
  for (const [key, value] of Object.entries(params)) {
    if (key === 'id' || key === 'name') continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if ((strategy as any)[key] !== undefined && typeof value === typeof (strategy as any)[key]) {
      (strategy as any)[key] = value;
    }
  }
}

/**
 * Extract all numeric fields from a strategy instance (excluding id/name).
 * Used to capture default parameter values.
 */
export function extractStrategyParams(strategy: IStrategy): Record<string, number> {
  const params: Record<string, number> = {};
  for (const key of Object.keys(strategy)) {
    if (key === 'id' || key === 'name') continue;
    const val = (strategy as any)[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      params[key] = val;
    }
  }
  return params;
}
