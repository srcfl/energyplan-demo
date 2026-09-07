import { useState } from 'react';
import { clock, kw, type SimulationView } from './model';
import { priceAt } from './environment';

const W = 940, H = 184, L = 42, R = 12, T = 10, B = 30;
export function PlanChart({ view, priceOnly = false }: { view: SimulationView; priceOnly?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const start = view.startTime || 0, end = start + 86400000;
  const all = view.forecast.filter(p => p.time < end);
  const maximum = priceOnly ? Math.max(150, ...all.map(p => p.spot)) : Math.max(8000, ...all.map(p => Math.max(p.pv, p.load)), ...view.history.map(p => Math.max(p.pv, p.load, p.ev)), ...view.plan?.actions.map(p => p.flex_power_w?.ev ?? 0) ?? [0]);
  const minimum = priceOnly ? Math.min(0, ...all.map(p => p.spot)) : -Math.max(2000, ...view.plan?.actions.map(p => Math.max(0, -p.battery_w)) ?? [2000]);
  const x = (time: number) => L + (time - start) / (end - start) * (W - L - R);
  const y = (v: number) => T + (maximum - v) / (maximum - minimum) * (H - T - B);
  const line = (points: { time: number; value: number }[]) => points.map((p, i) => `${i ? 'L' : 'M'}${x(p.time).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ');
  const area = (points: { time: number; value: number }[]) => points.length ? `${line(points)} L${x(points.at(-1)!.time)},${y(0)} L${x(points[0].time)},${y(0)}Z` : '';
  const actual = view.history;
  const plan = view.policy === 'sourceful' ? view.plan?.actions.filter(a => a.slot_start_ms < end) ?? [] : [];
  const hoverTime = hover === null ? null : start + clampUnit((hover - L) / (W - L - R)) * 86400000;
  const fp = hoverTime === null ? null : all.find(p => p.time <= hoverTime && p.end > hoverTime);
  const hp = hoverTime === null ? null : actual.find(p => Math.abs(p.time - hoverTime) < 60000);
  return <div className="chart-wrap" onMouseLeave={() => setHover(null)}>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="plan-chart" role="img" aria-label={priceOnly ? 'Historiskt spotpris i öre per kilowattimme' : 'Dygnsplan: sol och huslast, batteri och elbil. Streckat visar prognos, heldraget visar körningen.'}
      onMouseMove={e => { const bounds = e.currentTarget.getBoundingClientRect(); setHover((e.clientX - bounds.left) / bounds.width * W); }}>
      <defs><linearGradient id="solar-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#edc571" stopOpacity=".16" /><stop offset="100%" stopColor="#edc571" stopOpacity=".015" /></linearGradient>
        <clipPath id="chart-bounds"><rect x={L} y={0} width={W - L - R} height={H - B} /></clipPath></defs>
      {[0, 0.25, 0.5, 0.75, 1].map(f => { const val = minimum + (maximum - minimum) * f; return <g key={f}><line x1={L} x2={W - R} y1={y(val)} y2={y(val)} stroke="#ffffff" strokeOpacity=".065" strokeDasharray={f === 0 ? undefined : '3 5'} /><text x={L - 10} y={y(val) + 3} textAnchor="end">{priceOnly ? Math.round(val) : (val / 1000).toFixed(0)}</text></g>; })}
      <text x={L - 10} y={T - 2} textAnchor="end" className="chart-unit">{priceOnly ? 'öre' : 'kW'}</text>
      {Array.from({ length: 7 }, (_, i) => start + i * 4 * 3600000).map(t => <text key={t} x={x(t)} y={H - 7} textAnchor="middle">{clock(t)}</text>)}
      <g clipPath="url(#chart-bounds)">
        <rect x={L} y={T} width={Math.max(0, x(view.time) - L)} height={H - T - B} fill="#fff" fillOpacity=".018" />
        {priceOnly ? <>{Array.from({ length: 96 }, (_, i) => { const t = start + i * 900000; let price = 0; try { price = view.dataset ? priceAt(view.dataset, t, view.config).spot : 0; } catch { return null; } const yy = Math.min(y(price), y(0)); return <rect key={i} x={x(t) + 1} y={yy} width={(W - L - R) / 96 - 2} height={Math.max(1, Math.abs(y(0) - y(price)))} fill={price < 0 ? '#9bcba5' : price > maximum * 0.7 ? '#e5aa79' : '#abc477'} opacity={t < view.time ? 0.35 : 0.85} rx="1" />; })}</> : <>
          <path d={area(all.map(p => ({ time: p.time, value: p.pv })))} fill="url(#solar-fill)" />
          {all.length > 0 && <path d={`${line(all.map(p => ({ time: p.time, value: p.upperPv })))} ${[...all].reverse().map(p => `L${x(p.time)},${y(p.lowerPv)}`).join(' ')} Z`} fill="#edc571" fillOpacity=".05" />}
          <path d={line(all.map(p => ({ time: p.time, value: p.pv })))} fill="none" stroke="#edc571" strokeWidth="2" strokeDasharray="5 5" />
          <path d={line(all.map(p => ({ time: p.time, value: p.load })))} fill="none" stroke="#d9ded2" strokeWidth="1.4" strokeDasharray="4 5" opacity=".8" />
          <path d={line(plan.flatMap(p => [{ time: p.slot_start_ms, value: p.battery_w }, { time: p.slot_start_ms + p.slot_len_min * 60000, value: p.battery_w }]))} fill="none" stroke="#90bde0" strokeWidth="1.35" strokeDasharray="3 3" opacity=".78" />
          <path d={line(plan.flatMap(p => [{ time: p.slot_start_ms, value: p.flex_power_w?.ev ?? 0 }, { time: p.slot_start_ms + p.slot_len_min * 60000, value: p.flex_power_w?.ev ?? 0 }]))} fill="none" stroke="#b399d6" strokeWidth="1.5" strokeDasharray="3 3" opacity=".85" />
          <path d={line(actual.map(p => ({ time: p.time, value: p.pv })))} fill="none" stroke="#f5d58f" strokeWidth="2.5" />
          <path d={line(actual.map(p => ({ time: p.time, value: p.load })))} fill="none" stroke="#e2e6dc" strokeWidth="1.8" />
          <path d={line(actual.map(p => ({ time: p.time, value: p.battery })))} fill="none" stroke="#90bde0" strokeWidth="2" />
          <path d={line(actual.map(p => ({ time: p.time, value: p.ev })))} fill="none" stroke="#b399d6" strokeWidth="2" />
        </>}
        <line x1={x(view.time)} x2={x(view.time)} y1={T} y2={H - B} stroke="#d5fa66" strokeWidth="1" />
        <circle cx={x(view.time)} cy={T + 2} r="3" fill="#d5fa66" />
        {hover !== null && <line x1={hover} x2={hover} y1={T} y2={H - B} stroke="#fff" strokeOpacity=".4" />}
      </g>
    </svg>
    {hoverTime !== null && <div className="chart-tooltip" style={{ left: `${clampUnit(hover! / W) * 80 + 5}%` }}><b>{clock(hoverTime)}</b>{priceOnly ? <span>{(() => { try { return view.dataset ? `${priceAt(view.dataset, hoverTime, view.config).spot.toFixed(1)} öre/kWh` : '—'; } catch { return 'Data saknas'; } })()}</span> : <><span>Sol {kw(hp?.pv ?? fp?.pv ?? 0)} kW</span><span>Hus {kw(hp?.load ?? fp?.load ?? 0)} kW</span><small>{hp ? 'Simulerat utfall' : fp ? 'Prognos' : 'Ingen prognos här'}</small></>}</div>}
  </div>;
}
const clampUnit = (n: number) => Math.max(0, Math.min(1, n));

export function Sparkline({ values, color = '#d5fa66' }: { values: number[]; color?: string }) {
  const points = values.length > 1 ? values : [0, 0];
  const max = Math.max(1, ...points), min = Math.min(0, ...points);
  const d = points.map((v, i) => `${i ? 'L' : 'M'}${i / (points.length - 1) * 100},${27 - (v - min) / (max - min) * 24}`).join(' ');
  return <svg viewBox="0 0 100 30" aria-hidden="true"><path d={d} fill="none" stroke={color} strokeWidth="1.8" /></svg>;
}
