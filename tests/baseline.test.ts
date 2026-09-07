import { expect, it } from 'vitest';
import { advanceBaseline, createBaselines } from '../src/baseline';
import { DEFAULT_CONFIG } from '../src/model';

it('self-consumption stops covering EV demand once the EV has finished', () => {
  let b = createBaselines({ batteryWh: 5000, evWh: 60000, batteryW: 0, evW: 0 })[0];
  for (let i = 0; i < 30; i++) b = advanceBaseline(b, DEFAULT_CONFIG, { dt: 1, load: 700, pv: 2000, evConnected: true, singlePhase: 0, balanced: 0, buy: 100, spot: 50 });
  expect(b.state.batteryW).toBeCloseTo(1300, 1);
  expect(b.state.evWh).toBe(60000); expect(b.evWh).toBe(0);
});
it('a tripped reference remains without supply and cannot accumulate energy or cost', () => {
  let b = createBaselines({ batteryWh: 5000, evWh: 31000, batteryW: 0, evW: 0 })[1];
  const input = { dt: 1, load: 10000, pv: 0, evConnected: true, singlePhase: 3900, balanced: 6000, buy: 100, spot: 50 };
  for (let i = 0; i < 90; i++) b = advanceBaseline(b, DEFAULT_CONFIG, input);
  expect(b.tripped).toBe(true);
  expect(advanceBaseline(b, DEFAULT_CONFIG, input)).toBe(b);
  expect(b.state.evW).toBe(0);
});
