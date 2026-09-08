import { efficiency } from './physics';
import { kw, type Appliance, type SimulationView } from './model';

export const phaseVoltage = 230;
export const phaseShares = [0.42, 0.31, 0.27];
export type ElectricalBranch = 'pv1' | 'pv2' | 'battery' | 'inverter' | 'grid' | 'load' | 'ev' | Appliance;
export const amps = (a: number) => Math.abs(a).toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const powerAndCurrent = (w: number, a: number) => `${kw(w)} kW · ${amps(a)} A`;

// The planner's PV and battery powers are AC equivalents. Recover the DC
// energy rates using the SAME loss factors as the plant, without charging
// those losses twice. The loss total includes the model's lumped PV/battery
// losses; it is not a measured Sungrow conversion-efficiency curve.
export function electricalFlow(v: Pick<SimulationView, 'flow' | 'config' | 'householdLoads' | 'time' | 'loadUntil'>) {
  const f = v.flow, c = v.config;
  const pvDcW = Math.max(0, -f.pv) / efficiency.pv;
  const batteryDcW = f.battery >= 0 ? f.battery * efficiency.charge : f.battery / efficiency.discharge;
  const inverterAcW = -f.pv - f.battery;
  // Two series strings are assumed. Reference voltages were observed at
  // MPPT 1/2 on 2026-09-08; 12 panels per string is a modelling assumption.
  const counts = [Math.ceil(c.panelCount / 2), Math.floor(c.panelCount / 2)];
  const pvStrings = counts.map((panels, i) => {
    const volts = (i === 0 ? c.pvString1V : c.pvString2V) * panels / 12;
    const watts = c.panelCount > 0 ? pvDcW * panels / c.panelCount : 0;
    return { panels, volts, watts, amps: volts > 0 ? watts / volts : 0 };
  });
  const batteryA = batteryDcW / c.batteryV;
  const inverterA = inverterAcW / (3 * phaseVoltage), evA = f.ev / (3 * phaseVoltage);
  const housePhaseA = f.phases.map(a => a + inverterA - evA);
  const applianceA = Object.fromEntries(Object.entries(v.householdLoads).map(([key, w]) => {
    const single = key === 'ac' ? w : key === 'kitchen' && v.loadUntil > v.time ? Math.min(w, 2400) : 0;
    const phases = key === 'sauna' ? [w / 3, w / 3, w / 3] : phaseShares.map((share, i) => (w - single) * share + (i === 0 ? single : 0));
    return [key, Math.max(...phases) / phaseVoltage];
  })) as Record<Appliance, number>;
  const branchW: Record<ElectricalBranch, number> = { pv1: pvStrings[0].watts, pv2: pvStrings[1].watts,
    battery: batteryDcW, inverter: inverterAcW, grid: f.grid, load: f.load, ev: f.ev, ...v.householdLoads };
  return { pvDcW, pvStrings, batteryDcW, batteryA, inverterAcW, inverterA, evA, housePhaseA,
    gridPhaseA: f.phases, applianceA, branchW, lossW: Math.max(0, pvDcW - batteryDcW - inverterAcW) };
}
