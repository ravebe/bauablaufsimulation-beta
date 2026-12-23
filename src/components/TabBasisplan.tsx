// TabBasisplan.tsx — Basisplan (Soll) festlegen, ersetzen, löschen und mit dem aktuellen Plan vergleichen.
// Rechnet nichts selbst: siehe basisplan.ts. Die grauen Balken stehen im Gantt, die Ertragslinie im Tab Kosten.
import { useMemo, useState } from "react";
import type { Basisplan, SimProjekt } from "../types";
import { istGruppe, parseDateUniversal } from "../types";
import type { BasisplanArt, BasisplanZeile, Zeitraum } from "./basisplan";
import { abwFarbe, abwText, basisplanErstellen, basisplanUebersicht, basisplanVergleich, spanne } from "./basisplan";
import { StatTile } from "./cockpitCharts";

interface Props {
  sim: SimProjekt | null;
  updateSim: (sim: SimProjekt) => void;
  readOnly: boolean;
  benutzer?: string;
}

type Filter = "alle" | Extract<BasisplanArt, "spaeter" | "frueher" | "neu" | "entfallen">;

const datum = (s: string | undefined) => { const d = s ? parseDateUniversal(s) : null; return d ? d.toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric" }) : "–"; };
const zeitraum = (z: Zeitraum | undefined) => (z ? `${datum(z.start)} – ${datum(z.end)}` : "–");

export default function TabBasisplan({ sim, updateSim, readOnly, benutzer }: Props) {
  const [dialog, setDialog] = useState<"festlegen" | "ersetzen" | "loeschen" | null>(null);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState<Filter>("alle");
  const { tasks, basisplan, kalender } = sim ?? {};
  const zeilen = useMemo(() => (tasks && basisplan ? basisplanVergleich(tasks, basisplan, kalender) : []), [tasks, basisplan, kalender]);
  const u = useMemo(() => basisplanUebersicht(zeilen, kalender), [zeilen, kalender]);

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const blatt = sim.tasks.filter((_, i) => !istGruppe(sim.tasks, i));
  const heute = datum(new Date().toISOString());
  const oeffnen = (d: "festlegen" | "ersetzen") => { setName(`${d === "festlegen" ? "Vertragsprogramm" : "Nachtrag"} ${heute}`); setDialog(d); };
  const speichern = (neu: Basisplan | undefined) => { updateSim({ ...sim, basisplan: neu }); setFilter("alle"); setDialog(null); };
  const festlegen = () => { if (name.trim()) speichern(basisplanErstellen(sim, name, benutzer)); };

  const dialogTitel = dialog === "loeschen" ? "Basisplan löschen?" : dialog === "ersetzen" ? "Basisplan ersetzen?" : "Basisplan festlegen";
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
                value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === "Enter") festlegen(); }} />
            </label>
          )}
          {dialog === "festlegen" && <>Gespeichert werden Termine, Mengen und Ertragsverlauf von <strong>{blatt.length} Tasks</strong> ({zeitraum(spanne(blatt))}). Du kannst danach normal weiterplanen.</>}
          {dialog === "ersetzen" && <>Der bisherige Basisplan «{sim.basisplan?.name}» wird überschrieben. Neues Soll ist der heutige Terminplan, <strong>alle Abweichungen beginnen wieder bei 0</strong>.</>}
          {dialog === "loeschen" && <>Die grauen Balken, die Abweichungen und die Linie im Tab Kosten verschwinden. Dein Terminplan bleibt unverändert. Mit «Rückgängig» holst du den Basisplan zurück.</>}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, padding: "0 18px 16px" }}>
          <button className="tc-btn-secondary" onClick={() => setDialog(null)}>Abbrechen</button>
          {dialog === "loeschen"
            ? <button className="tc-btn-danger" style={{ fontSize: 12, padding: "0 12px" }} autoFocus onClick={() => speichern(undefined)}>Löschen</button>
            : <button className="tc-btn-primary" disabled={!name.trim()} onClick={festlegen}>{dialog === "ersetzen" ? "Ersetzen" : "Festlegen"}</button>}
        </div>
      </div>
    </div>
  );

  if (!sim.basisplan) return (
    <div className="tc-empty" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <div className="tc-empty-title" style={{ fontSize: 15 }}>Noch kein Basisplan festgelegt</div>
      <div style={{ maxWidth: 440, fontSize: 12, lineHeight: 1.55, color: "var(--tc-text-2)" }}>
        Der Basisplan ist eine feste Kopie des heutigen Terminplans, zum Beispiel beim Vertragsabschluss. Danach siehst du bei jedem Task, um wie viele Arbeitstage er sich verschoben hat.
      </div>
      {blatt.length === 0 ? <div style={{ fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen.</div>
        : readOnly ? <div style={{ fontSize: 12, color: "var(--tc-text-2)" }}>Festlegen kann ihn, wer diese Simulation bearbeiten darf.</div>
        : <button className="tc-btn-primary" onClick={() => oeffnen("festlegen")}>Basisplan festlegen …</button>}
      {dialogFenster}
    </div>
  );

  const b = sim.basisplan;
  const filterListe: { key: Filter; label: string; anzahl: number }[] = [
    { key: "alle", label: "Alle", anzahl: u.alle }, { key: "spaeter", label: "Später", anzahl: u.spaeter }, { key: "frueher", label: "Früher", anzahl: u.frueher },
    { key: "neu", label: "Neu", anzahl: u.neu }, { key: "entfallen", label: "Entfallen", anzahl: u.entfallen },
  ];
  const sichtbar = filter === "alle" ? zeilen : zeilen.filter(z => z.art === filter);
  const abwEnde = u.abwEnde === null ? "" : u.abwEnde === 0 ? "wie Basisplan" : `${u.abwEnde > 0 ? "+" : "−"}${Math.abs(u.abwEnde)} Arbeitstag${Math.abs(u.abwEnde) === 1 ? "" : "e"}`;
  const kopf: React.CSSProperties = { position: "sticky", top: 0, background: "#fff", textAlign: "left", padding: "6px 8px", fontSize: 11, fontWeight: 600, color: "#5b6b79", borderBottom: "1px solid var(--tc-border)", zIndex: 1 };
  const zelle = (z: BasisplanZeile): React.CSSProperties => ({ padding: "5px 8px", borderBottom: "1px solid var(--tc-border-light)", background: z.art === "gruppe" ? "#f1f5f8" : undefined, fontWeight: z.art === "gruppe" ? 600 : 400, whiteSpace: "nowrap" });

  return (
    <div style={{ padding: 14, fontSize: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 12 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{b.name}</div>
          <div style={{ fontSize: 11, color: "#5b6b79" }}>Festgelegt am {datum(b.am)}{b.von ? ` von ${b.von}` : ""} · {Object.keys(b.tasks).length} Tasks</div>
        </div>
        {!readOnly && <>
          <button className="tc-btn-secondary" style={{ fontSize: 12, color: "var(--tc-text-2)" }} disabled={blatt.length === 0} onClick={() => oeffnen("ersetzen")}>Ersetzen …</button>
          <button className="tc-btn-secondary" style={{ fontSize: 12, color: "var(--tc-text-2)" }} onClick={() => setDialog("loeschen")}>Löschen …</button>
        </>}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        <StatTile label="Bauende Basisplan" wert={datum(u.sollEnde)} sub="letzter Task im Basisplan" />
        <StatTile label="Bauende aktueller Plan" wert={datum(u.istEnde)} sub={abwEnde} />
        <StatTile label="Verschobene Tasks" title="Tasks des Basisplans, deren Ende heute auf einem anderen Tag liegt" wert={`${u.spaeter + u.frueher} von ${u.imBasisplan}`} sub={`${u.spaeter} später, ${u.frueher} früher`} />
        <StatTile label="Neu / entfallen" title="Neu = im aktuellen Plan, nicht im Basisplan. Entfallen = im Basisplan, heute nicht mehr vorhanden." wert={`${u.neu} / ${u.entfallen}`} sub="Tasks gegenüber dem Basisplan" />
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {filterListe.map(f => (
          <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}
            style={{ height: 26, padding: "0 11px", fontSize: 12, fontFamily: "inherit", cursor: "pointer", borderRadius: 13, border: `1px solid ${filter === f.key ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: filter === f.key ? "var(--tc-blue-light)" : "#fff", color: filter === f.key ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}>{f.label} {f.anzahl}</button>
        ))}
      </div>
      <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontVariantNumeric: "tabular-nums" }}>
        <thead><tr>
          <th style={{ ...kopf, width: 36 }}>Nr.</th><th style={kopf}>Task</th><th style={kopf}>Basisplan</th><th style={kopf}>Aktueller Plan</th>
          <th style={{ ...kopf, textAlign: "right" }} title="Verschiebung des Endes in Arbeitstagen: später +, früher −">Abweichung Ende</th>
        </tr></thead>
        <tbody>
          {sichtbar.map(z => (
            <tr key={`${z.art === "entfallen" ? "weg-" : ""}${z.id}`}>
              <td style={{ ...zelle(z), color: "#5b6b79" }}>{z.nr}</td>
              <td style={{ ...zelle(z), whiteSpace: "normal", paddingLeft: 8 + (filter === "alle" ? (z.ebene - 1) * 12 : 0) }}>{z.name}</td>
              <td style={{ ...zelle(z), color: "#4b5a67" }}>{zeitraum(z.soll)}</td>
              <td style={zelle(z)}>{zeitraum(z.ist)}</td>
              <td style={{ ...zelle(z), textAlign: "right", color: abwFarbe(z) }}>{abwText(z)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sichtbar.length === 0 && <div style={{ padding: 12, color: "#5b6b79" }}>Keine Tasks in dieser Auswahl.</div>}
      <div style={{ marginTop: 10, fontSize: 11, color: "#5b6b79", lineHeight: 1.5 }}>Abweichung in ganzen Arbeitstagen gemäss Kalender. Wochenenden, Feiertage und Ferien zählen nicht.</div>
      {dialogFenster}
    </div>
  );
}
