import { clamp, civil, type Dataset, type Profile, type SystemConfig, type Weather, type WeatherMode, type HouseholdLoads } from './model';
import { efficiency } from './physics';

export function solarPosition(time: number, latitude: number, longitude: number) {
  // Approximate solar geometry (not a surveyed roof/shading model).
  const d = new Date(time);
  const n = (time - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000;
  const rad = Math.PI / 180;
  const decl = 23.44 * Math.sin((360 / 365) * (n - 81) * rad) * rad;
  const b = (360 / 365) * (n - 81) * rad;
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  const hour = (d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + 4 * longitude + eot) / 60;
  const ha = (hour - 12) * 15 * rad, lat = latitude * rad;
  const elevation = Math.asin(Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha));
  const azimuth = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat));
  return { elevation, azimuth };
}

export function weatherAt(data: Dataset, time: number, mode: WeatherMode = 'historic'): Weather {
  const h = data.weather.hourly;
  // Radiation belongs to the PRECEDING hour; state variables to their timestamp.
  const index = clamp(Math.floor((time / 1000 - h.time[0]) / 3600), 0, h.time.length - 2);
  const f = clamp((time / 1000 - h.time[index]) / 3600, 0, 1);
  const value = (name: string) => h[name][index] * (1 - f) + h[name][index + 1] * f;
  const solar = solarPosition(time, data.latitude, data.longitude);
  const sun = Math.max(0, Math.sin(solar.elevation));
  let ghi = h.shortwave_radiation[index + 1] ?? 0;
  let tilted = h.global_tilted_irradiance[index + 1] ?? 0;
  let cloud = value('cloud_cover'), rain = value('precipitation');
  if (mode !== 'historic') {
    const clear = 1030 * Math.pow(sun, 0.82);
    const attenuation = mode === 'clear' ? 1 : mode === 'cloudy' ? 0.33 + 0.12 * Math.sin(time / 420000) : 0.13;
    const tiltGain = sun > 0 ? clamp(Math.sin(solar.elevation + 35 * Math.PI / 180) / Math.max(0.15, sun), 0.7, 2.3) : 0;
    ghi = clear * attenuation; tilted = ghi * tiltGain;
    cloud = mode === 'clear' ? 3 : mode === 'cloudy' ? 76 : 100;
    rain = mode === 'rain' ? 2.6 : 0;
  }
  if (sun <= 0) { ghi = 0; tilted = 0; }
  return { ghi, tilted, cloud, rain, temp: value('temperature_2m'), wind: value('wind_speed_10m'), sun: Math.sin(solar.elevation), azimuth: solar.azimuth };
}

export function pvPower(weather: Weather, config: SystemConfig) {
  const cellTemp = weather.temp + weather.tilted * 0.028;
  const thermal = clamp(1 - 0.0035 * (cellTemp - 25), 0.75, 1.1);
  return Math.min(config.inverterW, config.pvW * weather.tilted / 1000 * efficiency.pv * thermal);
}

export function householdPower(profile: Profile, time: number, weather: Weather, config: SystemConfig) {
  const { local_minute } = civil(time);
  const q = local_minute / 15;
  const next = (q + 1) % 96;
  const f = (time % 900000) / 900000;
  const base = (profile.profileW[q] ?? 650) * (1 - f) + (profile.profileW[next] ?? 650) * f;
  const heat = Math.max(0, 15 - weather.temp) * config.heatingWPerC;
  // Stable appliance variation. The measured profile is a template, not a claim
  // to replay this household on a historical date.
  return Math.max(150, base * (1 + 0.075 * Math.sin(time / 83000)) + heat);
}

// Appliance shares are illustrative allocations, not submeter measurements.
// They sum to the modelled household profile exactly; switches add real load.
export function splitHousehold(total: number, weather: Weather, config: SystemConfig,
  oven: boolean, ac: boolean, sauna: boolean): HouseholdLoads {
  const heat = Math.min(total, Math.max(0, 15 - weather.temp) * config.heatingWPerC);
  const base = total - heat;
  return { heatpump: heat + base * 0.15, kitchen: base * 0.3 + (oven ? 2400 : 0),
    ac: ac ? 1500 : 0, sauna: sauna ? 6000 : 0, other: base * 0.55 };
}

export function priceAt(data: Dataset, time: number, config: SystemConfig) {
  const row = data.prices.find(p => Date.parse(p.time_start) <= time && Date.parse(p.time_end) > time);
  if (!row) throw new Error('Price interval missing. Simulation stopped at the data boundary.');
  const spot = row.SEK_per_kWh * 100;
  return { spot, buy: (spot + config.importAdderOre) * config.vat };
}
