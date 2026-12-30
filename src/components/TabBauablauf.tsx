// TabBauablauf.tsx — alles zur Reihenfolge an einem Ort: oben die Regeln (Ablaufregeln und Reihenfolgen aus «Erst nach …»), ein Klick auf ein
// Bauteil im Modell beginnt eine neue; unten die Einstellungen (Arbeitsablauf im Bauteil, Reihenfolge der Gruppen und Bauteilarten, Begriffe). «Aktualisieren» rechnet neu und zeigt zuerst das Ergebnis (bauablaufAktualisieren.ts).
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt, Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import type { MitTragfolge } from "../hooks/useTragfolge";
import { useModellAuswahl } from "../hooks/useModellAuswahl";
import type { Rate, Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { CockpitAbschnitt, useEingeklappt } from "./cockpitCharts";
import ArbeitsablaufEditor from "./ArbeitsablaufEditor";
import AblaufRegelnEditor from "./AblaufRegelnEditor";
import GruppenReihenfolgeEditor from "./GruppenReihenfolgeEditor";
import BegriffeEditor from "./BegriffeEditor";
import ErstNachDialog from "./ErstNachDialog";
import Hinweis from "./Hinweis";
import PunkteMenu from "./PunkteMenu";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { geaendertText, parseBauablaufJson, regelnAlsJson } from "./ablaufRegeln";
import { einzelRegeln, erstNachLoesen } from "./erstNach";
import type { EinzelRegel } from "./erstNach";
import { ZEITLIMIT_MS } from "./auslastungOptimierenKran";
import { aktualisierenRechnen, nichtsZuUebernehmen, regelWirkung } from "./bauablaufAktualisieren";
import type { AktualisierVorschau, OptimierEinstellungen } from "./bauablaufAktualisieren";
import { REIHENFOLGE_LABEL } from "./vorschlaege";
import { pruefeZeitplanBereitschaft } from "./zeitplanUebernahmeHelpers";
import { begriffeVon, reihenfolgeFestlegen } from "./begriffe";
import { unbekannteWerte } from "./gruppieren";
import { anzahlGemeldet } from "./istStand";

interface Props {
  sim: SimProjekt | null; updateSim: (s: SimProjekt) => void; readOnly?: boolean; api: ApiInstance | null; projectId?: string | null;
  mitTragfolge: MitTragfolge;
  /** Tab offen — beim Verlassen wird die Markierung im Modell gelöscht */ sichtbar: boolean;
  /** Sprung zu 2. Reihenfolge (aus dem Dialog Auslastung optimieren) */ bauablaufSignal?: number;
}

const datum = (iso: string) => iso ? iso.slice(0, 10).split("-").reverse().join(".") : "–";

export default function TabBauablauf({ sim, updateSim, readOnly, api, projectId = null, mitTragfolge, sichtbar, bauablaufSignal = 0 }: Props) {
  const { eingeklappt: gemerkt, toggle } = useEingeklappt(projectId, "bauablauf");
  // Beim ersten Mal sind die Einstellungen zu, meistens geht es um die Regeln. gemerkt hält nur Abweichungen davon fest
  const eingeklappt: Record<string, boolean> = Object.fromEntries(["ablauf", "gruppen", "begriffe"].map(k => [k, !gemerkt[k]]));
  const toggleEingeklappt = toggle;
  const bauablaufRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!bauablaufSignal) return;
    if (eingeklappt["gruppen"]) toggleEingeklappt("gruppen");
    const id = setTimeout(() => bauablaufRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    return () => clearTimeout(id);
  }, [bauablaufSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  const [bauablaufFehler, setBauablaufFehler] = useState<string | null>(null);
  const [bauablaufInfo, setBauablaufInfo] = useState<string | null>(null); // nach dem Übernehmen
  const [aktualisiertSignal, setAktualisiertSignal] = useState(0); // «Aktualisieren» geklickt → weggeklickte Hinweise der Ablaufregeln wieder zeigen
  // Vorschau von «Aktualisieren». Nach dem Übernehmen bleiben ihre Hinweise stehen, bis man sie wegklickt oder neu rechnet
  const [ergebnis, setErgebnis] = useState<AktualisierVorschau | null>(null);
  const [uebernommen, setUebernommen] = useState(false);
  const [rechnet, setRechnet] = useState(false);
  const [ohneAenderung, setOhneAenderung] = useState<SimProjekt | null>(null); // für diesen Stand ergab «Aktualisieren» nichts Neues: Knopf grau, bis sich etwas ändert
  const abbruch = useRef<AbortController | null>(null);
  useEffect(() => () => abbruch.current?.abort(), []);
  const vorschau = ergebnis && (uebernommen ? ergebnis.von.id === sim?.id : ergebnis.von === sim) ? ergebnis : null;
  // «fest» aufgehoben: Ursachen aus einer Ablaufregel stehen unter dieser Regel (AblaufRegelnEditor), die übrigen oben mit «Zeigen ›»
  const [festAus, setFestAus] = useState(false), [ohneAus, setOhneAus] = useState(false);
  const festKonflikt = vorschau && !festAus && vorschau.gelockert.length ? { namen: vorschau.gelockert, widersprueche: vorschau.widersprueche } : null;
  // Tasks der untersten Gruppenebene (z.B. EG), die ohne Verbindung zur Gruppe darunter vor deren Ende beginnen — der Knopf legt die
  // Regel «Gruppe darunter» als Entwurf an
  const ohneDarunter = uebernommen && vorschau && !ohneAus && vorschau.ohneDarunter.length ? vorschau.ohneDarunter : null;
  const [festNr, setFestNr] = useState<number | null>(null);
  const [stufeFokus, setStufeFokus] = useState(false);
  const festAusblenden = () => { setFestAus(true); setFestNr(null); setStufeFokus(false); };
  const [vorlageSignal, setVorlageSignal] = useState(0);
  const gruppenAbschnittRef = useRef<HTMLDivElement>(null);
  const bauablaufImportRef = useRef<HTMLInputElement>(null);
  // Neue Regel oder eine Reihenfolge aus «Erst nach …» ändern. Beim Ändern rechnet der Dialog ohne die bisherige, damit sie nicht doppelt zählt
  const [erstNach, setErstNach] = useState<{ simId: string; markiert: ReadonlySet<string>; bisher?: { taskId: string; nach: ReadonlySet<string>; vor: ReadonlySet<string> } } | null>(null);
  const bisherId = erstNach?.bisher?.taskId;
  const dialogSim = useMemo(() => sim && bisherId ? erstNachLoesen(sim, bisherId) : sim, [sim, bisherId]);
  if (erstNach && erstNach.simId !== sim?.id) setErstNach(null); // andere Simulation geöffnet
  const [danach, setDanach] = useState(false); // nach «Übernehmen und optimieren» die Vorschau öffnen

  // Ein Klick auf ein Bauteil im Modell beginnt eine neue Regel. Was eine Regel beim Aufklappen markiert, zählt nicht als Klick
  const [, setzen] = useModellAuswahl(api, sichtbar && !readOnly && !!sim && !erstNach, neu => setErstNach({ simId: sim!.id, markiert: new Set(neu) }), true);
  // Beim Verlassen des Tabs wieder abwählen, sonst bietet Tab Taskmanager an, die Bauteile einer Regel einem Task zuzuordnen
  const hatMarkiert = useRef(false);
  const markieren = (guids: string[]) => { hatMarkiert.current = guids.length > 0; setzen(guids); };
  const erstNachSchliessen = () => { setErstNach(null); markieren([]); };
  useEffect(() => { if (!sichtbar && (hatMarkiert.current || erstNach)) markieren([]); }, [sichtbar]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!danach) return;
    setDanach(false);
    void aktualisieren();
  }, [danach]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const speichern = (neu: Stammdaten) => updateSim({ ...sim, stammdaten: neu });
  const rateAendern = (gewerkIdx: number, rateIdx: number, patch: Partial<Rate>) => speichern({ ...stammdaten,
    gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : { ...g, raten: g.raten.map((r, ri) => ri !== rateIdx ? r : { ...r, ...patch }) }) });
  const gemeldet = (() => { const n = anzahlGemeldet(sim.tasks); return n.bauteile + n.tasks; })();

  async function aktualisieren(wahl?: OptimierEinstellungen["reihenfolge"]) {
    abbruch.current?.abort();
    const a = abbruch.current = new AbortController();
    setBauablaufFehler(null); setBauablaufInfo(null); setAktualisiertSignal(n => n + 1);
    setFestAus(false); setOhneAus(false); setFestNr(null); setStufeFokus(false); setUebernommen(false); setRechnet(true);
    try {
      const v = await aktualisierenRechnen(sim!, mitTragfolge, a.signal, wahl);
      if (v && !a.signal.aborted) { setErgebnis(v); if (!wahl) setOhneAenderung(!v.ohne && nichtsZuUebernehmen(v) ? v.von : null); }
    } catch (e) {
      console.warn("[Bauablauf] Aktualisieren nicht möglich", e);
      if (!a.signal.aborted) setBauablaufFehler("Das Rechnen ist fehlgeschlagen. Es wurde nichts geändert.");
    } finally { if (abbruch.current === a) setRechnet(false); }
  }
  function verwerfen() { abbruch.current?.abort(); setRechnet(false); setErgebnis(null); festAusblenden(); }
  function uebernehmen() {
    if (!vorschau) return;
    setUebernommen(true);
    updateSim(vorschau.neu);
    setBauablaufInfo(vorschau.verschoben === 0 ? "Übernommen, keine Termine geändert." : `Übernommen: ${vorschau.verschoben} Task${vorschau.verschoben === 1 ? "" : "s"} neu terminiert, Bauende ${datum(vorschau.vorher)} → ${datum(vorschau.nachher)}.`);
  }

  // Bauablauf (Reihenfolge der Gruppen und Bauteilarten + Ablaufregeln) als Datei, siehe ablaufRegeln.ts
  function bauablaufExportieren() {
    const url = URL.createObjectURL(new Blob([regelnAlsJson(sim!.ablaufRegeln ?? [], bauablaufReihenfolge(sim!))], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${sim!.name}_Bauablauf.json`; a.click();
    URL.revokeObjectURL(url);
  }
  async function bauablaufImportieren(file: File) {
    setBauablaufFehler(null);
    try {
      const { regeln, gruppenReihenfolge } = parseBauablaufJson(await file.text());
      if (((sim!.ablaufRegeln?.length ?? 0) > 0 || (gruppenReihenfolge && sim!.gruppenReihenfolge)) &&
        !confirm(`Bestehender Bauablauf (${gruppenReihenfolge ? "Reihenfolge der Gruppen und " : ""}${sim!.ablaufRegeln?.length ?? 0} Ablaufregeln) wird durch den Import ersetzt. Fortfahren?`)) return;
      updateSim({ ...sim!, ablaufRegeln: regeln.length ? regeln : undefined, ...(gruppenReihenfolge ? { gruppenReihenfolge } : {}) });
    } catch (e) {
      setBauablaufFehler(e instanceof Error ? e.message : "Import fehlgeschlagen");
    } finally {
      if (bauablaufImportRef.current) bauablaufImportRef.current.value = "";
    }
  }

  return (
    <div style={{ padding: 14, fontFamily: "var(--tc-font)" }}>
      {/* Alles zur Reihenfolge an einem Ort — 1. innerhalb eines Bauteils, 2. Reihenfolge der Gruppen und Bauteilarten
          (weich: Vorrang beim Optimieren; zugleich unten → oben für «Gruppe darunter»), 3. Ablaufregeln (zwingend, ergeben Vorgänger) */}
      <div>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 10 }}>
          <Hinweis style={{ flex: 1, minWidth: 0 }} kopf={<span style={{ fontSize: 13, fontWeight: 700, color: "var(--tc-text)" }}>Bauablauf</span>}>
            Oben stehen die <b>Regeln</b>: was zwingend erst nach etwas anderem kommt. Für eine neue ein Bauteil im Modell anklicken. Unten
            die <b>Einstellungen</b>: Arbeitsablauf im Bauteil (zwingend), Reihenfolge der Gruppen und Bauteilarten (wer beim Optimieren zuerst
            Personal bekommt, zugleich unten → oben für «Gruppe darunter» in den Regeln) und die Begriffe im Modell. Wie gerechnet wird
            (Optimieren / Nur Dauern, Reihenfolge, Lücken füllen, Automatisch nachführen), steht im Dialog Auslastung optimieren
            (Tab Taskmanager → «Optimieren»). «Aktualisieren» rechnet alle Änderungen und zeigt zuerst das neue Bauende: Reihenfolge mit dem Gantt abgleichen (neue Gruppen
            und Bauteilarten hinten angehängt), Ablaufregeln anwenden und mit den Einstellungen des letzten Optimierens neu rechnen. Geändert wird erst mit «Übernehmen» — ein
            Schritt für «Rückgängig». ⋮ = Regeln und Reihenfolge der Gruppen als Datei exportieren/importieren; der Arbeitsablauf wird mit der Ressourcen-Datei übertragen.
          </Hinweis>
          {!readOnly && (
            <button className={`tc-btn-primary${ohneAenderung === sim && !rechnet ? " grau" : ""}`} style={{ fontSize: 11, padding: "0 10px", height: 24, flexShrink: 0 }} disabled={rechnet} onClick={() => void aktualisieren()}
              title="Änderungen aus Gantt, Kalkulation, Ressourcen und Bauablauf neu rechnen. Zuerst siehst du das neue Bauende, geändert wird erst mit «Übernehmen»">
              {rechnet ? "Wird gerechnet …" : "↻ Aktualisieren"}
            </button>
          )}
          <PunkteMenu title="Bauablauf exportieren / importieren" abschnitte={[
            { titel: "Export", eintraege: [{ label: "JSON", onClick: bauablaufExportieren, title: "Reihenfolge der Gruppen und Bauteilarten + Ablaufregeln als Datei — für andere Simulationen oder Projekte" }] },
            ...(!readOnly ? [{ titel: "Import", eintraege: [{ label: "JSON", onClick: () => bauablaufImportRef.current?.click(), title: "Aus einer exportierten Bauablauf-Datei übernehmen (ersetzt Reihenfolge und Regeln)" }] }] : []),
          ]} />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 10, fontSize: 12 }}>
          <span style={{ fontWeight: 600 }}>Baubeginn:</span>
          <input type="date" disabled={readOnly} value={sim.baubeginn ?? ""}
            onChange={e => updateSim({ ...sim!, baubeginn: e.target.value || undefined })}
            style={{ fontSize: 12, padding: "2px 4px", border: "1px solid #d4dce4", fontFamily: "inherit" }} />
          <Hinweis inZeile>
            Projektbeginn fürs Optimieren: kein geplanter Task beginnt davor. Tasks ohne Vorgänger (mit «Tasks ohne Vorgänger ab
            Projektbeginn») und Tasks ohne Termine im Gantt beginnen hier — so erstellt der Optimierer das Bauprogramm auch ohne
            Gantt-Termine, sofern die Tasks eine Dauer haben (Menge in Tab Kalkulation oder feste Dauer in der Spalte «Berechnet»).
            Meilensteine und Platzhalter (ohne Menge und ohne feste Dauer) bleiben, wo sie sind. Leer = frühester Start aller Tasks.
          </Hinweis>
        </div>
        <input ref={bauablaufImportRef} type="file" accept=".json" style={{ display: "none" }}
          onChange={e => e.target.files?.[0] && bauablaufImportieren(e.target.files[0])} />
        {bauablaufFehler && <div className="alert err" style={{ marginBottom: 10 }}>! {bauablaufFehler}</div>}
        {vorschau && !uebernommen && (() => {
          const v = vorschau, tage = Math.round((Date.parse(v.nachher.slice(0, 10)) - Date.parse(v.vorher.slice(0, 10))) / 864e5);
          return (
            <div role="region" aria-label="Vorschau" style={{ marginBottom: 10, padding: "8px 10px", background: "var(--tc-blue-bg)", border: "1px solid #c5dbef", fontSize: 12, color: "var(--tc-text-2)", lineHeight: 1.5, opacity: rechnet ? 0.6 : 1 }}>
              {v.verschoben === 0 ? <div>Es ändern sich keine Termine. Bauende {datum(v.nachher)}.{v.sonst.length > 0 && <> Neu {v.sonst.length === 1 && v.sonst[0] !== "Vorgänger" ? "ist" : "sind"} nur {v.sonst.join(" und ")}.</>}</div>
                : <div>Bauende {datum(v.vorher)} → <b style={{ color: "var(--tc-text)" }}>{datum(v.nachher)}</b>{tage !== 0 && <b style={{ color: tage > 0 ? "#b45309" : "#1e7a45" }}> ({Math.abs(tage)} Tag{Math.abs(tage) === 1 ? "" : "e"} {tage > 0 ? "später" : "früher"})</b>}, {v.verschoben} Task{v.verschoben === 1 ? " bekommt" : "s bekommen"} neue Termine.</div>}
              {v.ohne === "keineTasks" && <div>Es gibt keine Tasks zum Optimieren.</div>}
              {v.ohne === "mengen" && <div style={{ color: "#b45309" }}>Nur Reihenfolge und Regeln, nicht neu optimiert: Bei {v.fehlerTasks!.length} Task{v.fehlerTasks!.length === 1 ? " fehlt" : "s fehlen"} Mengen (Tab Kalkulation): {v.fehlerTasks!.slice(0, 5).join(", ")}{v.fehlerTasks!.length > 5 ? " …" : ""}</div>}
              {v.ohne === "zeit" && <div style={{ color: "#b45309" }}>Nur Reihenfolge und Regeln, nicht neu optimiert: Das Rechnen dauerte zu lange (über {ZEITLIMIT_MS / 1000} s). Versuche es nochmals oder wähle eine andere Reihenfolge.</div>}
              {(!v.ohne || v.ohne === "zeit") && <label style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 }}>Reihenfolge
                <select value={v.einstellungen.reihenfolge} disabled={rechnet} onChange={e => void aktualisieren(e.target.value as OptimierEinstellungen["reihenfolge"])}
                  style={{ fontSize: 12, padding: "2px 4px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff" }}>
                  {Object.entries(REIHENFOLGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>{v.vorgeschlagen && <span style={{ fontSize: 11, color: "var(--tc-text-3)" }}>Vorschlag mit dem frühesten Bauende</span>}</label>}
              {gemeldet > 0 && v.verschoben > 0 && <div style={{ fontSize: 11, color: "#8a5a00" }}>Es sind schon Bauteile oder Tasks als fertig gemeldet. Das Optimieren kennt den Baufortschritt nicht und kann auch sie verschieben.</div>}
              <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                <button className={`tc-btn-primary${nichtsZuUebernehmen(v) ? " grau" : ""}`} title={nichtsZuUebernehmen(v) ? "Es gibt nichts zu übernehmen, der Bauablauf ist aktuell." : undefined}
                  style={{ fontSize: 11, padding: "0 12px", height: 24 }} disabled={rechnet} onClick={uebernehmen}>Übernehmen</button>
                <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "0 10px", height: 24 }} onClick={verwerfen}>Abbrechen</button>
              </div>
            </div>);
        })()}
        {festKonflikt && (() => {
          // Ursachen aus einer Ablaufregel stehen unter dieser Regel — hier nur ein Verweis; die übrigen (Vorgänger von Hand /
          // automatisch) hier mit «Zeigen ›» zur Reihenfolge der Gruppen
          const { namen, widersprueche } = festKonflikt;
          const ohneRegel = widersprueche.filter(x => !x.regelId);
          const regelNamen = [...new Set(widersprueche.filter(x => x.regelId).map(x => x.regelId!))]
            .map(id => (sim.ablaufRegeln ?? []).find(r => r.id === id)?.name).filter((n): n is string => !!n);
          const w = festNr !== null ? ohneRegel[festNr] : undefined;
          const taskById = new Map(sim.tasks.map(t => [t.id, t]));
          const name = (id: string) => taskById.get(id)?.name ?? id;
          const herkunft = (x: typeof widersprueche[number]) => {
            const t = taskById.get(x.taskId);
            return t?.regelVorgaenger?.includes(x.vorgaengerId) ? "aus einer Ablaufregel"
              : t?.autoVorgaenger?.includes(x.vorgaengerId) || t?.optimierung?.vorgaenger?.includes(x.vorgaengerId) ? "automatisch gesetzt (Auto-Vorgänger / Optimieren)"
              : "von Hand gesetzt";
          };
          const zeigen = () => {
            if (!ohneRegel.length) return;
            setFestNr(festNr === null ? 0 : (festNr + 1) % ohneRegel.length);
            setStufeFokus(true);
            if (eingeklappt["gruppen"]) toggleEingeklappt("gruppen");
            setTimeout(() => gruppenAbschnittRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
          };
          return (
            <div className="alert err" style={{ marginBottom: 10, display: "flex", alignItems: "flex-start", gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>! Feste Reihenfolge («fest» in der Reihenfolge der Gruppen) widerspricht Vorgängern oder Ablaufregeln — für {namen.length} Task{namen.length === 1 ? "" : "s"} {uebernommen ? "aufgehoben" : "wird sie aufgehoben"}
                  {widersprueche.length === 0 ? <>: {namen.slice(0, 6).join(", ")}{namen.length > 6 ? " …" : ""}</> : "."}</div>
                {regelNamen.length > 0 && (
                  <div style={{ marginTop: 3 }}>Ursache bei der Ablaufregel {regelNamen.map((n, i) => <span key={i}>{i > 0 ? ", " : ""}<b>«{n}»</b></span>)} — Erklärung dort (unter der Regel).</div>
                )}
                {ohneRegel.length > 0 && !w && (
                  <div style={{ marginTop: 3 }}>{ohneRegel.length} Ursache{ohneRegel.length === 1 ? "" : "n"} durch Vorgänger ohne Ablaufregel — «Zeigen ›».</div>
                )}
                {w && (
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px solid rgba(0,0,0,.08)" }}>
                    {w.stufe ? <>
                      <b>«{name(w.taskId)}»</b> ({w.taskWert}) wartet auf seinen Vorgänger <b>«{name(w.vorgaengerId)}»</b> ({w.vorgaengerWert}) — {herkunft(w)}.
                      {" "}«fest» bei <b>{w.stufe}</b> verlangt aber, dass {w.vorgaengerWert} erst beginnt, wenn alles in {w.taskWert} (derselben Gruppen darüber) fertig ist.
                      Beides zusammen geht nicht — deshalb ist «fest» für diesen Task aufgehoben.
                      <div style={{ marginTop: 3 }}>Lösung: den Vorgänger im Gantt entfernen, oder {w.stufe} in der Reihenfolge der Gruppen auf «weich» stellen.</div>
                    </> : <>
                      <b>«{name(w.taskId)}»</b> wartet auf seinen Vorgänger <b>«{name(w.vorgaengerId)}»</b> ({herkunft(w)}), der selbst wegen «fest» blockiert ist.
                    </>}
                  </div>
                )}
              </div>
              {ohneRegel.length > 0 && (
                <button type="button" className="tc-btn-secondary" style={{ flexShrink: 0, fontSize: 11, padding: "3px 10px" }} onClick={zeigen}
                  title={"Ursache erklären und zur Reihenfolge der Gruppen springen; nochmals klicken: nächste Stelle"}>
                  {ohneRegel.length > 1 && festNr !== null ? `Zeigen ${festNr + 1}/${ohneRegel.length} ›` : "Zeigen ›"}
                </button>
              )}
              <button type="button" title="Hinweis ausblenden (auch unter den Regeln) — erscheint wieder beim nächsten «↻ Aktualisieren»"
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: "inherit", padding: "2px 0 0", lineHeight: 1, flexShrink: 0 }}
                onClick={festAusblenden}>✕</button>
            </div>
          );
        })()}
        {ohneDarunter && (() => {
          const name = (id: string) => sim.tasks.find(t => t.id === id)?.name ?? id;
          const d = (iso: string) => iso.split("-").reverse().join(".");
          const b = ohneDarunter[0];
          return (
            <div style={{ marginBottom: 10, padding: "6px 10px", background: "#fff7e6", border: "1px solid #f5d9a8", color: "#8a5a00", fontSize: 11, display: "flex", alignItems: "flex-start", gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div><b>{ohneDarunter.length} Task{ohneDarunter.length === 1 ? "" : "s"} im {b.wert}</b> beginn{ohneDarunter.length === 1 ? "t" : "en"} vor dem Ende von {b.darunter} derselben Gruppe
                  und {ohneDarunter.length === 1 ? "ist" : "sind"} über keinen Vorgänger damit verbunden — das Personal hat dort Lücken gefüllt, weil keine Regel sie hält:</div>
                <div style={{ marginTop: 2 }}>{ohneDarunter.slice(0, 5).map(o => `«${name(o.taskId)}» (${o.darunter} bis ${d(o.endeDarunter)})`).join(", ")}{ohneDarunter.length > 5 ? ` … und ${ohneDarunter.length - 5} weitere` : ""}</div>
                <div style={{ marginTop: 3 }}>Vorschlag: Regel «Erst Decke fertig, dann … — <b>Gruppe darunter</b>, Ebene {b.ebene}» — {b.wert} beginnt dann erst nach der Decke im {b.darunter} derselben Gruppe.
                  Ist der frühe Beginn gewollt (z.B. unabhängige Bauteile), Hinweis ausblenden.</div>
              </div>
              {!readOnly && <button type="button" className="tc-btn-secondary" style={{ flexShrink: 0, fontSize: 11, padding: "3px 10px" }}
                title="Neue Regel «Geschoss nach Decke darunter» als Entwurf unter «Regeln» anlegen — Bauteilart prüfen, speichern, dann «↻ Aktualisieren»"
                onClick={() => setVorlageSignal(n => n + 1)}>+ Regel anlegen</button>}
              <button type="button" title="Hinweis ausblenden — erscheint wieder beim nächsten «↻ Aktualisieren»"
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: "inherit", padding: "2px 0 0", lineHeight: 1, flexShrink: 0 }}
                onClick={() => setOhneAus(true)}>✕</button>
            </div>
          );
        })()}
        {bauablaufInfo && <div style={{ marginBottom: 10, padding: "6px 10px", background: "var(--tc-blue-bg)", border: "1px solid #c5dbef", fontSize: 11, color: "var(--tc-text-2)" }}>
          {bauablaufInfo} <span style={{ color: "var(--tc-text-3)" }}>Rückgängig oben in der Kopfzeile.</span></div>}
        {erstNach && !readOnly ? (
          <ErstNachDialog key={bisherId ?? "neu"} imTab sichtbar={sichtbar} neueRegel={!erstNach.bisher} api={api} sim={dialogSim!} markiert={erstNach.markiert} bisher={erstNach.bisher}
            optimierbar={pruefeZeitplanBereitschaft(sim.tasks, stammdaten).bereit} onSchliessen={erstNachSchliessen}
            onUebernehmen={(neu, optimieren) => { updateSim(neu); erstNachSchliessen(); setBauablaufInfo(optimieren ? null : bisherId ? "Regel geändert." : "Regel übernommen."); setDanach(optimieren); }} />
        ) : api && !readOnly && <div role="note" style={{ marginBottom: 12, padding: "9px 12px", background: "#fff8e1", border: "1px solid #f2c94c", borderRadius: 5, fontSize: 12, color: "var(--tc-text)" }}><b>Neue Regel:</b> Klicke ein Bauteil im Modell an.</div>}
        {/* Solange eine Regel entsteht, ist der Rest gesperrt: Ein Klick auf eine andere Regel würde Bauteile markieren, die dann als gewählt gälten */}
        <div inert={!!erstNach} style={erstNach ? { opacity: 0.45 } : undefined}>
        <div style={{ marginBottom: 20 }}>
          <Hinweis style={{ marginBottom: 6 }} kopf={<span style={{ fontSize: 13, fontWeight: 700, color: "var(--tc-text)" }}>Regeln ({(sim.ablaufRegeln?.length ?? 0) + einzelRegeln(sim.tasks).length})</span>}>«Erst A fertig, dann B» — z.B. Elemente erst versetzen, wenn die Platte darunter fertig ist, oder die Kanalisation einer Etappe vor ihrem Magerbeton. A und B wählen Tasks nach Gruppe, Bauteilart, Kategorie, Unternehmer oder Name (mehrere Bedingungen = alle müssen zutreffen, mehrere Werte = einer genügt; «ausser» = keiner darf zutreffen). Bezug: überall, nur in derselben Gruppe (z.B. selbe Etappe) oder Gruppe darunter (unten → oben wie in Stufe 2, auf den Ebenen darüber dieselbe Gruppe). Vorlage «Kranaussparung»: schliesst diese Decken erst nach allen Arbeiten mit Kran. Ein Klick auf eine Regel markiert ihre Bauteile im Modell. Die Regeln setzen nach jeder Änderung automatische Vorgänger (blau, Tooltip «Ablaufregel») — nur die nötigen — und gelten so beim Optimieren, Nachführen und Ausrichten. Zu früh beginnende Tasks rücken nach hinten. Von Hand gesetzte Vorgänger bleiben; Regel ausschalten oder löschen entfernt ihre Vorgänger.</Hinweis>
          <AblaufRegelnEditor sim={sim} updateSim={updateSim} readOnly={!!readOnly} aktualisiertSignal={aktualisiertSignal}
            onMarkieren={markieren} wirkungRechnen={regelWirkung}
            festKonflikte={festKonflikt?.widersprueche.filter(w => w.regelId)} onFestAusblenden={festAusblenden} vorlageSignal={vorlageSignal} />
          <EinzelRegeln sim={sim} readOnly={!!readOnly} onMarkieren={markieren} onLoeschen={id => updateSim(erstNachLoesen(sim, id))}
            onAendern={e => { const guids = (ts: Task[]) => new Set(ts.flatMap(t => t.objektGuids)); setErstNach({ simId: sim.id, markiert: guids([e.task]), bisher: { taskId: e.task.id, nach: guids(e.nach), vor: guids(e.vor) } }); }} />
        </div>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--tc-text)", marginBottom: 8 }}>Einstellungen</div>
        {stammdaten.gewerke.length > 0 && (<>
            <CockpitAbschnitt titel="Arbeitsablauf im Bauteil" eingeklappt={!!eingeklappt["ablauf"]} onToggle={() => toggleEingeklappt("ablauf")}
              hinweis={<>Zwingend: in welcher Reihenfolge die Leistungspositionen an einem Task arbeiten (z.B. Schalung → Bewehrung → Beton). Gilt für berechnete Dauer, Personal je Tag und Optimierung. Wird mit der Ressourcen-Datei übertragen.</>}>
              <ArbeitsablaufEditor stammdaten={stammdaten} readOnly={readOnly}
                onRateAendern={(gewerkKey, kuerzel, patch) => {
                  const gi = stammdaten.gewerke.findIndex(g => g.key === gewerkKey);
                  const ri = gi >= 0 ? stammdaten.gewerke[gi].raten.findIndex(r => r.kuerzel === kuerzel) : -1;
                  if (ri >= 0) rateAendern(gi, ri, patch);
                }}
                onRatenAendern={aenderungen => speichern({
                  ...stammdaten,
                  gewerke: stammdaten.gewerke.map(g => ({ ...g, raten: g.raten.map(r => {
                    const a = aenderungen.find(x => x.gewerkKey === g.key && x.kuerzel === r.kuerzel);
                    return a ? { ...r, ...a.patch } : r;
                  }) })),
                })} />
            </CockpitAbschnitt>
        </>)}
        <div ref={bauablaufRef} />
        <div ref={gruppenAbschnittRef} style={stufeFokus ? { outline: "2px solid #e0a43a", outlineOffset: 2 } : undefined}>
        <CockpitAbschnitt titel="Reihenfolge der Gruppen und Bauteilarten" eingeklappt={!!eingeklappt["gruppen"]} onToggle={() => toggleEingeklappt("gruppen")}
          hinweis={<>Weich: wer beim Optimieren mit Reihenfolge «Nach Gruppen» zuerst Personal bekommt — Stufe für Stufe von oben nach unten (z.B. zuerst Etappe, dann Geschoss, dann Bauteilart), bei Gleichstand der kritische Pfad. Ist in der vorderen Gruppe gerade nichts möglich, arbeiten die Leute schon in der nächsten. Die Reihenfolge der Werte einer Gruppenebene gilt zugleich als unten → oben für den Bezug «Gruppe darunter» der Ablaufregeln (z.B. UG → EG → 1.OG). Gleichnamige Gruppen zählen gleich (z.B. «UG» in jeder Etappe); Tasks ausserhalb der Gruppen kommen zuerst. Wirkt beim nächsten Optimieren.</>}>
          <div style={readOnly ? { pointerEvents: "none", opacity: 0.7 } : undefined}>
            <GruppenReihenfolgeEditor wert={bauablaufReihenfolge(sim)} stammdaten={stammdaten}
              onChange={g => updateSim({ ...sim!, gruppenReihenfolge: g })} />
            {bauablaufReihenfolge(sim).stufen.filter(s => s.quelle === "gruppe").map(s => {
              const fremd = unbekannteWerte(s.werte, begriffeVon(sim));
              return fremd.length > 0 && (
                <div key={s.ebene} style={{ marginTop: 6, padding: "6px 10px", background: "#fff7e6", border: "1px solid #f5d9a8", fontSize: 11, color: "#8a5a00", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 8px" }}>
                  <span style={{ flex: "1 1 240px" }}>Gruppenebene {s.ebene}: Den Platz von {fremd.slice(0, 5).map(w => `«${w}»`).join(", ")}{fremd.length > 5 ? " …" : ""} in der Reihenfolge kennt die App nicht.
                    Stimmt sie nicht, wirken Regeln mit «Gruppe darunter» falsch. Oben ziehen, dann bestätigen.</span>
                  <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 8px" }}
                    onClick={() => updateSim({ ...sim!, gruppenReihenfolge: bauablaufReihenfolge(sim!), begriffe: reihenfolgeFestlegen(sim!.begriffe, s.werte) })}>Reihenfolge stimmt</button>
                </div>
              );
            })}
          </div>
        </CockpitAbschnitt>
        </div>
        <CockpitAbschnitt titel="Begriffe im Modell" eingeklappt={!!eingeklappt["begriffe"]} onToggle={() => toggleEingeklappt("begriffe")}
          hinweis={<>Wie Etappen, Geschosse und Bauteile in diesem Projekt heissen. Daraus erkennt die App die Gliederung, die Kranfundamente und die Bauteile für die Vorlagen der Ablaufregeln. Gilt nur für dieses Projekt.</>}>
          <BegriffeEditor wert={sim.begriffe} readOnly={!!readOnly} onChange={b => updateSim({ ...sim!, begriffe: b })} />
        </CockpitAbschnitt>
        </div>
      </div>
    </div>
  );
}

const knopf: React.CSSProperties = { border: "1px solid var(--tc-border)", background: "#fff", cursor: "pointer", fontSize: 11, padding: "1px 8px", color: "var(--tc-text-2)", fontFamily: "inherit" };

/** Reihenfolgen aus «Erst nach …»: einzelne Bauteile, von Hand im Modell gewählt */
function EinzelRegeln({ sim, readOnly, onMarkieren, onAendern, onLoeschen }: { sim: SimProjekt; readOnly: boolean; onMarkieren: (guids: string[]) => void;
  onAendern: (e: EinzelRegel) => void; onLoeschen: (id: string) => void }) {
  const [offen, setOffen] = useState<string | null>(null);
  const liste = einzelRegeln(sim.tasks), namen = (ts: Task[]) => ts.map(t => `«${t.name}»`).join(", ");
  if (!liste.length) return null;
  return (
    <div style={{ marginTop: 14, fontSize: 11 }}>
      <div style={{ fontWeight: 600, color: "var(--tc-text)", marginBottom: 4 }}>Einzelne Bauteile («Erst nach …»)</div>
      {liste.map(e => {
        const { task, nach, vor } = e, istOffen = offen === task.id;
        const klick = () => { setOffen(istOffen ? null : task.id); onMarkieren(istOffen ? [] : [...new Set([task, ...nach, ...vor].flatMap(t => t.objektGuids))]); };
        return (
          <div key={task.id} style={{ border: "1px solid var(--tc-border-light)", background: "#fff", marginBottom: 6 }}>
            <button type="button" aria-expanded={istOffen} onClick={klick} style={{ display: "block", width: "100%", textAlign: "left", border: "none", background: "none", cursor: "pointer", padding: "6px 8px", fontFamily: "inherit", fontSize: 11, lineHeight: 1.4 }}>
              <span style={{ fontWeight: 600, color: "var(--tc-text)" }}>{istOffen ? "▾" : "▸"} {task.name}</span>
              {task.erstNachAm && <span title="Letzte Änderung" style={{ color: "var(--tc-text-3)", whiteSpace: "nowrap" }}> ({geaendertText(task.erstNachAm)})</span>}
              <span style={{ display: "block", color: "var(--tc-text-2)", overflowWrap: "anywhere" }}>{nach.length > 0 && <>Erst nach {namen(nach)}</>}{nach.length > 0 && vor.length > 0 && ", aber "}{vor.length > 0 && <>{nach.length ? "vor" : "Vor"} {namen(vor)}</>}.</span>
            </button>
            {istOffen && !readOnly && <div style={{ display: "flex", gap: 6, padding: "0 8px 8px 20px" }}>
              <button type="button" style={knopf} onClick={() => { onMarkieren([]); onAendern(e); }}>Ändern</button>
              <button type="button" style={knopf} title="Hebt nur die Reihenfolge auf. Der Task mit seinen Bauteilen bleibt"
                onClick={() => { if (confirm(`Reihenfolge für «${task.name}» löschen? Der Task mit seinen Bauteilen bleibt bestehen.`)) { setOffen(null); onMarkieren([]); onLoeschen(task.id); } }}>Löschen</button>
            </div>}
          </div>);
      })}
    </div>
  );
}
