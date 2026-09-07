import { efficiency } from '../physics';
import type { Plan } from '../model';

// Independent browser replay before simulated dispatch. This is a demo guard,
// not the Go Core validator and never an interface to real devices.
export function validatePlan(request: any, plan: Plan): void {
  if (plan.actions.length !== request.slots.length) throw new Error('Plan has the wrong horizon');
  const storage = request.storages[0], flex = request.flex_loads[0];
  let batteryWh = storage.initial_energy_wh, evWh = flex?.initial_energy_wh ?? 0;
  for (let i = 0; i < plan.actions.length; i++) {
    const a = plan.actions[i], s = request.slots[i], hours = s.len_min / 60;
    const ev = a.flex_power_w?.ev ?? 0;
    if (![a.battery_w, a.grid_w, a.soc_pct, ev].every(Number.isFinite)) throw new Error('Plan contains invalid power');
    if (a.slot_start_ms !== s.start_ms || a.slot_len_min !== s.len_min) throw new Error('Plan timeline mismatch');
    if (Math.abs(a.battery_w) > storage.max_charge_w + 0.1) throw new Error('Battery power exceeds rating');
    if (Math.abs(s.load_w + a.battery_w + ev + s.pv_w - a.grid_w) > 0.1) throw new Error('Plan energy balance failed');
    if (a.grid_w > s.max_import_w + 0.1 || a.grid_w < -s.max_export_w - 0.1) throw new Error('Grid limit exceeded');
    batteryWh += a.battery_w * hours * (a.battery_w >= 0 ? efficiency.charge : 1 / efficiency.discharge);
    if (batteryWh < storage.min_energy_wh - 0.2 || batteryWh > storage.max_energy_wh + 0.2) throw new Error('Battery energy out of bounds');
    if (Math.abs(batteryWh - a.soc_pct / 100 * storage.capacity_wh) > 0.2) throw new Error('Battery replay disagrees with worker');
    if (flex) {
      if (!flex.allowed_steps_w.some((step: number) => Math.abs(step - ev) < 0.1)) throw new Error('EV current is not a valid step');
      evWh += ev * hours * efficiency.ev;
      if (evWh > flex.max_energy_wh + 0.2) throw new Error('EV energy out of bounds');
      if (i === flex.target_slot && evWh < flex.target_energy_wh - 0.2) throw new Error('EV departure goal is not met');
    } else if (ev !== 0) throw new Error('Plan charges a disconnected EV');
  }
}
