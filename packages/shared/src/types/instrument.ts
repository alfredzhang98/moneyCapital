export enum Epic {
  OIL_CRUDE = 'OIL_CRUDE',
  GOLD = 'GOLD',
  SILVER = 'SILVER',
  NATURALGAS = 'NATURALGAS',
}

export interface InstrumentConfig {
  epic: Epic;
  label: string;
  typicalSpread: number; // in price units, used for backtest slippage
  minSize: number;
  pipSize: number;
}

export const INSTRUMENTS: Record<Epic, InstrumentConfig> = {
  [Epic.OIL_CRUDE]: {
    epic: Epic.OIL_CRUDE,
    label: 'Crude Oil',
    typicalSpread: 0.05,
    minSize: 0.1,
    pipSize: 0.01,
  },
  [Epic.GOLD]: {
    epic: Epic.GOLD,
    label: 'Gold',
    typicalSpread: 0.5,
    minSize: 0.01,
    pipSize: 0.1,
  },
  [Epic.SILVER]: {
    epic: Epic.SILVER,
    label: 'Silver',
    typicalSpread: 0.03,
    minSize: 0.1,
    pipSize: 0.01,
  },
  [Epic.NATURALGAS]: {
    epic: Epic.NATURALGAS,
    label: 'Natural Gas',
    typicalSpread: 0.005,
    minSize: 0.1,
    pipSize: 0.001,
  },
};
