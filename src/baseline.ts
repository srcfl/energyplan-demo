import type { PhysicalState, SystemConfig } from './model';
import { controlStep, fuseStep } from './physics';

export interface Baseline {
  policy: 'self-consumption' | 'unmanaged'; state: PhysicalState; tripped: boolean; heat: number; peakA: number;
  importWh: number; exportWh: number; evWh: number; billOre: number;
}
export const createBaselines = (state: PhysicalState): Baseline[] => (['self-consumption', 'unmanaged'] as const).map(policy => ({
  policy, state: { ...state }, tripped: false, heat: 0, peakA: 0, importWh: 0, exportWh: 0, evWh: 0, billOre: 0,
}));

// Both references receive the same available sun, household demand, connection
// events and time steps as the selected run, with their own battery and fuse.
export function advanceBaseline(b: Baseline, config: SystemConfig, input: {
  dt: number; load: number; pv: number; evConnected: boolean; singlePhase: number; balanced: number; buy: number; spot: number;
}): Baseline {
  if (b.tripped) return b;
  const result = controlStep(b.state, config, { ...input, meterAge: 0, extraSinglePhaseLoad: input.singlePhase,
    balancedHouseLoad: input.balanced, loadBalancing: false, requestedEv: config.evMaxW,
    requestedBattery: b.policy === 'self-consumption' ? input.pv - input.load - (input.evConnected ? b.state.evW : 0) : 0 });
  const f = result.flow, fuse = fuseStep(b.heat, f.phases, config.fuseA, input.dt);
  const next = { ...b, heat: fuse.heat, tripped: fuse.tripped, peakA: Math.max(b.peakA, ...f.phases.map(Math.abs)) };
  if (fuse.tripped) return { ...next, state: { ...b.state, batteryW: 0, evW: 0 } };
  const h = input.dt / 3600;
  return { ...next, state: result.state, importWh: b.importWh + Math.max(0, f.grid) * h,
    exportWh: b.exportWh + Math.max(0, -f.grid) * h, evWh: b.evWh + f.ev * h,
    billOre: b.billOre + (Math.max(0, f.grid) * input.buy - Math.max(0, -f.grid) * input.spot) * h / 1000 };
}
