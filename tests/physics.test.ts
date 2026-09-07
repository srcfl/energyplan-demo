import { describe, expect, it } from 'vitest';
import { controlStep, efficiency, fuseStep } from '../src/physics';
import { DEFAULT_CONFIG, type PhysicalState } from '../src/model';
import { solarPosition, splitHousehold } from '../src/environment';

const state = (): PhysicalState => ({ batteryWh: 5000, evWh: 31500, batteryW: 0, evW: 0 });
describe('independent simulated plant', () => {
  it('conserves AC power and DC storage energy, including both conversion losses', () => {
    let s = state();
    for (let i = 0; i < 500; i++) {
      const before = s;
      const { state: next, flow } = controlStep(s, DEFAULT_CONFIG, { dt: 15, load: 900, pv: 4200,
        requestedBattery: Math.sin(i / 14) * 5000, requestedEv: 4140, meterAge: 0, evConnected: true });
      expect(flow.grid).toBeCloseTo(flow.load + flow.battery + flow.ev + flow.pv, 8);
      const change = flow.battery * 15 / 3600 * (flow.battery >= 0 ? efficiency.charge : 1 / efficiency.discharge);
      expect(next.batteryWh - before.batteryWh).toBeCloseTo(change, 8);
      expect(next.batteryWh).toBeGreaterThanOrEqual(999.999); expect(next.batteryWh).toBeLessThanOrEqual(9500.001);
      s = next;
    }
  });
  it('uses the same response energy for 1 s and 60 s steps under fixed inputs', () => {
    let fine = state();
    const input = { load: 800, pv: 0, requestedBattery: 1000, requestedEv: 0, meterAge: 0, evConnected: false };
    for (let i = 0; i < 60; i++) fine = controlStep(fine, DEFAULT_CONFIG, { ...input, dt: 1 }).state;
    const coarse = controlStep(state(), DEFAULT_CONFIG, { ...input, dt: 60 }).state;
    expect(coarse.batteryWh).toBeCloseTo(fine.batteryWh, 8);
    expect(coarse.batteryW).toBeCloseTo(fine.batteryW, 8);
  });
  it('stops dispatch on stale P1 and shows the lagging physical response separately', () => {
    const active = { ...state(), batteryW: 3000, evW: 11000 };
    const { state: next, flow } = controlStep(active, DEFAULT_CONFIG, { dt: 1, load: 600, pv: 0, requestedBattery: 5000, requestedEv: 11000, meterAge: 11, evConnected: true });
    expect(flow.batteryTarget).toBe(0); expect(flow.evTarget).toBe(0);
    expect(next.batteryW).toBeGreaterThan(0); expect(next.batteryW).toBeLessThan(3000);
    expect(flow.safety).toContain('stoppad');
  });
  it('limits three-phase EV current on the most loaded phase', () => {
    const { flow } = controlStep(state(), DEFAULT_CONFIG, { dt: 15, load: 4100, pv: 0, requestedBattery: 5000, requestedEv: 11000, meterAge: 0, evConnected: true, extraSinglePhaseLoad: 2400 });
    expect(Math.max(...flow.phases)).toBeLessThanOrEqual(DEFAULT_CONFIG.fuseA + 0.01);
    expect(flow.evTarget).toBeLessThan(11000);
  });
  it('enforces Sungrow shared AC output even while battery discharge is ramping down', () => {
    const { flow } = controlStep({ ...state(), batteryW: -5000 }, DEFAULT_CONFIG, { dt: 1, load: 800, pv: 7500, requestedBattery: -5000, requestedEv: 0, meterAge: 0, evConnected: false });
    expect(-flow.pv - flow.battery).toBeLessThanOrEqual(8000.001);
    expect(flow.curtailed).toBeGreaterThan(0);
    expect(flow.grid).toBeCloseTo(flow.load + flow.pv + flow.battery, 8);
  });
  it('keeps winter days short and never places the sun above the horizon at midnight', () => {
    const summer = solarPosition(Date.parse('2025-07-15T10:00:00Z'), 56.66, 16.36);
    const winter = solarPosition(Date.parse('2025-01-15T10:00:00Z'), 56.66, 16.36);
    expect(summer.elevation).toBeGreaterThan(winter.elevation + 0.5);
    expect(solarPosition(Date.parse('2025-07-15T22:00:00Z'), 56.66, 16.36).elevation).toBeLessThan(0);
  });
});

it('the same night-time load trips an unmanaged fuse while balancing keeps it closed', () => {
  const run = (balance: boolean) => {
    let s = state(), heat = 0, tripped = false;
    for (let i = 0; i < 90 && !tripped; i++) {
      const result = controlStep(s, DEFAULT_CONFIG, { dt: 1, load: 4500, pv: 0, requestedBattery: 0,
        requestedEv: 11000, meterAge: 0, evConnected: true, extraSinglePhaseLoad: 2400, loadBalancing: balance });
      s = result.state; const fuse = fuseStep(heat, result.flow.phases, 20, 1); heat = fuse.heat; tripped = fuse.tripped;
    }
    return tripped;
  };
  expect(run(false)).toBe(true); expect(run(true)).toBe(false);
});
it('appliance powers preserve the house profile and add only the selected equipment', () => {
  const weather = { temp: 4, ghi: 0, tilted: 0, rain: 0, sun: 0, cloud: 80, wind: 6, azimuth: 0 };
  const base = splitHousehold(1900, weather, DEFAULT_CONFIG, false, false, false);
  const active = splitHousehold(1900, weather, DEFAULT_CONFIG, true, true, true);
  expect(Object.values(base).reduce((a, b) => a + b)).toBeCloseTo(1900, 8);
  expect(Object.values(active).reduce((a, b) => a + b)).toBeCloseTo(1900 + 2400 + 1500 + 6000, 8);
});
