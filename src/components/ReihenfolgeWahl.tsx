// ReihenfolgeWahl.tsx — Dialog «Auslastung optimieren»: wählt, wer zuerst Personal bekommt, und zeigt zu jeder Reihenfolge gleich
// Bauende und Auslastung. Gerechnet wird im Hintergrund (optimierLauf.ts) — sonst sieht man nicht, dass eine andere Reihenfolge
// Wochen spart.
import { useEffect, useState } from "react";
import type { SimProjekt, GruppenReihenfolge } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { optimiereImHintergrund } from "./optimierLauf";
import type { OptimierReihenfolge } from "./auslastungOptimieren";
import { durchschnittlicheAuslastung } from "./kranHelpers";
import { begriffeVon } from "./begriffe";
import { fmtZahl } from "./zahlFormat";

const WAHL: [OptimierReihenfolge, string, string][] = [
  ["gruppen", "Nach Gruppen", "Zuerst nach den Gruppen des Gantts (z.B. Etappe, Geschoss) und der Bauteilart (z.B. Boden → Wände → Stützen → Decken) in der Reihenfolge aus Tab Bauablauf, bei Gleichstand der kritische Pfad — weich: hat die vordere Gruppe gerade keine Arbeit, geht das Personal zur nächsten"],
  ["kritischerPfad", "Kritischer Pfad", "Wenn mehrere Arbeiten möglich sind, bekommen zuerst die Tasks mit der längsten Restkette (meiste Arbeit danach) das Personal — kürzestes Bauprogramm"],
  ["startdatum", "Startdatum", "Wenn mehrere Arbeiten möglich sind, bekommen die Tasks mit dem frühesten aktuellen Start zuerst das Personal (bei gleichem Datum die Gantt-Reihenfolge) — z.B. wenn das Gantt nach Etappen statt nach Datum aufgebaut ist"],
  ["gantt", "Gantt-Reihenfolge", "Wenn mehrere Arbeiten möglich sind, bekommen die Tasks in der Reihenfolge des Gantts das Personal — geordnetes Arbeiten, z.B. Achse für Achse"],
];

interface Props {
  sim: SimProjekt; gruppen: GruppenReihenfolge; luecken: boolean; abBeginn: boolean; maxUeberstundenMin: number;
  reihenfolge: OptimierReihenfolge; onWahl: (r: OptimierReihenfolge) => void; stil: (aktiv: boolean) => React.CSSProperties;
}
interface Ergebnis { ende: string; auslastung: number | null }

export default function ReihenfolgeWahl({ sim, gruppen, luecken, abBeginn, maxUeberstundenMin, reihenfolge, onWahl, stil }: Props) {
  // gilt nur für genau diese Eingaben — nach einer Änderung wird neu gerechnet
  const [stand, setStand] = useState<{ sim: SimProjekt; schluessel: string; werte: Partial<Record<OptimierReihenfolge, Ergebnis>> } | null>(null);
  const schluessel = JSON.stringify([gruppen, luecken, abBeginn, maxUeberstundenMin]);
  const werte = stand && stand.sim === sim && stand.schluessel === schluessel ? stand.werte : {};

  useEffect(() => {
    const abbruch = new AbortController();
    const [g, l, ab, max] = JSON.parse(schluessel) as [GruppenReihenfolge, boolean, boolean, number];
    const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kalender = sim.kalender ?? LEERER_KALENDER, kraene = sim.kraene ?? [];
    const fertig: Partial<Record<OptimierReihenfolge, Ergebnis>> = {};
    for (const [r] of WAHL) void (async () => {
      const e = await optimiereImHintergrund({ tasks: sim.tasks, stammdaten, kalender, einheit: sim.zeiteinheit ?? "tage", simEinheit: sim.zeiteinheit, kraene,
        reihenfolge: r, luecken: l, optionen: { gruppen: g, abBeginn: ab, baubeginn: sim.baubeginn, maxUeberstundenMin: max, unternehmer: sim.unternehmerPersonal, kranfundament: begriffeVon(sim).kranfundament } }, abbruch.signal);
      if (!e || abbruch.signal.aborted || e.abgebrochen) return;
      fertig[r] = { ende: e.tasks.reduce((m, t) => !t.isGroup && t.end > m ? t.end : m, ""),
        auslastung: durchschnittlicheAuslastung(e.tasks, kraene, stammdaten, kalender, sim.unternehmerPersonal) };
      setStand({ sim, schluessel, werte: { ...fertig } });
    })();
    return () => abbruch.abort();
  }, [sim, schluessel]);

  const alle = Object.values(werte);
  const frueh = alle.length === WAHL.length && new Set(alle.map(w => w.ende)).size > 1 ? alle.map(w => w.ende).sort()[0] : "";
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
      {WAHL.map(([r, label, title]) => {
        const w = werte[r];
        return (
          <button key={r} title={title} aria-pressed={reihenfolge === r} onClick={() => onWahl(r)} style={stil(reihenfolge === r)}>
            {label}
            <div style={{ fontSize: 10, fontWeight: 400, color: w && w.ende === frueh ? "#2e8b57" : "var(--tc-text-3)" }}>
              {w ? `${w.ende.split("-").reverse().join(".")}${w.auslastung == null ? "" : ` · ${fmtZahl(Math.round(w.auslastung * 1000) / 10)} %`}` : "wird gerechnet …"}</div>
          </button>
        );
      })}
    </div>
  );
}
