// TabRessourcen.tsx — Stammdaten-Editor (Leistungswerte/Personal/CHF je Bauteil-Kürzel), Basis
// für die Menge→Tage-Kalkulation (Tab Kalkulation) und die Kosten-Auswertung (Tab Kosten).
import { useState, useEffect, useRef } from "react";
import type { SimProjekt } from "../types";
import { istGruppe, nsKey } from "../types";
import type { Gewerk, GewerkeKatalog, Rate, Stammdaten, AusschlussFilter } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, effektiveArbeitszeit, mitArbeitszeit, GEWERKE_KATALOGE, mengenRelevanteSignatur, alleKuerzel, stammdatenAlsJson, parseStammdatenJson, stammdatenAlsCsv, parseStammdatenCsv, ausschlussFilterListe, aktiveFilterIds, einheitUmrechnungsfaktor, istRateKranpflichtig, ebkpSetzen } from "./stammdatenHelpers";
import { StatTile, CockpitAbschnitt, useEingeklappt } from "./cockpitCharts";
import KranPersonalEditor from "./KranPersonalEditor";
import ArbeitsablaufEditor from "./ArbeitsablaufEditor";
import AblaufRegelnEditor from "./AblaufRegelnEditor";
import GruppenReihenfolgeEditor from "./GruppenReihenfolgeEditor";
import Hinweis from "./Hinweis";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { regelnAlsJson, parseBauablaufJson, simRegelnAnwenden, regelnAnwenden, ohneVerbindungDarunter } from "./ablaufRegeln";
import type { OhneDarunter } from "./ablaufRegeln";
import { optimiereAuslastung, optimierungUebernehmen, terminSignatur } from "./auslastungOptimieren";
import type { FestWiderspruch } from "./auslastungOptimierenKran";
import { ZEITLIMIT_MS } from "./auslastungOptimierenKran";
import { pruefeZeitplanBereitschaft } from "./zeitplanUebernahmeHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import EntwurfInput from "./EntwurfInput";
import { fmtZahl } from "./zahlFormat";
import type { Arbeitszeit } from "./zeitHelpers";
import { pruefeArbeitszeit, arbeitszeitStunden } from "./zeitHelpers";
import type { ApiInstance } from "../hooks/useApi";
import { ladeAttributListe, ladeObjektAttribute, attrItemsAusWerten, keyZuAttrItem, type AttrItem } from "./modelHelpers";
import { parseFormel, FormelFehler } from "./formelHelpers";
import { preisFraglich } from "./vorbereiten";
import { begriffeVon, reihenfolgeFestlegen } from "./begriffe";
import { unbekannteWerte } from "./gruppieren";
import BegriffeEditor from "./BegriffeEditor";
import { berechneAlleMengen, mengenStandJetzt } from "./mengenBerechnung";
import type { MeldungStufe } from "./mengenBerechnung";
import Schwebend from "./Schwebend";
import ImportFortschritt from "./ImportFortschritt";
import type { ImportStand } from "./ImportFortschritt";
import { lsGet, lsSet } from "../hooks/lokalSpeicher";
import PunkteMenu from "./PunkteMenu";

interface Props {
  sim: SimProjekt | null; updateSim: (s: SimProjekt) => void; readOnly?: boolean; api?: ApiInstance | null;
  selektion?: number[]; aktivesModellId?: string | null; projectId?: string | null;
  /** Sprung aus Tab AVOR («Zur Kranplanung»): bei jeder Erhöhung «Kräne & Personal» aufklappen und dorthin scrollen */
  kranplanungSignal?: number;
  bauablaufSignal?: number; // Sprung zu Bauablauf → 2. Reihenfolge (aus dem Dialog Auslastung optimieren)
  /** Knopf «Zur Kranoptik» (Kräne & Personal) → Tab AVOR */
  onZuKranoptik?: () => void;
}

const NEUE_RATE: Rate = { kuerzel: "", bezeichnung: "", leistungswertHProEinheit: null, anzahlPersonen: 1, chfProEinheit: null };

// Grid-Spalten der Raten-Tabelle — verstellbar per Drag, siehe startResize (gleiches Prinzip wie
// Tab Kalkulation). "aktion" (ƒx), "kran" (kranpflichtig-Checkbox je Kürzel), "total" (Mengen-Summe
// aus Tab Kalkulation) und "entfernen" (×, ganz am Zeilenende) sind fix, nicht per Drag verstellbar.
// Die Ausschlussfilter (welche Bauteile bei der Mengenermittlung ignoriert werden) sitzen nicht in
// dieser Zeile, sondern im aufklappbaren Formel-Bereich, siehe weiter unten.
const RATEN_SPALTEN = ["kuerzel", "bezeichnung", "lw", "personen", "unternehmer", "chf", "npk", "ebkp"] as const;
type RatenSpalte = typeof RATEN_SPALTEN[number];
const RATEN_SPALTEN_LABEL: Record<RatenSpalte, string> = { kuerzel: "Leistungsposition", bezeichnung: "Bezeichnung", lw: "LW [h/Einh.]", personen: "Min. Personen", unternehmer: "Unternehmer", chf: "Einheitspreis [CHF/Einh.]", npk: "NPK", ebkp: "eBKP" };
const RATEN_COL_DEFAULT: Record<RatenSpalte, number> = { kuerzel: 110, bezeichnung: 220, lw: 80, personen: 60, unternehmer: 120, chf: 70, npk: 110, ebkp: 80 };
// NPK und eBKP nur auf Wunsch (⋮ → Optionen), von Anfang an, sobald Nummern erfasst sind
const LS_NUMMERN = "4d-ressourcen-nummern";
const NUMMER_STIL: React.CSSProperties = { width: "100%", minWidth: 0, fontSize: 12, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit" };
const UNTERNEHMER_LISTE_ID = "tc-unternehmer-liste";
const AKTION_BREITE = 32; // ƒx-Button
const KRAN_BREITE = 76; // kranpflichtig-Checkbox + Kranzeit % je Leistungsposition
const TOTAL_BREITE = 110; // Mengen-Summe je Kürzel, rot bei fehlenden/fehlerhaften Mengen (siehe Tab Kalkulation)
const ENTFERNEN_BREITE = 26; // ×-Button, ganz am Zeilenende
const LS_RATEN_COLW = "4d-ressourcen-raten-colw";

export default function TabRessourcen({ sim, updateSim, readOnly, api, selektion = [], aktivesModellId = null, projectId = null, kranplanungSignal = 0, bauablaufSignal = 0, onZuKranoptik }: Props) {
  const [ladeErgebnis, setLadeErgebnis] = useState<string | null>(null);
  const [importFehler, setImportFehler] = useState<string | null>(null);
  const [importStand, setImportStand] = useState<ImportStand | null>(null); // Fenster mit Ladebalken beim Ressourcen-Import
  const importAntwort = useRef<((ja: boolean) => void) | null>(null); // Antwort auf die Rückfrage im Import-Fenster
  // Ergebnis von "Mengen berechnen": fett grün/orange/rot, beim nächsten Klick irgendwo wieder grau (wie Tab Kalkulation)
  const [mengenLaeuft, setMengenLaeuft] = useState(false);
  const [mengenMeldung, setMengenMeldung] = useState<{ text: string; stufe: MeldungStufe } | null>(null);
  const [mengenFrisch, setMengenFrisch] = useState(false);
  useEffect(() => { if (mengenMeldung) setMengenFrisch(true); }, [mengenMeldung]);
  useEffect(() => {
    const grau = () => setMengenFrisch(false);
    document.addEventListener("pointerdown", grau, true);
    return () => document.removeEventListener("pointerdown", grau, true);
  }, []);
  const importInputRef = useRef<HTMLInputElement>(null);
  const importCsvInputRef = useRef<HTMLInputElement>(null);
  const [neueKategorieName, setNeueKategorieName] = useState("");
  const [attrListe, setAttrListe] = useState<AttrItem[] | null>(null);
  const [attrLaedt, setAttrLaedt] = useState(false);
  const [pickerOffenFuer, setPickerOffenFuer] = useState<string | null>(null); // "gewerkIdx-rateIdx"
  const [pickerQuery, setPickerQuery] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const [formelOffenFuer, setFormelOffenFuer] = useState<Set<string>>(new Set()); // "gewerkIdx-rateIdx", eingeklappt per Default
  const [oeffnungPickerOffenFuer, setOeffnungPickerOffenFuer] = useState<string | null>(null); // "gewerkIdx-rateIdx-filterId"
  const [oeffnungPickerQuery, setOeffnungPickerQuery] = useState("");
  const oeffnungPickerRef = useRef<HTMLDivElement>(null);
  const einheitFocusRef = useRef<Record<number, string>>({});
  const lsRatenColwKey = nsKey(LS_RATEN_COLW, projectId);
  const { eingeklappt, toggle: toggleEingeklappt } = useEingeklappt(projectId, "ressourcen");
  // Sprung aus Tab AVOR («Zur Kranplanung»): Kräne & Personal aufklappen und hinscrollen (nach dem Umschalten des Tabs)
  const kranplanungRef = useRef<HTMLDivElement>(null);
  // Sprung aus dem Dialog Auslastung optimieren («bearbeiten»): Bauablauf → 2. Reihenfolge aufklappen und hinscrollen
  const bauablaufRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!bauablaufSignal) return;
    if (eingeklappt["gruppen"]) toggleEingeklappt("gruppen");
    const id = setTimeout(() => bauablaufRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    return () => clearTimeout(id);
  }, [bauablaufSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  const [bauablaufFehler, setBauablaufFehler] = useState<string | null>(null);
  const [bauablaufInfo, setBauablaufInfo] = useState<string | null>(null); // Ergebnis von «Aktualisieren»
  const [aktualisiertSignal, setAktualisiertSignal] = useState(0); // «Aktualisieren» geklickt → weggeklickte Hinweise der Ablaufregeln wieder zeigen
  // «fest» aufgehoben (beim Aktualisieren): Tasks und je Ursache Vorgänger, Stufe und ggf. die Ablaufregel — Ursachen aus einer Regel
  // stehen unter dieser Regel (AblaufRegelnEditor), die übrigen oben mit «Zeigen ›» zur Stufe 2; ✕ blendet aus bis zum nächsten «Aktualisieren»
  const [festKonflikt, setFestKonflikt] = useState<{ namen: string[]; widersprueche: (FestWiderspruch & { regelId?: string })[] } | null>(null);
  const [festNr, setFestNr] = useState<number | null>(null);
  const festAusblenden = () => { setFestKonflikt(null); setFestNr(null); setStufeFokus(false); };
  // Prüfung nach «Aktualisieren»: Tasks der untersten Gruppenebene (z.B. EG), die ohne Verbindung zur Gruppe darunter vor deren
  // Ende beginnen (ohneVerbindungDarunter) — Button legt die Regel «Gruppe darunter» als Entwurf an (AblaufRegelnEditor)
  const [ohneDarunter, setOhneDarunter] = useState<OhneDarunter[] | null>(null);
  const [vorlageSignal, setVorlageSignal] = useState(0);
  const gruppenAbschnittRef = useRef<HTMLDivElement>(null);
  const [stufeFokus, setStufeFokus] = useState(false);
  const bauablaufImportRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!kranplanungSignal) return;
    if (eingeklappt["kraene"]) toggleEingeklappt("kraene");
    const id = setTimeout(() => kranplanungRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    return () => clearTimeout(id);
  }, [kranplanungSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ratenColW, setRatenColW] = useState<Record<RatenSpalte, number>>(() => {
    try {
      const raw = localStorage.getItem(lsRatenColwKey);
      return raw ? { ...RATEN_COL_DEFAULT, ...JSON.parse(raw) } : { ...RATEN_COL_DEFAULT };
    } catch { return { ...RATEN_COL_DEFAULT }; }
  });

  useEffect(() => {
    try { localStorage.setItem(lsRatenColwKey, JSON.stringify(ratenColW)); } catch { /* ignore */ }
  }, [ratenColW, lsRatenColwKey]);

  function startResize(spalte: RatenSpalte, e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sw = ratenColW[spalte];
    const onMove = (ev: MouseEvent) => setRatenColW(prev => ({ ...prev, [spalte]: Math.max(24, sw + ev.clientX - sx) }));
    const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
    document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onUp);
  }

  const lsNummernKey = nsKey(LS_NUMMERN, projectId);
  const [nummernWahl, setNummernWahl] = useState(() => lsGet(lsNummernKey));
  const nummernAn = nummernWahl ? nummernWahl === "1" : !!sim?.stammdaten?.gewerke.some(g => g.raten.some(r => r.npk || r.ebkp));
  const ratenSpalten = RATEN_SPALTEN.filter(s => nummernAn || (s !== "npk" && s !== "ebkp"));
  const ratenGridTemplate = `${ratenSpalten.map(s => `${ratenColW[s]}px`).join(" ")} ${AKTION_BREITE}px ${KRAN_BREITE}px minmax(${TOTAL_BREITE}px, 1fr) ${ENTFERNEN_BREITE}px`;

  function formelUmschalten(key: string) {
    setFormelOffenFuer(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }

  useEffect(() => {
    if (!pickerOffenFuer) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOffenFuer(null);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [pickerOffenFuer]);

  useEffect(() => {
    if (!oeffnungPickerOffenFuer) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (oeffnungPickerRef.current && !oeffnungPickerRef.current.contains(e.target as Node)) setOeffnungPickerOffenFuer(null);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [oeffnungPickerOffenFuer]);

  // (Export/Import/Kategorie hinzufügen im ⋮ auf Höhe "Umsatz CHF", siehe ressourcenMenu)

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;

  function speichern(neu: Stammdaten) {
    updateSim({ ...sim!, stammdaten: neu });
  }

  // Export/Import der kompletten Ressourcen (Stammdaten) als Datei — zum Übertragen in andere TC-Projekte,
  // in denen dieselbe Extension läuft aber kein gemeinsamer Zugriff auf diese Simulation besteht.
  function stammdatenExportieren() {
    const blob = new Blob([stammdatenAlsJson(stammdaten)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${sim!.name}_Ressourcen.json`; a.click();
    URL.revokeObjectURL(url);
  }

  // Import der Ressourcen (JSON oder CSV) mit Fenster und Ladebalken (ImportFortschritt): bleibt offen, bis alles übernommen und
  // neu dargestellt ist — Übernehmen wendet im selben Schritt Ablaufregeln an und führt nach (useUndo), das dauert bei grossen
  // Projekten; vorher sah das wie ein Absturz aus. Zwischen den Schritten bekommt der Browser Zeit zum Zeichnen.
  async function ressourcenImportieren(file: File, art: "json" | "csv") {
    setImportFehler(null);
    const zeichnen = () => new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0)));
    const weiter = (patch: Partial<ImportStand>) => setImportStand(s => s && { ...s, ...patch });
    setImportStand({ titel: `Ressourcen importieren (${art.toUpperCase()})`, datei: file.name, schritt: 0,
      schritte: ["Datei lesen", "Inhalt prüfen", "Ressourcen übernehmen (Ablaufregeln, Nachführen)", "Ansicht neu berechnen"] });
    try {
      await zeichnen();
      const text = await file.text();
      weiter({ schritt: 1 }); await zeichnen();
      const importiert = art === "json" ? parseStammdatenJson(text) : parseStammdatenCsv(text, stammdaten);
      if (stammdaten.gewerke.length > 0) {
        const ja = await new Promise<boolean>(r => {
          importAntwort.current = r;
          weiter({ frage: `Bestehende Ressourcen (${stammdaten.gewerke.length} Kategorien) werden durch den Import ersetzt.` });
        });
        importAntwort.current = null;
        if (!ja) { setImportStand(null); return; }
        weiter({ frage: undefined });
      }
      weiter({ schritt: 2 }); await zeichnen();
      speichern(importiert); // übernimmt synchron (Ablaufregeln, Nachführen)
      weiter({ schritt: 3 }); await zeichnen(); await zeichnen(); // neu gezeichnet mit den neuen Ressourcen
      const positionen = importiert.gewerke.reduce((n, g) => n + g.raten.length, 0);
      weiter({ schritt: 4, fertig: `${importiert.gewerke.length} Kategorien mit ${positionen} Leistungspositionen importiert.` });
    } catch (e) {
      weiter({ fehler: e instanceof Error ? e.message : "Import fehlgeschlagen" });
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
      if (importCsvInputRef.current) importCsvInputRef.current.value = "";
    }
  }

  // «Aktualisieren»: Änderungen aus anderen Orten (Gantt, Kalkulation, Ressourcen) und dem Bauablauf sofort übernehmen — Reihenfolge
  // mit dem Gantt abgleichen und speichern, Ablaufregeln anwenden (vor dem Optimieren, damit ihre Vorgänger gelten) und mit den
  // Einstellungen des Dialogs Auslastung optimieren (des automatischen Nachführens, sonst «Nach Gruppen» mit Lücken füllen) neu
  // optimieren. Ein Schritt für «Rückgängig».
  function bauablaufAktualisieren() {
    setBauablaufFehler(null); setBauablaufInfo(null); setAktualisiertSignal(n => n + 1);
    setFestKonflikt(null); setFestNr(null); setStufeFokus(false); setOhneDarunter(null);
    const gruppenReihenfolge = bauablaufReihenfolge(sim!);
    const mitRegeln = simRegelnAnwenden({ ...sim!, gruppenReihenfolge });
    const status = pruefeZeitplanBereitschaft(mitRegeln.tasks, stammdaten);
    if (!status.bereit) {
      updateSim(mitRegeln);
      setBauablaufFehler(status.keineTasks ? "Reihenfolge und Regeln übernommen — keine Tasks zum Optimieren."
        : `Reihenfolge und Regeln übernommen, aber nicht neu optimiert: ${status.fehlerTasks.length} Task(s) mit Fehler in der Mengenermittlung (Tab Kalkulation): ${status.fehlerTasks.slice(0, 5).map(t => t.name).join(", ")}${status.fehlerTasks.length > 5 ? " …" : ""}`);
      return;
    }
    const reihenfolge = sim!.autoNachfuehren?.reihenfolge ?? "gruppen";
    const kal = sim!.kalender ?? LEERER_KALENDER;
    const bericht = { gelockert: [] as string[], widersprueche: [] as FestWiderspruch[] };
    const optStatus: { abgebrochen?: boolean } = {};
    const ergebnis = optimiereAuslastung(mitRegeln.tasks, stammdaten, kal, sim!.zeiteinheit ?? "tage", sim!.kraene ?? [], reihenfolge,
      sim!.autoNachfuehren?.luecken ?? true, { gruppen: gruppenReihenfolge, abBeginn: sim!.autoNachfuehren?.abBeginn !== false, baubeginn: sim!.baubeginn, unternehmer: sim!.unternehmerPersonal, kranfundament: begriffeVon(sim).kranfundament, bericht, status: optStatus });
    if (optStatus.abgebrochen) {
      updateSim(mitRegeln);
      setBauablaufFehler(`Reihenfolge und Regeln übernommen, aber nicht neu optimiert: die Optimierung hat zu lange gedauert (über ${ZEITLIMIT_MS / 1000} s) — Kräne & Personal und Leistungspositionen prüfen.`);
      return;
    }
    const tasks = optimierungUebernehmen(mitRegeln.tasks, ergebnis);
    const verschoben = tasks.filter((t, i) => t.start !== sim!.tasks[i]?.start || t.end !== sim!.tasks[i]?.end || t.startZeit !== sim!.tasks[i]?.startZeit || t.endZeit !== sim!.tasks[i]?.endZeit).length;
    const ende = (ts: typeof tasks) => ts.reduce((m, t) => (!t.isGroup && t.end && t.end > m ? t.end : m), "");
    const datum = (iso: string) => iso ? iso.split("-").reverse().join(".") : "–";
    updateSim({ ...mitRegeln, tasks, optimiertStand: terminSignatur(tasks) });
    const ohne = ohneVerbindungDarunter(tasks, gruppenReihenfolge);
    setOhneDarunter(ohne.length ? ohne : null);
    setBauablaufInfo(verschoben === 0 ? "Aktualisiert — keine Termine geändert."
      : `Aktualisiert — ${verschoben} Task${verschoben === 1 ? "" : "s"} neu terminiert, Bauende ${datum(ende(sim!.tasks))} → ${datum(ende(tasks))}.`);
    if (bericht.gelockert.length > 0) {
      // welche Ablaufregel hat den blockierenden Vorgänger gesetzt? (nur nötig, wenn es ein Regel-Vorgänger ist)
      const byId = new Map(mitRegeln.tasks.map(t => [t.id, t]));
      const ausRegel = bericht.widersprueche.some(w => byId.get(w.taskId)?.regelVorgaenger?.includes(w.vorgaengerId));
      const herkunft = ausRegel ? regelnAnwenden(mitRegeln.tasks, sim!.ablaufRegeln ?? [], stammdaten, gruppenReihenfolge, kal).herkunft : new Map<string, string>();
      // Widersprüche mit Stufe (direkte Ursache) zuerst
      const widersprueche = bericht.widersprueche.map(w => ({ ...w, regelId: herkunft.get(`${w.taskId}|${w.vorgaengerId}`) }))
        .sort((a, b) => Number(!a.stufe) - Number(!b.stufe));
      setFestKonflikt({ namen: bericht.gelockert, widersprueche });
    }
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

  // CSV-Export/-Import — zum manuellen Bearbeiten der Raten (Kürzel/LW/Personen/CHF/Formel) in Excel.
  // Anders als der JSON-Export ersetzt der CSV-Import nur die Kategorien/Raten, Arbeitszeit/Umsatz/
  // Öffnungsfilter bleiben unverändert (siehe parseStammdatenCsv in stammdatenHelpers.ts).
  function stammdatenExportierenCsv() {
    const blob = new Blob([stammdatenAlsCsv(stammdaten, sim!.tasks)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${sim!.name}_Ressourcen.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  function rateAendern(gewerkIdx: number, rateIdx: number, patch: Partial<Rate>) {
    speichern({
      ...stammdaten,
      gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : {
        ...g, raten: g.raten.map((r, ri) => ri !== rateIdx ? r : { ...r, ...patch }),
      }),
    });
  }

  function rateEntfernen(gewerkIdx: number, rateIdx: number) {
    speichern({
      ...stammdaten,
      gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : { ...g, raten: g.raten.filter((_, ri) => ri !== rateIdx) }),
    });
  }

  function rateHinzufuegen(gewerkIdx: number) {
    speichern({
      ...stammdaten,
      gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : { ...g, raten: [...g.raten, { ...NEUE_RATE }] }),
    });
  }

  // Einheit wechseln (z.B. "t" → "kg"): LW/CHF-Sätze sind bisher auf die ALTE Einheit kalibriert und
  // würden sonst unbemerkt um den Umrechnungsfaktor daneben liegen (z.B. Bewehrung: 3.5 h/t bleibt
  // 3.5 h/kg stehen → Tage 1000× zu hoch). Bei erkanntem Einheiten-Paar (siehe einheitUmrechnungsfaktor)
  // wird deshalb nachgefragt, ob die Sätze automatisch mit umgerechnet werden sollen.
  function einheitAendern(gewerkIdx: number, alteEinheit: string, neueEinheit: string) {
    const gewerk = stammdaten.gewerke[gewerkIdx];
    const faktor = gewerk ? einheitUmrechnungsfaktor(alteEinheit, neueEinheit) : null;
    if (faktor !== null && gewerk.raten.length > 0 && window.confirm(
      `Einheit wird von "${alteEinheit}" auf "${neueEinheit}" geändert.\n\n` +
      `Leistungswert und CHF/Einheit sind noch auf "${alteEinheit}" kalibriert — ohne Anpassung ` +
      `würden Tage/Kosten für diese Kategorie um Faktor ${Math.round((1 / faktor) * 1000) / 1000} verzerrt.\n\n` +
      `LW und CHF/Einheit aller Leistungspositionen dieser Kategorie automatisch umrechnen (× ${faktor})?`
    )) {
      speichern({
        ...stammdaten,
        gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : {
          ...g, einheit: neueEinheit,
          raten: g.raten.map(r => ({
            ...r,
            leistungswertHProEinheit: r.leistungswertHProEinheit != null ? r.leistungswertHProEinheit * faktor : r.leistungswertHProEinheit,
            chfProEinheit: r.chfProEinheit != null ? r.chfProEinheit * faktor : r.chfProEinheit,
          })),
        }),
      });
      return;
    }
    speichern({ ...stammdaten, gewerke: stammdaten.gewerke.map((g, gi) => gi !== gewerkIdx ? g : { ...g, einheit: neueEinheit }) });
  }

  // Ausschlussfilter — allgemeiner Mechanismus, um Bauteile (nicht nur Öffnungen) anhand eines
  // Attribut/Wert-Merkmals von der Mengenermittlung einzelner Leistungspositionen auszuschliessen.
  // Die Filter-Liste ist global (Stammdaten.ausschlussFilter), je Rate wird nur ausgewählt, WELCHE
  // Filter für sie greifen (Rate.ausschlussFilterIds) — siehe stammdatenHelpers.ts.
  function filterAendern(filterId: string, patch: Partial<AusschlussFilter>) {
    const aktuelle = ausschlussFilterListe(stammdaten);
    speichern({ ...stammdaten, ausschlussFilter: aktuelle.map(f => f.id !== filterId ? f : { ...f, ...patch }), oeffnungsFilter: undefined });
  }

  function filterHinzufuegen(): string {
    const aktuelle = ausschlussFilterListe(stammdaten);
    const id = `filter_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    speichern({ ...stammdaten, ausschlussFilter: [...aktuelle, { id, attribut: "", wert: "" }], oeffnungsFilter: undefined });
    return id;
  }

  function filterEntfernen(filterId: string) {
    speichern({
      ...stammdaten,
      ausschlussFilter: ausschlussFilterListe(stammdaten).filter(f => f.id !== filterId),
      oeffnungsFilter: undefined,
      gewerke: stammdaten.gewerke.map(g => ({
        ...g,
        raten: g.raten.map(r => ({ ...r, ausschlussFilterIds: aktiveFilterIds(r).filter(id => id !== filterId), oeffnungenAusschliessen: undefined })),
      })),
    });
  }

  function filterToggelnFuerRate(gewerkIdx: number, rateIdx: number, filterId: string) {
    const rate = stammdaten.gewerke[gewerkIdx].raten[rateIdx];
    const aktuelle = aktiveFilterIds(rate);
    const neu = aktuelle.includes(filterId) ? aktuelle.filter(id => id !== filterId) : [...aktuelle, filterId];
    rateAendern(gewerkIdx, rateIdx, { ausschlussFilterIds: neu, oeffnungenAusschliessen: undefined });
  }

  /** Fügt Gewerke additiv hinzu — bestehende Gewerke (gleicher key) bleiben unberührt. */
  function gewerkeHinzufuegen(neueGewerke: Gewerk[], label: string) {
    const vorhandeneKeys = new Set(stammdaten.gewerke.map(g => g.key));
    const zuErgaenzen = neueGewerke.filter(g => !vorhandeneKeys.has(g.key));
    if (zuErgaenzen.length === 0) { setLadeErgebnis(`${label}: bereits vollständig vorhanden.`); return; }
    speichern({ ...stammdaten, gewerke: [...stammdaten.gewerke, ...zuErgaenzen] });
    const uebersprungen = neueGewerke.length - zuErgaenzen.length;
    setLadeErgebnis(`${label}: ${zuErgaenzen.length} Gewerke hinzugefügt${uebersprungen > 0 ? `, ${uebersprungen} bereits vorhanden` : ""}.`);
  }

  /** Ein Katalog gilt als vollständig geladen, wenn alle seine Gewerke-Keys bereits vorhanden sind — er verschwindet dann aus dem Dropdown. */
  function katalogVollstaendigGeladen(katalog: GewerkeKatalog): boolean {
    const vorhandeneKeys = new Set(stammdaten.gewerke.map(g => g.key));
    return katalog.gewerke().every(g => vorhandeneKeys.has(g.key));
  }

  function katalogHinzufuegen(katalogKey: string) {
    const katalog = GEWERKE_KATALOGE.find(k => k.key === katalogKey);
    if (katalog) gewerkeHinzufuegen(katalog.gewerke(), katalog.label);
  }

  function eigeneKategorieErstellen() {
    const name = neueKategorieName.trim();
    if (!name) return;
    const key = `eigene_${Date.now()}`;
    speichern({ ...stammdaten, gewerke: [...stammdaten.gewerke, { key, label: name, einheit: "", raten: [] }] });
    setNeueKategorieName("");
  }

  function gewerkLabelAendern(gewerkIdx: number, label: string) {
    speichern({ ...stammdaten, gewerke: stammdaten.gewerke.map((g, i) => i !== gewerkIdx ? g : { ...g, label }) });
  }

  // Attribut-Quellen in Prioritätsreihenfolge: 1) aktuelle Viewer-Selektion (das, was gerade im
  // Eigenschaften-Panel steht) — 2) bereits Tasks zugeordnete Bauteile — 3) blinde Modell-Stichprobe
  // als letzter Ausweg. Eine blinde Stichprobe allein trifft oft nur Hierarchie-Knoten (Site/
  // Building/Storey) ohne die gesuchten Mengen-Attribute, siehe ladeAttributListe().
  //
  // Bei (2) NICHT einfach der Task-Reihenfolge folgen: ein einzelner Task mit vielen Bauteilen würde
  // sonst das ganze Stichproben-Budget verbrauchen, bevor überhaupt ein anderes Kürzel (z.B. Öffnungen,
  // Decken, Stützen) an die Reihe kommt — genau das führte dazu, dass Attribute anderer Bauteiltypen
  // im Picker fehlten. Stattdessen je Kürzel nur wenige Bauteile sammeln, dafür über alle Kürzel
  // gestreut.
  async function attrListeLaden(force = false) {
    if (!api || !sim) return;
    if (!force && (attrListe || attrLaedt)) return;
    setAttrLaedt(true);
    try {
      const guids = new Set<string>();
      if (selektion.length > 0 && aktivesModellId) {
        for (const rId of selektion.slice(0, 30)) guids.add(`${aktivesModellId}:::${rId}`);
      }
      const proKuerzel = new Map<string, string[]>();
      for (const t of sim.tasks) {
        const key = t.bauteilKuerzel ?? "";
        let liste = proKuerzel.get(key);
        if (!liste) { liste = []; proKuerzel.set(key, liste); }
        for (const g of t.objektGuids) {
          if (liste.length >= 4) break;
          liste.push(g);
        }
      }
      outer: for (const liste of proKuerzel.values()) {
        for (const g of liste) { guids.add(g); if (guids.size >= 200) break outer; }
      }

      let ergebnis: AttrItem[] = [];
      if (guids.size > 0) ergebnis = attrItemsAusWerten((await ladeObjektAttribute(api, [...guids])).values());

      if (ergebnis.length === 0) {
        const modelId = sim.modelle[0]?.id;
        if (modelId) ergebnis = await ladeAttributListe(api, modelId);
      }
      setAttrListe(ergebnis);
    } catch { setAttrListe([]); }
    setAttrLaedt(false);
  }

  function attributEinfuegen(gewerkIdx: number, rateIdx: number, key: string) {
    const aktuell = stammdaten.gewerke[gewerkIdx].raten[rateIdx].formel ?? "";
    const trenner = aktuell && !/\s$/.test(aktuell) ? " " : "";
    rateAendern(gewerkIdx, rateIdx, { formel: `${aktuell}${trenner}{${key}}` });
    setPickerOffenFuer(null);
    setPickerQuery("");
  }

  function formelValidieren(formel: string | undefined): string | null {
    if (!formel || !formel.trim()) return null;
    try { parseFormel(formel); return null; }
    catch (e) { return e instanceof FormelFehler ? e.message : "Ungültige Formel"; }
  }

  const numInput = (val: number | null, onChange: (v: number | null) => void, width: number | string = "100%") => (
    <EntwurfInput type="number" className="no-spinner" disabled={readOnly} wert={val == null ? "" : String(val)} placeholder="—"
      onCommit={v => { const n = v.trim() === "" ? null : Number(v); if (n === null || isFinite(n)) onChange(n); }}
      style={{ width, minWidth: 0, fontSize: 12, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit" }} />
  );

  // Cockpit: Kürzel ohne Leistungswert, Kreuzcheck Stammdaten ↔ tatsächlich verwendete Kürzel
  const alleRaten = stammdaten.gewerke.flatMap(g => g.raten);
  // Unternehmer als Vorschlag (Datalist) für die Spalte Unternehmer und das Kran-Personal
  const unternehmerDerRaten = [...new Set(alleRaten.map(r => r.unternehmer?.trim() ?? "").filter(Boolean))].sort();
  const alleUnternehmer = [...new Set([...unternehmerDerRaten, ...(sim.kraene ?? []).flatMap(k => (k.personal ?? []).map(p => p.unternehmer.trim())).filter(Boolean)])].sort();
  const kuerzelOhneLw = alleRaten.filter(r => r.leistungswertHProEinheit === null).map(r => r.kuerzel);
  const kuerzelInStammdaten = new Set(alleKuerzel(stammdaten));
  const kuerzelInTasks = new Set(
    sim.tasks.filter((t, i) => !t.isGroup && !istGruppe(sim.tasks, i) && t.bauteilKuerzel).map(t => t.bauteilKuerzel!)
  );
  const kuerzelOhneRate = [...kuerzelInTasks].filter(k => !kuerzelInStammdaten.has(k));
  const kuerzelUnbenutzt = [...kuerzelInStammdaten].filter(k => !kuerzelInTasks.has(k));
  // Kranpflichtige Leistungspositionen in Tasks ohne Kranzeit %: gerechnet mit 100 % — der Kran ist während der ganzen Arbeit
  // belegt, keine andere kranpflichtige Arbeit passt daneben (häufiger Grund, warum «Auslastung optimieren» Arbeiten nacheinander legt)
  const ohneKranzeit = stammdaten.gewerke.flatMap(g => g.raten
    .filter(r => r.kranzeitProzent == null && istRateKranpflichtig(r, g) && kuerzelInTasks.has(r.kuerzel.trim()))
    .map(r => `${g.label} · ${r.kuerzel.trim()}`));

  // Wo ein Kürzel überall vorkommt (gewerkIdx→Gewerk-Label) — für Duplikat-Warnung beim Erfassen.
  // Dasselbe Kürzel in mehreren Gewerken ist beabsichtigt (z.B. "WB" in Schalung UND Bewehrung UND
  // Beton — ein Task mit Kürzel "WB" braucht dann Mengen für jedes dieser Gewerke), nur innerhalb
  // desselben Gewerks ist ein doppeltes Kürzel ein Fehler (eine der beiden Raten wäre nie erreichbar,
  // siehe rateFuerKuerzel() in stammdatenHelpers.ts, das nur die erste Übereinstimmung findet).
  const kuerzelOrte = new Map<string, { gewerkIdx: number; gewerkLabel: string }[]>();
  stammdaten.gewerke.forEach((g, gi) => {
    const inDiesemGewerk = new Set<string>();
    for (const r of g.raten) {
      if (!r.kuerzel.trim() || inDiesemGewerk.has(r.kuerzel)) continue;
      inDiesemGewerk.add(r.kuerzel);
      const liste = kuerzelOrte.get(r.kuerzel) ?? [];
      liste.push({ gewerkIdx: gi, gewerkLabel: g.label || "(ohne Namen)" });
      kuerzelOrte.set(r.kuerzel, liste);
    }
  });

  const oeffnungAcItems = attrListe
    ? attrListe.filter(a => !oeffnungPickerQuery || a.name.toLowerCase().includes(oeffnungPickerQuery.toLowerCase()) || a.pset.toLowerCase().includes(oeffnungPickerQuery.toLowerCase())).slice(0, 20)
    : [];

  async function mengenBerechnen() {
    if (!api || !sim) return;
    setMengenLaeuft(true);
    setMengenMeldung(null);
    try {
      const erg = await berechneAlleMengen(api, sim, stammdaten);
      updateSim({ ...sim, tasks: erg.tasks, mengenBerechnetSignatur: mengenRelevanteSignatur(stammdaten), mengenModellStand: mengenStandJetzt(sim) });
      setMengenMeldung({ text: erg.text, stufe: erg.stufe });
    } finally { setMengenLaeuft(false); }
  }

  // ⋮-Menü (Export, Import, Kategorie hinzufügen) — einmal je Tab, rechts auf Höhe "Lohnansatz [CHF/h]"
  const ressourcenMenu = (
    <PunkteMenu title="Mengen berechnen, Optionen, Export, Import, Kategorie hinzufügen" abschnitte={[
      ...(!readOnly && api ? [{ titel: "Aktionen", eintraege: [
        { label: mengenLaeuft ? "Wird berechnet…" : "Mengen aus Formeln berechnen", onClick: mengenBerechnen, disabled: mengenLaeuft,
          title: "Berechnet die Mengen aus den Formeln für alle Bauteile je Task (wie in Tab Kalkulation) — manuell überschriebene Werte bleiben unangetastet" },
      ] }] : []),
      ...(stammdaten.gewerke.length > 0 ? [{ titel: "Optionen", eintraege: [
        { label: `NPK und eBKP ${nummernAn ? "ausblenden" : "einblenden"}`, title: "Zwei Spalten für eigene NPK- und eBKP-Nummern je Leistungsposition. Ausblenden löscht nichts",
          onClick: () => { const neu = nummernAn ? "0" : "1"; lsSet(lsNummernKey, neu); setNummernWahl(neu); } },
      ] }] : []),
      ...(stammdaten.gewerke.length > 0 ? [{ titel: "Export", eintraege: [
        { label: "JSON", onClick: stammdatenExportieren, title: "Alle Kategorien/Leistungspositionen/Leistungswerte als JSON-Datei — z.B. für ein anderes Trimble-Connect-Projekt" },
        { label: "CSV", onClick: stammdatenExportierenCsv, title: "Raten (Leistungsposition/LW/Personen/CHF/Formel) als CSV — in Excel bearbeitbar, danach wieder importierbar" },
      ] }] : []),
      ...(!readOnly ? [
        { titel: "Import", eintraege: [
          { label: "JSON", onClick: () => importInputRef.current?.click(), title: "Aus einer zuvor exportierten JSON-Datei importieren" },
          { label: "CSV", onClick: () => importCsvInputRef.current?.click(), title: "Aus einer zuvor exportierten (in Excel bearbeiteten) CSV-Datei importieren" },
        ] },
        { titel: "Kategorie hinzufügen", leerText: "Alle Kategorien sind geladen",
          eintraege: GEWERKE_KATALOGE.filter(k => !katalogVollstaendigGeladen(k)).map(k => ({ label: k.label, onClick: () => katalogHinzufuegen(k.key),
            title: "Legt nur Gewerke/Leistungspositionen/Einheiten an — Werte selbst befüllen; Kategorien lassen sich danach frei umbenennen" })) },
      ] : []),
    ]} />
  );

  return (
    <div style={{ padding: 14, fontSize: 12 }}>
      <input ref={importInputRef} type="file" accept=".json" style={{ display: "none" }}
        onChange={e => e.target.files?.[0] && ressourcenImportieren(e.target.files[0], "json")} />
      <input ref={importCsvInputRef} type="file" accept=".csv" style={{ display: "none" }}
        onChange={e => e.target.files?.[0] && ressourcenImportieren(e.target.files[0], "csv")} />
      {importFehler && <div className="alert err" style={{ marginBottom: 10 }}>! {importFehler}</div>}
      {importStand && <ImportFortschritt stand={importStand} onAntwort={ja => importAntwort.current?.(ja)} onSchliessen={() => setImportStand(null)} />}

      {stammdaten.gewerke.length === 0 && (
        <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>
          Noch keine Stammdaten hinterlegt — über ⋮ oben rechts eine Kategorie hinzufügen oder Stammdaten importieren.
        </div>
      )}

      {stammdaten.gewerke.length > 0 && (
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <StatTile label="Elemente ohne Leistungswert" title={"Leistungspositionen in den Stammdaten, bei denen kein Leistungswert (LW h/Einh.) eingetragen ist — für sie gibt es keine berechnete Dauer, kein Personal und keine Lohnkosten. Welche es sind, steht unter den Kacheln."} wert={String(kuerzelOhneLw.length)} status={kuerzelOhneLw.length > 0 ? "warning" : "good"} />
          <StatTile label="Elemente ohne Stammdaten" title={"Leistungspositionen, die in Tasks (Tab Kalkulation) verwendet werden, aber in keiner Kategorie hier angelegt sind — diese Tasks lassen sich nicht berechnen. Welche es sind, steht unter den Kacheln."} wert={String(kuerzelOhneRate.length)} status={kuerzelOhneRate.length > 0 ? "warning" : "good"} />
          <StatTile label="Unbenutzte Elemente" title={"Leistungspositionen, die hier angelegt sind, aber in keinem Task der aktiven Simulation vorkommen — kein Fehler, nur ein Hinweis (z.B. Vorlage-Leistungspositionen)."} wert={String(kuerzelUnbenutzt.length)} />
        </div>
      )}

      {stammdaten.gewerke.length > 0 ? (<>
        {/* Lohnansatz und Arbeitszeit übereinander; die genaue Arbeitszeit (Uhrzeiten) erst über ⋮ neben der Arbeitszeit */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: 16, marginBottom: 12 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontWeight: 600, width: LABEL_BREITE_KOPF }} title="Lohnkosten je Personenstunde — Lohnkosten = Menge × Leistungswert × Lohnansatz (Tab Kosten)">Lohnansatz [CHF/h]:</span>
              {numInput(stammdaten.umsatzChfProMannstunde ?? 80, v => speichern({ ...stammdaten, umsatzChfProMannstunde: v ?? 80 }), 60)}
            </div>
            <ArbeitszeitEingabe wert={effektiveArbeitszeit(stammdaten)} readOnly={!!readOnly} onChange={az => speichern(mitArbeitszeit(stammdaten, az))} />
          </div>
          <div style={{ marginLeft: "auto" }}>{ressourcenMenu}</div>
        </div>
        {(kuerzelOhneLw.length > 0 || kuerzelOhneRate.length > 0 || ohneKranzeit.length > 0) && (
          <div style={{ marginBottom: 16, fontSize: 11 }}>
            {ohneKranzeit.length > 0 && (
              <div style={{ color: "#b5750a", marginBottom: 3 }}
                title="Leere Kranzeit % = 100 %: die Arbeit belegt den Kran die ganze Zeit, keine andere kranpflichtige Arbeit passt daneben — «Auslastung optimieren» legt sie darum nacheinander, auch wenn Personal frei ist. Realistisch ist z.B. Schalung 20–40 %.">
                ⚠ Kranpflichtig ohne Kranzeit % (gerechnet mit 100 % — Kran während der ganzen Arbeit belegt): {ohneKranzeit.join(", ")}</div>
            )}
            {kuerzelOhneLw.length > 0 && (
              <div style={{ color: "#b5750a", marginBottom: 3 }}>⚠ Ohne Leistungswert: {kuerzelOhneLw.join(", ")}</div>
            )}
            {kuerzelOhneRate.length > 0 && (
              <div style={{ color: "#b5750a" }}>⚠ In Tasks verwendet, aber keine Rate hinterlegt: {kuerzelOhneRate.join(", ")}</div>
            )}
          </div>
        )}
      </>) : (
        // ohne Kategorie gibt es keine Kopfzeile mit ⋮ → hier oben rechts
        !readOnly && <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>{ressourcenMenu}</div>
      )}

      {mengenMeldung && <div style={{ fontSize: 10, marginBottom: 10, ...(mengenFrisch ? { fontWeight: 700, color: mengenMeldung.stufe === "ok" ? "var(--tc-green-dark)" : mengenMeldung.stufe === "teil" ? "#e08a00" : "var(--tc-red)" } : { color: "var(--tc-text-3)" }) }}>{mengenMeldung.text}</div>}
      {ladeErgebnis && <div style={{ fontSize: 10, color: "var(--tc-text-3)", marginBottom: 10 }}>{ladeErgebnis}</div>}

      <div style={{ overflowX: "auto" }}>
      {stammdaten.gewerke.map((gewerk, gi) => {
        // Mengen-Ist-Total der ganzen Kategorie (alle Kürzel zusammen) für die Titelzeile — rot,
        // sobald mindestens ein Task in dieser Kategorie keine oder eine fehlerhafte Menge hat.
        const kuerzelDerKategorie = new Set(gewerk.raten.map(r => r.kuerzel));
        let gewerkSumme = 0, gewerkProblem = false, gewerkTaskAnzahl = 0;
        sim!.tasks.forEach((t, i) => {
          if (t.isGroup || istGruppe(sim!.tasks, i) || !t.bauteilKuerzel || !kuerzelDerKategorie.has(t.bauteilKuerzel)) return;
          gewerkTaskAnzahl++;
          const menge = t.mengen?.[gewerk.key];
          const quelle = t.mengenQuelle?.[gewerk.key];
          if (quelle === "fehler" || menge === undefined || menge === null) gewerkProblem = true;
          else gewerkSumme += menge;
        });
        return (
        <div key={gewerk.key} style={{ marginBottom: 18 }}>
          <div style={{ position: "sticky", top: 0, background: "#fff", zIndex: 2, paddingBottom: 3 }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 600, color: "var(--tc-text-3)", letterSpacing: ".5px" }}>
                <input disabled={readOnly} value={gewerk.label} title="Kategorie umbenennen"
                  onChange={e => gewerkLabelAendern(gi, e.target.value)}
                  style={{ width: 160, fontSize: 12, fontWeight: 700, letterSpacing: "normal", textTransform: "uppercase",
                    padding: "1px 3px", border: "1px solid transparent", background: "transparent", fontFamily: "inherit", color: "var(--tc-text-3)" }}
                  onFocus={e => e.currentTarget.style.border = "1px solid #d4dce4"}
                  onBlur={e => e.currentTarget.style.border = "1px solid transparent"} />
                {gewerkTaskAnzahl > 0 && (
                  <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: "normal", color: gewerkProblem ? "var(--tc-red)" : "var(--tc-text-3)" }}
                    title={
                      gewerkProblem
                        ? "Mindestens ein Task in dieser Kategorie hat keine oder eine fehlerhafte Menge — siehe Tab Kalkulation"
                        : `${gewerkTaskAnzahl} Task${gewerkTaskAnzahl === 1 ? "" : "s"} mit Leistungsposition aus dieser Kategorie`
                    }>
                    {fmtZahl(gewerkSumme)}
                  </span>
                )}
                <span>(</span>
                <input disabled={readOnly} value={gewerk.einheit} title="Einheit (z.B. m², m³, m1, Stk.)"
                  onFocus={() => { einheitFocusRef.current[gi] = gewerk.einheit; }}
                  onChange={e => speichern({ ...stammdaten, gewerke: stammdaten.gewerke.map((g, i) => i !== gi ? g : { ...g, einheit: e.target.value }) })}
                  onBlur={e => {
                    const start = einheitFocusRef.current[gi];
                    delete einheitFocusRef.current[gi];
                    if (start !== undefined && start !== e.target.value) einheitAendern(gi, start, e.target.value);
                  }}
                  style={{ width: 44, fontSize: 10, fontWeight: 600, padding: "1px 3px", border: "1px solid #d4dce4", fontFamily: "inherit", color: "var(--tc-text-3)" }} />
                <span>)</span>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: ratenGridTemplate, columnGap: 6, fontSize: 9, color: "var(--tc-text-3)", padding: "0 0 3px", fontWeight: 600 }}>
              {ratenSpalten.map((s, i) => (
                <div key={s} title={s === "personen" ? "Min. Personen: so viele Leute braucht diese Leistungsposition mindestens — ergibt mit dem Leistungswert die berechnete Dauer (Aufwand ÷ Min. Personen ÷ Std./Tag). Beim Optimieren verstärken freie Leute desselben Unternehmers unter dem Kran (bis zum Doppelten)."
                  : s === "unternehmer" ? "Unternehmer, der diese Leistungsposition ausführt — sein Personal unter einem Kran (Kräne & Personal, unten) ist ein Pool von Allroundern für alle seine Positionen"
                  : s === "npk" ? "Eigene NPK-Nummern, freier Text, mehrere mit Komma"
                  : s === "ebkp" ? "Eigene eBKP-Nummer, freier Text. Gilt auch für dieselbe Leistungsposition in anderen Kategorien, wenn dort noch keine steht" : undefined}
                  style={{ position: "relative", textAlign: "left", paddingLeft: i > 0 ? 8 : 0, overflow: "hidden", whiteSpace: "nowrap" }}>
                  {RATEN_SPALTEN_LABEL[s]}
                  <div className="col-resize-handle" onMouseDown={e => startResize(s, e)}
                    style={{ position: "absolute", top: -4, right: -3, width: 7, height: 18, cursor: "col-resize", zIndex: 2 }} />
                </div>
              ))}
              <span />
              <span style={{ textAlign: "left" }} title={"Haken: Leistungsposition braucht den Kran (kranpflichtig) — fliesst in die Kranoptik (Tab AVOR) ein und wird vom Personal unter dem Kran besetzt.\nKranzeit %: so viel der Arbeitszeit der Personen braucht sie den Kran (z.B. Schalung 30, Beton 100; leer = 100). Kranstunden = Personenstunden ÷ Min. Personen × Kranzeit. «Auslastung optimieren» hält die Kranzeit je Kran ein."}>Kran / Zeit %</span>
              <span style={{ textAlign: "right" }} title="Aktuelle Mengen-Summe je Leistungsposition aus Tab Kalkulation — rot bei fehlenden oder fehlerhaften Mengen">Menge Ist</span>
              <span />
            </div>
          </div>
          {gewerk.raten.map((r, ri) => {
            const pickerKey = `${gi}-${ri}`;
            const formelFehler = formelValidieren(r.formel);
            const kuerzelGetrimmt = r.kuerzel.trim();
            const dupImGewerk = kuerzelGetrimmt !== "" && gewerk.raten.filter(x => x.kuerzel.trim() === kuerzelGetrimmt).length > 1;
            const andereGewerkeMitKuerzel = kuerzelGetrimmt === "" ? [] : (kuerzelOrte.get(kuerzelGetrimmt) ?? []).filter(o => o.gewerkIdx !== gi);
            const kuerzelTitle = dupImGewerk
              ? "Leistungsposition ist in dieser Kategorie mehrfach vergeben — nur die erste Zeile wird verwendet"
              : andereGewerkeMitKuerzel.length > 0
                ? `Auch verwendet in: ${andereGewerkeMitKuerzel.map(o => o.gewerkLabel).join(", ")}`
                : undefined;
            const acItems = attrListe
              ? attrListe.filter(a => !pickerQuery || a.name.toLowerCase().includes(pickerQuery.toLowerCase()) || a.pset.toLowerCase().includes(pickerQuery.toLowerCase())).slice(0, 20)
              : [];

            // Mengen-Summe dieses Kürzels für dieses Gewerk aus den Tasks (Tab Kalkulation) — rot,
            // sobald mindestens ein zugeordneter Task keine oder eine fehlerhafte Menge hat
            // (mengenQuelle "fehler", z.B. Elemente ohne auswertbaren Wert).
            const tasksMitKuerzel = sim!.tasks.filter((t, i) => !t.isGroup && !istGruppe(sim!.tasks, i) && t.bauteilKuerzel === r.kuerzel);
            let mengeSumme = 0, mengeProblem = false;
            for (const t of tasksMitKuerzel) {
              const menge = t.mengen?.[gewerk.key];
              const quelle = t.mengenQuelle?.[gewerk.key];
              if (quelle === "fehler" || menge === undefined || menge === null) mengeProblem = true;
              else mengeSumme += menge;
            }
            const preisWarnung = mengeSumme > 0 && preisFraglich(gewerk, r, begriffeVon(sim).preisFraglich);
            return (
            <div key={ri} style={{ padding: "3px 0", borderBottom: "1px solid var(--tc-border-light)" }}>
              <div style={{ display: "grid", gridTemplateColumns: ratenGridTemplate, alignItems: "center", columnGap: 6 }}>
                <EntwurfInput disabled={readOnly} wert={r.kuerzel} onCommit={v => rateAendern(gi, ri, { kuerzel: v })}
                  title={kuerzelTitle}
                  style={{ width: "100%", minWidth: 0, fontSize: 12, padding: "3px 5px", fontFamily: "inherit",
                    border: `1px solid ${dupImGewerk ? "var(--tc-red)" : andereGewerkeMitKuerzel.length > 0 ? "var(--tc-blue)" : "#d4dce4"}` }} />
                <EntwurfInput disabled={readOnly} wert={r.bezeichnung} onCommit={v => rateAendern(gi, ri, { bezeichnung: v })}
                  style={{ width: "100%", minWidth: 0, fontSize: 12, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit" }} />
                {numInput(r.leistungswertHProEinheit, v => rateAendern(gi, ri, { leistungswertHProEinheit: v }))}
                {numInput(r.anzahlPersonen, v => rateAendern(gi, ri, { anzahlPersonen: v ?? 1 }))}
                <EntwurfInput disabled={readOnly} list={UNTERNEHMER_LISTE_ID} wert={r.unternehmer ?? ""} placeholder="—"
                  onCommit={v => rateAendern(gi, ri, { unternehmer: v.trim() ? v : undefined })}
                  style={{ width: "100%", minWidth: 0, fontSize: 12, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit" }} />
                <div title={preisWarnung ? "Kein brauchbarer Einheitspreis — Ertrag und Marge im Tab Kosten stimmen damit nicht" : undefined}
                  style={preisWarnung ? { outline: "1.5px solid #d9622b", minWidth: 0 } : { minWidth: 0 }}>
                  {numInput(r.chfProEinheit, v => rateAendern(gi, ri, { chfProEinheit: v }))}
                </div>
                {nummernAn && <>
                  <EntwurfInput disabled={readOnly} wert={r.npk ?? ""} placeholder="—" title={r.npk} onCommit={v => rateAendern(gi, ri, { npk: v.trim() || undefined })} style={NUMMER_STIL} />
                  <EntwurfInput disabled={readOnly} wert={r.ebkp ?? ""} placeholder="—" title={r.ebkp} onCommit={v => speichern(ebkpSetzen(stammdaten, gi, ri, v.trim() || undefined))} style={NUMMER_STIL} />
                </>}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-start" }}>
                  {(!readOnly || r.formel) && (
                    <button className="tc-btn-ghost" title={r.formel ? "Formel anzeigen/ausblenden" : "Formel hinterlegen"}
                      onClick={() => formelUmschalten(pickerKey)}
                      style={{ fontSize: 11, fontStyle: "italic", fontFamily: "serif", padding: "2px 6px", width: 26, flexShrink: 0,
                        color: r.formel ? "var(--tc-blue)" : "var(--tc-text-3)",
                        border: `1px solid ${formelOffenFuer.has(pickerKey) ? "var(--tc-blue)" : "#d4dce4"}` }}>
                      ƒx
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <input type="checkbox" disabled={readOnly} checked={istRateKranpflichtig(r, gewerk)}
                    title="Leistungsposition braucht den Kran (kranpflichtig) — fliesst in die Kranoptik (Tab AVOR) ein"
                    onChange={e => rateAendern(gi, ri, { kranpflichtig: e.target.checked })} />
                  {istRateKranpflichtig(r, gewerk) && (
                    <EntwurfInput type="number" min={0} max={100} step={5} disabled={readOnly} wert={r.kranzeitProzent == null ? "" : String(r.kranzeitProzent)} placeholder="100"
                      title={r.kranzeitProzent == null && tasksMitKuerzel.length > 0
                        ? "Kranzeit % leer = 100 %: die Arbeit belegt den Kran die ganze Zeit, keine andere kranpflichtige Arbeit passt daneben. Realistischen Anteil eintragen (z.B. Schalung 20–40)."
                        : "Kranzeit %: so viel der Arbeitszeit der Personen braucht diese Leistungsposition den Kran (leer = 100)"}
                      onCommit={t => { const v = t.trim() === "" ? undefined : Math.min(100, Math.max(0, Number(t))); rateAendern(gi, ri, { kranzeitProzent: v != null && isFinite(v) ? v : undefined }); }}
                      style={{ width: 44, fontSize: 11, padding: "2px 3px", border: `1px solid ${r.kranzeitProzent == null && tasksMitKuerzel.length > 0 ? "#e08a00" : "#d4dce4"}`, fontFamily: "inherit" }} />
                  )}
                </div>
                <div style={{ textAlign: "right", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    color: tasksMitKuerzel.length === 0 ? "var(--tc-text-3)" : mengeProblem ? "var(--tc-red)" : "#333" }}
                  title={
                    tasksMitKuerzel.length === 0 ? "Keine Tasks mit dieser Leistungsposition"
                      : mengeProblem ? "Mindestens ein Task mit dieser Leistungsposition hat für dieses Gewerk keine oder eine fehlerhafte Menge — siehe Tab Kalkulation"
                        : `${tasksMitKuerzel.length} Task${tasksMitKuerzel.length === 1 ? "" : "s"}`
                  }>
                  {tasksMitKuerzel.length === 0 ? "–" : `${fmtZahl(mengeSumme)} ${gewerk.einheit}`}
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {!readOnly && (
                    <button title="Entfernen" onClick={() => rateEntfernen(gi, ri)}
                      style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: "var(--tc-text-3)", padding: 0, width: 18, flexShrink: 0, lineHeight: 1 }}>
                      ×
                    </button>
                  )}
                </div>
              </div>
              {(!readOnly || r.formel) && formelOffenFuer.has(pickerKey) && (
                <>
                <div ref={pickerOffenFuer === pickerKey ? pickerRef : undefined}
                  style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 3, paddingLeft: ratenColW.kuerzel + 6, position: "relative" }}>
                  <span style={{ fontSize: 9, color: "var(--tc-text-3)", width: 40, flexShrink: 0, whiteSpace: "nowrap" }}>Formel</span>
                  <EntwurfInput disabled={readOnly} wert={r.formel ?? ""} placeholder="z.B. {Qto_WallBaseQuantities||NetVolume}"
                    onCommit={v => rateAendern(gi, ri, { formel: v })}
                    style={{ flex: 1, minWidth: 0, fontSize: 10, padding: "3px 5px", fontFamily: "monospace", border: `1px solid ${formelFehler ? "var(--tc-red)" : "#d4dce4"}` }} />
                  {api && !readOnly && (
                    <button className="tc-btn-ghost" style={{ fontSize: 9, padding: "2px 6px", flexShrink: 0 }}
                      onClick={() => { const opening = pickerOffenFuer !== pickerKey; setPickerOffenFuer(opening ? pickerKey : null); setPickerQuery(""); if (opening) attrListeLaden(); }}>
                      + Attribut
                    </button>
                  )}
                  {pickerOffenFuer === pickerKey && (
                    <Schwebend versatzX={66} breiteWieAnker style={{ background: "#fff", border: "1px solid var(--tc-border)", boxShadow: "0 2px 8px rgba(0,0,0,.12)", maxHeight: 220, overflowY: "auto" }}>
                      <div style={{ display: "flex", alignItems: "center", borderBottom: "1px solid var(--tc-border-light)" }}>
                        <input autoFocus value={pickerQuery} onChange={e => setPickerQuery(e.target.value)} placeholder="Attribut suchen…"
                          style={{ flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 10, padding: "5px 6px", border: "none" }} />
                        <span onClick={() => attrListeLaden(true)} title="Attribut-Liste neu laden — hilft, wenn ein gesuchtes Attribut fehlt (die Liste basiert nur auf einer Stichprobe der Bauteile)"
                          style={{ cursor: "pointer", padding: "0 8px", fontSize: 11, color: "var(--tc-text-3)", flexShrink: 0 }}>
                          ⟳
                        </span>
                      </div>
                      {attrLaedt && <div style={{ padding: 6, fontSize: 10, color: "var(--tc-text-3)" }}>⟳ Attribute laden…</div>}
                      {!attrLaedt && acItems.length === 0 && <div style={{ padding: 6, fontSize: 10, color: "var(--tc-text-3)" }}>Keine Treffer</div>}
                      {!attrLaedt && acItems.map(a => {
                        // schon in dieser Formel verwendet → markiert (blau hinterlegt + Haken)
                        const verwendet = (r.formel ?? "").includes(`{${a.key}}`);
                        const grund = verwendet ? "#e1eefa" : "";
                        return (
                        <div key={a.key} onMouseDown={() => attributEinfuegen(gi, ri, a.key)}
                          title={verwendet ? "Bereits in dieser Formel verwendet" : undefined}
                          style={{ padding: "5px 8px", cursor: "pointer", fontSize: 10, display: "flex", alignItems: "center", gap: 6, background: grund }}
                          onMouseEnter={e => (e.currentTarget.style.background = verwendet ? "#d3e6f7" : "#f5f9fc")}
                          onMouseLeave={e => (e.currentTarget.style.background = grund)}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: verwendet ? 700 : 500, color: verwendet ? "var(--tc-blue)" : undefined }}>{a.name}</div>
                            <div style={{ fontSize: 9, color: "var(--tc-text-3)" }}>{a.pset}</div>
                          </div>
                          {verwendet && <span style={{ color: "var(--tc-blue)", fontWeight: 700, fontSize: 12, flexShrink: 0 }}>✓</span>}
                        </div>
                        );
                      })}
                    </Schwebend>
                  )}
                </div>
                <div style={{ fontSize: 9, color: "var(--tc-text-3)", marginTop: 5, paddingLeft: ratenColW.kuerzel + 6 }}
                  title="Bauteile, auf die ein aktivierter Filter passt (z.B. Öffnungen, die keine Wand-Mengen tragen), werden bei der Mengenermittlung dieser Position ignoriert">
                  Ausschlussfilter
                </div>
                {ausschlussFilterListe(stammdaten).map(filter => {
                  const filterKey = `${gi}-${ri}-${filter.id}`;
                  const aktiv = aktiveFilterIds(r).includes(filter.id);
                  return (
                    <div key={filter.id} ref={oeffnungPickerOffenFuer === filterKey ? oeffnungPickerRef : undefined}
                      style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 3, paddingLeft: ratenColW.kuerzel + 6, position: "relative" }}>
                      <button className="tc-btn-ghost" disabled={readOnly}
                        title={aktiv ? "Wird bei der Mengenermittlung dieser Position ausgeschlossen (Klick zum Deaktivieren)" : "Bei der Mengenermittlung dieser Position ausschließen"}
                        onClick={() => filterToggelnFuerRate(gi, ri, filter.id)}
                        style={{ padding: "2px 5px", width: 20, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                          color: aktiv ? "var(--tc-blue)" : "var(--tc-text-3)", border: `1px solid ${aktiv ? "var(--tc-blue)" : "#d4dce4"}` }}>
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <rect x="3" y="3" width="18" height="18" rx="1" />
                          <rect x="9" y="9" width="6" height="12" />
                          {aktiv && <line x1="2" y1="22" x2="22" y2="2" />}
                        </svg>
                      </button>
                      <button className="tc-btn-ghost" disabled={readOnly} style={{ fontSize: 10, padding: "2px 6px", flexShrink: 0 }}
                        onClick={() => { const opening = oeffnungPickerOffenFuer !== filterKey; setOeffnungPickerOffenFuer(opening ? filterKey : null); setOeffnungPickerQuery(""); if (opening) attrListeLaden(); }}>
                        {filter.attribut ? keyZuAttrItem(filter.attribut).name : "Attribut wählen…"}
                      </button>
                      <span style={{ fontSize: 10, color: "var(--tc-text-3)" }}>=</span>
                      <input disabled={readOnly} value={filter.wert} placeholder="z.B. Opening"
                        onChange={e => filterAendern(filter.id, { wert: e.target.value })}
                        style={{ width: 90, fontSize: 10, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit" }} />
                      {!readOnly && (
                        <span onClick={() => filterEntfernen(filter.id)} title="Filter entfernen (für alle Positionen)"
                          style={{ cursor: "pointer", fontSize: 12, color: "var(--tc-text-3)", padding: "0 3px", flexShrink: 0 }}>
                          ×
                        </span>
                      )}
                      {oeffnungPickerOffenFuer === filterKey && (
                        <Schwebend versatzX={24} style={{ background: "#fff", border: "1px solid var(--tc-border)", boxShadow: "0 2px 8px rgba(0,0,0,.12)", minWidth: 220, maxHeight: 220, overflowY: "auto" }}>
                          <div style={{ display: "flex", alignItems: "center", borderBottom: "1px solid var(--tc-border-light)" }}>
                            <input autoFocus value={oeffnungPickerQuery} onChange={e => setOeffnungPickerQuery(e.target.value)} placeholder="Attribut suchen…"
                              style={{ flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 10, padding: "5px 6px", border: "none" }} />
                            <span onClick={() => attrListeLaden(true)} title="Attribut-Liste neu laden — hilft, wenn ein gesuchtes Attribut fehlt (die Liste basiert nur auf einer Stichprobe der Bauteile)"
                              style={{ cursor: "pointer", padding: "0 8px", fontSize: 11, color: "var(--tc-text-3)", flexShrink: 0 }}>
                              ⟳
                            </span>
                          </div>
                          {attrLaedt && <div style={{ padding: 6, fontSize: 10, color: "var(--tc-text-3)" }}>⟳ Attribute laden…</div>}
                          {!attrLaedt && oeffnungAcItems.length === 0 && <div style={{ padding: 6, fontSize: 10, color: "var(--tc-text-3)" }}>Keine Treffer</div>}
                          {!attrLaedt && oeffnungAcItems.map(a => (
                            <div key={a.key} onMouseDown={() => { filterAendern(filter.id, { attribut: a.key }); setOeffnungPickerOffenFuer(null); setOeffnungPickerQuery(""); }}
                              style={{ padding: "5px 8px", cursor: "pointer", fontSize: 10 }}
                              onMouseEnter={e => (e.currentTarget.style.background = "#f5f9fc")}
                              onMouseLeave={e => (e.currentTarget.style.background = "")}>
                              <div style={{ fontWeight: 500 }}>{a.name}</div>
                              <div style={{ fontSize: 9, color: "var(--tc-text-3)" }}>{a.pset}</div>
                            </div>
                          ))}
                        </Schwebend>
                      )}
                    </div>
                  );
                })}
                {!readOnly && (
                  <button className="tc-btn-ghost" style={{ fontSize: 9, padding: "2px 6px", marginTop: 3, marginLeft: ratenColW.kuerzel + 6 }}
                    onClick={() => { const id = filterHinzufuegen(); setOeffnungPickerOffenFuer(`${gi}-${ri}-${id}`); setOeffnungPickerQuery(""); attrListeLaden(); }}>
                    + Attribut
                  </button>
                )}
                </>
              )}
              {dupImGewerk && (
                <div style={{ fontSize: 9, color: "var(--tc-red)", marginTop: 2 }}>
                  ⚠ Leistungsposition "{kuerzelGetrimmt}" mehrfach in dieser Kategorie — nur die erste Zeile zählt
                </div>
              )}
              {formelFehler && <div style={{ fontSize: 9, color: "var(--tc-red)", marginTop: 2, paddingLeft: ratenColW.kuerzel + 6 }}>⚠ {formelFehler}</div>}
            </div>
            );
          })}
          {!readOnly && (
            <button className="tc-btn-ghost" style={{ fontSize: 10, padding: "3px 8px", marginTop: 4 }} onClick={() => rateHinzufuegen(gi)}>
              + Leistungsposition hinzufügen
            </button>
          )}
        </div>
        );
      })}
      </div>
      {!readOnly && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 14 }}>
          <input value={neueKategorieName} placeholder="Neue Kategorie…" onChange={e => setNeueKategorieName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") eigeneKategorieErstellen(); }}
            style={{ fontSize: 11, padding: "5px 8px", border: "1px solid #d4dce4", fontFamily: "inherit", width: 200 }} />
          <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "5px 10px" }}
            disabled={!neueKategorieName.trim()} onClick={eigeneKategorieErstellen}>
            + Eigene Kategorie erstellen
          </button>
        </div>
      )}

      <datalist id={UNTERNEHMER_LISTE_ID}>{alleUnternehmer.map(u => <option key={u} value={u} />)}</datalist>
      {stammdaten.gewerke.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <div ref={kranplanungRef} />
          <CockpitAbschnitt titel="Kräne & Personal" eingeklappt={!!eingeklappt["kraene"]} onToggle={() => toggleEingeklappt("kraene")}
            hinweis={<>Je Kran die Verfügbarkeit und darunter das Personal je Unternehmer. Die Summe ist die Höchstzahl der Leute der eingetragenen Unternehmer, die pro Tag unter diesem Kran an kranpflichtigen Arbeiten arbeiten (beim Optimieren höchstens 1–2 mehr, wenn sonst Leute untätig wären). Nicht eingetragene Unternehmer brauchen nur Kranzeit (siehe «Ebenfalls am Kran»). Leute desselben Unternehmers sind Allrounder und besetzen jede seiner Leistungspositionen an Tasks dieses Krans (Kran-Zuweisung in Tab Kalkulation, bei nur einem Kran automatisch). Von/bis leer = ganze Verfügbarkeit des Krans.</>}
            aktionen={onZuKranoptik && <button type="button" className="tc-btn-secondary" onClick={onZuKranoptik} title="Zu Tab AVOR → Kranoptik: Kranstunden und Personal je Kran im Zeitverlauf" style={{ fontSize: 11, padding: "2px 8px" }}>Zur Kranoptik →</button>}>
            <KranPersonalEditor sim={sim} updateSim={updateSim} readOnly={readOnly}
              bekannteUnternehmer={unternehmerDerRaten} alleUnternehmer={alleUnternehmer} onZuKranoptik={onZuKranoptik} />
          </CockpitAbschnitt>
        </div>
      )}
      {/* Bauablauf: alles zur Reihenfolge an einem Ort — 1. innerhalb eines Bauteils, 2. Reihenfolge der Gruppen und Bauteilarten
          (weich: Vorrang beim Optimieren; zugleich unten → oben für «Gruppe darunter»), 3. Ablaufregeln (zwingend, ergeben Vorgänger) */}
      <div style={{ marginTop: 22, paddingTop: 12, borderTop: "1px solid var(--tc-border)" }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 10 }}>
          <Hinweis style={{ flex: 1, minWidth: 0 }} kopf={<span style={{ fontSize: 13, fontWeight: 700, color: "var(--tc-text)" }}>Bauablauf</span>}>
            Alles zur Reihenfolge an einem Ort, in drei Stufen: <b>1.</b> innerhalb eines Bauteils (zwingend), <b>2.</b> Reihenfolge der
            Gruppen und Bauteilarten (Vorrang beim Optimieren — wer zuerst Personal bekommt — und zugleich unten → oben für «Gruppe
            darunter» in den Regeln), <b>3.</b> Ablaufregeln (zwingend zwischen Tasks, ergeben Vorgänger). Wie gerechnet wird
            (Optimieren / Nur Dauern, Reihenfolge, Lücken füllen, Automatisch nachführen), steht im Dialog Auslastung optimieren
            (Tab Bauteile → 🔧). «Aktualisieren» übernimmt alle Änderungen sofort: Reihenfolge mit dem Gantt abgleichen (neue Gruppen
            und Bauteilarten hinten angehängt), Ablaufregeln anwenden und mit den Einstellungen des Dialogs neu optimieren — ein Schritt
            für «Rückgängig». ⋮ = Stufe 2 und 3 als Datei exportieren/importieren; der Arbeitsablauf wird mit der Ressourcen-Datei übertragen.
          </Hinweis>
          {!readOnly && (
            <button className="tc-btn-primary" style={{ fontSize: 11, padding: "0 10px", height: 24, flexShrink: 0 }} onClick={bauablaufAktualisieren}
              title="Änderungen aus Gantt, Kalkulation, Ressourcen und Bauablauf sofort übernehmen: Reihenfolge abgleichen, Ablaufregeln anwenden und neu optimieren (Rückgängig oben in der Kopfzeile)">
              ↻ Aktualisieren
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
        {festKonflikt && (() => {
          // Ursachen aus einer Ablaufregel stehen unter dieser Regel (3.) — hier nur ein Verweis; die übrigen (Vorgänger von Hand /
          // automatisch) hier mit «Zeigen ›» zur Stufe 2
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
                <div>! Feste Reihenfolge («fest» in Stufe 2) widerspricht Vorgängern oder Ablaufregeln — für {namen.length} Task{namen.length === 1 ? "" : "s"} aufgehoben
                  {widersprueche.length === 0 ? <>: {namen.slice(0, 6).join(", ")}{namen.length > 6 ? " …" : ""}</> : "."}</div>
                {regelNamen.length > 0 && (
                  <div style={{ marginTop: 3 }}>Ursache bei der Ablaufregel {regelNamen.map((n, i) => <span key={i}>{i > 0 ? ", " : ""}<b>«{n}»</b></span>)} — Erklärung dort (unten, 3. Ablaufregeln).</div>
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
                      <div style={{ marginTop: 3 }}>Lösung: den Vorgänger im Gantt entfernen, oder {w.stufe} in Stufe 2 auf «weich» stellen.</div>
                    </> : <>
                      <b>«{name(w.taskId)}»</b> wartet auf seinen Vorgänger <b>«{name(w.vorgaengerId)}»</b> ({herkunft(w)}), der selbst wegen «fest» blockiert ist.
                    </>}
                  </div>
                )}
              </div>
              {ohneRegel.length > 0 && (
                <button type="button" className="tc-btn-secondary" style={{ flexShrink: 0, fontSize: 11, padding: "3px 10px" }} onClick={zeigen}
                  title={"Ursache erklären und zur Stufe (2.) springen; nochmals klicken: nächste Stelle"}>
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
                title="Neue Regel «Geschoss nach Decke darunter» als Entwurf unter 3. Ablaufregeln anlegen — Bauteilart prüfen, speichern, dann «↻ Aktualisieren»"
                onClick={() => { if (eingeklappt["ablaufregeln"]) toggleEingeklappt("ablaufregeln"); setVorlageSignal(n => n + 1); }}>+ Regel anlegen</button>}
              <button type="button" title="Hinweis ausblenden — erscheint wieder beim nächsten «↻ Aktualisieren»"
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: "inherit", padding: "2px 0 0", lineHeight: 1, flexShrink: 0 }}
                onClick={() => setOhneDarunter(null)}>✕</button>
            </div>
          );
        })()}
        {bauablaufInfo && <div style={{ marginBottom: 10, padding: "6px 10px", background: "var(--tc-blue-bg)", border: "1px solid #c5dbef", fontSize: 11, color: "var(--tc-text-2)" }}>
          {bauablaufInfo} <span style={{ color: "var(--tc-text-3)" }}>Rückgängig oben in der Kopfzeile.</span></div>}
        {stammdaten.gewerke.length > 0 && (<>
            <CockpitAbschnitt titel="1. Innerhalb eines Bauteils — Arbeitsablauf je Leistungsposition" eingeklappt={!!eingeklappt["ablauf"]} onToggle={() => toggleEingeklappt("ablauf")}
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
        <CockpitAbschnitt titel="2. Reihenfolge der Gruppen und Bauteilarten" eingeklappt={!!eingeklappt["gruppen"]} onToggle={() => toggleEingeklappt("gruppen")}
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
        <CockpitAbschnitt titel="3. Ablaufregeln (zwingend)" eingeklappt={!!eingeklappt["ablaufregeln"]} onToggle={() => toggleEingeklappt("ablaufregeln")}
          hinweis={<>«Erst A fertig, dann B» — z.B. Elemente erst versetzen, wenn die Platte darunter fertig ist, oder die Kanalisation einer Etappe vor ihrem Magerbeton. A und B wählen Tasks nach Gruppe, Bauteilart, Kategorie, Unternehmer oder Name (mehrere Bedingungen = alle müssen zutreffen, mehrere Werte = einer genügt; «ausser» = keiner darf zutreffen). Bezug: überall, nur in derselben Gruppe (z.B. selbe Etappe) oder Gruppe darunter (unten → oben wie in Stufe 2, auf den Ebenen darüber dieselbe Gruppe). Vorlage «Kranaussparung»: schliesst diese Decken erst nach allen Arbeiten mit Kran. Die Regeln setzen nach jeder Änderung automatische Vorgänger (blau, Tooltip «Ablaufregel») — nur die nötigen — und gelten so beim Optimieren, Nachführen und Ausrichten. Zu früh beginnende Tasks rücken nach hinten. Von Hand gesetzte Vorgänger bleiben; Regel ausschalten oder löschen entfernt ihre Vorgänger.</>}>
          <AblaufRegelnEditor sim={sim} updateSim={updateSim} readOnly={!!readOnly} aktualisiertSignal={aktualisiertSignal}
            festKonflikte={festKonflikt?.widersprueche.filter(w => w.regelId)} onFestAusblenden={festAusblenden} vorlageSignal={vorlageSignal} />
        </CockpitAbschnitt>
        <CockpitAbschnitt titel="4. Begriffe im Modell" eingeklappt={!!eingeklappt["begriffe"]} onToggle={() => toggleEingeklappt("begriffe")}
          hinweis={<>Wie Etappen, Geschosse und Bauteile in diesem Projekt heissen. Daraus erkennt die App die Gliederung, die Kranfundamente und die Bauteile für die Vorlagen der Ablaufregeln. Gilt nur für dieses Projekt.</>}>
          <BegriffeEditor wert={sim.begriffe} readOnly={!!readOnly} onChange={b => updateSim({ ...sim!, begriffe: b })} />
        </CockpitAbschnitt>
      </div>
    </div>
  );
}

/** Arbeitszeit des Projekts (Beginn, Mittag von/bis, Ende) — gilt für Gantt-Uhrzeiten, Halbtage, Exporte und ergibt die Std./Tag
 *  für Kalkulation und Auswertungen (siehe zeitHelpers.ts / mitArbeitszeit). Ungültige Kombinationen werden nicht gespeichert. */
const LABEL_BREITE_KOPF = 130; // Beschriftung Lohnansatz/Arbeitszeit, damit die Werte untereinander stehen

function ArbeitszeitEingabe({ wert, readOnly, onChange }: { wert: Arbeitszeit; readOnly: boolean; onChange: (az: Arbeitszeit) => void }) {
  const [entwurf, setEntwurf] = useState(wert);
  const [offen, setOffen] = useState(false); // Uhrzeiten nur nach Klick auf ⋮
  useEffect(() => { setEntwurf(wert); }, [wert.beginn, wert.mittagVon, wert.mittagBis, wert.ende]);
  const fehler = pruefeArbeitszeit(entwurf);
  function aendern(feld: keyof Arbeitszeit, v: string) {
    const neu = { ...entwurf, [feld]: v };
    setEntwurf(neu);
    if (!pruefeArbeitszeit(neu)) onChange(neu);
  }
  const feld = (f: keyof Arbeitszeit, titel: string) => (
    <input type="time" step={900} disabled={readOnly} value={entwurf[f]} title={titel} onChange={e => aendern(f, e.target.value)}
      style={{ fontSize: 12, padding: "2px 4px", border: `1px solid ${fehler ? "#d9534f" : "#d4dce4"}`, fontFamily: "inherit" }} />
  );
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}
      title="Arbeitszeit des Projekts — gilt für Gantt (Uhrzeit/Halbtage), Exporte und ergibt die Std./Tag für Kalkulation, Personal, Kran und Ertrag">
      <span style={{ fontWeight: 600, width: LABEL_BREITE_KOPF }}>Arbeitszeit:</span>
      <span style={{ color: fehler ? "#d9534f" : "#555" }}>{fehler ?? `${fmtZahl(arbeitszeitStunden(entwurf))} h/Tag`}</span>
      <button type="button" onClick={() => setOffen(o => !o)} title={offen ? "Uhrzeiten ausblenden" : "Genaue Arbeitszeit (Beginn, Mittagspause, Ende)"}
        style={{ border: "none", background: offen ? "var(--tc-blue-bg)" : "transparent", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: "2px 6px", color: "var(--tc-text-2)" }}>⋮</button>
      {(offen || !!fehler) && (<>
        {feld("beginn", "Arbeitsbeginn")}–{feld("mittagVon", "Mittagspause von")}
        <span style={{ color: "#888" }}>/</span>
        {feld("mittagBis", "Mittagspause bis")}–{feld("ende", "Arbeitsende")}
      </>)}
    </div>
  );
}
