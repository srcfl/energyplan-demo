import { describe, it, expect, beforeAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { callWasm } from '../src/engine/runtime';
import { validatePlan } from '../src/engine/validate';
import modes from '../src/engine/modes.json';
import { civil } from '../src/model';

let module: WebAssembly.Module;
beforeAll(async () => { module = await WebAssembly.compile(await readFile('public/engine/ftw-solver-browser-wasm.wasm')); });
const request = () => ({ schema_version: 1, request_id: 'boundary-test', settings: { mode: modes.Arbitrage },
  slots: [20, 250, 200, 30].map((price, i) => ({ start_ms: i * 3600000, len_min: 60, confidence: 1, price_ore: price, spot_ore: 0, pv_w: 0, load_w: 1200, max_import_w: 10000, max_export_w: 10000 })),
  storages: [{ id: 'battery', capacity_wh: 10000, initial_energy_wh: 5000, min_energy_wh: 1000, max_energy_wh: 9500, max_charge_w: 5000, max_discharge_w: 5000, charge_efficiency: 0.96, discharge_efficiency: 0.96, terminal_price_ore_kwh: 100 }], flex_loads: [] as any[] });

describe('original Rust worker through the browser WASI adapter', () => {
  it('matches the packaged binary hash and reports its real protocols', async () => {
    const manifest = JSON.parse(await readFile('public/engine/manifest.json', 'utf8'));
    const bytes = await readFile('public/engine/ftw-solver-browser-wasm.wasm');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.files['ftw-solver-browser-wasm.wasm'].sha256);
    const reply = await callWasm(module, { type: 'handshake' });
    expect(reply.version).toBe('0.2.1'); expect(reply.protocol_version).toBe(1); expect(reply.forecast_protocol_version).toBe(1);
  });
  it('solves actual battery arbitrage and passes independent AC/SoC replay', async () => {
    const req = request(), result = await callWasm(module, req);
    validatePlan(req, result.plan);
    expect(result.solver.backend).toBe('value_curve_rust');
    expect(result.plan.actions[1].battery_w).toBeLessThan(0);
    expect(result.solver.solve_ms).toBeGreaterThan(0);
    const corrupt = structuredClone(result.plan); corrupt.actions[0].grid_w += 50;
    expect(() => validatePlan(req, corrupt)).toThrow('energy balance');
  });
  it('plans discrete three-phase EV charging against a deadline', async () => {
    const req = request();
    req.flex_loads = [{ id: 'ev', capacity_wh: 75000, initial_energy_wh: 30000, max_energy_wh: 75000, target_energy_wh: 40000,
      target_slot: 3, charge_efficiency: 0.92, max_charge_w: 11000, allowed_steps_w: [0, 4140, 5520, 6900, 8970, 11000] }];
    const result = await callWasm(module, req); validatePlan(req, result.plan);
    expect(result.plan.actions[3].flex_energy_wh.ev).toBeGreaterThanOrEqual(40000 - 0.1);
  });
  it('accepts solar generation with FTW site signs and rejects a sign inversion', async () => {
    const req = request(); req.slots[0].pv_w = -6500; req.slots[1].pv_w = -3500;
    const result = await callWasm(module, req); validatePlan(req, result.plan);
    expect(result.plan.actions[0].grid_w).toBeLessThan(0);
    req.slots[0].pv_w = 6500;
    await expect(callWasm(module, req)).rejects.toThrow('site signs');
  });
  it('round-trips forecast state and rejects future observations', async () => {
    const start = Date.parse('2025-09-01T00:00:00Z');
    const observations = Array.from({ length: 96 }, (_, i) => ({ valid_start_ms: start + i * 900000, valid_end_ms: start + (i + 1) * 900000,
      available_at_ms: start + (i + 1) * 900000, household_load_w: 750, pv_available_w: null, load_quality: 'good', pv_quality: 'missing',
      ...civil(start + i * 900000), home: null }));
    const base = { op: 'forecast', version: 1, request_id: 'forecast-test', site_id: 'test', config_revision: 'v1', origin_ms: start + 86400000,
      config: { pv: null, load: { cold_start_w: 300 } }, state: null };
    const update = await callWasm(module, { ...base, action: 'update', observations });
    expect(update.updates.load.applied).toBe(96);
    const horizon = [{ valid_start_ms: base.origin_ms, valid_end_ms: base.origin_ms + 900000, ...civil(base.origin_ms), home: null }];
    const predict = await callWasm(module, { ...base, state: update.state, action: 'predict', horizon });
    expect(predict.predictions[0].load.point_w).toBeGreaterThan(600);
    await expect(callWasm(module, { ...base, origin_ms: start, action: 'update', observations })).rejects.toThrow();
  });
});
