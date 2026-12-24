// ModellwechselDialog.tsx — Bericht vor dem Wechsel einer Modellversion: was mit den Bauteilen, Mengen, Dauern und Kosten geschieht.
// Erst «Übernehmen» ändert die Simulation. Ablauf und Zustände: useModellwechsel.ts, Rechnung: modellwechselBericht.ts.
import { useEffect, useState } from "react";
import type { Modellwechsel } from "../hooks/useModellwechsel";
import type { Schritt, Wechselplan } from "./modellwechselAblauf";
import type { Betrag, PruefGruppe, TaskAenderung } from "./modellwechselBericht";
import { pruefGruppen, WARNUNG_AB_ANTEIL } from "./modellwechselBericht";
import { fmtZahl, fmtZahlMitVorzeichen } from "./zahlFormat";

const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;
const grau = "#5f6f7d";
const klein: React.CSSProperties = { fontSize: 11, color: grau };
const mitEinheit = (v: number | null, einheit: string) => v === null ? "–" : `${fmtZahl(v)} ${einheit}`;
const dauerText = (t: TaskAenderung) => {
  const d = t.dauerNeu - t.dauerAlt;
  return Math.abs(d) < 0.005 ? "gleich" : `${fmtZahlMitVorzeichen(d)} ${Math.abs(d) === 1 ? "Tag" : "Tage"}`;
};

function useFenster(): { schmal: boolean; niedrig: boolean } {
  const messen = () => ({ schmal: window.innerWidth < 560, niedrig: window.innerHeight < 640 });
  const [fenster, setFenster] = useState(messen);
  useEffect(() => {
    const h = () => setFenster(messen());
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return fenster;
}

function Rahmen({ titel, w, onSchliessen, fuss, breite, children }: { titel: string; w: Modellwechsel; onSchliessen: () => void; fuss: React.ReactNode; breite: number; children: React.ReactNode }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div role="dialog" aria-modal="true" aria-label={titel}
        style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: `min(${breite}px, 100%)`, maxHeight: "100%", display: "flex", flexDirection: "column", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)", color: "var(--tc-text)", fontSize: 12 }}>
        <div style={{ padding: "12px 16px 10px", display: "flex", alignItems: "flex-start", gap: 8, borderBottom: "1px solid var(--tc-border-light)" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{titel}</div>
            <div style={{ color: "var(--tc-text-2)", overflowWrap: "anywhere" }}>{w.modellName}: <b>{w.altLabel} → {w.neuLabel}</b></div>
          </div>
          <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} aria-label="Abbrechen" title="Abbrechen" onClick={onSchliessen}>✕</button>
        </div>
        <div style={{ padding: "12px 16px", overflowY: "auto", minHeight: 0, display: "flex", flexDirection: "column", gap: 14 }}>{children}</div>
        <div style={{ borderTop: "1px solid var(--tc-border-light)", padding: "10px 16px 12px", background: "#f5f9ff", display: "flex", flexDirection: "column", gap: 8 }}>{fuss}</div>
      </div>
    </div>
  );
}

function Rechnen({ w, onAbbrechen }: { w: Modellwechsel; onAbbrechen: () => void }) {
  const schritte: { key: Schritt | "bericht"; text: string }[] = [
    { key: "lesen", text: `Bauteile in ${w.altLabel} lesen` }, { key: "zuordnen", text: `${w.neuLabel} laden und Bauteile zuordnen` },
    { key: "mengen", text: `Mengen aus ${w.neuLabel} berechnen` }, { key: "bericht", text: "Bericht zeigen" }];
  const aktiv = schritte.findIndex(s => s.key === w.schritt);
  return (
    <Rahmen titel="Modellwechsel wird berechnet" w={w} breite={480} onSchliessen={onAbbrechen} fuss={
      <div style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "space-between" }}>
        <span style={klein}>{w.abbrechen ? "Wird abgebrochen …" : "An der Simulation ist noch nichts geändert."}</span>
        <button className="tc-btn-secondary" disabled={w.abbrechen} onClick={onAbbrechen}>Abbrechen</button>
      </div>}>
      <div role="status" style={{ display: "grid", gap: 8 }}>
        {schritte.map((s, i) => (
          <div key={s.key} style={{ display: "flex", gap: 8, fontWeight: i === aktiv ? 600 : 400, color: i > aktiv ? grau : undefined }}>
            <span aria-hidden="true" style={{ width: 14, textAlign: "center", color: i < aktiv ? "var(--tc-green-dark)" : "var(--tc-blue)" }}>{i < aktiv ? "✓" : i === aktiv ? "●" : "○"}</span>
            <span>{s.text}{i === aktiv && <> …{w.zusatz && <span style={{ fontWeight: 400, color: grau }}> {w.zusatz}</span>}</>}</span>
          </div>))}
      </div>
    </Rahmen>
  );
}

function Warnung({ w, fehlend, total, onAbbrechen, onNochmals, onWeiter }: { w: Modellwechsel; fehlend: number; total: number; onAbbrechen: () => void; onNochmals: () => void; onWeiter: () => void }) {
  const [sicher, setSicher] = useState(false);
  return (
    <Rahmen titel="Modellwechsel prüfen" w={w} breite={600} onSchliessen={onAbbrechen} fuss={
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        <button className="tc-btn-primary" style={{ flex: "1 1 160px" }} onClick={onNochmals}>Nochmals suchen</button>
        <button className="tc-btn-secondary" disabled={!sicher} onClick={onWeiter}>Weiter zum Bericht</button>
        <button className="tc-btn-secondary" onClick={onAbbrechen}>Abbrechen</button>
      </div>}>
      <div role="alert" style={{ background: "#fbeef0", border: "1px solid #dcb3ba", padding: "10px 12px", color: "var(--tc-red)", lineHeight: 1.5 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>{fehlend} von {total} Bauteilen fehlen in {w.neuLabel} ({Math.round(fehlend / total * 100)} %)</div>
        Mehr als {WARNUNG_AB_ANTEIL * 100} % fallen selten auf einmal weg. Vielleicht ist {w.neuLabel} noch nicht fertig geladen, oder die Datei wurde mit neuen IFC-GUIDs exportiert.
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={sicher} style={{ margin: "2px 0 0" }} onChange={e => setSicher(e.target.checked)} />
        <span>Die Bauteile fehlen wirklich. Weiter zum Bericht. Entfernt werden sie erst dort mit «Übernehmen».</span>
      </label>
    </Rahmen>
  );
}

function pruefText(g: PruefGruppe, altLabel: string): { titel: string; text: string } {
  const tasks = n(g.tasks.length, "Task", "Tasks"), grund = g.grund ?? "Die neue Version liefert keinen Wert";
  if (g.art === "keinWert") return { titel: `${tasks}: Menge wäre danach leer`,
    text: `${grund}${g.nichtVomModell ? `, auch in ${altLabel}. Die bisherige Menge stammt aus einer früheren Berechnung` : ""}. Ohne Haken bei «Mengen neu übernehmen» bleibt sie erhalten.` };
  if (g.art === "teilweise") return { titel: `${tasks}: Menge unvollständig`, text: `${grund}.` };
  return { titel: `${tasks}: Menge von Hand bleibt`, text: "Sie wird nicht neu berechnet, obwohl Bauteile weggefallen sind." };
}

function Pruefeintrag({ g, altLabel }: { g: PruefGruppe; altLabel: string }) {
  const [offen, setOffen] = useState(false);
  const t = pruefText(g, altLabel), wenige = g.tasks.length <= 3;
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <div style={{ fontWeight: 600 }}>{t.titel}</div>
      <div style={{ fontSize: 11, color: "#6b4500" }}>{t.text}</div>
      {!wenige && <button className="tc-btn-ghost" aria-expanded={offen} style={{ height: 24, padding: 0, fontSize: 11, fontWeight: 600, color: "#6b4500" }} onClick={() => setOffen(o => !o)}>{offen ? "Tasks ausblenden ▴" : "Tasks zeigen ▾"}</button>}
      {(wenige || offen) && <div style={{ display: "grid", gap: 4, fontSize: 11 }}>
        {g.tasks.map(x => <div key={x.taskId}><b>{x.name}</b><br />{x.punkte.map(p => `${p.gewerk} ${mitEinheit(p.alt, p.einheit)}${g.art === "teilweise" ? ` → ${mitEinheit(p.neu, p.einheit)}` : ""}`).join(", ")}</div>)}
      </div>}
    </div>
  );
}

function Bericht({ w, plan, onAbbrechen, onUebernehmen, onZeigen }: { w: Modellwechsel; plan: Wechselplan; onAbbrechen: () => void; onUebernehmen: (mitMengen: boolean) => void; onZeigen: (guids: string[]) => Promise<void> }) {
  const [mitMengen, setMitMengen] = useState(true);
  const [liste, setListe] = useState(false);
  const [gezeigt, setGezeigt] = useState<"" | "ok" | "fehler">("");
  const { schmal, niedrig } = useFenster();
  const { bauteile: b, bericht, neue } = plan;
  const fehlend = b.fehlend + b.fehlendAusgeschlossen;
  const leere = b.fehlendJeTask.filter(t => t.leer).length;
  const mengenAnders = bericht.aenderungen.length > 0 || bericht.pruefen.some(p => p.art === "keinWert");
  const knopf: React.CSSProperties = { height: 24, padding: "0 8px", fontSize: 11, fontWeight: 600, color: "#2471ad", borderColor: "#b9d3ea", flexShrink: 0 };
  const zeile = (zahl: number | string, text: string, farbe?: string, aktion?: React.ReactNode) => (
    <div style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 26 }}>
      <span style={{ minWidth: 40, textAlign: "right", fontSize: 16, fontWeight: 700, color: farbe, fontVariantNumeric: "tabular-nums" }}>{zahl}</span>
      <span style={{ flex: 1, minWidth: 0 }}>{text}</span>{aktion}
    </div>);
  const kachel = (titel: string, w: Betrag) => {
    const neu = mitMengen ? w.neu : w.alt, d = Math.round(neu) - Math.round(w.alt);
    return <div style={{ flex: "1 1 130px", background: "#fff", border: "1px solid var(--tc-border)", padding: "5px 8px", fontVariantNumeric: "tabular-nums" }}>
      <div style={klein}>{titel}</div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{d === 0 ? "gleich" : `${fmtZahlMitVorzeichen(d)} CHF`}</div>
      <div style={klein}>{fmtZahl(Math.round(w.alt))} → {fmtZahl(Math.round(neu))}</div>
    </div>;
  };
  const marge: Betrag = { alt: bericht.ertrag.alt - bericht.lohn.alt, neu: bericht.ertrag.neu - bericht.lohn.neu };

  // im niedrigen Panel scrollen Summen und Haken mit — sonst bliebe für den Bericht selbst kaum Platz
  const summen = <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{kachel("Ertrag", bericht.ertrag)}{kachel("Lohnkosten", bericht.lohn)}{kachel("Marge", marge)}</div>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={mitMengen} style={{ margin: "2px 0 0" }} onChange={e => setMitMengen(e.target.checked)} />
        <span><b>Mengen neu übernehmen</b><br /><span style={{ ...klein, color: "var(--tc-text-2)" }}>
          {!mitMengen ? "Die Mengen bleiben auf dem bisherigen Stand. Tab Kalkulation meldet dann «Mengen veraltet»."
            : w.autoNachfuehren && mengenAnders ? "«Automatisch nachführen» ist an: Beim Übernehmen verschieben sich auch Termine."
              : "Von Hand gesetzte Mengen bleiben."}</span></span>
      </label>
  </>;

  return (
    <Rahmen titel="Modellwechsel prüfen" w={w} breite={680} onSchliessen={onAbbrechen} fuss={<>
      {!niedrig && summen}
      <div style={{ display: "flex", gap: 6 }}>
        <button className="tc-btn-primary" style={{ flex: 1 }} onClick={() => onUebernehmen(mitMengen)}>Übernehmen</button>
        <button className="tc-btn-secondary" onClick={onAbbrechen}>Abbrechen</button>
      </div>
      <div style={klein}>Bis zum Übernehmen ist nichts gespeichert. Danach nimmt ein «Rückgängig» alles zurück.</div>
    </>}>
      <section>
        <div style={{ fontWeight: 700, marginBottom: 2 }}>Bauteile</div>
        {zeile(b.zugeordnet, "unverändert zugeordnet")}
        {neue === null ? zeile("?", "neu im Modell: liess sich nicht bestimmen", grau)
          : zeile(neue.length, "neu im Modell, noch ohne Task", neue.length ? "#2471ad" : grau, neue.length > 0 &&
            <button className="tc-btn-secondary" style={knopf} onClick={() => onZeigen(neue).then(() => setGezeigt("ok"), () => setGezeigt("fehler"))}>
              {gezeigt === "ok" ? "✓ Im 3D markiert" : gezeigt === "fehler" ? "Nicht möglich, nochmals" : "Im 3D zeigen"}</button>)}
        {zeile(fehlend, "nicht mehr vorhanden", fehlend ? "#b4531c" : grau, fehlend > 0 &&
          <button className="tc-btn-secondary" style={knopf} aria-expanded={liste} onClick={() => setListe(l => !l)}>Liste {liste ? "▴" : "▾"}</button>)}
        {liste && <div style={{ marginLeft: 50, padding: "6px 10px", background: "#f5f8fb", display: "grid", gap: 3, fontSize: 11 }}>
          {b.fehlendJeTask.map(t => <div key={t.taskId} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <span style={{ overflowWrap: "anywhere" }}>{t.name}</span><span style={{ color: grau, whiteSpace: "nowrap" }}>{n(t.anzahl, "Bauteil", "Bauteile")}{t.leer && ", danach leer"}</span></div>)}
          {b.fehlendAusgeschlossen > 0 && <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span>Waren aus der Simulation entfernt</span><span style={{ color: grau }}>{n(b.fehlendAusgeschlossen, "Bauteil", "Bauteile")}</span></div>}
          {b.fehlend > 0 && <span style={{ color: grau }}>Beim Übernehmen verlassen sie diese Tasks. {leere ? `${n(leere, "Task hat", "Tasks haben")} danach keine Bauteile mehr.` : "Kein Task wird dadurch leer."}</span>}
        </div>}
      </section>

      {bericht.pruefen.length > 0 && <section style={{ background: "#fff7e6", border: "1px solid #f5d9a8", padding: "8px 12px", display: "grid", gap: 6 }}>
        <div style={{ fontWeight: 700, color: "#7a4e00" }}>Bitte prüfen</div>
        {pruefGruppen(bericht.pruefen).map((g, i) => <Pruefeintrag key={i} g={g} altLabel={w.altLabel} />)}
      </section>}

      <section>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}><span style={{ fontWeight: 700 }}>Geänderte Mengen</span>
          <span style={klein}>{bericht.aenderungen.length} von {n(bericht.tasksTotal, "Task", "Tasks")}</span></div>
        {bericht.aenderungen.some(t => t.zeilen.some(z => z.nichtVomModell)) && <div style={{ ...klein, marginBottom: 4 }}>* kommt nicht vom Modellwechsel: {w.altLabel} liefert dieselbe neue Menge. Der alte Wert stammt aus einer früheren Berechnung.</div>}
        {bericht.aenderungen.length === 0 ? <div style={{ color: grau }}>{bericht.pruefen.some(p => p.art === "keinWert") ? "Keine weitere Menge weicht ab." : "Keine Menge weicht ab."}</div> : schmal ? <Karten liste={bericht.aenderungen} /> : <Tabelle liste={bericht.aenderungen} />}
      </section>
      {niedrig && summen}
    </Rahmen>
  );
}

function Tabelle({ liste }: { liste: TaskAenderung[] }) {
  const th: React.CSSProperties = { padding: "5px 8px", fontSize: 11, fontWeight: 600, color: grau, background: "#f5f8fb", borderBottom: "1px solid var(--tc-border)", textAlign: "right" };
  const td: React.CSSProperties = { padding: "5px 8px", borderBottom: "1px solid var(--tc-border-light)", textAlign: "right", whiteSpace: "nowrap" };
  const links: React.CSSProperties = { textAlign: "left", whiteSpace: "normal", overflowWrap: "anywhere" };
  return (
    <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, border: "1px solid var(--tc-border)", fontVariantNumeric: "tabular-nums" }}>
      <thead><tr><th style={{ ...th, textAlign: "left" }}>Task</th><th style={{ ...th, textAlign: "left" }}>Position</th><th style={th}>alt</th><th style={th}>neu</th><th style={th}>Diff.</th><th style={th}>Dauer</th></tr></thead>
      <tbody>{liste.flatMap(t => t.zeilen.map((z, i) => (
        <tr key={`${t.taskId}|${i}`}>
          <th scope="row" style={{ ...td, ...links, fontWeight: 600 }}>{t.name}</th><td style={{ ...td, ...links }}>{z.gewerk}{z.nichtVomModell && " *"}</td>
          <td style={{ ...td, color: grau }}>{mitEinheit(z.alt, z.einheit)}</td><td style={{ ...td, fontWeight: 600 }}>{mitEinheit(z.neu, z.einheit)}</td>
          <td style={td}>{fmtZahlMitVorzeichen((z.neu ?? 0) - (z.alt ?? 0))}</td><td style={td}>{i === 0 ? dauerText(t) : ""}</td>
        </tr>)))}</tbody>
    </table>
  );
}

function Karten({ liste }: { liste: TaskAenderung[] }) {
  const reihe: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 10 };
  return (
    <div style={{ border: "1px solid var(--tc-border)", fontVariantNumeric: "tabular-nums" }}>
      {liste.map((t, k) => (
        <div key={t.taskId} style={{ padding: "6px 10px", display: "grid", gap: 2, borderTop: k ? "1px solid var(--tc-border-light)" : undefined }}>
          <div style={reihe}><b style={{ overflowWrap: "anywhere" }}>{t.name}</b><span style={{ whiteSpace: "nowrap" }}>{dauerText(t) === "gleich" ? "Dauer gleich" : dauerText(t)}</span></div>
          {t.zeilen.map((z, i) => <div key={i} style={reihe}><span>{z.gewerk}{z.nichtVomModell && " *"}</span>
            <span style={{ textAlign: "right" }}><span style={{ color: grau }}>{mitEinheit(z.alt, z.einheit)} → </span><b>{mitEinheit(z.neu, z.einheit)}</b> ({fmtZahlMitVorzeichen((z.neu ?? 0) - (z.alt ?? 0))})</span></div>)}
        </div>))}
    </div>
  );
}

export default function ModellwechselDialog({ w, onAbbrechen, onNochmals, onWeiter, onUebernehmen, onZeigen }: {
  w: Modellwechsel; onAbbrechen: () => void; onNochmals: () => void; onWeiter: () => void; onUebernehmen: (mitMengen: boolean) => void; onZeigen: (guids: string[]) => Promise<void>;
}) {
  if (w.plan) return <Bericht w={w} plan={w.plan} onAbbrechen={onAbbrechen} onUebernehmen={onUebernehmen} onZeigen={onZeigen} />;
  if (w.warnung) return <Warnung w={w} fehlend={w.warnung.bauteile.fehlend} total={w.warnung.bauteile.fehlend + w.warnung.bauteile.zugeordnet} onAbbrechen={onAbbrechen} onNochmals={onNochmals} onWeiter={onWeiter} />;
  return <Rechnen w={w} onAbbrechen={onAbbrechen} />;
}
