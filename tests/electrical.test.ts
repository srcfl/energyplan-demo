import { describe, it, expect } from 'vitest';
import { electricalFlow, phaseVoltage } from '../src/electrical';
import { controlStep } from '../src/physics';
import { DEFAULT_CONFIG } from '../src/model';

describe('hybrid DC and AC visualization', () => {
  it('balances both ports, shows grid charging in reverse and matches stored energy', () => {
    for (const pv of [0, 1200, 6500]) for (const batteryW of [-4000, 0, 4000]) {
      const before = { batteryWh: 5000, batteryW, evWh: 31500, evW: 4140 };
      const { state, flow } = controlStep(before, DEFAULT_CONFIG, { dt: 15, pv, load: 1500,
        requestedBattery: batteryW, requestedEv: 4140, meterAge: 0, evConnected: true });
      const e = electricalFlow({ flow, config: DEFAULT_CONFIG, time: 1, loadUntil: 0,
        householdLoads: { heatpump: 300, kitchen: 450, other: 750, ac: 0, sauna: 0 } });
      expect(e.pvStrings.reduce((p, s) => p + s.volts * s.amps, 0)).toBeCloseTo(e.pvDcW, 8);
      expect(e.pvDcW - e.batteryDcW - e.lossW).toBeCloseTo(e.inverterAcW, 8);
      expect(flow.grid + e.inverterAcW).toBeCloseTo(flow.load + flow.ev, 8);
      expect(e.batteryDcW * 15 / 3600).toBeCloseTo(state.batteryWh - before.batteryWh, 8);
      expect(e.housePhaseA.reduce((a, b) => a + b, 0) * phaseVoltage).toBeCloseTo(flow.load, 8);
      expect(e.lossW).toBeGreaterThanOrEqual(0);
      if (!pv && batteryW > 0) expect(e.inverterAcW).toBeLessThan(0);
    }
  });
  it('adding series panels raises voltage while keeping string current for the same irradiance', () => {
    const sample = (panels: number) => {
      const config = { ...DEFAULT_CONFIG, panelCount: panels };
      const { flow } = controlStep({ batteryWh: 5000, batteryW: 0, evWh: 31500, evW: 0 }, config,
        { dt: 1, pv: panels * 150, load: 600, requestedBattery: 0, requestedEv: 0, meterAge: 0, evConnected: false });
      return electricalFlow({ flow, config, time: 1, loadUntil: 0, householdLoads: { heatpump: 0, kitchen: 0, other: 600, ac: 0, sauna: 0 } });
    };
    const half = sample(12), full = sample(24), absent = sample(0);
    for (let i = 0; i < 2; i++) {
      expect(full.pvStrings[i].volts).toBeCloseTo(half.pvStrings[i].volts * 2);
      expect(full.pvStrings[i].amps).toBeCloseTo(half.pvStrings[i].amps);
      expect(absent.pvStrings[i].amps).toBe(0);
      expect(absent.pvStrings[i].watts).toBe(0);
    }
  });
});
