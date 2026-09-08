export type Season = 'winter' | 'spring' | 'summer' | 'autumn';
export type WeatherMode = 'historic' | 'clear' | 'cloudy' | 'rain';
export type Asset = 'home' | 'solar' | 'battery' | 'inverter' | 'ev' | 'zap' | 'grid';
export type Appliance = 'heatpump' | 'ac' | 'kitchen' | 'sauna' | 'other';
export type HouseholdLoads = Record<Appliance, number>;
export type ControlPolicy = 'sourceful' | 'self-consumption' | 'unmanaged';
export interface SystemConfig {
  pvW: number; panelCount: number; inverterW: number; batteryWh: number; batteryW: number;
  evWh: number; evMaxW: number; fuseA: number; startSoc: number; evStartSoc: number;
  evTargetSoc: number; departureHour: number; heatingWPerC: number;
  importAdderOre: number; vat: number; resolutionS: number;
  pvString1V: number; pvString2V: number; batteryV: number;
}
export const DEFAULT_CONFIG: SystemConfig = {
  pvW: 9000, panelCount: 24, inverterW: 8000, batteryWh: 10000, batteryW: 5000,
  evWh: 75000, evMaxW: 11000, fuseA: 20, startSoc: 0.48, evStartSoc: 0.42,
  evTargetSoc: 0.8, departureHour: 7, heatingWPerC: 70,
  importAdderOre: 75, vat: 1.25, resolutionS: 1,
  pvString1V: 443, pvString2V: 411, batteryV: 200,
};
export interface Weather { ghi: number; tilted: number; cloud: number; temp: number; wind: number; rain: number; sun: number; azimuth: number; }
export interface Dataset {
  season: Season; date: string; latitude: number; longitude: number; region: string;
  weatherUrl: string; priceUrls: string[];
  weather: { utc_offset_seconds: number; hourly: Record<string, number[]>; daily: { time: number[]; sunrise: number[]; sunset: number[] } };
  prices: { SEK_per_kWh: number; time_start: string; time_end: string }[];
}
export interface Profile { profileW: (number | null)[]; samples: number; windowDays: number; capturedAt: string; firstSample: string; lastSample: string; }
export interface ForecastPoint { time: number; end: number; pv: number; load: number; lowerPv: number; upperPv: number; lowerLoad: number; upperLoad: number; quality: string; spot: number; buy: number; }
export interface PlanAction { slot_start_ms: number; slot_len_min: number; battery_w: number; grid_w: number; soc_pct: number; cost_ore: number; flex_power_w?: Record<string, number>; flex_energy_wh?: Record<string, number>; }
export interface Plan { actions: PlanAction[]; mode: string; total_cost_ore: number; }
export interface Solver { status: string; solve_ms: number; absolute_gap_ore: number; objective_ore: number; search_nodes: number; }
export interface Flow { grid: number; pv: number; load: number; battery: number; ev: number; batteryTarget: number; evTarget: number; requestedBattery: number; requestedEv: number; curtailed: number; phases: number[]; safety: string; }
export interface PhysicalState { batteryWh: number; evWh: number; batteryW: number; evW: number; }
export interface TracePoint { time: number; pv: number; load: number; grid: number; battery: number; ev: number; soc: number; forecastPv: number; forecastLoad: number; }
export interface Event { id: number; time: number; kind: 'plan' | 'weather' | 'load' | 'safety' | 'system'; title: string; detail: string; }
export interface SimulationView {
  ready: boolean; busy: boolean; error: string; running: boolean; time: number; startTime: number; dayStart: number;
  speed: number; season: Season; weatherMode: WeatherMode; weather: Weather; config: SystemConfig;
  physical: PhysicalState; flow: Flow; forecast: ForecastPoint[]; plan: Plan | null; solver: Solver | null;
  solveCount: number; forecastRevision: number; browserMs: number; lastPlanTime: number; events: Event[];
  history: TracePoint[]; meterAge: number; meterOffline: boolean; evConnected: boolean; cloudUntil: number; loadUntil: number;
  energy: { pvWh: number; importWh: number; exportWh: number; loadWh: number; evWh: number; billOre: number };
  selectedAsset: Asset; mode: string; trainingSamples: number; dataset: Dataset | null; profile: Profile | null; departureTime: number;
  householdLoads: HouseholdLoads; acOn: boolean; saunaOn: boolean;
  policy: ControlPolicy; residents: number; atHome: boolean; fuseHeat: number; fuseTripped: boolean; peakA: number;
  baselines: import('./baseline').Baseline[];
}
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const seasons: { id: Season; label: string; month: string }[] = [
  { id: 'spring', label: 'Vår', month: '15 april' }, { id: 'summer', label: 'Sommar', month: '15 juli' },
  { id: 'autumn', label: 'Höst', month: '7 september' }, { id: 'winter', label: 'Vinter', month: '15 januari' },
];
export const kw = (w: number, digits = 2) => (Math.abs(w) / 1000).toLocaleString('sv-SE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const clockFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' });
const civilFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const clock = (ms: number) => clockFormat.format(ms || 0);
let civilKey = NaN, civilValue = { local_day: 0, local_weekday: 0, local_minute: 0 };
export const civil = (ms: number) => {
  const key = Math.floor(ms / 900000);
  if (key === civilKey) return civilValue;
  const p = civilFormat.formatToParts(ms);
  const part = (type: string) => Number(p.find(x => x.type === type)?.value);
  const day = Math.floor(Date.UTC(part('year'), part('month') - 1, part('day')) / 86400000);
  civilKey = key;
  return civilValue = { local_day: day, local_weekday: (day + 3) % 7, local_minute: part('hour') * 60 + Math.floor(part('minute') / 15) * 15 };
};
