// PlausiHinweis.tsx — warnt in Tab Kosten und AVOR direkt bei den Kennzahlen, wenn Mengen oder Einheitspreise nicht stimmen können
// (vorbereiten.ts: falsche Einheit wie mm² statt m², Menge kleiner als ihre Formel, Platzhalter-Preise). «Mengen korrigieren»
// übernimmt die richtigen Mengen gleich hier, wie der Schritt Mengen in «Bauablauf erstellen» (ein Schritt für «Rückgängig»).
import { useMemo, useState } from "react";
import type { SimProjekt } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { mengenBefunde, mengenKorrigieren, fragwuerdigePreise } from "./vorbereiten";
import { begriffeVon } from "./begriffe";
import { fmtZahl } from "./zahlFormat";

export default function PlausiHinweis({ sim, updateSim, preise = false }: {
  sim: SimProjekt;
  /** fehlt ohne Schreibrecht: nur Hinweis, kein Knopf */
  updateSim?: (s: SimProjekt) => void;
  preise?: boolean;
}) {
  const { tasks, stammdaten = LEERE_STAMMDATEN } = sim;
  const mengen = useMemo(() => mengenBefunde(tasks, stammdaten), [tasks, stammdaten]);
  const ohnePreis = useMemo(() => preise ? fragwuerdigePreise(tasks, stammdaten, begriffeVon(sim).preisFraglich) : [], [preise, tasks, stammdaten, sim]);
  const [korrigiertIn, setKorrigiertIn] = useState<string | null>(null); // Simulation, deren Mengen hier korrigiert wurden
  const korrigiert = korrigiertIn === sim.id && !mengen.length;
  if (!mengen.length && !ohnePreis.length && !korrigiert) return null;
  const manuell = mengen.reduce((s, b) => s + b.manuell, 0);
  const korrigieren = () => { updateSim?.({ ...sim, tasks: mengenKorrigieren(tasks, mengen) }); setKorrigiertIn(sim.id); };
  return (
    <>
      {korrigiert && (
        <div role="status" style={{ marginBottom: 12, padding: "6px 10px", border: "1px solid #bfe3c8", background: "#eefaf1", color: "#1e6b34", fontSize: 11, lineHeight: 1.5 }}>
          Mengen korrigiert. Mit ↶ oben rechts machst du es rückgängig.{!sim.autoNachfuehren && " Die Termine im Gantt sind noch die bisherigen."}
        </div>
      )}
      {(mengen.length > 0 || ohnePreis.length > 0) && (
        <div role="note" style={{ marginBottom: 12, padding: "6px 10px", border: "1px solid #f0d9a8", background: "#fff6e3", color: "#7a5a10", fontSize: 11, lineHeight: 1.5 }}>
          {mengen.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px" }}>
              <div style={{ flex: "1 1 220px" }}>
                <b>Mengen prüfen:</b> {mengen.map(b => `${b.bezeichnung} ${fmtZahl(b.alt)} statt ${fmtZahl(b.neu)} ${b.einheit}`).join(", ")}.
                {manuell > 0 && ` Davon ${manuell === 1 ? "1 Wert" : `${manuell} Werte`} von Hand gesetzt.`}
              </div>
              {updateSim && <button className="tc-btn-primary" style={{ flex: "none" }} onClick={korrigieren}
                title="Übernimmt die richtigen Mengen. Einzeln auswählen: Tab Taskmanager → «Optimieren» → «Bauablauf ganz neu erstellen».">Mengen korrigieren</button>}
            </div>
          )}
          {ohnePreis.length > 0 && <div><b>Einheitspreis prüfen</b> (Tab Ressourcen): {ohnePreis.map(p => `${p.bezeichnung || p.kuerzel} ${p.preis === null ? "leer" : `${p.preis} CHF`}`).join(", ")}.</div>}
        </div>
      )}
    </>
  );
}
