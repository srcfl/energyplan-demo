import type { CSSProperties, ReactNode } from 'react';
import { Cable, SlidersHorizontal } from 'lucide-react';
import { electricalFlow, amps } from './electrical';
import { kw, type SimulationView } from './model';
import './electrical.css';

function Wire({ d, watts, domain, name }: { d: string; watts: number; domain: 'solar' | 'battery' | 'ac' | 'ev'; name: string }) {
  const active = Math.abs(watts) > 25;
  return <g className={`electrical-wire ${domain} ${active ? 'active' : ''}`}>
    <title>{name}: {kw(watts)} kW</title><path d={d} className="wire-track" />
    {active && <path d={d} className={`wire-motion ${watts < 0 ? 'reverse' : ''}`} style={{ '--wire-seconds': `${Math.max(1.2, 5 - Math.abs(watts) / 2200)}s` } as CSSProperties} />}
  </g>;
}
function Node({ x, y, h = 80, title, kind, children }: { x: number; y: number; h?: number; title: string; kind: string; children: ReactNode }) {
  return <g transform={`translate(${x},${y})`} className={`electrical-node ${kind}`}>
    <rect width="170" height={h} rx="10" /><text x="14" y="24" className="node-name">{title}</text>{children}
  </g>;
}

export function ElectricalDiagram({ view: v, settings }: { view: SimulationView; settings: () => void }) {
  const e = electricalFlow(v), f = v.flow;
  return <section className="electrical-panel" aria-label="Elkoppling, effekt och ström">
    <div className="section-heading"><span><Cable size={17} />Från DC till AC</span><div className="electrical-domains"><span>DC · likström</span><span>AC · växelström</span></div><button className="outline-button" onClick={settings}><SlidersHorizontal size={13} />Spänningar</button></div>
    <div className="electrical-scroll" tabIndex={0} aria-label="Kopplingsschema, skrolla i sidled på liten skärm">
      <svg viewBox="0 0 1120 350" role="img" aria-labelledby="electrical-title electrical-description">
        <title id="electrical-title">Solpaneler och batteri kopplas med DC till Sungrow. Sungrow kopplas med AC till elcentralen.</title>
        <desc id="electrical-description">Elnätet ansluter genom elmätaren till samma elcentral som huslast och Easee. Zap läser bara P1-data. Sol {kw(e.pvDcW)} kilowatt DC. Batteri {kw(e.batteryDcW)} kilowatt DC. Sungrow {kw(e.inverterAcW)} kilowatt AC {e.inverterAcW >= 0 ? 'till' : 'från'} elcentralen. Nätets fasströmmar {e.gridPhaseA.map(amps).join(', ')} ampere. Partiklar visar energiflöde; AC-ström anges som effektivvärde.</desc>
        <rect x="8" y="8" width="528" height="326" rx="14" className="dc-zone" />
        <text x="25" y="29" className="zone-title">TVÅ MPPT-INGÅNGAR + BATTERI</text>
        <Wire d="M 195 100 H 275 V 156 H 357" watts={e.pvStrings[0].watts} domain="solar" name="MPPT 1 → Sungrow, DC" />
        <Wire d="M 195 124 H 253 V 179 H 357" watts={e.pvStrings[1].watts} domain="solar" name="MPPT 2 → Sungrow, DC" />
        <Wire d="M 195 259 H 278 V 204 H 357" watts={-e.batteryDcW} domain="battery" name="Batteri ↔ Sungrow, DC" />
        <Wire d="M 527 171 H 685" watts={e.inverterAcW} domain="ac" name="Sungrow ↔ elcentral, AC" />
        <Wire d="M 916 66 H 879 V 171 H 855" watts={f.grid} domain="ac" name="Elnät → elmätare → elcentral, AC" />
        <Wire d="M 855 171 H 916" watts={f.load} domain="ac" name="Elcentral → huslast, AC" />
        <Wire d="M 855 171 H 879 V 287 H 916" watts={f.ev} domain="ev" name="Elcentral → Easee → bil, AC" />
        <path d="M 879 111 H 867 V 233 H 770 V 261" className="data-wire" />
        <text x="807" y="250" className="data-caption">P1 · endast data</text>
        <text x="606" y="136" textAnchor="middle" className="wire-value">{kw(e.inverterAcW)} kW AC</text>
        <text x="606" y="153" textAnchor="middle" className="wire-caption">{amps(e.inverterA)} A/fas · {e.inverterAcW >= 0 ? '→' : '←'}</text>
        <text x="606" y="200" textAnchor="middle" className="wire-caption">3 × 230 V · 50 Hz</text>
        <Node x={25} y={43} h={110} title="Solpaneler · DC" kind="solar">
          <text x="14" y="48" className="node-power">{kw(e.pvDcW)} kW</text>
          {e.pvStrings.map((p, i) => <text key={i} x="14" y={72 + i * 20} className="node-note">MPPT {i + 1} · {p.volts.toFixed(0)} V · {amps(p.amps)} A</text>)}
        </Node>
        <Node x={25} y={215} h={99} title="Batteri · DC" kind="battery">
          <text x="14" y="48" className="node-power">{kw(e.batteryDcW)} kW · {amps(e.batteryA)} A</text>
          <text x="14" y="70" className="node-note">{v.config.batteryV} V · {Math.abs(e.batteryDcW) < 25 ? 'vilar' : e.batteryDcW > 0 ? '← laddar' : 'ger →'}</text>
          <text x="14" y="87" className="node-note">{Math.round(v.physical.batteryWh / v.config.batteryWh * 100)} % · {v.config.batteryWh / 1000} kWh</text>
        </Node>
        <Node x={357} y={125} h={104} title="Sungrow" kind="inverter">
          <text x="14" y="51" className="node-power">DC ↔ AC</text>
          <text x="14" y="76" className="node-note">Gemensam AC-port</text>
          <text x="14" y="93" className="node-note">Högst {v.config.inverterW / 1000} kW AC</text>
        </Node>
        <text x="357" y="266" className="wire-caption">{e.lossW.toFixed(0)} W schablonförluster</text>
        <text x="357" y="284" className="wire-caption">PV + batteri · ingår i modellen</text>
        <Node x={685} y={137} h={74} title="Elcentral · AC" kind="ac">
          <text x="14" y="47" className="node-note">Samma AC-skena</text>
          <text x="14" y="63" className="node-note">3 × {v.config.fuseA} A huvudsäkring</text>
        </Node>
        <Node x={916} y={18} h={98} title="Elnät / elmätare" kind="ac">
          <text x="14" y="47" className="node-power">{kw(f.grid)} kW {f.grid >= 0 ? 'in' : 'ut'}</text>
          <text x="14" y="69" className="node-note">L1 / L2 / L3 · A</text>
          <text x="14" y="87" className="node-note">{e.gridPhaseA.map(amps).join(' / ')}</text>
        </Node>
        <Node x={916} y={137} h={79} title="Husets laster · AC" kind="ac">
          <text x="14" y="49" className="node-power">{kw(f.load)} kW</text>
          <text x="14" y="68" className="node-note">{amps(Math.max(...e.housePhaseA))} A på högsta fasen</text>
        </Node>
        <Node x={916} y={247} h={87} title="Easee → bil · AC" kind="ev">
          <text x="14" y="48" className="node-power">{kw(f.ev)} kW · {amps(e.evA)} A/fas</text>
          <text x="14" y="70" className="node-note">AC blir DC inne i bilen</text>
        </Node>
        <Node x={685} y={261} h={59} title="Zap → FTW" kind="data">
          <text x="14" y="44" className="node-note">{v.meterOffline ? 'P1-signalen saknas' : 'Mätning och styrning'}</text>
        </Node>
      </svg>
    </div>
    <p className="electrical-note">Partiklar visar energins riktning. A visar beräknad ström: DC per sträng, AC per fas vid effektfaktor 1. Två solsträngar antas dela panelerna lika. Referenser från boxen den 8 september 2026: 443 V / 411 V; 12 paneler per sträng antas. Batteriets {v.config.batteryV} V är ett exempel. Alla strömmar i körningen simuleras.</p>
  </section>;
}
