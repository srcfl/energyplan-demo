import { clamp, type Flow, type PhysicalState, type SystemConfig } from './model';

export const efficiency = { pv: 0.94, charge: 0.96, discharge: 0.96, ev: 0.92 };
export const evSteps = (maxW: number) => [0, 4140, 5520, 6900, 8970, 11000].filter(w => w <= maxW);
const stepBelow = (w: number, maxW: number) => evSteps(maxW).filter(x => x <= w + 0.01).at(-1) ?? 0;

export function controlStep(state: PhysicalState, config: SystemConfig, input: {
  dt: number; load: number; pv: number; requestedBattery: number; requestedEv: number;
  meterAge: number; evConnected: boolean; extraSinglePhaseLoad?: number;
  loadBalancing?: boolean;
  balancedHouseLoad?: number;
}): { state: PhysicalState; flow: Flow } {
  const { dt, load, pv } = input, hours = dt / 3600;
  const minWh = config.batteryWh * 0.1, maxWh = config.batteryWh * 0.95;
  const maxCharge = Math.max(0, Math.min(config.batteryW, config.inverterW, (maxWh - state.batteryWh) / (hours * efficiency.charge)));
  const maxDischarge = Math.max(0, Math.min(config.batteryW, config.inverterW, (state.batteryWh - minWh) * efficiency.discharge / hours));
  let batteryTarget = clamp(input.requestedBattery, -maxDischarge, maxCharge);
  let evTarget = input.evConnected && state.evWh < config.evWh * config.evTargetSoc - 1 ? stepBelow(input.requestedEv, config.evMaxW) : 0;
  const extra = input.extraSinglePhaseLoad ?? 0;
  const balanced = input.balancedHouseLoad ?? 0, base = load - extra - balanced;
  const phaseLoad = [base * 0.42 + extra + balanced / 3, base * 0.31 + balanced / 3, base * 0.27 + balanced / 3];
  const balancing = input.loadBalancing !== false;
  let safety = balancing ? 'Mätning färsk · gränser OK' : 'Ingen lastbalansering · laddar direkt';
  const hybridMinBattery = Math.min(0, pv - config.inverterW);
  if (batteryTarget < hybridMinBattery) {
    batteryTarget = Math.max(batteryTarget, hybridMinBattery);
    safety = `Sungrow · delad AC-gräns ${config.inverterW / 1000} kW`;
  }
  const fuseW = config.fuseA * 230;
  const headroom = 3 * Math.min(...phaseLoad.map(w => fuseW - w + pv / 3));
  if (balancing && batteryTarget + evTarget > headroom) {
    evTarget = stepBelow(Math.max(0, headroom - batteryTarget), config.evMaxW);
    batteryTarget = clamp(Math.min(batteryTarget, headroom - evTarget), -maxDischarge, maxCharge);
    safety = 'Fasgräns · laddning begränsad';
  }
  if (balancing && input.meterAge > 10) {
    batteryTarget = 0; evTarget = 0;
    safety = 'P1 saknas · styrning stoppad';
  }
  // First-order device response. Average power over the step is integrated,
  // so a 1 s and a 60 s step preserve the same energy for constant inputs.
  const response = (actual: number, target: number, tau: number) => {
    const decay = Math.exp(-dt / tau);
    return { end: target + (actual - target) * decay, mean: target + (actual - target) * tau / dt * (1 - decay) };
  };
  const b = response(state.batteryW, batteryTarget, 2.5);
  b.mean = clamp(b.mean, -maxDischarge, maxCharge);
  b.end = clamp(b.end, -maxDischarge, maxCharge);
  const ev = response(state.evW, evTarget, 4);
  if (!input.evConnected) { ev.mean = 0; ev.end = 0; }
  const remainingEvWh = Math.max(0, config.evWh * config.evTargetSoc - state.evWh);
  ev.mean = Math.min(ev.mean, remainingEvWh / (hours * efficiency.ev));
  if (remainingEvWh < 1) ev.end = 0;
  const batteryDelta = b.mean >= 0 ? b.mean * hours * efficiency.charge : b.mean * hours / efficiency.discharge;
  const batteryWh = state.batteryWh + batteryDelta;
  const evWh = state.evWh + ev.mean * hours * efficiency.ev;
  const exportLimit = config.fuseA * 230 * 3;
  // A hybrid inverter cannot export PV + battery discharge above its AC rating.
  // During battery response lag it curtails PV to preserve the hard AC limit.
  const hybridCurtailment = Math.max(0, pv - b.mean - config.inverterW);
  const availableGrid = load + b.mean + ev.mean - pv;
  const curtailed = Math.max(hybridCurtailment, -exportLimit - availableGrid, 0);
  const actualPv = pv - curtailed;
  const grid = load + b.mean + ev.mean - actualPv;
  const phases = phaseLoad.map(w => (w + (b.mean + ev.mean - actualPv) / 3) / 230);
  if (Math.max(...phases) > config.fuseA + 0.5 && input.meterAge <= 10) safety = balancing ? 'Överlast · laddning begränsas' : 'Överlast · säkringen värms';
  return {
    state: { batteryWh, evWh, batteryW: b.end, evW: ev.end },
    flow: { grid, pv: -actualPv, load, battery: b.mean, ev: ev.mean, batteryTarget, evTarget,
      requestedBattery: input.requestedBattery, requestedEv: input.requestedEv, curtailed, phases, safety },
  };
}

// Illustrative fuse heating, not a fuse manufacturer's time/current curve.
// At 1.5 times rated current it opens in about 36 s; below rating it cools.
export function fuseStep(heat: number, phases: number[], ratedA: number, dt: number) {
  const ratio = Math.max(...phases.map(Math.abs)) / ratedA;
  const next = Math.max(0, heat + dt * (ratio > 1.05 ? ratio * ratio - 1 : -0.5));
  return { heat: Math.min(45, next), tripped: next >= 45 };
}
