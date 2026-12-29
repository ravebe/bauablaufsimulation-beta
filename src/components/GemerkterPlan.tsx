// GemerkterPlan.tsx — Tab Soll-Ist, Zeile «Gemerkter Plan»: Name, Kennzahlen, Neu merken, Löschen und der Vergleich mit dem
// heutigen Plan Task für Task. In den Daten heisst er basisplan; gerechnet wird in basisplan.ts.
import { useMemo, useState } from "react";
import type { Basisplan, SimProjekt } from "../types";
import { istGruppe, parseDateUniversal } from "../types";
import type { BasisplanArt, BasisplanZeile, Zeitraum } from "./basisplan";
import { abwFarbe, abwText, basisplanUebersicht, basisplanVergleich, planName } from "./basisplan";
import { planMerken } from "./planMerken";

interface Props {
  sim: SimProjekt & { basisplan: Basisplan };
  updateSim: (sim: SimProjekt) => void;
  readOnly: boolean;
  benutzer?: string;
}

type Filter = "alle" | Extract<BasisplanArt, "spaeter" | "frueher" | "neu" | "entfallen">;

const datum = (s: string | undefined) => { const d = s ? parseDateUniversal(s) : null; return d ? d.toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric" }) : "–"; };
const zeitraum = (z: Zeitraum | undefined) => (z ? `${datum(z.start)} – ${datum(z.end)}` : "–");

export default function GemerkterPlan({ sim, updateSim, readOnly, benutzer }: Props) {
  const [dialog, setDialog] = useState<"ersetzen" | "loeschen" | null>(null);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState<Filter>("alle");
  const { tasks, basisplan, kalender } = sim;
  const zeilen = useMemo(() => basisplanVergleich(tasks, basisplan, kalender), [tasks, basisplan, kalender]);
  const u = useMemo(() => basisplanUebersicht(zeilen, kalender), [zeilen, kalender]);


  const blatt = sim.tasks.filter((_, i) => !istGruppe(sim.tasks, i));
  const speichern = (neu: SimProjekt) => { updateSim(neu); setFilter("alle"); setDialog(null); };
  const merken = () => { if (name.trim()) speichern(planMerken(sim, name, benutzer)); };

  const umbenennen = (feld: HTMLInputElement) => {
    const neu = feld.value.trim();
    if (!neu) feld.value = basisplan.name; else if (neu !== basisplan.name) updateSim({ ...sim, basisplan: { ...basisplan, name: neu } });
  };

  const dialogTitel = dialog === "loeschen" ? "Gemerkten Plan löschen?" : "Heutigen Plan neu merken?";
  const dialogFenster = dialog && (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}
      onClick={() => setDialog(null)} onKeyDown={e => { if (e.key === "Escape") setDialog(null); }}>
      <div role="dialog" aria-label={dialogTitel} style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: "min(420px, 100%)", textAlign: "left", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}
        onClick={e => e.stopPropagation()}>
        <div style={{ padding: "14px 18px", fontSize: 16, fontWeight: 700, color: "var(--tc-text)", borderBottom: "1px solid var(--tc-border-light)" }}>{dialogTitel}</div>
        <div style={{ padding: "14px 18px", fontSize: 12, color: "var(--tc-text-2)", lineHeight: 1.5 }}>
          {dialog !== "loeschen" && (
            <label style={{ display: "block", fontWeight: 600, marginBottom: 12 }}>
              Name
              <input className="tc-input" style={{ display: "block", width: "100%", marginTop: 4, boxSizing: "border-box" }} autoFocus
                value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === "Enter") merken(); }} />
            </label>
          )}
          {dialog === "ersetzen" && <>Der gemerkte Plan «{basisplan.name}» wird überschrieben. Verglichen wird dann mit den {blatt.length} Tasks von heute, <strong>alle Abweichungen beginnen wieder bei 0</strong>.</>}
          {dialog === "loeschen" && <>Die grauen Balken im Gantt, die Abweichungen und die Linie im Tab Kosten verschwinden. Dein Terminplan bleibt unverändert. Mit «Rückgängig» holst du den gemerkten Plan zurück.</>}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, padding: "0 18px 16px" }}>
          <button className="tc-btn-secondary" onClick={() => setDialog(null)}>Abbrechen</button>
          {dialog === "loeschen"
            ? <button className="tc-btn-danger" style={{ fontSize: 12, padding: "0 12px" }} autoFocus onClick={() => speichern({ ...sim, basisplan: undefined })}>Löschen</button>
            : <button className="tc-btn-primary" disabled={!name.trim()} onClick={merken}>Neu merken</button>}
        </div>
      </div>
    </div>
  );

  const b = basisplan;
  const filterListe: { key: Filter; label: string; anzahl: number }[] = [
    { key: "alle", label: "Alle", anzahl: u.alle }, { key: "spaeter", label: "Später", anzahl: u.spaeter }, { key: "frueher", label: "Früher", anzahl: u.frueher },
    { key: "neu", label: "Neu", anzahl: u.neu }, { key: "entfallen", label: "Entfallen", anzahl: u.entfallen },
  ];
  const sichtbar = filter === "alle" ? zeilen : zeilen.filter(z => z.art === filter);
  const abwEnde = u.abwEnde === null ? "" : u.abwEnde === 0 ? "wie gemerkt" : `${u.abwEnde > 0 ? "+" : "−"}${Math.abs(u.abwEnde)} Arbeitstag${Math.abs(u.abwEnde) === 1 ? "" : "e"}`;
  const kopf: React.CSSProperties = { position: "sticky", top: 0, background: "#fff", textAlign: "left", padding: "6px 8px", fontSize: 11, fontWeight: 600, color: "#5b6b79", borderBottom: "1px solid var(--tc-border)", zIndex: 1 };
  const zelle = (z: BasisplanZeile): React.CSSProperties => ({ padding: "5px 8px", borderBottom: "1px solid var(--tc-border-light)", background: z.art === "gruppe" ? "#f1f5f8" : undefined, fontWeight: z.art === "gruppe" ? 600 : 400, whiteSpace: "nowrap" });

  return (
    <div style={{ padding: "12px 0", fontSize: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 12 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          {readOnly ? <div style={{ fontSize: 14, fontWeight: 600 }}>{b.name}</div>
            : <input key={b.name} className="tc-input" aria-label="Name des gemerkten Plans" title="Name ändern" defaultValue={b.name} style={{ width: "100%", maxWidth: 280, boxSizing: "border-box", fontWeight: 600, marginBottom: 3 }}
                onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={e => umbenennen(e.currentTarget)} />}
          <div style={{ fontSize: 11, color: "#5b6b79" }}>Gemerkt am {datum(b.am)}{b.von ? ` von ${b.von}` : ""} · {Object.keys(b.tasks).length} Tasks</div>
        </div>
        {!readOnly && <>
          <button className="tc-btn-secondary" style={{ fontSize: 12, minHeight: 36, color: "var(--tc-text-2)" }} disabled={blatt.length === 0} onClick={() => { setName(planName()); setDialog("ersetzen"); }}>Neu merken …</button>
          <button className="tc-btn-secondary" style={{ fontSize: 12, minHeight: 36, color: "var(--tc-text-2)" }} onClick={() => setDialog("loeschen")}>Löschen …</button>
        </>}
      </div>
      <div style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}>
        Bauende damals <strong>{datum(u.sollEnde)}</strong>, im heutigen Plan <strong>{datum(u.istEnde)}</strong>{abwEnde && ` (${abwEnde})`}. {u.spaeter + u.frueher} von {u.imBasisplan} Tasks verschoben.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {filterListe.map(f => (
          <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}
            style={{ height: 32, padding: "0 12px", fontSize: 12, fontFamily: "inherit", cursor: "pointer", borderRadius: 16, border: `1px solid ${filter === f.key ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: filter === f.key ? "var(--tc-blue-light)" : "#fff", color: filter === f.key ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}>{f.label} {f.anzahl}</button>
        ))}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontVariantNumeric: "tabular-nums" }}>
        <thead><tr>
          <th style={{ ...kopf, width: 36 }}>Nr.</th><th style={kopf}>Task</th><th style={kopf}>Ende gemerkt</th><th style={kopf}>Ende heute</th>
          <th style={{ ...kopf, textAlign: "right" }} title="Verschiebung des Endes in Arbeitstagen: später +, früher −">Abw.</th>
        </tr></thead>
        <tbody>
          {sichtbar.map(z => (
            <tr key={`${z.art === "entfallen" ? "weg-" : ""}${z.id}`}>
              <td style={{ ...zelle(z), color: "#5b6b79" }}>{z.nr}</td>
              <td style={{ ...zelle(z), whiteSpace: "normal", paddingLeft: 8 + (filter === "alle" ? (z.ebene - 1) * 12 : 0) }}>{z.name}</td>
              <td style={{ ...zelle(z), color: "#4b5a67" }} title={zeitraum(z.soll)}>{datum(z.soll?.end)}</td>
              <td style={zelle(z)} title={zeitraum(z.ist)}>{datum(z.ist?.end)}</td>
              <td style={{ ...zelle(z), textAlign: "right", color: abwFarbe(z) }}>{abwText(z)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {sichtbar.length === 0 && <div style={{ padding: 12, color: "#5b6b79" }}>Keine Tasks in dieser Auswahl.</div>}
      <div style={{ marginTop: 10, fontSize: 11, color: "#5b6b79", lineHeight: 1.5 }}>Abweichung in ganzen Arbeitstagen gemäss Kalender. Wochenenden, Feiertage und Ferien zählen nicht.</div>
      {dialogFenster}
    </div>
  );
}
