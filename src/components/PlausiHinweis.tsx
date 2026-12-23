// PlausiHinweis.tsx — warnt in Tab Kosten und AVOR direkt bei den Kennzahlen, wenn Mengen oder Einheitspreise nicht stimmen können
// (vorbereiten.ts: falsche Einheit wie mm² statt m², Menge kleiner als ihre Formel, Platzhalter-Preise). Behoben werden Mengen in
// Werkzeuge → «Bauablauf vorbereiten».
import { useMemo } from "react";
import type { SimProjekt } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { mengenBefunde, fragwuerdigePreise } from "./vorbereiten";
import { begriffeVon } from "./begriffe";
import { fmtZahl } from "./zahlFormat";

export default function PlausiHinweis({ sim, preise = false }: { sim: SimProjekt; preise?: boolean }) {
  const { tasks, stammdaten = LEERE_STAMMDATEN } = sim;
  const mengen = useMemo(() => mengenBefunde(tasks, stammdaten), [tasks, stammdaten]);
  const ohnePreis = useMemo(() => preise ? fragwuerdigePreise(tasks, stammdaten, begriffeVon(sim).preisFraglich) : [], [preise, tasks, stammdaten, sim]);
  if (!mengen.length && !ohnePreis.length) return null;
  return (
    <div role="note" style={{ marginBottom: 12, padding: "6px 10px", border: "1px solid #f0d9a8", background: "#fff6e3", color: "#7a5a10", fontSize: 11, lineHeight: 1.5 }}>
      {mengen.length > 0 && <div><b>Mengen prüfen:</b> {mengen.map(b => `${b.bezeichnung} ${fmtZahl(b.alt)} statt ${fmtZahl(b.neu)} ${b.einheit}`).join(", ")}. Beheben im Tab Bauteile → Werkzeuge → «Bauablauf vorbereiten».</div>}
      {ohnePreis.length > 0 && <div><b>Einheitspreis prüfen</b> (Tab Ressourcen): {ohnePreis.map(p => `${p.bezeichnung || p.kuerzel} ${p.preis === null ? "leer" : `${p.preis} CHF`}`).join(", ")}.</div>}
    </div>
  );
}
