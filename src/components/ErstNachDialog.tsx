// ErstNachDialog.tsx — Tab Bauteile → im Modell markierte Bauteile → «Erst nach …»: ein Satz («erst bauen nach» Decke), darunter je Task das
// gefundene Ziel und das neue Bauende, bevor etwas geändert wird. Rechenteil in erstNach.ts.
import { useEffect, useMemo, useState } from "react";
import type { SimProjekt } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { begriffeVon } from "./begriffe";
import { ladeBoxen } from "./sammelAufteilen";
import type { Grundriss } from "./sammelAufteilen";
import { auswahlTeile, erstNach, mengenAnteile, wartetSelbst, zielArten, zielFinden } from "./erstNach";
import type { Anteile } from "./erstNach";
import { simRegelnAnwenden } from "./ablaufRegeln";
import { simNachfuehren } from "./nachfuehren";
import { standHeute } from "./vorschlaege";

interface Props {
  api: ApiInstance | null; sim: SimProjekt;
  /** markierte Bauteile beim Öffnen ("modelId:::runtimeId") */ markiert: ReadonlySet<string>;
  /** «Auslastung optimieren» ist möglich */ optimierbar: boolean;
  onSchliessen: () => void; onUebernehmen: (sim: SimProjekt, optimieren: boolean) => void;
}

const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;
const auswahl: React.CSSProperties = { width: "100%", fontSize: 12, padding: "4px 6px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff", boxSizing: "border-box" };
const AUTO = "auto", KEINS = "keins";

export default function ErstNachDialog({ api, sim, markiert, optimierbar, onSchliessen, onUebernehmen }: Props) {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, begriffe = useMemo(() => begriffeVon(sim), [sim]);
  const teile = useMemo(() => auswahlTeile(sim.tasks, markiert), [sim.tasks, markiert]);
  const { arten, vorschlag } = useMemo(() => zielArten(sim.tasks, teile, stammdaten, begriffe), [sim.tasks, teile, stammdaten, begriffe]);
  const [art, setArt] = useState(vorschlag);
  const [wahl, setWahl] = useState<Record<string, string>>({}); // Task → AUTO, KEINS oder von Hand gewählter Ziel-Task
  const [boxen, setBoxen] = useState<ReadonlyMap<string, Grundriss>>(new Map());
  const [anteile, setAnteile] = useState<Anteile | null>(null);
  const ausser = useMemo(() => new Set(teile.map(t => t.task.id)), [teile]);
  const moeglich = useMemo(() => sim.tasks.filter(t => art && t.bauteilKuerzel === art && !ausser.has(t.id) && !t.erstNach?.length), [sim.tasks, art, ausser]);
  const gefunden = useMemo(() => new Map(teile.map(t => [t.task.id, art ? zielFinden(sim.tasks, t, art, boxen, ausser) : null])), [sim.tasks, teile, art, boxen, ausser]);

  // Mengen der markierten Bauteile: einmal beim Öffnen. Nicht lesbar: nach Anzahl geteilt
  useEffect(() => {
    let weg = false;
    (api ? mengenAnteile(api, sim, teile) : Promise.resolve(new Map()))
      .catch(e => { console.warn("[Erst nach] Mengen der Bauteile nicht lesbar", e); return new Map(); })
      .then(a => { if (!weg) setAnteile(a); });
    return () => { weg = true; };
  }, [api, sim, teile]);
  // Lage nur, wenn die Gruppen allein kein Ziel ergeben
  const ohneGruppe = teile.some(t => !gefunden.get(t.task.id));
  useEffect(() => {
    if (!api || !ohneGruppe || !moeglich.length) return;
    let weg = false;
    ladeBoxen(api, [...teile.flatMap(t => t.guids), ...moeglich.flatMap(t => t.objektGuids)])
      .then(b => { if (!weg && b.size) setBoxen(alt => new Map([...alt, ...b])); })
      .catch(e => console.warn("[Erst nach] Lage der Bauteile nicht lesbar", e));
    return () => { weg = true; };
  }, [api, ohneGruppe, teile, moeglich]);

  const zeilen = teile.map(teil => {
    const w = wahl[teil.task.id] ?? AUTO, ziele = w === AUTO ? gefunden.get(teil.task.id)?.ids ?? [] : w === KEINS ? [] : [w];
    return { ...teil, w, ziele, sperre: ziele.length ? wartetSelbst(sim.tasks, teil, ziele) : undefined };
  });
  const gueltig = zeilen.filter(z => z.ziele.length && !z.sperre);
  const schluessel = JSON.stringify(gueltig.map(z => [z.task.id, z.ziele]));
  const neu = useMemo(() => {
    if (!anteile || !gueltig.length) return null;
    const sim2 = erstNach(sim, gueltig, anteile, begriffe);
    return { sim: sim2, ende: standHeute(simNachfuehren(simRegelnAnwenden(sim2))).ende };
  }, [sim, anteile, begriffe, schluessel]); // eslint-disable-line react-hooks/exhaustive-deps
  const heute = useMemo(() => standHeute(sim).ende, [sim]);
  const name = (id: string) => sim.tasks.find(t => t.id === id)?.name ?? "";
  const bauteile = teile.reduce((s, t) => s + t.guids.length, 0), fremd = markiert.size - new Set(teile.flatMap(t => t.guids)).size;
  const fertig = gueltig.reduce((s, z) => s + z.guids.filter(g => z.task.ist?.fertig?.[g]).length, 0);
  const warnung: React.CSSProperties = { fontSize: 11, color: "#8a5a00", marginTop: 4, lineHeight: 1.4 };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}
      onClick={onSchliessen} onKeyDown={e => { if (e.key === "Escape") onSchliessen(); }}>
      <div role="dialog" aria-modal="true" aria-label="Erst nach …" style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: "min(460px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)", fontSize: 12, color: "var(--tc-text-2)" }}
        onClick={e => e.stopPropagation()}>
        <div style={{ padding: "12px 16px 8px" }}>
          <label style={{ display: "block", fontSize: 14, fontWeight: 700, color: "var(--tc-text)" }}>{n(bauteile, "Bauteil", "Bauteile")} erst bauen nach
            <select autoFocus value={art} style={{ ...auswahl, marginTop: 6 }} onChange={e => { setArt(e.target.value); setWahl({}); }}>
              {!art && <option value="">Bauteilart wählen</option>}
              {arten.map(a => <option key={a.kuerzel} value={a.kuerzel}>{a.label}</option>)}
            </select></label>
        </div>
        <div style={{ overflowY: "auto", padding: "0 16px 8px", minHeight: 0 }}>
          {art && zeilen.map(z => {
            const g = gefunden.get(z.task.id);
            return (
              <div key={z.task.id} style={{ padding: "8px 0", borderTop: "1px solid var(--tc-border-light)" }}>
                <div style={{ color: "var(--tc-text)", fontWeight: 600, overflowWrap: "anywhere" }}>{z.task.name}</div>
                <div style={{ fontSize: 11, color: "var(--tc-text-3)", margin: "1px 0 4px" }}>{z.ganz ? `ganzer Task, ${n(z.guids.length, "Bauteil", "Bauteile")}` : `${z.guids.length} von ${z.task.objektGuids.length} Bauteilen, als eigener Task`}</div>
                <select aria-label={`Vorgänger für ${z.task.name}`} style={auswahl} value={z.w} onChange={e => setWahl(w => ({ ...w, [z.task.id]: e.target.value }))}>
                  <option value={AUTO}>{g ? `nach ${g.ids.map(name).join(", ")}` : "Vorgänger wählen"}</option>
                  {moeglich.filter(t => !(g?.ids.length === 1 && g.ids[0] === t.id)).map(t => <option key={t.id} value={t.id}>nach {t.name}</option>)}
                  <option value={KEINS}>nicht ändern</option>
                </select>
                {z.w === AUTO && g?.wie === "lage" && <div style={warnung}>In derselben Gruppe gibt es keinen solchen Task. Das ist der nächste im Modell, bitte prüfen.</div>}
                {z.w === AUTO && !g && <div style={warnung}>Nicht erkannt. Ohne Wahl bleiben diese Bauteile unverändert.</div>}
                {z.sperre && <div style={warnung}>Geht nicht: «{name(z.sperre)}» wartet über einen von Hand gesetzten Vorgänger auf diesen Task.</div>}
              </div>);
          })}
          {fremd > 0 && <div style={warnung}>{n(fremd, "markiertes Bauteil gehört", "markierte Bauteile gehören")} zu keinem Task und {fremd === 1 ? "bleibt" : "bleiben"} unverändert.</div>}
          {fertig > 0 && <div style={warnung}>{n(fertig, "Bauteil ist", "Bauteile sind")} schon als fertig gemeldet.</div>}
        </div>
        <div style={{ borderTop: "1px solid var(--tc-border-light)", padding: "10px 16px 12px", background: "#f5f9ff" }}>
          <div role="status" style={{ marginBottom: 8, lineHeight: 1.5 }}>{!gueltig.length ? "Noch kein Vorgänger gewählt." : !neu ? "Mengen der Bauteile werden gelesen …" : <>
            Bauende {datum(heute)} → <b style={{ color: "var(--tc-text)" }}>{datum(neu.ende)}</b>
            {!sim.autoNachfuehren && <span style={{ display: "block", fontSize: 11, color: "var(--tc-text-3)" }}>Ob Personal und Kran dafür frei sind, prüft erst «Auslastung optimieren».</span>}</>}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button className="tc-btn-primary" style={{ flex: "1 1 120px" }} disabled={!neu} onClick={() => neu && onUebernehmen(neu.sim, false)}>Übernehmen</button>
            {optimierbar && !sim.autoNachfuehren && <button className="tc-btn-secondary" disabled={!neu} onClick={() => neu && onUebernehmen(neu.sim, true)}>Übernehmen und optimieren</button>}
            <button className="tc-btn-secondary" onClick={onSchliessen}>Abbrechen</button>
          </div>
          <div style={{ marginTop: 6, fontSize: 10, color: "var(--tc-text-3)" }}>Rückgängig oben in der Kopfzeile (letzte 15 Schritte).</div>
        </div>
      </div>
    </div>
  );
}
