import { PlannerClient } from './engine/client';
import { validatePlan } from './engine/validate';
import modes from './engine/modes.json';
import { advanceBaseline, createBaselines } from './baseline';
import { householdPower, pvPower, priceAt, weatherAt, splitHousehold } from './environment';
import { controlStep, efficiency, evSteps, fuseStep } from './physics';
import { electricalFlow } from './electrical';
import { DEFAULT_CONFIG, civil, clock, clamp, type Asset, type ControlPolicy, type Dataset, type Event, type ForecastPoint, type Profile, type Season, type SimulationView, type SystemConfig, type WeatherMode } from './model';

const Q = 900000, MIN = 60000, DAY = 86400000;
const emptyFlow = { grid: 0, pv: 0, load: 0, battery: 0, ev: 0, batteryTarget: 0, evTarget: 0, requestedBattery: 0, requestedEv: 0, curtailed: 0, phases: [0, 0, 0], safety: 'Startar simulering' };
const emptyEnergy = () => ({ pvWh: 0, importWh: 0, exportWh: 0, loadWh: 0, evWh: 0, billOre: 0 });
export class Simulation {
  view: SimulationView = {
    ready: false, busy: false, error: '', running: true, time: 0, startTime: 0, dayStart: 0,
    speed: 600, season: 'autumn', weatherMode: 'historic', config: { ...DEFAULT_CONFIG },
    weather: { ghi: 0, tilted: 0, cloud: 0, temp: 18, wind: 0, rain: 0, sun: 0.6, azimuth: 0 },
    physical: { batteryWh: 4800, evWh: 31500, batteryW: 0, evW: 0 }, flow: { ...emptyFlow },
    forecast: [], plan: null, solver: null, solveCount: 0, forecastRevision: 0, browserMs: 0, lastPlanTime: 0,
    events: [], history: [], meterAge: 0, meterOffline: false, evConnected: true, cloudUntil: 0, loadUntil: 0,
    energy: emptyEnergy(), selectedAsset: 'home', mode: modes.Arbitrage, trainingSamples: 0, dataset: null, profile: null, departureTime: 0,
    householdLoads: { heatpump: 0, kitchen: 0, ac: 0, sauna: 0, other: 0 }, acOn: false, saunaOn: false,
    policy: 'sourceful', residents: 2, atHome: true, fuseHeat: 0, fuseTripped: false, peakA: 0, baselines: [],
  };
  private client = new PlannerClient();
  private hardwareTimer: ReturnType<typeof setTimeout> | undefined;
  private listener: (view: SimulationView) => void;
  private forecastState: any = null;
  private observations: any[] = [];
  private quarter = { start: 0, seconds: 0, loadWs: 0, pvWs: 0, ghiWs: 0, tempWs: 0, cloudWs: 0, good: true };
  private epoch = 0;
  private nextPlan = 0;
  private planReason = 'Ny körning';
  private cloudStarted = 0;
  private eventId = 0;
  private lastFrame = 0;
  private lastEmit = 0;
  private accumulator = 0;
  private raf = 0;
  private disposed = false;

  constructor(listener: (view: SimulationView) => void) { this.listener = listener; }
  emit() { this.listener({ ...this.view, physical: { ...this.view.physical }, energy: { ...this.view.energy } }); }
  private event(kind: Event['kind'], title: string, detail: string) {
    this.view.events = [{ id: ++this.eventId, time: this.view.time, kind, title, detail }, ...this.view.events].slice(0, 40);
  }
  async init(season: Season = this.view.season, hour = 10) {
    const epoch = ++this.epoch;
    this.client.dispose(); this.client = new PlannerClient();
    if (this.disposed) { this.disposed = false; this.raf = 0; this.lastFrame = 0; }
    this.view = { ...this.view, ready: false, busy: true, error: '', season };
    this.emit();
    try {
      const json = async (file: string) => { const r = await fetch(`${import.meta.env.BASE_URL}data/${file}`); if (!r.ok) throw new Error(`Data saknas: ${file}`); return r.json(); };
      const [dataset, profile] = await Promise.all([json(`${season}.json`), json('household-profile.json')]) as [Dataset, Profile];
      if (epoch !== this.epoch) return;
      const start = Date.parse(dataset.prices[0].time_start);
      const time = start + Math.round(hour * 4) * Q;
      const c = this.view.config;
      this.view = { ...this.view, dataset, profile, time, dayStart: start, startTime: time,
        plan: null, forecast: [], history: [], events: [], solver: null, solveCount: 0, forecastRevision: 0,
        energy: emptyEnergy(), physical: { batteryWh: c.batteryWh * c.startSoc, evWh: c.evWh * c.evStartSoc, batteryW: 0, evW: 0 },
        cloudUntil: 0, loadUntil: 0, meterOffline: false, meterAge: 0, evConnected: true, flow: { ...emptyFlow },
        acOn: false, saunaOn: false, fuseHeat: 0, fuseTripped: false, peakA: 0,
        householdLoads: { heatpump: 0, kitchen: 0, ac: 0, sauna: 0, other: 0 },
        departureTime: start + c.departureHour * 3600000 + (hour >= c.departureHour ? DAY : 0),
      };
      this.forecastState = null; this.observations = []; this.accumulator = 0;
      this.view.baselines = createBaselines(this.view.physical);
      const observations = [];
      // Fourteen days of simulated learning, shaped by the captured household
      // profile and historical weather. No future measurements train the model.
      for (let t = time - 14 * DAY; t < time; t += Q) {
        let load = 0, pv = 0, ghi = 0, temp = 0, cloud = 0;
        for (let i = 0; i < 15; i++) {
          const at = t + (i + 0.5) * MIN;
          const w = weatherAt(dataset, at);
          load += householdPower(profile, at, w, c); pv += pvPower(w, c);
          ghi += w.ghi; temp += w.temp; cloud += w.cloud;
        }
        observations.push(this.observation(t, load / 15, pv / 15, ghi / 15, temp / 15, cloud / 15, true));
      }
      const trained = await this.client.request({ ...this.forecastRequest('update'), state: null, observations });
      if (epoch !== this.epoch) return;
      this.forecastState = trained.state;
      this.view.trainingSamples = observations.length;
      this.view.forecastRevision = trained.model_revision;
      this.resetQuarter(time);
      this.event('system', 'Ditt hem är redo', '14 simulerade träningsdygn med husets mätprofil. Prognoser och planer räknas i Rust / WebAssembly.');
      this.view.ready = true; this.view.busy = false;
      this.updateEnvironment();
      await this.replan('Ny körning');
      if (epoch !== this.epoch || this.disposed) return;
      // Establish the first measured second even if the run starts paused.
      // This is an actual integrated step, so the counters and baselines agree.
      this.step(1);
      if (!this.raf) this.raf = requestAnimationFrame(this.frame);
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.view.error = error instanceof Error ? error.message : String(error);
      this.view.busy = false; this.view.running = false;
    }
    this.emit();
  }
  private forecastConfig() {
    return { pv: { latitude_deg: this.view.dataset!.latitude, longitude_deg: this.view.dataset!.longitude, ac_limit_w: this.view.config.inverterW },
      load: { cold_start_w: 650, max_load_w: 25000, history_days: 28, ready_days: 8 } };
  }
  private forecastRequest(action: string) {
    return { op: 'forecast', version: 1, action, request_id: `demo-${this.epoch}-${this.view.time}-${action}`,
      site_id: 'demo-home', config_revision: 'demo-v1', origin_ms: this.view.time,
      config: this.forecastConfig(), state: this.forecastState };
  }
  private observation(start: number, load: number, pv: number, ghi: number, temp: number, cloud: number, good: boolean) {
    return { valid_start_ms: start, valid_end_ms: start + Q, available_at_ms: start + Q,
      household_load_w: good ? load : null, pv_available_w: good ? pv : null,
      load_quality: good ? 'good' : 'missing', pv_quality: good ? 'good' : 'missing',
      ghi_w_m2: ghi, temp_c: temp, cloud_pct: cloud, weather_available_at_ms: start + Q,
      ...civil(start), home: this.view.atHome };
  }
  private resetQuarter(start: number) { this.quarter = { start, seconds: 0, loadWs: 0, pvWs: 0, ghiWs: 0, tempWs: 0, cloudWs: 0, good: true }; }
  async replan(reason: string) {
    if (!this.view.ready || this.view.busy || this.disposed) return;
    const epoch = this.epoch;
    this.view.busy = true; this.emit();
    try {
      if (this.observations.length) {
        const update = await this.client.request({ ...this.forecastRequest('update'), observations: this.observations });
        if (epoch !== this.epoch) return;
        this.forecastState = update.state; this.view.forecastRevision = update.model_revision;
        this.observations = [];
      }
      const horizon: any[] = [];
      let t = this.view.time;
      const end = t + DAY;
      while (t < end) {
        const next = Math.min(Math.floor(t / Q) * Q + Q, end);
        const w = weatherAt(this.view.dataset!, (t + next) / 2, this.view.weatherMode);
        // A deliberately imperfect scenario forecast, NOT an archived forecast
        // run. The cloud shock is only known after a 90 s detection delay.
        const bias = 1 + 0.10 * Math.sin(t / 3400000 + 1.7);
        const cloudKnown = this.view.time >= this.cloudStarted + 90000 && this.cloudStarted > 0;
        const cloud = cloudKnown && t < this.view.cloudUntil ? 0.22 : 1;
        horizon.push({ valid_start_ms: t, valid_end_ms: next, ...civil(t), home: this.view.atHome,
          ghi_w_m2: w.ghi * bias * cloud, cloud_pct: cloud < 1 ? 95 : w.cloud,
          temp_c: w.temp, weather_available_at_ms: this.view.time });
        t = next;
      }
      const prediction = await this.client.request({ ...this.forecastRequest('predict'), horizon });
      if (epoch !== this.epoch) return;
      const forecast: ForecastPoint[] = prediction.predictions.map((p: any, i: number) => {
        const weather = weatherAt(this.view.dataset!, (p.valid_start_ms + p.valid_end_ms) / 2, this.view.weatherMode);
        const pv = p.pv?.point_w ?? pvPower(weather, this.view.config);
        const factor = 0.15 + 0.85 * this.occupancyFactor();
        const extra = (p.valid_start_ms < this.view.loadUntil ? 2400 : 0) + (this.view.acOn ? 1500 : 0) + (this.view.saunaOn ? 6000 : 0);
        const load = (p.load?.point_w ?? 650) * factor + extra;
        return { time: p.valid_start_ms, end: p.valid_end_ms, pv, load,
          lowerPv: p.pv?.lower_w ?? pv * 0.6, upperPv: p.pv?.upper_w ?? pv * 1.4,
          lowerLoad: (p.load?.lower_w ?? 520) * factor + extra, upperLoad: (p.load?.upper_w ?? 780) * factor + extra,
          quality: p.pv?.known ? p.pv.quality : 'physics_prior', ...priceAt(this.view.dataset!, horizon[i].valid_start_ms, this.view.config) };
      });
      const c = this.view.config;
      const target = c.evWh * c.evTargetSoc;
      const deadlineIndex = forecast.findIndex(p => p.end >= this.view.departureTime);
      const request = { schema_version: 1, request_id: `plan-${epoch}-${this.view.time}`,
        settings: { mode: this.view.mode, time_limit_s: 0.25, min_arbitrage_spread_ore_kwh: 8 },
        slots: forecast.map(p => ({ start_ms: p.time, len_min: (p.end - p.time) / MIN, confidence: 1,
          price_ore: p.buy, spot_ore: p.spot, pv_w: -p.pv, load_w: p.load,
          max_import_w: c.fuseA * 230 * 3, max_export_w: c.fuseA * 230 * 3 })),
        storages: [{ id: 'battery', capacity_wh: c.batteryWh, initial_energy_wh: this.view.physical.batteryWh,
          min_energy_wh: c.batteryWh * 0.1, max_energy_wh: c.batteryWh * 0.95,
          max_charge_w: c.batteryW, max_discharge_w: c.batteryW, charge_efficiency: efficiency.charge,
          discharge_efficiency: efficiency.discharge, terminal_price_ore_kwh: Math.max(0, forecast.reduce((sum, p) => sum + p.buy, 0) / forecast.length * 0.7) }],
        flex_loads: this.view.evConnected && this.view.physical.evWh < target - 1 ? [{
          id: 'ev', capacity_wh: c.evWh, initial_energy_wh: this.view.physical.evWh, max_energy_wh: c.evWh,
          target_energy_wh: target, target_slot: deadlineIndex, charge_efficiency: efficiency.ev,
          max_charge_w: c.evMaxW, allowed_steps_w: evSteps(c.evMaxW), surplus_only: false, no_storage_to_load: false,
        }] : [],
      };
      const result = await this.client.request(request);
      if (epoch !== this.epoch) return;
      validatePlan(request, result.plan);
      this.view.forecast = forecast; this.view.plan = result.plan; this.view.solver = result.solver;
      this.view.browserMs = result.browserElapsedMs; this.view.solveCount++;
      this.view.lastPlanTime = this.view.time; this.view.error = '';
      this.nextPlan = Math.floor(this.view.time / Q) * Q + Q;
      if (this.cloudStarted > 0 && this.view.time < this.cloudStarted + 90000) this.nextPlan = Math.min(this.nextPlan, Math.ceil((this.cloudStarted + 90000) / MIN) * MIN);
      this.event('plan', `${reason} · plan #${this.view.solveCount}`, `${forecast.length} tidssteg. ${result.solver.solve_ms.toFixed(1)} ms i plannern. Planens energibalans och gränser godkända.`);
      this.updateEnvironment();
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.view.error = error instanceof Error ? error.message : String(error);
      this.view.plan = null;
      this.nextPlan = this.view.time + Q;
      this.event('safety', 'Planen kunde inte användas', `${this.view.error}. Simulerad reservdrift håller styrbara laster av.`);
    } finally {
      if (epoch === this.epoch) { this.view.busy = false; this.emit(); }
    }
  }
  private updateEnvironment() {
    const w = weatherAt(this.view.dataset!, this.view.time, this.view.weatherMode);
    if (this.view.time < this.view.cloudUntil) { w.ghi *= 0.18; w.tilted *= 0.18; w.cloud = 96; }
    this.view.weather = w;
  }
  private step(dt: number) {
    const v = this.view, c = v.config;
    this.updateEnvironment();
    const oven = v.time < v.loadUntil;
    v.householdLoads = splitHousehold(householdPower(v.profile!, v.time, v.weather, c), v.weather, c, oven, v.acOn, v.saunaOn);
    const extra = (oven ? 2400 : 0) + (v.acOn ? 1500 : 0);
    const occupancy = this.occupancyFactor();
    v.householdLoads.kitchen = (v.householdLoads.kitchen - (oven ? 2400 : 0)) * occupancy + (oven ? 2400 : 0); v.householdLoads.other *= occupancy;
    const load = Object.values(v.householdLoads).reduce((sum, w) => sum + w, 0);
    const pv = pvPower(v.weather, c);
    const action = v.plan?.actions.find(a => a.slot_start_ms <= v.time && a.slot_start_ms + a.slot_len_min * MIN > v.time);
    if (v.time >= v.departureTime && v.evConnected) {
      v.evConnected = false;
      const achieved = v.physical.evWh >= c.evWh * c.evTargetSoc - 50;
      this.event(achieved ? 'system' : 'safety', 'Bilen åker', achieved ? 'Laddmålet nått före avresa.' : 'Laddmålet missades. Se körningens händelser och tillgänglig laddeffekt.');
      this.nextPlan = Math.ceil((v.time + 1) / MIN) * MIN;
    }
    v.meterAge = v.meterOffline ? v.meterAge + dt : 0;
    // Fast tracking around the slow plan, followed by per-phase and energy
    // guards. A weather/load error becomes a measured grid error immediately.
    const plannedEv = v.policy === 'sourceful' ? action?.flex_power_w?.ev ?? 0 : c.evMaxW;
    const requestedBattery = v.policy === 'self-consumption' ? pv - load - (v.evConnected ? v.physical.evW : 0)
      : v.policy === 'unmanaged' ? 0 : action ? action.grid_w - load + pv - plannedEv : 0;
    const result = controlStep(v.physical, c, { dt, load, pv, requestedBattery,
      requestedEv: plannedEv, meterAge: v.meterAge, evConnected: v.evConnected, extraSinglePhaseLoad: extra,
      loadBalancing: v.policy === 'sourceful', balancedHouseLoad: v.saunaOn ? 6000 : 0 });
    if (!v.fuseTripped) {
      v.peakA = Math.max(v.peakA, ...result.flow.phases.map(Math.abs));
      const fuse = fuseStep(v.fuseHeat, result.flow.phases, c.fuseA, dt); v.fuseHeat = fuse.heat;
      if (fuse.tripped) { v.fuseTripped = true; this.event('safety', 'Säkringen löste ut', 'Den modellerade överlasten öppnade anslutningen. Välj lastbalansering eller minska lasten, och återställ säkringen.'); }
    }
    if (v.fuseTripped) {
      v.physical = { ...v.physical, batteryW: 0, evW: 0 };
      v.flow = { ...emptyFlow, phases: [0, 0, 0], safety: 'Strömlöst · säkringen har löst ut' };
      v.householdLoads = { heatpump: 0, ac: 0, kitchen: 0, sauna: 0, other: 0 };
    } else { v.physical = result.state; v.flow = result.flow; }
    const hours = dt / 3600;
    const price = priceAt(v.dataset!, v.time, c);
    v.baselines = v.baselines.map(b => advanceBaseline(b, c, { dt, load, pv, evConnected: v.evConnected,
      singlePhase: extra, balanced: v.saunaOn ? 6000 : 0, buy: price.buy, spot: price.spot }));
    v.energy.pvWh += -v.flow.pv * hours; v.energy.importWh += Math.max(0, v.flow.grid) * hours;
    v.energy.exportWh += Math.max(0, -v.flow.grid) * hours; v.energy.loadWh += v.flow.load * hours;
    v.energy.evWh += v.flow.ev * hours;
    v.energy.billOre += (Math.max(0, v.flow.grid) * price.buy - Math.max(0, -v.flow.grid) * price.spot) * hours / 1000;
    const q = this.quarter;
    // Remove known manual additions and occupancy scaling before learning the
    // base profile, then add their known intent to the next forecast.
    const knownExtra = (oven ? 2400 : 0) + (v.acOn ? 1500 : 0) + (v.saunaOn ? 6000 : 0);
    const learnedLoad = (v.flow.load - knownExtra) / (0.15 + 0.85 * occupancy);
    q.seconds += dt; q.loadWs += Math.max(0, learnedLoad) * dt; q.pvWs += -v.flow.pv * dt;
    q.ghiWs += v.weather.ghi * dt; q.tempWs += v.weather.temp * dt; q.cloudWs += v.weather.cloud * dt;
    q.good &&= !v.fuseTripped && v.meterAge <= 10 && v.flow.curtailed < 1;
    v.time += dt * 1000;
    if (v.time >= q.start + Q) {
      this.observations.push(this.observation(q.start, q.loadWs / q.seconds, q.pvWs / q.seconds, q.ghiWs / q.seconds,
        q.tempWs / q.seconds, q.cloudWs / q.seconds, q.good && Math.abs(q.seconds - 900) < 0.01));
      this.resetQuarter(q.start + Q);
    }
    if (v.time % MIN < dt * 1000) {
      const f = v.forecast.find(p => p.time <= v.time - 1 && p.end > v.time - 1);
      v.history = [...v.history, { time: v.time, pv: -v.flow.pv, load, grid: v.flow.grid, battery: v.flow.battery,
        ev: v.flow.ev, soc: v.physical.batteryWh / c.batteryWh, forecastPv: f?.pv ?? 0, forecastLoad: f?.load ?? 0 }].slice(-1441);
    }
    if (v.time >= v.startTime + DAY) {
      v.running = false;
      this.event('system', 'Ett dygn klart', 'Energiräknarna visar den här körningen. Starta om för att prova ett nytt scenario.');
    }
  }
  private frame = (now: number) => {
    if (this.disposed) return;
    const elapsed = this.lastFrame ? Math.min(0.25, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    if (this.view.ready && this.view.running && !this.view.busy) {
      this.accumulator += elapsed * this.view.speed;
      let count = 0;
      while (this.accumulator >= 1 && count++ < 600 && !this.view.busy && this.view.running) {
        if (this.view.time >= this.nextPlan) { void this.replan(this.planReason); this.planReason = 'Ny kvart'; break; }
        const untilMinute = 60 - (this.view.time / 1000) % 60;
        const dt = Math.min(this.view.config.resolutionS, Math.floor(this.accumulator), untilMinute);
        this.step(dt); this.accumulator -= dt;
      }
    }
    if (now - this.lastEmit > 120) { this.lastEmit = now; this.emit(); }
    this.raf = requestAnimationFrame(this.frame);
  };
  private occupancyFactor() { return this.view.atHome ? 0.6 + this.view.residents * 0.2 : 0.48; }
  setOccupancy(residents: number, atHome: boolean) {
    this.view.residents = clamp(residents, 0, 6); this.view.atHome = atHome;
    this.event('load', atHome ? `${residents} personer hemma` : 'Huset är tomt', 'En modellfaktor ändrar kök och övrig hushållslast. Värme och kyl följer sina egna inställningar.');
    this.queuePlan('Närvaron ändrades'); this.emit();
  }
  setPolicy(policy: ControlPolicy) {
    this.view.policy = policy;
    this.event('system', 'Styrningen ändrades', policy === 'sourceful' ? 'Energyplan med återkoppling och lastbalansering.' : policy === 'self-consumption' ? 'Växelriktaren balanserar egenanvändning. Bilen laddar direkt, utan gemensam lastbalansering.' : 'Bilen laddar direkt med full tillgänglig effekt. Batteriet vilar. Ingen lastbalansering.');
    this.queuePlan('Nytt styrsätt'); this.emit();
  }
  resetFuse() { this.view.fuseTripped = false; this.view.fuseHeat = 0; this.event('safety', 'Säkringen återställd', 'Anslutningen är tillbaka. Kvarvarande överlast kan lösa ut den igen.'); this.emit(); }
  stressTest() { this.view.loadUntil = this.view.time + 30 * MIN; this.view.saunaOn = true; this.view.acOn = true; this.view.evConnected = true;
    this.event('load', 'Belastningsprov startat', 'Ugn, bastu, AC och ansluten bil. Följ fasströmmar och säkringens värme.'); this.queuePlan('Belastningsprov'); this.emit(); }
  changeHardware(patch: Partial<SystemConfig>) {
    this.view.config = { ...this.view.config, ...patch }; this.view.ready = false; this.emit();
    clearTimeout(this.hardwareTimer);
    this.hardwareTimer = setTimeout(() => void this.init(this.view.season, (this.view.startTime - this.view.dayStart) / 3600000), 350);
  }
  toggleRunning() { this.view.running = !this.view.running; this.emit(); }
  setSpeed(speed: number) { this.view.speed = speed; this.accumulator = 0; this.emit(); }
  selectAsset(asset: Asset) { this.view.selectedAsset = asset; this.emit(); }
  setMode(mode: string) { this.view.mode = mode; this.queuePlan('Nytt styrmål'); }
  setWeather(mode: WeatherMode) { this.view.weatherMode = mode; this.view.cloudUntil = 0; this.updateEnvironment(); this.queuePlan('Vädret ändrades'); this.emit(); }
  private queuePlan(reason: string) {
    this.planReason = reason; this.nextPlan = Math.ceil(this.view.time / MIN) * MIN;
    if (this.nextPlan === this.view.time) void this.replan(reason);
  }
  injectCloud() {
    this.cloudStarted = this.view.time; this.view.cloudUntil = this.view.time + 45 * MIN;
    this.updateEnvironment();
    this.event('weather', 'Ett moln drar in', 'Solinstrålningen faller 82 % i 45 minuter. Styrloopen reagerar direkt; prognosen får avvikelsen efter 90 sekunder.');
    this.nextPlan = Math.min(this.nextPlan, Math.ceil((this.view.time + 90000) / MIN) * MIN);
    this.planReason = 'Solprognosen korrigerad'; this.emit();
  }
  injectLoad() { this.view.loadUntil = this.view.time + 30 * MIN; this.event('load', 'Ugnen slås på', '+2,4 kW på fas L1 i 30 minuter. Fasgränsen prövas i varje styrsteg.'); this.queuePlan('Lasten ökade'); this.emit(); }
  toggleAppliance(appliance: 'ac' | 'sauna') {
    if (appliance === 'ac') this.view.acOn = !this.view.acOn;
    else this.view.saunaOn = !this.view.saunaOn;
    const on = appliance === 'ac' ? this.view.acOn : this.view.saunaOn;
    this.event('load', `${appliance === 'ac' ? 'AC' : 'Bastun'} ${on ? 'slås på' : 'stängs av'}`, `${appliance === 'ac' ? '1,5 kW enfas' : '6 kW trefas'}. Styrloopen balanserar lasten, kommande mätkvartar uppdaterar prognosen.`);
    this.queuePlan('Husets behov ändrades'); this.emit();
  }
  toggleMeter() {
    this.view.meterOffline = !this.view.meterOffline;
    if (!this.view.meterOffline) this.view.meterAge = 0;
    this.event('safety', this.view.meterOffline ? 'P1-signalen försvann' : 'P1 är tillbaka', this.view.meterOffline ? 'Efter 10 sekunder stoppar demovakten nya styrkommandon. Enheterna går mot noll med sin modellerade svarstid.' : 'Färska mätningar tillåter styrning igen.');
    this.emit();
  }
  toggleEv() { this.view.evConnected = !this.view.evConnected; this.event('system', this.view.evConnected ? 'Bilen ansluten' : 'Bilen urkopplad', 'Laddbehovet ändrar nästa plan.'); this.queuePlan('Bilens anslutning ändrad'); this.emit(); }
  updateConfig(patch: Partial<SystemConfig>) { this.view.config = { ...this.view.config, ...patch }; void this.init(this.view.season, (this.view.startTime - this.view.dayStart) / 3600000); }
  restart(hour = 10) { return this.init(this.view.season, clamp(hour, 0, 23.75)); }
  exportRun() {
    const data = { schemaVersion: 1, kind: 'simulated-run', engine: 'Energyplan 0.2.1 WebAssembly',
      scenario: this.view.season, startedAt: this.view.startTime, endedAt: this.view.time, config: this.view.config,
      sources: { weather: this.view.dataset?.weatherUrl, price: this.view.dataset?.priceUrls, household: 'FTW aggregate quarter-hour template' },
      energy: this.view.energy, finalState: this.view.physical, currentFlow: this.view.flow, electrical: electricalFlow(this.view),
      householdLoads: this.view.householdLoads, policy: this.view.policy, occupancy: { residents: this.view.residents, atHome: this.view.atHome },
      fuse: { tripped: this.view.fuseTripped, heat: this.view.fuseHeat, peakA: this.view.peakA },
      baselines: this.view.baselines,
      meterAge: this.view.meterAge, meterOffline: this.view.meterOffline,
      forecast: this.view.forecast, forecastRevision: this.view.forecastRevision,
      history: this.view.history, events: this.view.events, plan: this.view.plan, solver: this.view.solver };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `energy-lab-${this.view.season}-${clock(this.view.time).replace(':', '')}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  dispose() { clearTimeout(this.hardwareTimer); this.disposed = true; this.epoch++; cancelAnimationFrame(this.raf); this.client.dispose(); }
}
