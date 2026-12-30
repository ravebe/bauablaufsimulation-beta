// VorschlagLeiste.tsx — Karte über der Task-Liste: Bauende, möglicher Zeitgewinn und der Knopf «Optimieren». Er öffnet «Was soll die App
// ändern?» mit Haken je Vorschlag (vorschlaege.ts); «Vorschau zeigen» rechnet genau diese Auswahl. Es wird nichts geändert: Übernommen wird
// erst in der Vorschau. Gerechnet wird nach einer Änderung kurz verzögert im Hintergrund. «Ausblenden» gilt für genau diesen Vorschlag;
// ändert er sich, erscheint er wieder.
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt, Task } from "../types";
import { lsGetJson, lsSet } from "../hooks/lokalSpeicher";
import { lageLueckenhaft } from "./tragfolge";
import type { Tragfolge } from "./tragfolge";
import type { OptimierReihenfolge } from "./auslastungOptimieren";
import { RICHTWERT_PERSONEN_PRO_KRAN } from "./kranHelpers";
import { fmtZahl } from "./zahlFormat";
import { REIHENFOLGE_LABEL, sofortVorschlaege, standHeute, ueberRichtwert, wahlUmschalten, zeitVorschlaege } from "./vorschlaege";
import type { OptimierWahl, PersonalVorschlag, ZeitVorschlaege } from "./vorschlaege";

const WARTEN_MS = 2500; // erst rechnen, wenn eine Weile nichts mehr geändert wurde
const LAGE_MS = 20000, LAGE_VERSUCHE = 3; // fehlt die Lage vieler Bauteile, lädt das Modell vielleicht noch: so oft nochmals fragen

interface Props {
  sim: SimProjekt;
  /** wechselt mit dem im Viewer geladenen Modell (Lage der Bauteile) */ modellStand?: number;
  /** Mengen fehlerfrei, Optimieren möglich */ bereit: boolean;
  /** Tasks mit Fehler in der Mengenermittlung (dann nicht bereit) */ fehlerTasks: { id: string; name: string }[];
  /** Tasks, deren Termine von der berechneten Dauer abweichen */ abweichend: Task[];
  /** «Was soll die App ändern?» ist offen */ offen: boolean;
  onOffen: (offen: boolean) => void;
  /** Tab verdeckt oder ein Dialog offen: nicht rechnen */ pause: boolean;
  /** Simulation samt Vorgängern aus der Lage im Modell — dieselbe, mit der die Vorschau rechnet */
  mitTragfolge: (sim: SimProjekt) => Promise<{ basis: SimProjekt; tragfolge: Tragfolge | null }>;
  onReihenfolge: (r: OptimierReihenfolge) => void;
  onPersonal: (p: PersonalVorschlag) => void;
  /** Vorschau mit den zuletzt verwendeten Einstellungen */ onEinstellungen: () => void;
  onNurDauern: () => void;
  /** «Bauablauf erstellen»; danach optimieren, auf Wunsch samt Vorschlag für mehr Personal */ onVorbereiten: (mitPersonal: boolean) => void;
  /** Task wählen und die Bauteile im Modell markieren */ onTask: (id: string, guids: string[]) => void;
}
interface Stand { sim: SimProjekt; modellStand?: number; zeit: ZeitVorschlaege; tragfolge: Tragfolge | null; versuch: number }

const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const tage = (n: number) => `${n} Tag${n === 1 ? "" : "e"}`;
const ausKey = (simId: string) => `bauablauf_vorschlaege_aus_${simId}`;

export default function VorschlagLeiste({ sim, modellStand, bereit, fehlerTasks, abweichend, offen, onOffen, pause, mitTragfolge, onReihenfolge, onPersonal, onEinstellungen, onNurDauern, onVorbereiten, onTask }: Props) {
  const [wahl, setWahl] = useState<OptimierWahl>({ reihenfolge: true, personal: false, grundlagen: false });
  const [stand, setStand] = useState<Stand | null>(null);
  const [fehler, setFehler] = useState<SimProjekt | null>(null);
  const [trotzdem, setTrotzdem] = useState<SimProjekt | null>(null); // langsame Simulation, von Hand gestartet
  const [aus, setAus] = useState<string[]>(() => lsGetJson<string[]>(ausKey(sim.id), []));
  const grundlagen = useMemo(() => sofortVorschlaege(sim), [sim]);
  const bauende = useMemo(() => standHeute(sim).ende, [sim]);
  const aktuell = stand && stand.sim === sim && stand.modellStand === modellStand ? stand : null;
  const geduldig = trotzdem === sim;
  const noetig = bereit && !pause && fehler !== sim && (!aktuell || (!!aktuell.zeit.angehalten && geduldig));
  const tragfolgeRef = useRef(mitTragfolge);
  useEffect(() => { tragfolgeRef.current = mitTragfolge; });

  useEffect(() => {
    if (!noetig) return;
    const abbruch = new AbortController();
    const start = setTimeout(async () => {
      try {
        const { basis, tragfolge } = await tragfolgeRef.current(sim);
        if (abbruch.signal.aborted) return;
        const zeit = await zeitVorschlaege(sim, basis, abbruch.signal, !geduldig);
        if (zeit && !abbruch.signal.aborted) setStand({ sim, modellStand, zeit, tragfolge, versuch: 0 });
      } catch (e) {
        console.warn("[Vorschläge] nicht berechenbar", e);
        if (!abbruch.signal.aborted) setFehler(sim);
      }
    }, geduldig ? 0 : WARTEN_MS);
    return () => { clearTimeout(start); abbruch.abort(); };
  }, [noetig, sim, modellStand, geduldig]);

  const nachfragen = !!aktuell && !pause && !noetig && aktuell.versuch < LAGE_VERSUCHE && (!aktuell.tragfolge || lageLueckenhaft(aktuell.tragfolge));
  useEffect(() => {
    if (!nachfragen || !aktuell) return;
    const abbruch = new AbortController();
    const start = setTimeout(async () => {
      try {
        const { basis, tragfolge } = await tragfolgeRef.current(aktuell.sim);
        if (abbruch.signal.aborted) return;
        const neu = tragfolge && tragfolge !== aktuell.tragfolge ? await zeitVorschlaege(aktuell.sim, basis, abbruch.signal, !geduldig) : aktuell.zeit;
        if (neu && !abbruch.signal.aborted) setStand({ ...aktuell, zeit: neu, tragfolge, versuch: aktuell.versuch + 1 });
      } catch (e) { console.warn("[Vorschläge] Lage der Bauteile nicht lesbar", e); }
    }, LAGE_MS);
    return () => { clearTimeout(start); abbruch.abort(); };
  }, [nachfragen, aktuell, geduldig]);

  const zeit = aktuell?.zeit;
  interface Eintrag { id: string; titel: string; wirkung?: string; tage?: number; text: React.ReactNode; knopf?: React.ReactNode; art?: keyof OptimierWahl }
  const eintraege: Eintrag[] = [];
  const knopf = (label: string, onClick: () => void) => <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 10px" }} onClick={onClick}>{label}</button>;
  const r = zeit?.reihenfolge, p = zeit?.personal;
  const rId = r ? `reihenfolge|${r.reihenfolge}|${r.ende}` : "", mitR = !!r && !aus.includes(rId); // sonst zählt beim Personal der ganze Gewinn
  if (r) eintraege.push({ id: rId, art: "reihenfolge", titel: "Schnellere Reihenfolge", wirkung: `${tage(r.tage)} früher`, tage: r.tage,
    text: <>Neu geordnet mit «{REIHENFOLGE_LABEL[r.reihenfolge]}»: Bauende {datum(r.ende)}{r.auslastung == null ? "" : `, Auslastung ${fmtZahl(Math.round(r.auslastung * 100))} %`}.</> });
  if (p) { const gewinn = p.tage + (r && !mitR ? r.tage : 0);
    eintraege.push({ id: `personal|${p.unternehmer}|${p.mehr}|${p.ende}`, art: "personal", titel: `${p.mehr} Person${p.mehr === 1 ? "" : "en"} mehr je Kran: ${p.unternehmer}`, wirkung: `${mitR ? "nochmals " : ""}${tage(gewinn)} früher`, tage: gewinn,
      text: <>Hier ist heute der Engpass. Mit einer Kolonne mehr: Bauende {datum(p.ende)}, geordnet mit «{REIHENFOLGE_LABEL[p.reihenfolge]}».
        {ueberRichtwert(p) && <> Achtung: {p.proKran} Personen unter einem Kran, der Richtwert ist {RICHTWERT_PERSONEN_PRO_KRAN}.</>}</> }); }
  if (grundlagen.length) eintraege.push({ id: `grundlagen|${grundlagen.map(g => g.text).join("|")}`, art: "grundlagen", titel: "Grundlagen korrigieren", wirkung: "prüfen",
    text: <>{grundlagen.map(g => <div key={g.id}>{g.text}.</div>)}Termine und Kosten hängen davon ab. Du siehst zuerst eine Liste der Korrekturen.</> });
  // Je Task die Decke, die am spätesten fertig wird
  const zuFrueh = new Map<string, { task: Task; decke: Task; guids: string[] }>();
  for (const p of aktuell?.tragfolge?.zuFrueh ?? []) {
    const task = sim.tasks.find(t => t.id === p.task), decke = sim.tasks.find(t => t.id === p.decke);
    if (task && decke && (zuFrueh.get(p.task)?.decke.end ?? "") < decke.end) zuFrueh.set(p.task, { task, decke, guids: p.guids ?? task.objektGuids });
  }
  const ohneDecke = [...zuFrueh.values()].sort((a, b) => a.task.start.localeCompare(b.task.start));
  if (ohneDecke.length) eintraege.push({ id: `ohneDecke|${ohneDecke.map(v => v.task.id).sort().join("|")}`, titel: "Beginnt vor der Decke darunter", wirkung: "prüfen",
    text: <>Diese Tasks beginnen, bevor die Decke oder Bodenplatte fertig ist, auf der sie im Modell stehen. Das Optimieren lässt sie warten. «Zeigen» markiert sie und ihre Decke im Modell.
      {ohneDecke.slice(0, 5).map(({ task: t, decke, guids }) => <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
        <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.name}>{t.name}</span>
          <span style={{ color: "var(--tc-text-3)" }}>{guids.length} von {t.objektGuids.length} Bauteilen, ab {datum(t.start)}. «{decke.name}» ist erst am {datum(decke.end)} fertig.</span></span>
        {knopf("Zeigen", () => onTask(t.id, [...guids, ...decke.objektGuids]))}</div>)}
      {ohneDecke.length > 5 && <div style={{ marginTop: 3 }}>… und {ohneDecke.length - 5} weitere</div>}</>, knopf: null });
  const verstreut = (aktuell?.tragfolge?.verstreut ?? []).flatMap(v => { const task = sim.tasks.find(t => t.id === v.id); return task ? [{ task, ausserhalb: v.ausserhalb }] : []; });
  if (verstreut.length) eintraege.push({ id: `verstreut|${verstreut.map(v => v.task.id).sort().join("|")}`, titel: "Task über mehrere Geschosse", wirkung: "prüfen",
    text: <>Ein Teil der Bauteile liegt in einem anderen Geschoss als der Rest. Vermutlich steht im Modell das falsche Geschoss. Ist es Absicht (z.B. Treppenhaus), blende den Hinweis aus.
      {verstreut.slice(0, 5).map(({ task: t, ausserhalb }) => <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
        <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.name}>{t.name}</span>
          <span style={{ color: "var(--tc-text-3)" }}>{ausserhalb} von {t.objektGuids.length} Bauteilen</span></span>
        {knopf("Zeigen", () => onTask(t.id, t.objektGuids))}</div>)}
      {verstreut.length > 5 && <div style={{ marginTop: 3 }}>… und {verstreut.length - 5} weitere</div>}</>, knopf: null });

  if (aktuell && aktuell.versuch >= LAGE_VERSUCHE && (!aktuell.tragfolge || lageLueckenhaft(aktuell.tragfolge))) { const l = aktuell.tragfolge?.ohneLage;
    eintraege.push({ id: "lage", titel: "Lage im Modell", wirkung: "prüfen", knopf: null,
      text: <>{l ? `Bei ${l.fehlt} von ${l.von} Bauteilen` : "Bei allen Bauteilen"} ist die Lage nicht bekannt. Lade alle Modelle dieser Simulation im Viewer, sonst prüft die App nicht, ob Decken, Stützen und Wände in der richtigen Reihenfolge kommen.</> }); }

  if (abweichend.length) eintraege.push({ id: `dauern|${abweichend.map(t => t.id).sort().join("|")}`, titel: "Dauer passt nicht zur Menge", wirkung: "prüfen",
    text: <>{abweichend.length} Task{abweichend.length === 1 ? " weicht" : "s weichen"} von der berechneten Dauer ab: {abweichend.slice(0, 5).map(t => t.name).join(", ")}{abweichend.length > 5 ? ` … und ${abweichend.length - 5} weitere` : ""}.
      Das Optimieren rechnet sie neu. Sollen Reihenfolge und Vorgänger bleiben, übernimm nur die Dauern.</>, knopf: knopf("Nur Dauern übernehmen …", onNurDauern) });

  const sichtbar = eintraege.filter(e => !aus.includes(e.id)), versteckt = eintraege.length - sichtbar.length;
  const setzeAus = (liste: string[]) => { setAus(liste); lsSet(ausKey(sim.id), JSON.stringify(liste)); };
  const frueher = sichtbar.reduce((s, e) => s + (e.tage ?? 0), 0);
  const rechnet = noetig;
  const zurWahl = sichtbar.filter(e => e.art), hinweise = sichtbar.filter(e => !e.art);
  const gewaehlt = (art: keyof OptimierWahl) => wahl[art] && zurWahl.some(e => e.art === art);
  const beide = zurWahl.some(e => e.art === "reihenfolge") && zurWahl.some(e => e.art === "personal");
  const zeitOffen = !zurWahl.some(e => e.tage); // kein Zeitgewinn bekannt: Vorschau mit den zuletzt verwendeten Einstellungen
  const nichts = !gewaehlt("reihenfolge") && !gewaehlt("personal") && !gewaehlt("grundlagen");
  // Fertig gerechnet und nichts zur Wahl: Knopf grau, aber anklickbar (Hinweise, Einstellungen und «ganz neu erstellen» sind nur dort)
  const nichtsOffen = bereit && !rechnet && !!zeit && !zeit.angehalten && zurWahl.length === 0;
  const starten = () => {
    if (gewaehlt("grundlagen")) onVorbereiten(gewaehlt("personal"));
    else if (gewaehlt("personal") && p) onPersonal(p);
    else if (gewaehlt("reihenfolge") && r) onReihenfolge(r.reihenfolge);
    else onEinstellungen();
  };

  const orange = "#b45309", gruen = "#1e7a45";
  const rahmen: React.CSSProperties = { margin: "8px 10px 2px", flexShrink: 0, fontSize: 12, fontFamily: "var(--tc-font)", color: "var(--tc-text)" };
  const klein: React.CSSProperties = { fontSize: 11, padding: "2px 6px" };
  const status = !bereit ? <span style={{ color: orange }}>Es fehlen noch Angaben</span>
    : frueher ? <span style={{ color: gruen, fontWeight: 600 }}>Bis {tage(frueher)} früher möglich</span>
    : !rechnet && zurWahl.some(e => e.art === "grundlagen") ? <span style={{ color: orange }}>Grundlagen korrigieren</span>
    : <span style={{ color: "var(--tc-text-3)" }}>{rechnet ? "Zeitgewinn wird gerechnet …" : zeit?.angehalten ? "Zeitgewinn noch nicht gerechnet" : aktuell ? "Keine schnellere Reihenfolge gefunden" : ""}</span>;
  if (!offen) return (
    <div style={{ ...rahmen, display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", border: "1px solid var(--tc-border)", background: "#f5f9ff" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>Bauende {bauende ? datum(bauende) : "offen"}</div>
        <div role="status">{status}</div>
      </div>
      <button className={`tc-btn-primary${nichtsOffen ? " grau" : ""}`} aria-expanded={false}
        title={nichtsOffen ? "Im Moment gibt es nichts zu optimieren. Ein Klick zeigt Hinweise und Einstellungen." : undefined} onClick={() => onOffen(true)}>Optimieren</button>
    </div>
  );

  const zeile = (e: Eintrag) => {
    const an = !!e.art && wahl[e.art];
    const kopf = <>
      {e.art && <input type="checkbox" checked={an} style={{ margin: 0, flexShrink: 0 }} onChange={() => setWahl(wahlUmschalten(wahl, e.art!, beide))} />}
      <b style={{ flex: 1, minWidth: 0 }}>{e.titel}</b>
      <span style={{ flexShrink: 0, fontWeight: 600, color: e.tage ? gruen : orange }}>{e.wirkung}</span></>;
    const kopfStil: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
    return (
      <div key={e.id} style={{ marginTop: 6, padding: "8px 10px", border: `1px solid ${an ? "var(--tc-blue)" : "var(--tc-border)"}`, background: an ? "var(--tc-blue-bg)" : "#fff" }}>
        {e.art ? <label style={{ ...kopfStil, cursor: "pointer" }}>{kopf}</label> : <div style={kopfStil}>{kopf}</div>}
        <div style={{ fontSize: 11, color: "var(--tc-text-2)", lineHeight: 1.5, marginTop: 3 }}>{e.text}{" "}
          <button style={{ border: "none", background: "none", padding: 0, font: "inherit", color: "var(--tc-text-3)", textDecoration: "underline", cursor: "pointer" }}
            title="Diesen Vorschlag nicht mehr zeigen, bis er sich ändert" onClick={() => setzeAus([...aus, e.id])}>Ausblenden</button></div>
        {e.knopf && <div style={{ display: "flex", marginTop: 4 }}>{e.knopf}</div>}
      </div>
    );
  };
  return (
    <div role="region" aria-label="Optimieren" style={{ ...rahmen, border: "2px solid var(--tc-blue)", background: "#fff" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 8px 4px 12px" }}>
        <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 700 }}>Was soll die App ändern?</div>
          <div role="status" style={{ fontSize: 11 }}>Bauende heute {bauende ? datum(bauende) : "offen"}. {status}</div></div>
        <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} title="Schliessen" onClick={() => onOffen(false)}>✕</button>
      </div>
      <div style={{ padding: "0 12px 8px" }}>
        {!bereit && <div style={{ marginTop: 6, padding: "8px 10px", background: "#fff7e6", border: "1px solid #f5d9a8", color: "#6b4a00", lineHeight: 1.5 }}>
          {fehlerTasks.length ? <>Bei {fehlerTasks.length} Task{fehlerTasks.length === 1 ? "" : "s"} stimmt die Mengenermittlung nicht: {fehlerTasks.slice(0, 5).map(t => t.name).join(", ")}{fehlerTasks.length > 5 ? ` … und ${fehlerTasks.length - 5} weitere` : ""}. Korrigiere die roten Felder im Tab Kalkulation, dann kann die App optimieren.</>
            : "Es gibt noch keine Tasks mit Terminen."}</div>}
        {zurWahl.map(zeile)}
        {bereit && zeit && !zeit.angehalten && zeitOffen && <div style={{ marginTop: 6, fontSize: 11, color: "var(--tc-text-2)", lineHeight: 1.5 }}>Der Ablauf ist schon so schnell, wie die App ihn mit den heutigen Angaben ordnen kann. In der Vorschau kannst du andere Einstellungen ausprobieren.</div>}
        {zeit?.angehalten && <div style={{ marginTop: 6, fontSize: 11, color: "var(--tc-text-2)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span style={{ flex: "1 1 180px" }}>Diese Simulation ist gross, das Rechnen dauert länger.</span>
          <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 10px" }} disabled={rechnet} onClick={() => setTrotzdem(sim)}>{rechnet ? "Wird gerechnet …" : "Zeitgewinn rechnen"}</button></div>}
        {hinweise.length > 0 && <details style={{ marginTop: 8 }}><summary style={{ cursor: "pointer", fontWeight: 600, color: orange }}>{hinweise.length} Hinweis{hinweise.length === 1 ? "" : "e"} zum Prüfen</summary>{hinweise.map(zeile)}</details>}
        {versteckt > 0 && <button className="tc-btn-ghost" style={{ ...klein, marginTop: 6 }} onClick={() => setzeAus(aus.filter(id => !eintraege.some(e => e.id === id)))}>{versteckt} ausgeblendet, wieder zeigen</button>}
      </div>
      {/* bleibt sichtbar, auch wenn die Auswahl höher ist als das Panel */}
      <div style={{ position: "sticky", bottom: 0, zIndex: 2, background: "#fff", padding: "8px 12px", borderTop: "1px solid var(--tc-border-light)" }}>
        <button className="tc-btn-primary" style={{ width: "100%" }} disabled={gewaehlt("grundlagen") ? false : !bereit || (nichts && !zeitOffen)} onClick={starten}>{gewaehlt("grundlagen") ? "Weiter zu den Korrekturen" : "Vorschau zeigen"}</button>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "2px 8px", marginTop: 4 }}>
          {sim.tasks.length > 1 && <button className="tc-btn-ghost" style={{ ...klein, color: "var(--tc-blue)", fontWeight: 600 }} title="Legt Gliederung und Ablaufregeln an, korrigiert Mengen und Kräne und rechnet die schnellste Reihenfolge. Du siehst zuerst eine kurze Liste und nimmst weg, was nicht stimmt."
            onClick={() => onVorbereiten(false)}>Bauablauf ganz neu erstellen …</button>}
          {bereit && <button className="tc-btn-ghost" style={klein} title="Öffnet die Vorschau mit den zuletzt verwendeten Einstellungen: Reihenfolge, Optionen, Kräne vorschlagen, automatisch nachführen, nur Dauern übernehmen" onClick={onEinstellungen}>Alle Einstellungen …</button>}
        </div>
        {sim.autoNachfuehren && <div style={{ fontSize: 11, color: "var(--tc-blue)", marginTop: 2 }}>Automatisch nachführen ist an: Änderungen werden sofort neu optimiert. Ausschalten unter «Alle Einstellungen …».</div>}
      </div>
    </div>
  );
}
