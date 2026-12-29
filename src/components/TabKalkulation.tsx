// TabKalkulation.tsx — Menge→Tage-Kalkulation je Task (AVOR-Logik) mit Plausibilitätsvergleich
// zur geplanten Dauer aus dem Bauablauf.
import { useState, useEffect, useRef, useMemo, Fragment } from "react";
import type { SimProjekt, Task, Kran } from "../types";
import { istGruppe, berechneNummern, parseDateUniversal } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { LEERE_STAMMDATEN, alleKuerzel, gewerkeFuerKuerzel, dauerBerechnetTask, schritteFuerTask, ausschlussFilterListe, aktiveFilterIds, objektAusgeschlossen, mengenRelevanteSignatur } from "./stammdatenHelpers";
import type { Gewerk, Rate, Stammdaten } from "./stammdatenHelpers";
import { kuerzelVorschlag } from "./bauteilkatalogHelpers";
import { StatTile, CategoryBarChart, useEingeklappt, FARBEN } from "./cockpitCharts";
import { WasFehltKarte, KlappZeile } from "./WasFehltKarte";
import type { FehltPunkt } from "./WasFehltKarte";
import { kalkulationsLuecken, taskGruppen } from "./wasFehlt";
import { begriffeVon } from "./begriffe";
import { ladeObjektAttribute, guidsZuBatch, zeigeBauteileImModell } from "./modelHelpers";
import { berechneAlleMengen, mengenStandJetzt, modelleMitAltenMengen } from "./mengenBerechnung";
import { dauerTage } from "./zeitHelpers";
import { fmtZahl, fmtZahlMitVorzeichen, ZahlFeld } from "./zahlFormat";
import { berechneMenge, mengeStatus } from "./formelHelpers";
import { kalkulationAlsCsv, parseKalkulationCsv, kalkulationAlsJson, parseKalkulationJson } from "./kalkulationExportHelpers";
import Schwebend from "./Schwebend";
import { optimierteTasks, zeitplanAbweichendeTasks } from "./zeitplanUebernahmeHelpers";
import PunkteMenu from "./PunkteMenu";

interface Props {
  sim: SimProjekt | null; updateSim: (s: SimProjekt) => void; readOnly?: boolean; api?: ApiInstance | null; projectId?: string | null;
  taskSort?: "gantt" | "datum" | "aktiv" | "name" | "nummer";
}

// Grid-Spalten der Tabelle — feste Breiten statt Flex, damit kein Inhalt nachfolgende Spalten
// verschiebt. Die Breiten passen sich automatisch dem breitesten Inhalt an (siehe autoW), damit jeder Wert
// lesbar ist; von Hand gezogene Breiten (startResize) gehen vor. Alle Zellen vertikal in der Zeilenmitte
// (alignItems: "center").
const ALLE_SPALTEN = ["nr", "auge", "task", "kuerzel", "mengen", "geplant", "berechnet", "differenz", "kraene"] as const;
type Spalte = typeof ALLE_SPALTEN[number];
const SPALTEN_LABEL: Record<Spalte, string> = {
  nr: "Nr.", task: "Task", kuerzel: "Leistungsposition", mengen: "Mengen", geplant: "Geplant", berechnet: "Berechnet",
  differenz: "Differenz", kraene: "Kräne", auge: "",
};
// Mindestbreiten (Ansicht vom 2026-10-08) — breiter, sobald ein Inhalt mehr Platz braucht. Von Hand gezogene Breiten
// gelten nur bis zum Neuladen der Seite (je Projekt) — bewusst nicht im localStorage.
const DEFAULT_COL_W: Record<Spalte, number> = { nr: 30, task: 174, kuerzel: 110, mengen: 120, geplant: 76, berechnet: 88, differenz: 60, kraene: 40, auge: 30 };
const sitzungsColW = new Map<string, Partial<Record<Spalte, number>>>();
const MAX_AUTO_BREITE = 480; // sehr lange Tasknamen sprengen die Tabelle nicht (Rest per Ziehen)

// Textbreite in px für die automatische Spaltenbreite (Canvas, Schrift der App)
let messKontext: CanvasRenderingContext2D | null = null;
function textBreite(text: string, px: number, fett = false): number {
  if (!messKontext) messKontext = document.createElement("canvas").getContext("2d");
  if (!messKontext) return Math.ceil(text.length * px * 0.6);
  messKontext.font = `${fett ? "600 " : ""}${px}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
  return Math.ceil(messKontext.measureText(text).width);
}
const dauerText = (tage: number) => `${fmtZahl(tage)} d`;

// Spalten mit Sortier-/Filterfunktion im Header (Klick auf Titel = sortieren, ▾ = Filter-Popover).
const SORTIERBARE_SPALTEN = ["nr", "task", "kuerzel", "geplant", "berechnet", "differenz", "kraene"] as const;
type SortSpalte = typeof SORTIERBARE_SPALTEN[number];
// Nr. und Task sind nur sortierbar — der Werte-Filter-Popover (Checkbox-Liste) ist dort nicht nötig.
const FILTERBARE_SPALTEN: readonly SortSpalte[] = ["kuerzel", "geplant", "berechnet", "differenz", "kraene"];

type Zeile = { t: Task; nr: string; geplant: number; berechnet: number; differenz: number; abweichung: boolean; kraeneText: string;
  /** Termine aus "Auslastung optimieren" (seither unverändert): Berechnet = optimierte Dauer; kolonnenDauer = Rechnung mit den
   *  Kolonnen allein, personen = Ø Personen mit Optimierung bzw. mit den Kolonnen */
  optimiert?: { kolonnenDauer: number; personen: number; personenKolonnen: number } };

function spalteWert(z: Zeile, spalte: SortSpalte): string {
  switch (spalte) {
    case "nr": return z.nr;
    case "task": return z.t.name;
    case "kuerzel": return z.t.bauteilKuerzel || "–";
    case "geplant": return dauerText(z.geplant);
    case "berechnet": return dauerText(z.berechnet);
    case "differenz": return `${fmtZahlMitVorzeichen(z.differenz)} d`;
    case "kraene": return z.kraeneText || "–";
  }
}

const ZULETZT = String.fromCharCode(0xffff); // sortiert nach allen Texten
/** Sortierschlüssel einer Spalte — Zahlen numerisch (auch die Werteliste im Filter), Text alphabetisch; leere Werte ("–") zuletzt. */
function sortSchluessel(z: Zeile, spalte: SortSpalte): number | string {
  switch (spalte) {
    case "nr": return Number(z.nr);
    case "geplant": return z.geplant;
    case "berechnet": return z.berechnet;
    case "differenz": return z.differenz;
    case "kuerzel": return z.t.bauteilKuerzel || ZULETZT;
    case "kraene": return z.kraeneText || ZULETZT;
    case "task": return z.t.name;
  }
}
function vergleiche(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  return String(a).localeCompare(String(b), "de", { numeric: true });
}

export default function TabKalkulation({ sim, updateSim, readOnly, api, projectId = null, taskSort = "gantt" }: Props) {
  const [bulkLaeuft, setBulkLaeuft] = useState(false);
  const [bulkErgebnis, setBulkErgebnis] = useState<string | null>(null);
  const [mengenLaeuft, setMengenLaeuft] = useState(false);
  const [mengenErgebnis, setMengenErgebnis] = useState<string | null>(null);
  // Ergebnis-Meldungen: nach der Aktion fett grün (alles ok) / orange (teilweise) / rot (fehlgeschlagen),
  // beim nächsten Klick irgendwo wieder grau. "frisch" = noch farbig, "stufe" = Farbe je Meldung.
  type Stufe = "ok" | "teil" | "fehler";
  const [bulkStufe, setBulkStufe] = useState<Stufe>("ok");
  const [mengenStufe, setMengenStufe] = useState<Stufe>("ok");
  const [frisch, setFrisch] = useState({ bulk: false, mengen: false, loesch: false, import: false });
  useEffect(() => { if (bulkErgebnis) setFrisch(f => ({ ...f, bulk: true })); }, [bulkErgebnis]);
  useEffect(() => { if (mengenErgebnis) setFrisch(f => ({ ...f, mengen: true })); }, [mengenErgebnis]);
  useEffect(() => {
    // pointerdown kommt vor dem click der auslösenden Aktion — die Meldung entsteht erst danach und bleibt farbig
    const grau = () => setFrisch(f => (f.bulk || f.mengen || f.loesch || f.import ? { bulk: false, mengen: false, loesch: false, import: false } : f));
    document.addEventListener("pointerdown", grau, true);
    return () => document.removeEventListener("pointerdown", grau, true);
  }, []);
  const STUFE_FARBE: Record<Stufe, string> = { ok: "var(--tc-green-dark)", teil: "#e08a00", fehler: "var(--tc-red)" };
  const meldungStil = (aktiv: boolean, stufe: Stufe) => aktiv ? { color: STUFE_FARBE[stufe], fontWeight: 700 } : undefined;
  const [manuelleLoeschErgebnis, setManuelleLoeschErgebnis] = useState<string | null>(null);
  const [suchQuery, setSuchQuery] = useState("");
  // «Zeigen» in der Karte oben: nur diese Tasks. Fest beim Klick, damit eine Zeile beim Ausfüllen nicht verschwindet
  const [nurWahl, setNurTasks] = useState<{ simId: string; titel: string; ids: Set<string> } | null>(null);
  const nurTasks = nurWahl && nurWahl.simId === sim?.id ? nurWahl : null;
  const [sortSpalte, setSortSpalte] = useState<SortSpalte | null>(null);
  const [sortRichtung, setSortRichtung] = useState<"asc" | "desc">("asc");
  const [spaltenFilter, setSpaltenFilter] = useState<Partial<Record<SortSpalte, Set<string>>>>({});
  const [filterMenuOffen, setFilterMenuOffen] = useState<SortSpalte | null>(null);
  const [angezeigtTaskId, setAngezeigtTaskId] = useState<string | null>(null);
  // Eingabetext des "Berechnet"-Felds während des Tippens: Leeren setzt die Übersteuerung zurück, würde das Feld aber sofort wieder
  // mit dem automatischen Wert füllen — so lässt sich löschen und neu schreiben (auch bei Mehrfachauswahl)
  const [kraeneMenuOffenTaskId, setKraeneMenuOffenTaskId] = useState<string | null>(null);
  // Menüs mit Klick-Fänger (Spaltenfilter, Kräne) schliessen auch bei Klick ins 3D-Modell (Fenster verliert den Fokus)
  useEffect(() => {
    if (!filterMenuOffen && !kraeneMenuOffenTaskId) return;
    const zu = () => { setFilterMenuOffen(null); setKraeneMenuOffenTaskId(null); };
    window.addEventListener("blur", zu);
    return () => window.removeEventListener("blur", zu);
  }, [filterMenuOffen, kraeneMenuOffenTaskId]);
  // Mehrfachauswahl von Zeilen per Klick (Strg/Cmd = einzelne dazu/weg, Shift = Bereich ab der
  // letzten Klick-Position) — dient dem gebündelten Bearbeiten (z.B. Kräne) mehrerer Tasks zugleich.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const letzterKlickIdx = useRef<number>(-1);
  const wurzelRef = useRef<HTMLDivElement>(null);

  // Mehrfachauswahl bleibt bestehen, bis Escape gedrückt oder ausserhalb der Tabelle geklickt wird —
  // nicht schon beim nächsten Klick in ein Bulk-Feld (Kürzel, Berechnet, Kräne, Personal) einer der
  // ausgewählten Zeilen, siehe zeileAnklicken().
  useEffect(() => {
    if (selectedIds.length === 0) return;
    function onKeyDown(e: KeyboardEvent) { if (e.key === "Escape") setSelectedIds([]); }
    function onMouseDown(e: MouseEvent) {
      if (wurzelRef.current && !wurzelRef.current.contains(e.target as Node)) setSelectedIds([]);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [selectedIds.length]);
  // Für taskSort "aktiv" (siehe Kopfzeilen-Sortiermenü) — Set der aktuell im 3D-Modell selektierten
  // Objekt-GUIDs, alle 1.5s gepollt wie in TabBauteile.tsx (dort nicht global gehalten, daher hier
  // dieselbe kleine Polling-Logik separat für diesen Tab). Läuft nur, solange dieser Modus aktiv ist.
  const [selGuids, setSelGuids] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!api || taskSort !== "aktiv") return;
    async function check() {
      try {
        const sel = await (api!.viewer as any).getSelection();
        const guids = new Set<string>();
        if (Array.isArray(sel)) {
          for (const s of sel) {
            const mid = s?.modelId ?? "";
            for (const rId of s?.objectRuntimeIds ?? []) guids.add(`${mid}:::${rId}`);
            for (const o of s?.objects ?? []) guids.add(`${mid}:::${o?.id ?? o}`);
          }
        }
        setSelGuids(guids);
      } catch { setSelGuids(new Set()); }
    }
    check();
    const intervalId = setInterval(check, 1500);
    return () => clearInterval(intervalId);
  }, [api, taskSort]);

  const [mengenSortModus, setMengenSortModus] = useState<"fehler" | "leer" | "auto" | "manuell" | null>(null);
  const [expandedGewerk, setExpandedGewerk] = useState<Set<string>>(new Set());
  // Eingefrorene Zeilen-Reihenfolge (Task-IDs), während in einem Mengen-Feld getippt wird — siehe
  // Freeze-Block weiter unten, direkt vor der Zeilen-Ausgabe.
  const [bearbeitungEingefroren, setBearbeitungEingefroren] = useState<string[] | null>(null);

  // Export/Import der Kalkulations-Zuordnungen (Kürzel/Kranbereich/Mengen je Task), siehe
  // kalkulationExportHelpers.ts — gleiches UI-Muster wie Export/Import in Tab Ressourcen.
  const [importErgebnis, setImportErgebnis] = useState<string | null>(null);
  const [importFehler, setImportFehler] = useState<string | null>(null);
  useEffect(() => { if (manuelleLoeschErgebnis) setFrisch(f => ({ ...f, loesch: true })); }, [manuelleLoeschErgebnis]);
  useEffect(() => { if (importErgebnis) setFrisch(f => ({ ...f, import: true })); }, [importErgebnis]);
  const importCsvInputRef = useRef<HTMLInputElement>(null);
  const importJsonInputRef = useRef<HTMLInputElement>(null);


  function gewerkExpandToggle(key: string) {
    setExpandedGewerk(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  const sitzungsKey = projectId ?? "";
  const [manuellW, setManuellW] = useState<Partial<Record<Spalte, number>>>(() => sitzungsColW.get(sitzungsKey) ?? {});

  // Baseline für den "Mengen veraltet"-Hinweis (siehe unten) einmalig setzen, falls noch keine
  // existiert (neues oder älteres Projekt ohne dieses Feld) — ohne Baseline gäbe es sonst sofort
  // einen falschen Alarm, obwohl noch gar keine Ressourcen-Änderung stattgefunden hat.
  useEffect(() => {
    if (sim && sim.mengenBerechnetSignatur === undefined) {
      updateSim({ ...sim, mengenBerechnetSignatur: mengenRelevanteSignatur(sim.stammdaten ?? LEERE_STAMMDATEN) });
    }
  }, [sim, updateSim]);

  // Gruppen («g:Kürzel») und «Vergleich» sind zu, bis sie aufgeklappt werden (true = offen)
  const { eingeklappt: offen, toggle } = useEingeklappt(projectId, "kalkulation-offen");

  function startResize(spalte: Spalte, e: React.MouseEvent, aktuelleBreite: number) {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, basis = manuellW, sw = aktuelleBreite;
    const onMove = (ev: MouseEvent) => {
      const neu = { ...basis, [spalte]: Math.max(24, sw + ev.clientX - sx) };
      sitzungsColW.set(sitzungsKey, neu);
      setManuellW(neu);
    };
    const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
    document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onUp);
  }


  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const kalender = sim.kalender ?? LEERER_KALENDER;
  const kuerzelListe = alleKuerzel(stammdaten);
  // nur das Kürzel — die Bezeichnung stammt je Kategorie (z.B. "Fundamentschalung") und passt nicht zum ganzen Bauteil
  const kuerzelOptionen = kuerzelListe.map(k => ({ k, label: k }));
  const nummern = berechneNummern(sim.tasks);
  // true, sobald sich Formeln/Ausschlussfilter in Tab Ressourcen seit dem letzten Lauf von
  // "Mengen aus Bauteilen berechnen" geändert haben — siehe mengenRelevanteSignatur().
  const formelnGeaendert = sim.mengenBerechnetSignatur !== undefined && sim.mengenBerechnetSignatur !== mengenRelevanteSignatur(stammdaten);
  // … oder wenn ein Modell gewechselt wurde, ohne die Mengen zu übernehmen (ModellwechselDialog.tsx)
  const alteModelle = modelleMitAltenMengen(sim);
  const mengenVeraltet = formelnGeaendert || alteModelle.length > 0;
  const veraltetGrund = [formelnGeaendert && "Formeln/Ausschlussfilter in Tab Ressourcen wurden seit der letzten Berechnung geändert",
    alteModelle.length > 0 && `Die Mengen stammen aus einer anderen Version von ${alteModelle.join(", ")}`].filter(Boolean).join(". ");

  function taskAendern(taskId: string, patch: Partial<Task>) {
    updateSim({ ...sim!, tasks: sim!.tasks.map(t => t.id === taskId ? { ...t, ...patch } : t) });
  }

  // Wie taskAendern, wirkt aber auf alle ausgewählten Tasks (selectedIds) zugleich, sofern der
  // bearbeitete Task Teil einer Mehrfachauswahl ist — für Kürzel/Berechnet.
  function taskAendernBulk(taskId: string, patch: Partial<Task>) {
    const zielIds = selectedIds.length > 1 && selectedIds.includes(taskId) ? selectedIds : [taskId];
    updateSim({ ...sim!, tasks: sim!.tasks.map(t => zielIds.includes(t.id) ? { ...t, ...patch } : t) });
  }

  // Kran-Zuweisung eines Tasks umschalten — mehrere Kräne = Schnittstellen-Task, der Anteil wird
  // ausschliesslich automatisch/gleichmässig verteilt (siehe kranHelpers.ts), nie manuell eingegeben.
  // Ist der Task Teil einer Mehrfachauswahl (selectedIds), wirkt das Umschalten auf alle
  // ausgewählten Tasks zugleich — Richtung (zuweisen/entfernen) richtet sich nach dem angeklickten Task.
  function kranToggle(t: Task, kranId: string) {
    const zielIds = selectedIds.length > 1 && selectedIds.includes(t.id) ? selectedIds : [t.id];
    const hinzufuegen = !(t.kraene ?? []).includes(kranId);
    updateSim({
      ...sim!,
      tasks: sim!.tasks.map(task => {
        if (!zielIds.includes(task.id)) return task;
        const aktuelle = task.kraene ?? [];
        const neu = hinzufuegen
          ? (aktuelle.includes(kranId) ? aktuelle : [...aktuelle, kranId])
          : aktuelle.filter(id => id !== kranId);
        return { ...task, kraene: neu.length > 0 ? neu : undefined };
      }),
    });
  }

  // Zeilen-Klick-Handler für die Mehrfachauswahl — gleiches Muster wie taskAnklicken in
  // TabBauteile.tsx: Shift = Bereich, Strg/Cmd = einzelne dazuschalten, sonst nur diese eine wählen.
  function zeileAnklicken(taskId: string, idx: number, e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) {
    if (e.shiftKey && letzterKlickIdx.current >= 0) {
      const from = Math.min(letzterKlickIdx.current, idx);
      const to = Math.max(letzterKlickIdx.current, idx);
      setSelectedIds(zeilenSichtbar.slice(from, to + 1).map(z => z.t.id));
    } else if (e.ctrlKey || e.metaKey) {
      setSelectedIds(prev => prev.includes(taskId) ? prev.filter(id => id !== taskId) : [...prev, taskId]);
    } else if (!(selectedIds.length > 1 && selectedIds.includes(taskId))) {
      // Ein einfacher Klick in eine Zeile, die bereits Teil einer Mehrfachauswahl ist, darf diese
      // nicht auflösen — sonst wäre ein Bulk-Edit-Klick in ein Feld dieser Zeile (Kürzel, Berechnet,
      // Kräne, Personal) unmöglich. Auflösen nur per Escape oder Klick ausserhalb der Tabelle.
      setSelectedIds([taskId]);
    }
    letzterKlickIdx.current = idx;
  }

  // Manuelle Eingabe überschreibt eine Formel-Menge (Status "manuell", schwarz statt blau) — Leeren
  // setzt den Status zurück, damit "Mengen berechnen" die Zelle wieder automatisch befüllen kann.
  // Löscht auch etwaige Einzel-Bauteil-Überschreibungen (mengenObjekte) dieses Gewerks, da eine
  // direkte Eingabe im Summenfeld die feinere Bauteil-Liste bewusst ersetzt.
  function mengeAendern(task: Task, gewerkKey: string, wert: number | null) {
    const mengen = { ...(task.mengen ?? {}) };
    const mengenQuelle = { ...(task.mengenQuelle ?? {}) };
    const mengenInfo = { ...(task.mengenInfo ?? {}) };
    const mengenObjekte = { ...(task.mengenObjekte ?? {}) };
    delete mengenObjekte[gewerkKey];
    if (wert === null || wert === 0) { delete mengen[gewerkKey]; delete mengenQuelle[gewerkKey]; delete mengenInfo[gewerkKey]; }
    else { mengen[gewerkKey] = wert; mengenQuelle[gewerkKey] = "manuell"; delete mengenInfo[gewerkKey]; }
    taskAendern(task.id, { mengen, mengenQuelle, mengenInfo, mengenObjekte });
  }

  // Manuelle Übersteuerung der "Berechnet"-Spalte (siehe dauerBerechnetTask() in stammdatenHelpers.ts) —
  // leeren setzt wieder auf die automatische Menge→Tage-Berechnung zurück.
  function berechnetDauerAendern(task: Task, wert: number | null) {
    taskAendernBulk(task.id, { berechneteDauerManuell: wert ?? undefined });
  }

  function kalkulationExportierenCsv() {
    const blob = new Blob([kalkulationAlsCsv(sim!.tasks, stammdaten, sim!.kraene ?? [])], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${sim!.name}_Kalkulation.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  function kalkulationExportierenJson() {
    const blob = new Blob([kalkulationAlsJson(sim!.tasks, sim!.kraene ?? [])], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${sim!.name}_Kalkulation.json`; a.click();
    URL.revokeObjectURL(url);
  }

  async function kalkulationImportierenCsv(file: File) {
    setImportFehler(null); setImportErgebnis(null);
    try {
      const erg = parseKalkulationCsv(await file.text(), sim!.tasks, stammdaten, sim!.kraene ?? []);
      updateSim({ ...sim!, tasks: erg.tasks });
      const teile = [`${erg.aktualisiert} Task${erg.aktualisiert === 1 ? "" : "s"} aktualisiert`];
      if (erg.nichtGefunden.length > 0) teile.push(`${erg.nichtGefunden.length} nicht gefunden: ${erg.nichtGefunden.slice(0, 5).join(", ")}${erg.nichtGefunden.length > 5 ? "…" : ""}`);
      if (erg.mehrdeutig.length > 0) teile.push(`${erg.mehrdeutig.length} mehrdeutiger Name${erg.mehrdeutig.length === 1 ? "" : "n"} (nur 1. Treffer aktualisiert): ${erg.mehrdeutig.slice(0, 5).join(", ")}${erg.mehrdeutig.length > 5 ? "…" : ""}`);
      setImportErgebnis(teile.join(" · "));
    } catch (e) {
      setImportFehler(e instanceof Error ? e.message : "Import fehlgeschlagen");
    }
  }

  async function kalkulationImportierenJson(file: File) {
    setImportFehler(null); setImportErgebnis(null);
    try {
      if (!confirm("Leistungsposition/Kräne/Mengen der passenden Tasks werden vollständig durch den Inhalt der Datei ersetzt. Fortfahren?")) return;
      const erg = parseKalkulationJson(await file.text(), sim!.tasks, sim!.kraene ?? []);
      updateSim({ ...sim!, tasks: erg.tasks });
      setImportErgebnis(`${erg.aktualisiert} Task${erg.aktualisiert === 1 ? "" : "s"} aktualisiert${erg.nichtGefunden > 0 ? ` · ${erg.nichtGefunden} Einträge ohne passenden Task ignoriert` : ""}`);
    } catch (e) {
      setImportFehler(e instanceof Error ? e.message : "Import fehlgeschlagen");
    }
  }

  // Mengen aus Formeln (Tab Ressourcen) für alle Tasks berechnen. Ein Gewerk-Feld wird nur dann
  // komplett übersprungen, wenn es als Ganzes manuell im Summenfeld gesetzt wurde (mengenQuelle
  // "manuell" OHNE Einzel-Bauteil-Aufschlüsselung) — sobald mengenObjekte-Einträge existieren, läuft
  // die Berechnung normal weiter: berechneMenge() übernimmt die überschriebenen Bauteile 1:1 und
  // berechnet nur die übrigen (inkl. neu hinzugekommener Bauteile) neu.
  async function mengenBerechnen() {
    if (!api || !sim) return;
    setMengenLaeuft(true);
    setMengenErgebnis(null);
    const erg = await berechneAlleMengen(api, sim, stammdaten);
    updateSim({ ...sim, tasks: erg.tasks, mengenBerechnetSignatur: mengenRelevanteSignatur(stammdaten), mengenModellStand: mengenStandJetzt(sim) });
    setMengenLaeuft(false);
    setMengenStufe(erg.stufe);
    setMengenErgebnis(erg.text);
  }

  // Löscht ausschliesslich manuell eingegebene Mengen (mengenQuelle "manuell") über alle Tasks —
  // automatisch berechnete ("auto") und fehlerhafte ("fehler") Mengen bleiben unangetastet, ebenso
  // die separate manuelle Übersteuerung der "Berechnet"-Spalte (berechneteDauerManuell). Geleerte
  // Felder können danach über "Mengen aus Bauteilen berechnen" wieder automatisch befüllt werden.
  function manuelleMengenLoeschen() {
    if (!sim) return;
    const anzahl = sim.tasks.reduce((s, t) => s + Object.values(t.mengenQuelle ?? {}).filter(q => q === "manuell").length, 0);
    if (anzahl === 0) { setManuelleLoeschErgebnis("Keine manuellen Mengen vorhanden."); return; }
    if (!confirm(`${anzahl} manuell eingegebene Menge${anzahl === 1 ? "" : "n"} wirklich löschen? Die Felder werden geleert und können danach über "Mengen aus Bauteilen berechnen" wieder automatisch befüllt werden.`)) return;
    const updatedTasks = sim.tasks.map(t => {
      if (!t.mengenQuelle) return t;
      const manuelleKeys = Object.keys(t.mengenQuelle).filter(k => t.mengenQuelle![k] === "manuell");
      if (manuelleKeys.length === 0) return t;
      const mengen = { ...(t.mengen ?? {}) };
      const mengenQuelle = { ...(t.mengenQuelle ?? {}) };
      const mengenInfo = { ...(t.mengenInfo ?? {}) };
      const mengenObjekte = { ...(t.mengenObjekte ?? {}) };
      for (const k of manuelleKeys) { delete mengen[k]; delete mengenQuelle[k]; delete mengenInfo[k]; delete mengenObjekte[k]; }
      return { ...t, mengen, mengenQuelle, mengenInfo, mengenObjekte };
    });
    updateSim({ ...sim, tasks: updatedTasks });
    setManuelleLoeschErgebnis(`${anzahl} manuelle Menge${anzahl === 1 ? "" : "n"} gelöscht.`);
  }

  async function alleUnzugeordnetenZuordnen() {
    if (!api) return;
    const kandidaten = sim!.tasks.filter((t, i) => !t.isGroup && !istGruppe(sim!.tasks, i) && !t.bauteilKuerzel && t.objektGuids.length > 0);
    if (kandidaten.length === 0) { setBulkStufe("ok"); setBulkErgebnis("Keine Tasks mit Bauteilen ohne Leistungsposition gefunden."); return; }
    setBulkLaeuft(true);
    setBulkErgebnis(null);
    let zugeordnet = 0, uneindeutigN = 0, keinTreffer = 0;
    const zuordnungen = new Map<string, string>();
    for (const t of kandidaten) {
      const { kuerzel, uneindeutig } = await kuerzelVorschlag(api, t.objektGuids, sim!);
      if (kuerzel) { zuordnungen.set(t.id, kuerzel); zugeordnet++; }
      else if (uneindeutig.length > 0) uneindeutigN++;
      else keinTreffer++;
    }
    if (zuordnungen.size > 0) {
      updateSim({ ...sim!, tasks: sim!.tasks.map(t => zuordnungen.has(t.id) ? { ...t, bauteilKuerzel: zuordnungen.get(t.id) } : t) });
    }
    setBulkLaeuft(false);
    setBulkStufe(uneindeutigN + keinTreffer === 0 ? "ok" : zugeordnet > 0 ? "teil" : "fehler");
    setBulkErgebnis(`${zugeordnet} zugeordnet, ${uneindeutigN} uneindeutig, ${keinTreffer} ohne Treffer`);
  }

  // Erneuter Klick auf dasselbe Auge setzt die 3D-Ansicht wieder zurück. zeigeBauteileImModell()
  // (modelHelpers.ts) blendet dafür alle Objekte aus und markiert danach nur den Task-Batch.
  async function bauteileImModellZeigen(t: Task) {
    if (!api) return;
    if (angezeigtTaskId === t.id) {
      try { await api.viewer.reset(); } catch { /* ignore */ }
      setAngezeigtTaskId(null);
      return;
    }
    const batch = guidsZuBatch(t.objektGuids);
    if (batch.length === 0) return;
    try {
      await zeigeBauteileImModell(api, batch);
      setAngezeigtTaskId(t.id);
    } catch { /* ignore */ }
  }

  if (kuerzelListe.length === 0) {
    return (
      <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>
        Noch keine Stammdaten hinterlegt — im Tab Ressourcen zuerst Stammdaten anlegen oder Standardwerte laden.
      </div>
    );
  }

  // Task aus "Auslastung optimieren" und seither unverändert → die optimierte Dauer gilt als berechnet (Verstärkung durch
  // freies Personal, Wartezeiten, Raster); die Rechnung nur mit Min. Personen steht im Tooltip
  const optimiert = optimierteTasks(sim.tasks, sim.optimiertStand, stammdaten, kalender, sim.zeiteinheit);
  const zeilen: Zeile[] = sim.tasks.map((t, i) => {
    if (t.isGroup || istGruppe(sim.tasks, i) || t.meilenstein) return null; // Meilensteine: Dauer 0, nichts zu kalkulieren
    const geplant = dauerTage(t, kalender); // Arbeitstage (bei Halbtagen/Uhrzeit mit Nachkommastellen)
    const kolonnenDauer = dauerBerechnetTask(t, stammdaten, sim.zeiteinheit);
    const ph = optimiert.has(t.id) && t.berechneteDauerManuell == null ? schritteFuerTask(t, stammdaten).reduce((s, x) => s + x.phasen.reduce((a, p) => a + p.personenstunden, 0), 0) : 0;
    if (ph > 0 && geplant > 0) {
      const std = stammdaten.arbeitszeitStdProTag;
      const kraeneText = (t.kraene ?? []).map(id => sim.kraene?.find(k => k.id === id)?.name).filter(Boolean).join(", ");
      return { t, nr: nummern.get(t.id) ?? "", geplant, berechnet: geplant, differenz: 0, abweichung: false, kraeneText,
        optimiert: { kolonnenDauer, personen: ph / (geplant * std), personenKolonnen: kolonnenDauer > 0 ? ph / (kolonnenDauer * std) : 0 } };
    }
    const berechnet = kolonnenDauer;
    const abweichung = berechnet > 0 && (berechnet > geplant * 1.5 || berechnet < geplant * 0.67);
    const kraeneText = (t.kraene ?? []).map(id => sim.kraene?.find(k => k.id === id)?.name).filter(Boolean).join(", ");
    return { t, nr: nummern.get(t.id) ?? "", geplant, berechnet, differenz: berechnet - geplant, abweichung, kraeneText };
  }).filter((z): z is Zeile => z !== null);

  // Basis-Reihenfolge folgt dem globalen Sortier-Menü in der Kopfzeile (wie Tab Taskmanager/Tasks/Gantt) —
  // ein Klick auf eine Spalten-Kopfzeile weiter unten (sortSpalte) sortiert danach explizit um und
  // überschreibt diese Basis; ohne das bleibt sie z.B. für den Mengen-Sortmodus als Gleichstand-Reihenfolge
  // erhalten. "gantt" (Default) lässt die Task-Reihenfolge unverändert.
  if (taskSort === "datum") {
    zeilen.sort((a, b) => {
      const sa = parseDateUniversal(a.t.start)?.getTime() ?? 0;
      const sb = parseDateUniversal(b.t.start)?.getTime() ?? 0;
      if (sa !== sb) return sa - sb;
      const ea = parseDateUniversal(a.t.end)?.getTime() ?? sa;
      const eb = parseDateUniversal(b.t.end)?.getTime() ?? sb;
      return ea - eb;
    });
  } else if (taskSort === "aktiv") {
    zeilen.sort((a, b) => {
      const aHat = selGuids.size > 0 && a.t.objektGuids.some(g => selGuids.has(g)) ? 1 : 0;
      const bHat = selGuids.size > 0 && b.t.objektGuids.some(g => selGuids.has(g)) ? 1 : 0;
      return bHat - aHat;
    });
  } else if (taskSort === "name") {
    zeilen.sort((a, b) => a.t.name.localeCompare(b.t.name, "de"));
  } else if (taskSort === "nummer") {
    const extractNum = (s: string): number => { const m = s.match(/\d+/g); return m ? parseInt(m[m.length - 1], 10) : Infinity; };
    zeilen.sort((a, b) => {
      const na = extractNum(a.t.name), nb = extractNum(b.t.name);
      return na !== nb ? na - nb : a.t.name.localeCompare(b.t.name, "de");
    });
  }

  const tasksMitKuerzel = zeilen.filter(z => z.t.bauteilKuerzel).length;
  const anzahlAbweichung = zeilen.filter(z => z.abweichung).length;
  const abweichungsBasis = zeilen.filter(z => z.t.bauteilKuerzel && z.geplant > 0);
  const durchschnAbweichungProzent = abweichungsBasis.length > 0
    ? abweichungsBasis.reduce((s, z) => s + Math.abs(z.berechnet - z.geplant) / z.geplant, 0) / abweichungsBasis.length * 100
    : 0;
  const gesamtAbweichungTage = zeilen.filter(z => z.t.bauteilKuerzel).reduce((s, z) => s + z.differenz, 0);

  const summeProKuerzel = new Map<string, { geplant: number; berechnet: number }>();
  for (const z of zeilen) {
    if (!z.t.bauteilKuerzel) continue;
    const e = summeProKuerzel.get(z.t.bauteilKuerzel) ?? { geplant: 0, berechnet: 0 };
    e.geplant += z.geplant; e.berechnet += z.berechnet;
    summeProKuerzel.set(z.t.bauteilKuerzel, e);
  }
  const kuerzelKategorien = [...summeProKuerzel.keys()].sort();
  // Hinweis: so viele Tasks hätten mit "Berechnete Dauer übernehmen" (Tab Taskmanager) andere Termine im Gantt
  const anzahlZeitplanAbweichend = zeitplanAbweichendeTasks(sim.tasks, stammdaten, kalender, sim.zeiteinheit, optimiert).length;

  // Automatische Spaltenbreiten: breitester Inhalt je Spalte (gemessen in der Schrift der App) + Zellabstand,
  // mindestens die Standardbreite; von Hand gezogene Breiten gehen vor.
  const PAD = 8; // paddingLeft jeder Zelle ab der 2. Spalte
  const kopfBreite = (s: Spalte) => textBreite(SPALTEN_LABEL[s], 9, true) + 26 + PAD;
  const maxText = (texte: string[], px = 12, fett = false) => Math.max(0, ...texte.map(t => textBreite(t, px, fett)));
  const gewerkeJeZeile = zeilen.map(z => z.t.bauteilKuerzel ? gewerkeFuerKuerzel(stammdaten, z.t.bauteilKuerzel) : []);
  const gewerkLabelBreite = Math.max(76, maxText(gewerkeJeZeile.flat().map(g => `▸ ${g.label} ⚠`)));
  const mengenWertBreite = maxText(zeilen.flatMap((z, i) => gewerkeJeZeile[i].map(g => fmtZahl(z.t.mengen?.[g.key] ?? 0))), 12, true) + 14;
  const zugewieseneKranIds = new Set(sim.tasks.flatMap(t => t.kraene ?? []));
  const autoW: Record<Spalte, number> = {
    nr: Math.max(textBreite(SPALTEN_LABEL.nr, 9, true) + 18, maxText(zeilen.map(z => nummern.get(z.t.id) ?? "")) + 6),
    auge: DEFAULT_COL_W.auge,
    task: Math.min(MAX_AUTO_BREITE, Math.max(kopfBreite("task"), maxText(zeilen.map(z => z.t.name)) + 6 + PAD)),
    kuerzel: Math.max(kopfBreite("kuerzel"), maxText(kuerzelOptionen.map(o => o.label)) + 30 + PAD),
    mengen: Math.max(kopfBreite("mengen"), gewerkLabelBreite + 8 + mengenWertBreite + 6 + PAD),
    geplant: Math.max(kopfBreite("geplant"), maxText(zeilen.map(z => dauerText(z.geplant))) + 4 + PAD),
    berechnet: Math.max(kopfBreite("berechnet"), maxText(zeilen.map(z => fmtZahl(z.berechnet)), 12, true) + 14 + 12 + PAD),
    differenz: Math.max(kopfBreite("differenz"), maxText(zeilen.map(z => `${fmtZahlMitVorzeichen(z.differenz)} d`), 12, true) + 4 + PAD),
    // Spalte Kräne wächst mit den zugewiesenen Kranchips (breitester Chip)
    kraene: Math.max(kopfBreite("kraene"), maxText((sim.kraene ?? []).filter(k => zugewieseneKranIds.has(k.id)).map(k => k.name), 10, true) + 36 + PAD),
  };
  const colWEff = Object.fromEntries(
    ALLE_SPALTEN.map(s => [s, manuellW[s] ?? Math.max(DEFAULT_COL_W[s], autoW[s])])) as Record<Spalte, number>;
  const gridTemplate = ALLE_SPALTEN.map(s => `${colWEff[s]}px`).join(" ");

  // Eindeutige Werte einer sortier-/filterbaren Spalte — Basis sind alle anderen aktiven Filter
  // (nicht der eigenen Spalte), damit das Filter-Popover wie in Tabellenkalkulationen üblich nur
  // noch erreichbare Werte zeigt.
  function eindeutigeWerte(spalte: SortSpalte): string[] {
    let basis = nurTasks ? zeilen.filter(z => nurTasks.ids.has(z.t.id)) : zeilen;
    if (suchQuery.trim()) {
      const q = suchQuery.trim().toLowerCase();
      basis = basis.filter(z => z.t.name.toLowerCase().includes(q) || (z.t.bauteilKuerzel ?? "").toLowerCase().includes(q));
    }
    for (const s of SORTIERBARE_SPALTEN) {
      if (s === spalte) continue;
      const erlaubt = spaltenFilter[s];
      if (erlaubt) basis = basis.filter(z => erlaubt.has(spalteWert(z, s)));
    }
    const schluessel = new Map<string, number | string>();
    for (const z of basis) { const w = spalteWert(z, spalte); if (!schluessel.has(w)) schluessel.set(w, sortSchluessel(z, spalte)); }
    return [...schluessel.keys()].sort((a, b) => vergleiche(schluessel.get(a)!, schluessel.get(b)!));
  }

  // Priorität für den Mengen-Sortmodus (0 = zuoberst), ausgelöst per Klick auf die Legende unter der
  // Tabelle (siehe unten) — "fehler"/"auto"/"manuell": mindestens ein Gewerk dieses Kürzels steht auf
  // der jeweiligen mengenQuelle; "leer": kein Kürzel gewählt ODER mindestens ein anwendbares Gewerk hat
  // noch gar keine Menge erfasst. Als stabiler Sortier-Pass NACH der Spalten-Sortierung angewendet,
  // damit die bisherige Reihenfolge innerhalb der beiden Gruppen erhalten bleibt.
  // "fehler" ist dreistufig statt zweistufig: 1. Formel-/Attributfehler (mengenQuelle "fehler"),
  // 2. Tasks mit deutlicher Abweichung Berechnet↔Geplant (z.abweichung), 3. der Rest.
  function mengenPrioritaet(z: Zeile): number {
    if (mengenSortModus === "fehler") {
      const gewerke = z.t.bauteilKuerzel ? gewerkeFuerKuerzel(stammdaten, z.t.bauteilKuerzel) : [];
      if (gewerke.some(g => z.t.mengenQuelle?.[g.key] === "fehler")) return 0;
      return z.abweichung ? 1 : 2;
    }
    if (!z.t.bauteilKuerzel) return mengenSortModus === "leer" ? 0 : 1;
    const gewerke = gewerkeFuerKuerzel(stammdaten, z.t.bauteilKuerzel);
    if (mengenSortModus === "leer") return gewerke.some(g => z.t.mengen?.[g.key] === undefined) ? 0 : 1;
    return gewerke.some(g => z.t.mengenQuelle?.[g.key] === mengenSortModus) ? 0 : 1;
  }

  function filterWertToggeln(spalte: SortSpalte, wert: string, alleWerte: string[]) {
    setSpaltenFilter(prev => {
      const aktuell = prev[spalte] ?? new Set(alleWerte);
      const neu = new Set(aktuell);
      if (neu.has(wert)) neu.delete(wert); else neu.add(wert);
      const next = { ...prev };
      if (neu.size === alleWerte.length) delete next[spalte]; else next[spalte] = neu;
      return next;
    });
  }

  // Such- + Filter- + Sortier-Pipeline
  let zeilenGefiltert = nurTasks ? zeilen.filter(z => nurTasks.ids.has(z.t.id)) : zeilen;
  if (suchQuery.trim()) {
    const q = suchQuery.trim().toLowerCase();
    zeilenGefiltert = zeilenGefiltert.filter(z => z.t.name.toLowerCase().includes(q) || (z.t.bauteilKuerzel ?? "").toLowerCase().includes(q));
  }
  for (const spalte of SORTIERBARE_SPALTEN) {
    const erlaubt = spaltenFilter[spalte];
    if (erlaubt) zeilenGefiltert = zeilenGefiltert.filter(z => erlaubt.has(spalteWert(z, spalte)));
  }
  if (sortSpalte) {
    const richt = sortRichtung === "asc" ? 1 : -1;
    zeilenGefiltert = [...zeilenGefiltert].sort((a, b) => vergleiche(sortSchluessel(a, sortSpalte), sortSchluessel(b, sortSpalte)) * richt);
  }
  if (mengenSortModus) {
    zeilenGefiltert = [...zeilenGefiltert].sort((a, b) => mengenPrioritaet(a) - mengenPrioritaet(b));
  }
  const zeilenSortiert = zeilenGefiltert; // natürliche, aktuelle Sortierung — Basis für den Freeze-Snapshot unten

  // Solange in einem Mengen-Feld (Summenfeld oder Bauteil-Liste) getippt wird, bleibt die einmal
  // beim Fokussieren erfasste Reihenfolge bestehen, statt bei jedem Tastendruck neu zu sortieren —
  // sonst springt z.B. ein gerade korrigierter Fehler bei aktivem "nach Fehler sortieren" sofort aus
  // der Fehlergruppe und der Nutzer verliert Scrollposition/Kontext mitten in der Eingabe. Erst
  // mengenBearbeitungEnde() (Blur/Enter/Wechsel des Feldes) gibt die Sortierung wieder frei.
  function mengenBearbeitungStart() {
    setBearbeitungEingefroren(prev => prev ?? zeilenSortiert.map(z => z.t.id));
  }
  function mengenBearbeitungEnde() {
    setBearbeitungEingefroren(null);
  }
  function mengenEnterCommit(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") e.currentTarget.blur();
  }
  if (bearbeitungEingefroren) {
    const byId = new Map(zeilenGefiltert.map(z => [z.t.id, z] as const));
    const geordnet: Zeile[] = [];
    for (const id of bearbeitungEingefroren) { const z = byId.get(id); if (z) { geordnet.push(z); byId.delete(id); } }
    geordnet.push(...byId.values());
    zeilenGefiltert = geordnet;
  }

  // Ohne Suche, Filter und Sortierung stehen die Tasks nach Bauteilart, zugeklappt; sonst als flache Liste. zeilenSichtbar = was
  // wirklich da steht: nur das darf die Mehrfachauswahl (Shift) treffen, nie Tasks in einer zugeklappten Gruppe.
  const flach = !!(nurTasks || suchQuery.trim() || sortSpalte || mengenSortModus || Object.keys(spaltenFilter).length || taskSort === "aktiv");
  const zeileById = new Map(zeilenGefiltert.map(z => [z.t.id, z] as const));
  const gruppen = flach ? [] : taskGruppen(zeilenGefiltert.map(z => z.t), stammdaten, begriffeVon(sim).trenner)
    .map(g => ({ ...g, zeilen: g.taskIds.map(id => zeileById.get(id)!) }));
  const gruppeOffen = (key: string) => !!offen[`g:${key}`];
  const zeilenSichtbar = flach ? zeilenGefiltert : gruppen.flatMap(g => gruppeOffen(g.key) ? g.zeilen : []);
  const tabelleOffen = flach || zeilenSichtbar.length > 0;
  function gruppeUmschalten(g: { key: string; taskIds: string[] }) {
    if (gruppeOffen(g.key)) setSelectedIds(prev => prev.filter(id => !g.taskIds.includes(id)));
    toggle(`g:${g.key}`);
    letzterKlickIdx.current = -1;
  }

  const luecken = kalkulationsLuecken(sim.tasks, stammdaten);
  const lueckenIds = new Set(Object.values(luecken).flat());
  const mengenAlt = !readOnly && !!api && mengenVeraltet;
  const zeigen = (titel: string, ids: string[]) => (
    <button className="tc-btn-secondary" style={{ fontSize: 11 }} onClick={() => {
      setNurTasks({ simId: sim.id, titel, ids: new Set(ids) }); setSuchQuery(""); setSpaltenFilter({}); setSelectedIds([]); letzterKlickIdx.current = -1;
    }}>Zeigen</button>
  );
  const nTasks = (n: number) => `${n} Task${n === 1 ? "" : "s"}`;
  const punkt = (id: keyof typeof luecken, titel: (n: string) => string, text: string, knopf?: React.ReactNode): FehltPunkt[] => {
    const ids = luecken[id], t = titel(nTasks(ids.length));
    return ids.length ? [{ id, titel: t, text, aktion: <>{zeigen(t, ids)}{knopf}</> }] : [];
  };
  const kannRechnen = !readOnly && !!api;
  const berechnenKnopf = kannRechnen && <button className="tc-btn-primary" disabled={mengenLaeuft} onClick={mengenBerechnen}>{mengenLaeuft ? "Wird berechnet…" : "Berechnen"}</button>;
  const punkte: FehltPunkt[] = [
    ...(mengenAlt ? [{ id: "veraltet", titel: "Die Mengen sind veraltet", text: `${veraltetGrund}.`, aktion: berechnenKnopf }] : []),
    ...punkt("ohneMenge", n => `${n} ohne Menge`, "Die App kann sie aus dem Modell berechnen.", !mengenAlt && berechnenKnopf),
    ...punkt("ohnePosition", n => `${n} ohne Leistungsposition`, "Die App schlägt eine vor. Findet sie keine, wählst du sie in der Liste.",
      kannRechnen && <button className="tc-btn-primary" disabled={bulkLaeuft} onClick={alleUnzugeordnetenZuordnen}>{bulkLaeuft ? "Wird zugeordnet…" : "Zuordnen"}</button>),
    ...punkt("unbekannt", n => `${n} mit unbekannter Leistungsposition`, "Lege sie im Tab Ressourcen an oder wähle hier eine andere."),
    ...punkt("mengeFehler", n => `${n} mit unvollständiger Menge`, "Im Modell fehlt bei einzelnen Bauteilen das Attribut. Trage die Menge von Hand ein."),
    ...punkt("vonHand", n => `${n} ohne Menge und ohne Formel`, "Trage die Menge von Hand ein."),
  ];

  function headerKlick(spalte: SortSpalte) {
    if (sortSpalte !== spalte) { setSortSpalte(spalte); setSortRichtung("asc"); }
    else if (sortRichtung === "asc") setSortRichtung("desc");
    else setSortSpalte(null);
  }

  function renderHeaderZelle(spalte: Spalte, idx: number) {
    const istSortierbar = (SORTIERBARE_SPALTEN as readonly string[]).includes(spalte);
    const sortSpalteTyp = istSortierbar ? spalte as SortSpalte : null;
    const aktivSort = sortSpalteTyp && sortSpalte === sortSpalteTyp;
    const istFilterbar = sortSpalteTyp && FILTERBARE_SPALTEN.includes(sortSpalteTyp);
    const gefiltert = istFilterbar && sortSpalteTyp ? !!spaltenFilter[sortSpalteTyp] : false;
    const alleWerte = istFilterbar && sortSpalteTyp && filterMenuOffen === sortSpalteTyp ? eindeutigeWerte(sortSpalteTyp) : [];
    return (
      <div key={spalte} style={{ position: "relative", display: "flex", alignItems: "center", gap: 3, paddingLeft: idx > 0 ? 8 : 0, overflow: "visible", whiteSpace: "nowrap" }}>
        <span
          onClick={() => sortSpalteTyp && headerKlick(sortSpalteTyp)}
          style={{ cursor: sortSpalteTyp ? "pointer" : "default", userSelect: "none", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
          {SPALTEN_LABEL[spalte]}
        </span>
        {aktivSort && (
          <span onClick={() => sortSpalteTyp && headerKlick(sortSpalteTyp)} style={{ cursor: "pointer", flexShrink: 0, fontSize: 9 }}>
            {sortRichtung === "asc" ? "▲" : "▼"}
          </span>
        )}
        {istFilterbar && sortSpalteTyp && (
          <span onClick={() => setFilterMenuOffen(m => m === sortSpalteTyp ? null : sortSpalteTyp)}
            title="Filtern" style={{ cursor: "pointer", fontSize: 9, color: gefiltert ? "var(--tc-blue)" : "var(--tc-text-3)", flexShrink: 0 }}>
            ▾
          </span>
        )}
        {istFilterbar && sortSpalteTyp && filterMenuOffen === sortSpalteTyp && (
          <>
            <div style={{ position: "fixed", inset: 0, zIndex: 90 }} onClick={() => setFilterMenuOffen(null)} />
            <Schwebend style={{ background: "#fff", border: "1px solid #d4dce4", boxShadow: "0 2px 8px rgba(0,0,0,.12)", minWidth: 140, maxHeight: 220, overflowY: "auto", fontSize: 11, padding: 4, fontWeight: 400 }}>
              {/* Alles sichtbar → "Alle abwählen" (leerer Filter blendet alle aus); sobald etwas ausgeblendet ist → "Alle anzeigen" */}
              <div style={{ padding: "3px 6px", cursor: "pointer", color: "var(--tc-blue)", fontWeight: 600 }}
                onClick={() => setSpaltenFilter(prev => {
                  const n = { ...prev };
                  if (prev[sortSpalteTyp]) delete n[sortSpalteTyp]; else n[sortSpalteTyp] = new Set<string>();
                  return n;
                })}>
                {spaltenFilter[sortSpalteTyp] ? "Alle anzeigen" : "Alle abwählen"}
              </div>
              {alleWerte.map(w => {
                const erlaubt = spaltenFilter[sortSpalteTyp];
                const checked = !erlaubt || erlaubt.has(w);
                return (
                  <label key={w} style={{ display: "flex", alignItems: "center", gap: 5, padding: "2px 6px", cursor: "pointer" }}>
                    <input type="checkbox" checked={checked} onChange={() => filterWertToggeln(sortSpalteTyp, w, alleWerte)} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{w}</span>
                  </label>
                );
              })}
            </Schwebend>
          </>
        )}
        {idx < ALLE_SPALTEN.length - 1 && (
          <div className="col-resize-handle" onMouseDown={e => startResize(spalte, e, colWEff[spalte])}
            style={{ position: "absolute", top: -4, right: -3, width: 7, height: 18, cursor: "col-resize", zIndex: 2 }} />
        )}
      </div>
    );
  }

  function renderZelle(spalte: Spalte, z: Zeile) {
    switch (spalte) {
      case "nr":
        return <span style={{ fontSize: 12, color: "#666" }}>{nummern.get(z.t.id)}</span>;
      case "task":
        return <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", paddingRight: 6 }}>{z.t.name}</span>;
      case "kuerzel":
        return (
          <select disabled={readOnly} value={z.t.bauteilKuerzel ?? ""} onChange={e => taskAendernBulk(z.t.id, { bauteilKuerzel: e.target.value || undefined })}
            style={{ width: "90%", fontSize: 12, padding: "3px 4px", border: "1px solid #d4dce4", fontFamily: "inherit" }}>
            <option value="">–</option>
            {z.t.bauteilKuerzel && !kuerzelListe.includes(z.t.bauteilKuerzel) && <option value={z.t.bauteilKuerzel}>{z.t.bauteilKuerzel} (nicht angelegt)</option>}
            {kuerzelOptionen.map(o => <option key={o.k} value={o.k}>{o.label}</option>)}
          </select>
        );
      case "mengen": {
        const gewerke = z.t.bauteilKuerzel ? gewerkeFuerKuerzel(stammdaten, z.t.bauteilKuerzel) : [];
        return (
          <div style={{ display: "flex", flexDirection: "column", rowGap: 4, minWidth: 0, paddingRight: 6 }}>
            {gewerke.map(g => {
              const quelle = z.t.mengenQuelle?.[g.key];
              const info = z.t.mengenInfo?.[g.key];
              const farbe = quelle === "auto" ? "var(--tc-blue)" : quelle === "fehler" ? "var(--tc-red)" : "#333";
              const rate = g.raten.find(r => r.kuerzel === z.t.bauteilKuerzel);
              const aufklappbar = !!rate?.formel?.trim();
              const offen = aufklappbar && expandedGewerk.has(`${z.t.id}::${g.key}`);
              return (
                <div key={g.key} style={{ fontSize: 12, color: "var(--tc-text-3)", display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span
                    title={aufklappbar ? "Bauteil-Liste anzeigen" : undefined}
                    onClick={aufklappbar ? () => gewerkExpandToggle(`${z.t.id}::${g.key}`) : undefined}
                    style={{ width: gewerkLabelBreite, flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: aufklappbar ? "pointer" : "default", textDecoration: aufklappbar ? "underline dotted" : "none" }}>
                    {aufklappbar && (offen ? "▾ " : "▸ ")}{g.label}{quelle === "fehler" && " ⚠"}
                  </span>
                  <ZahlFeld disabled={readOnly} wert={z.t.mengen?.[g.key]}
                    title={info ? `${g.label} [${g.einheit}] — ${info}` : `${g.label} [${g.einheit}]`}
                    onWert={v => mengeAendern(z.t, g.key, v)}
                    onFocus={mengenBearbeitungStart} onBlur={mengenBearbeitungEnde} onKeyDown={mengenEnterCommit}
                    style={{ minWidth: 0, flex: 1, fontSize: 12, padding: "2px 4px", border: `1px solid ${quelle === "fehler" ? "var(--tc-red)" : "#d4dce4"}`, fontFamily: "inherit", color: farbe, fontWeight: quelle ? 600 : 400 }} />
                </div>
              );
            })}
            {gewerke.length === 0 && <span style={{ fontSize: 12, color: "var(--tc-text-3)" }}>Leistungsposition wählen…</span>}
          </div>
        );
      }
      case "geplant":
        return <span style={{ fontSize: 12, color: "#888", paddingTop: 3, whiteSpace: "nowrap" }}>{dauerText(z.geplant)}</span>;
      case "berechnet": {
        if (z.optimiert) {
          const o = z.optimiert;
          return (
            <span style={{ fontSize: 12, fontWeight: 600, color: "#2e8b57", paddingTop: 3, whiteSpace: "nowrap", cursor: "help" }}
              title={`Aus «Auslastung optimieren»: ${fmtZahl(z.geplant)} d mit Ø ${fmtZahl(o.personen)} Pers.\nNur mit Min. Personen (Ø ${fmtZahl(o.personenKolonnen)} Pers.) wären es ${fmtZahl(o.kolonnenDauer)} d.\nKürzer, wenn freie Leute desselben Unternehmers verstärken; länger bei Wartezeiten zwischen den Schritten oder durch das Raster der Zeiteinheit.\nSobald Termine geändert werden, gilt wieder die Rechnung mit Min. Personen (bearbeitbar).`}>
              {dauerText(z.berechnet)} ⚡
            </span>
          );
        }
        const istManuell = z.t.berechneteDauerManuell != null;
        const farbe = z.abweichung ? "#d9622b" : istManuell ? "#333" : "var(--tc-blue)";
        return (
          <div style={{ display: "flex", alignItems: "center", gap: 2, paddingRight: 4 }}>
            <ZahlFeld disabled={readOnly} wert={z.berechnet}
              title={
                (z.abweichung ? "Deutliche Abweichung: Berechnet ist mehr als 150 % oder weniger als 67 % der geplanten Dauer. " : "") +
                (istManuell ? "Manuell übersteuert — leeren, um wieder automatisch aus den Mengen zu berechnen." : "Automatisch aus Mengen × Leistungswert berechnet — Wert eintragen, um sie manuell zu übersteuern.")
              }
              onWert={v => berechnetDauerAendern(z.t, v)}
              onFocus={mengenBearbeitungStart} onBlur={mengenBearbeitungEnde} onKeyDown={mengenEnterCommit}
              style={{ flex: 1, minWidth: 0, fontSize: 12, padding: "2px 4px", border: `1px solid ${z.abweichung ? "#d9622b" : "#d4dce4"}`, fontFamily: "inherit", color: farbe, fontWeight: 600 }} />
            <span style={{ fontSize: 12, color: farbe }}>d</span>
          </div>
        );
      }
      case "differenz": {
        const farbe = z.differenz > 0 ? "#d9622b" : z.differenz < 0 ? "#2e8b57" : "#888";
        return <span style={{ fontSize: 12, fontWeight: 600, color: farbe, paddingTop: 3 }}>{fmtZahlMitVorzeichen(z.differenz)} d</span>;
      }
      case "kraene": {
        const kraeneListe = sim?.kraene ?? [];
        const zugewiesen = (z.t.kraene ?? []).map(id => kraeneListe.find(k => k.id === id)).filter((k): k is Kran => !!k);
        const offen = kraeneMenuOffenTaskId === z.t.id;
        return (
          <div style={{ position: "relative", display: "flex", flexWrap: "wrap", gap: 3, alignItems: "center" }}>
            {zugewiesen.map(k => (
              <span key={k.id} style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 10, fontWeight: 600, padding: "1px 5px", background: "var(--tc-blue-bg)", color: "var(--tc-blue)", whiteSpace: "nowrap" }}>
                {k.name}
                {!readOnly && (
                  <span onClick={() => kranToggle(z.t, k.id)} title="Entfernen" style={{ cursor: "pointer" }}>✕</span>
                )}
              </span>
            ))}
            {!readOnly && kraeneListe.length > 0 && (
              <span onClick={() => setKraeneMenuOffenTaskId(offen ? null : z.t.id)}
                title="Kräne zuweisen — bei mehreren (Schnittstellen-Task) wird der Anteil automatisch gleichmässig verteilt"
                style={{ cursor: "pointer", fontSize: 11, color: "var(--tc-text-3)", fontWeight: 600, padding: "0 3px" }}>
                {zugewiesen.length === 0 ? "+ Kran" : "+"}
              </span>
            )}
            {kraeneListe.length === 0 && (
              <span style={{ fontSize: 10, color: "var(--tc-text-3)" }} title="Kräne erst in Tab Ressourcen → Kräne & Personal anlegen">–</span>
            )}
            {offen && (
              <>
                <div style={{ position: "fixed", inset: 0, zIndex: 90 }} onClick={() => setKraeneMenuOffenTaskId(null)} />
                <Schwebend style={{ background: "#fff", border: "1px solid #d4dce4", boxShadow: "0 2px 8px rgba(0,0,0,.12)", minWidth: 120, maxHeight: 180, overflowY: "auto", fontSize: 11, padding: 4 }}>
                  {kraeneListe.map(k => (
                    <label key={k.id} style={{ display: "flex", alignItems: "center", gap: 5, padding: "2px 6px", cursor: "pointer" }}>
                      <input type="checkbox" checked={(z.t.kraene ?? []).includes(k.id)} onChange={() => kranToggle(z.t, k.id)} />
                      <span>{k.name}</span>
                    </label>
                  ))}
                </Schwebend>
              </>
            )}
          </div>
        );
      }
      case "auge": {
        const hatBauteile = z.t.objektGuids.length > 0;
        const aktiv = angezeigtTaskId === z.t.id;
        const disabled = !api || !hatBauteile;
        return (
          <span onClick={() => !disabled && bauteileImModellZeigen(z.t)}
            title={!api ? "3D-Modell nicht verbunden" : !hatBauteile ? "Keine Bauteile zugeordnet" : aktiv ? "3D-Ansicht zurücksetzen" : "Bauteile im 3D-Modell zeigen und markieren"}
            style={{ display: "flex", alignItems: "center", justifyContent: "center", cursor: disabled ? "default" : "pointer", color: disabled ? "#c7d0d8" : aktiv ? "var(--tc-blue)" : "var(--tc-text-3)" }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
              <circle cx="12" cy="12" r="3" fill={aktiv ? "currentColor" : "none"} />
            </svg>
          </span>
        );
      }
    }
  }

  function renderZeile(z: Zeile, idx: number) {
    const offeneGewerke = z.t.bauteilKuerzel
      ? gewerkeFuerKuerzel(stammdaten, z.t.bauteilKuerzel).filter(g => expandedGewerk.has(`${z.t.id}::${g.key}`))
      : [];
    const ausgewaehlt = selectedIds.includes(z.t.id);
    return (
      <Fragment key={z.t.id}>
        <div style={{ display: "grid", gridTemplateColumns: gridTemplate, alignItems: "center", padding: "6px 0", background: ausgewaehlt ? "var(--tc-blue-bg)" : "", borderBottom: offeneGewerke.length > 0 ? "none" : "1px solid var(--tc-border-light)" }}
          onClick={e => zeileAnklicken(z.t.id, idx, e)}
          onMouseDown={e => { if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault(); }}
          onMouseEnter={e => { if (!ausgewaehlt) e.currentTarget.style.background = "#f5f9fc"; }}
          onMouseLeave={e => { if (!ausgewaehlt) e.currentTarget.style.background = ""; }}>
          {ALLE_SPALTEN.map((s, i) => (
            <div key={s} style={{ minWidth: 0, paddingLeft: i > 0 ? 8 : 0 }}>{renderZelle(s, z)}</div>
          ))}
        </div>
        {offeneGewerke.map(g => (
          <GewerkObjektListe key={`${z.t.id}::${g.key}`} t={z.t} gewerk={g}
            rate={g.raten.find(r => r.kuerzel === z.t.bauteilKuerzel)!} api={api} stammdaten={stammdaten}
            readOnly={readOnly} taskAendern={taskAendern}
            mengenBearbeitungStart={mengenBearbeitungStart} mengenBearbeitungEnde={mengenBearbeitungEnde} mengenEnterCommit={mengenEnterCommit} />
        ))}
        {offeneGewerke.length > 0 && <div style={{ borderBottom: "1px solid var(--tc-border-light)" }} />}
      </Fragment>
    );
  }

  return (
    <div ref={wurzelRef} style={{ display: "flex", flexDirection: "column", height: "100%", overflowY: "auto", fontSize: 12 }}>
      <div style={{ padding: "14px 14px 0", flexShrink: 0 }}>
        {zeilen.length > 0 && <WasFehltKarte titel={lueckenIds.size ? `${nTasks(lueckenIds.size)} ${lueckenIds.size === 1 ? "braucht" : "brauchen"} dich` : "Mengen neu berechnen"} allesDa="Alle Tasks haben Leistungsposition und Menge" punkte={punkte} />}

        {/* Aktionen/Export/Import im ⋮ neben dem Titel — hier nur Ergebnisse und versteckte Datei-Inputs */}
        <input ref={importCsvInputRef} type="file" accept=".csv" style={{ display: "none" }}
          onChange={e => e.target.files?.[0] && kalkulationImportierenCsv(e.target.files[0])} />
        <input ref={importJsonInputRef} type="file" accept=".json" style={{ display: "none" }}
          onChange={e => e.target.files?.[0] && kalkulationImportierenJson(e.target.files[0])} />
        {(bulkErgebnis || mengenErgebnis || manuelleLoeschErgebnis || importFehler || importErgebnis) && (
          <div style={{ display: "flex", gap: 16, marginBottom: 6, flexWrap: "wrap", fontSize: 10, color: "var(--tc-text-3)" }}>
            {bulkErgebnis && <span style={meldungStil(frisch.bulk, bulkStufe)}>{bulkErgebnis}</span>}
            {mengenErgebnis && <span style={meldungStil(frisch.mengen, mengenStufe)}>{mengenErgebnis}</span>}
            {manuelleLoeschErgebnis && <span style={meldungStil(frisch.loesch, "ok")}>{manuelleLoeschErgebnis}</span>}
            {importFehler && <span style={{ color: "var(--tc-red)" }}>! {importFehler}</span>}
            {importErgebnis && <span style={meldungStil(frisch.import, "ok")}>{importErgebnis}</span>}
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>{flach ? nTasks(zeilenGefiltert.length) : "Alle Tasks nach Bauteilart"}</div>
          {nurTasks && (
            <button className="tc-btn-secondary" style={{ fontSize: 11 }} title="Wieder alle Tasks zeigen" onClick={() => { setNurTasks(null); setSelectedIds([]); }}>{nurTasks.titel} ✕</button>
          )}
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
            <input type="search" placeholder="Task suchen…" aria-label="Task suchen" value={suchQuery} onChange={e => { setSuchQuery(e.target.value); letzterKlickIdx.current = -1; }}
              onKeyDown={e => { if (e.key === "Escape") setSuchQuery(""); }}
              style={{ width: 130, padding: "4px 7px", fontSize: 11, border: "1px solid #d4dce4", fontFamily: "inherit" }} />
            <PunkteMenu title="Zuordnen, Mengen berechnen, Export, Import" abschnitte={[
              ...(!readOnly ? [{ titel: "Aktionen", eintraege: [
                ...(api ? [
                  { label: bulkLaeuft ? "Wird zugeordnet…" : "Leistungspositionen automatisch zuordnen", onClick: alleUnzugeordnetenZuordnen, disabled: bulkLaeuft },
                  { label: mengenLaeuft ? "Wird berechnet…" : "Mengen aus Bauteilen berechnen" + (mengenVeraltet ? " ⚠" : ""), onClick: mengenBerechnen, disabled: mengenLaeuft,
                    title: "Berechnet Mengen aus den Formeln in Tab Ressourcen für alle Bauteile je Task — manuell überschriebene Werte bleiben unangetastet" },
                ] : []),
                { label: "Manuelle Mengen löschen", onClick: manuelleMengenLoeschen,
                  title: "Löscht nur manuell eingegebene Mengen (schwarze Werte) — automatisch berechnete Mengen (blau) und die 'Berechnet'-Übersteuerung bleiben erhalten" },
              ] }] : []),
              { titel: "Export", eintraege: [
                { label: "CSV", onClick: kalkulationExportierenCsv, title: "Leistungsposition/Kräne/Mengen je Task als CSV — in Excel bearbeitbar, Reimport ordnet über den Tasknamen zu" },
                { label: "JSON", onClick: kalkulationExportierenJson, title: "Leistungsposition/Kräne/Mengen je Task als JSON — für einen exakten Restore über die Task-ID (z.B. vor einem Bulk-Vorgang)" },
              ] },
              ...(!readOnly ? [{ titel: "Import", eintraege: [
                { label: "CSV", onClick: () => importCsvInputRef.current?.click(), title: "Aus einer zuvor exportierten (in Excel bearbeiteten) CSV-Datei importieren — Zuordnung über den Tasknamen" },
                { label: "JSON", onClick: () => importJsonInputRef.current?.click(), title: "Aus einer zuvor exportierten JSON-Datei importieren — Zuordnung über die Task-ID" },
              ] }] : []),
            ]} />
          </div>
        </div>
        {tabelleOffen && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 12px", fontSize: 9, color: "var(--tc-text-3)", marginBottom: 8 }}>
          <span onClick={() => setMengenSortModus(m => m === "auto" ? null : "auto")} title="Automatisch berechnete Felder zuoberst"
            style={{ cursor: "pointer", fontWeight: mengenSortModus === "auto" ? 700 : 400, color: mengenSortModus === "auto" ? "var(--tc-blue)" : "var(--tc-text-3)" }}>
            <span style={{ color: "var(--tc-blue)", fontWeight: 700 }}>■</span> automatisch aus Formel
          </span>
          <span onClick={() => setMengenSortModus(m => m === "manuell" ? null : "manuell")} title="Manuell angepasste Felder zuoberst"
            style={{ cursor: "pointer", fontWeight: mengenSortModus === "manuell" ? 700 : 400, color: mengenSortModus === "manuell" ? "#333" : "var(--tc-text-3)" }}>
            <span style={{ color: "#333", fontWeight: 700 }}>■</span> manuell angepasst
          </span>
          <span onClick={() => setMengenSortModus(m => m === "fehler" ? null : "fehler")} title="Fehlerhafte Felder zuoberst, danach Tasks mit deutlicher Abweichung Berechnet↔Geplant"
            style={{ cursor: "pointer", fontWeight: mengenSortModus === "fehler" ? 700 : 400, color: mengenSortModus === "fehler" ? "var(--tc-red)" : "var(--tc-text-3)" }}>
            <span style={{ color: "var(--tc-red)", fontWeight: 700 }}>■</span> Fehler / fehlende Attribute
          </span>
          <span onClick={() => setMengenSortModus(m => m === "leer" ? null : "leer")} title="Leere Felder zuoberst"
            style={{ cursor: "pointer", fontWeight: mengenSortModus === "leer" ? 700 : 400, color: mengenSortModus === "leer" ? "var(--tc-blue)" : "var(--tc-text-3)" }}>
            <span style={{ display: "inline-block", width: 7, height: 7, background: "#fff", border: "1px solid #999", verticalAlign: "middle" }} /> Leere Felder
          </span>
          {(sortSpalte || mengenSortModus || Object.keys(spaltenFilter).length > 0) && (
            <span onClick={() => { setSortSpalte(null); setMengenSortModus(null); setSpaltenFilter({}); }} title="Sortierung und Filter der Spalten aufheben"
              style={{ marginLeft: "auto", cursor: "pointer", color: "var(--tc-blue)", fontWeight: 600 }}>Wieder nach Bauteilart</span>
          )}
        </div>
        )}
      </div>
      {/* Eigener Scrollcontainer mit Höhe, damit position:sticky auf der Kopfzeile greift; overflow:"auto" deckt auch das breite Grid
          ab. Die Mindesthöhe hält die Liste in niedrigen Fenstern bedienbar, dann scrollt der ganze Tab. containerType: die Titel
          der Gruppen sind so breit wie der sichtbare Bereich (cqw), nicht wie alle Spalten. */}
      <div style={{ flex: tabelleOffen ? "1 1 auto" : "none", minHeight: tabelleOffen ? 280 : undefined, overflow: "auto", padding: "0 14px 8px", containerType: "inline-size" }}
        onClick={e => { if (e.target === e.currentTarget) setSelectedIds([]); }}>
        {/* so breit wie alle Spalten zusammen (nicht nur der sichtbare Bereich) — sonst endet die Markierung/Trennlinie einer Zeile am Fensterrand */}
        <div style={{ width: tabelleOffen ? "max-content" : undefined, minWidth: "100%" }} onClick={e => { if (e.target === e.currentTarget) setSelectedIds([]); }}>
        {tabelleOffen && (
        <div style={{ display: "grid", gridTemplateColumns: gridTemplate, fontSize: 9, color: "var(--tc-text-3)", fontWeight: 600, padding: "4px 0", position: "sticky", top: 0, background: "#fff", zIndex: 3 }}>
          {ALLE_SPALTEN.map((s, i) => renderHeaderZelle(s, i))}
        </div>
        )}
        {flach ? zeilenGefiltert.map((z, idx) => renderZeile(z, idx)) : gruppen.map(g => (
          <Fragment key={g.key}>
            <KlappZeile titel={g.label} zusatz={g.key && g.key !== g.label ? g.key : undefined} offen={gruppeOffen(g.key)} onToggle={() => gruppeUmschalten(g)}
              info={`${nTasks(g.zeilen.length)}${g.menge != null ? `, ${fmtZahl(g.menge)} ${g.einheit}` : ""}`}
              style={{ position: "sticky", left: 0, width: "100cqw", marginBottom: 6 }} />
            {gruppeOffen(g.key) && <div style={{ marginBottom: 12 }}>{g.zeilen.map(z => renderZeile(z, zeilenSichtbar.indexOf(z)))}</div>}
          </Fragment>
        ))}
        {flach && zeilenGefiltert.length === 0 && <div style={{ padding: "10px 0", color: "var(--tc-text-3)" }}>Kein Task passt dazu.</div>}
        </div>
      </div>
      <div style={{ padding: "0 14px 14px", flexShrink: 0 }}>
        <KlappZeile titel="Vergleich geplant und berechnet" offen={!!offen["vergleich"]} onToggle={() => toggle("vergleich")}
          info={anzahlZeitplanAbweichend > 0 ? `${nTasks(anzahlZeitplanAbweichend)} ${anzahlZeitplanAbweichend === 1 ? "weicht" : "weichen"} vom Gantt ab` : "Diagramm"} />
        {offen["vergleich"] && (
          <div style={{ paddingTop: 10 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 8 }}>
            {optimiert.size > 0 && (
              <span title="Die Termine stammen aus Tab Taskmanager → «Optimieren» und wurden seither nicht geändert. Berechnet (⚡) zeigt darum die optimierte Dauer; die Rechnung nur mit Min. Personen steht im Tooltip der jeweiligen Zelle."
                style={{ fontSize: 11, color: "#2e8b57", whiteSpace: "nowrap", cursor: "help" }}>⚡ Termine aus Auslastung optimieren</span>
            )}
            {anzahlZeitplanAbweichend > 0 && (
              <span title={`Die Termine im Gantt entsprechen bei ${anzahlZeitplanAbweichend} Task(s) nicht der berechneten Dauer. Sie bleiben, bis du in Tab Taskmanager → «Optimieren» → «Nur Dauern übernehmen» klickst.`}
                style={{ fontSize: 11, color: "#d9622b", whiteSpace: "nowrap", cursor: "help" }}>
                {anzahlZeitplanAbweichend} Task{anzahlZeitplanAbweichend === 1 ? " weicht" : "s weichen"} vom Gantt ab
              </span>
            )}
            </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <StatTile label="Total Abweichung" title={"Summe der Differenzen Berechnet − Geplant (in Tagen) über alle Tasks mit Leistungsposition.\nPositiv: laut Mengen und Leistungswerten braucht es insgesamt mehr Zeit als im Gantt geplant, negativ: weniger."} wert={`${fmtZahlMitVorzeichen(gesamtAbweichungTage)} d`} status={gesamtAbweichungTage !== 0 ? "warning" : "good"} sub="Berechnet − Geplant, alle Tasks" />
          <StatTile label="Tasks mit Leistungsposition" title={"Tasks mit zugeordnetem Leistungsposition / alle Tasks der Tabelle.\nNur Tasks mit Leistungsposition bekommen Mengen, eine berechnete Dauer und fliessen in Personal, Kosten und Kranauslastung ein."} wert={`${tasksMitKuerzel}/${zeilen.length}`} />
          <StatTile label="Tasks mit Abweichung" title={"Anzahl Tasks, deren berechnete Dauer mehr als 150 % oder weniger als 67 % der geplanten Dauer beträgt (Spalte Differenz).\nTipp: Legende \"Fehler / fehlende Attribute\" anklicken, um diese Tasks zuoberst zu sortieren."} sub="Berechnet > 150 % oder < 67 % von Geplant" wert={String(anzahlAbweichung)} status={anzahlAbweichung > 0 ? "warning" : "good"} />
          <StatTile label="Ø Abweichung" title={"Durchschnittliche prozentuale Abweichung |Berechnet − Geplant| ÷ Geplant über alle Tasks mit Leistungsposition und geplanter Dauer (ohne Vorzeichen — zu lange und zu kurze Tasks heben sich nicht auf)."} wert={`${fmtZahl(durchschnAbweichungProzent)}%`} />
        </div>
            {kuerzelKategorien.length > 0 && (
            <CategoryBarChart einheit="Tage" kategorien={kuerzelKategorien}
              serien={[
                { key: "geplant", label: "Geplant", color: FARBEN.kategorial[0], werte: kuerzelKategorien.map(k => summeProKuerzel.get(k)!.geplant) },
                { key: "berechnet", label: "Berechnet", color: FARBEN.kategorial[1], werte: kuerzelKategorien.map(k => summeProKuerzel.get(k)!.berechnet) },
              ]} formatWert={fmtZahl} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Aufklappbare Bauteil-Liste unter einem Gewerk-Feld (Klick auf z.B. "Beton") — zeigt für jedes
// zugeordnete Bauteil den ausgewerteten Formel-Wert samt Einheit und erlaubt, ihn pro Bauteil
// manuell zu übersteuern (task.mengenObjekte). Lädt die Attribute unabhängig vom Bulk-Lauf
// "Mengen aus Bauteilen berechnen" neu, sobald sie geöffnet wird oder sich die zugeordneten
// Bauteile ändern — damit neu hinzugekommene Bauteile sofort erscheinen.
function GewerkObjektListe({ t, gewerk, rate, api, stammdaten, readOnly, taskAendern, mengenBearbeitungStart, mengenBearbeitungEnde, mengenEnterCommit }: {
  t: Task; gewerk: Gewerk; rate: Rate; api?: ApiInstance | null; stammdaten: Stammdaten; readOnly?: boolean;
  taskAendern: (taskId: string, patch: Partial<Task>) => void;
  mengenBearbeitungStart: () => void; mengenBearbeitungEnde: () => void; mengenEnterCommit: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [attrMap, setAttrMap] = useState<Map<string, Record<string, string>> | null>(null);
  const [laden, setLaden] = useState(true);
  const [angezeigtGuid, setAngezeigtGuid] = useState<string | null>(null);

  useEffect(() => {
    let abgebrochen = false;
    // setLaden(true) direkt im Effekt (statt nur im .then()) ist hier bewusst: t.objektGuids kann
    // sich ändern, während das Panel schon offen ist (z.B. neu zugeordnete Bauteile) — ohne diesen
    // Reset bliebe kurz der alte, jetzt veraltete attrMap-Stand sichtbar, bevor die neuen Daten da sind.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLaden(true);
    const promise = (!api || t.objektGuids.length === 0)
      ? Promise.resolve(new Map<string, Record<string, string>>())
      : ladeObjektAttribute(api, t.objektGuids).catch(() => new Map<string, Record<string, string>>());
    promise.then(map => { if (!abgebrochen) { setAttrMap(map); setLaden(false); } });
    return () => { abgebrochen = true; };
  }, [api, t.objektGuids]);

  const eintraege = useMemo(() => {
    if (!attrMap) return [];
    const alleFilter = ausschlussFilterListe(stammdaten);
    const aktiveIds = aktiveFilterIds(rate);
    return t.objektGuids
      .map(guid => ({ guid, werte: attrMap.get(guid) ?? {} }))
      .filter(e => aktiveIds.length === 0 || !objektAusgeschlossen(e.werte, alleFilter, aktiveIds));
  }, [attrMap, t.objektGuids, rate, stammdaten]);

  const overrides = t.mengenObjekte?.[gewerk.key];
  const erg = useMemo(() => berechneMenge(rate.formel ?? "", eintraege, overrides, gewerk.einheit), [eintraege, rate.formel, overrides, gewerk.einheit]);

  function overrideAendern(guid: string, wert: number | null) {
    const neueOverrides = { ...(overrides ?? {}) };
    if (wert === null) delete neueOverrides[guid]; else neueOverrides[guid] = wert;
    const neuErg = berechneMenge(rate.formel ?? "", eintraege, neueOverrides, gewerk.einheit);

    const mengen = { ...(t.mengen ?? {}) };
    const mengenQuelle = { ...(t.mengenQuelle ?? {}) };
    const mengenInfo = { ...(t.mengenInfo ?? {}) };
    const mengenObjekte = { ...(t.mengenObjekte ?? {}) };
    if (Object.keys(neueOverrides).length === 0) delete mengenObjekte[gewerk.key]; else mengenObjekte[gewerk.key] = neueOverrides;

    if (neuErg.wert !== null) mengen[gewerk.key] = neuErg.wert; else delete mengen[gewerk.key];
    const status = mengeStatus(neuErg, Object.keys(neueOverrides).length > 0);
    mengenQuelle[gewerk.key] = status.quelle;
    if (status.info) mengenInfo[gewerk.key] = status.info; else delete mengenInfo[gewerk.key];

    taskAendern(t.id, { mengen, mengenQuelle, mengenInfo, mengenObjekte });
  }

  // Auge pro Bauteil-Zeile — dieselbe Zeigen/Zurücksetzen-Logik wie das Auge in der "auge"-Spalte
  // (bauteileImModellZeigen), nur für ein einzelnes Bauteil statt aller Bauteile des Tasks.
  async function bauteilImModellZeigen(guid: string) {
    if (!api) return;
    if (angezeigtGuid === guid) {
      try { await api.viewer.reset(); } catch { /* ignore */ }
      setAngezeigtGuid(null);
      return;
    }
    const batch = guidsZuBatch([guid]);
    if (batch.length === 0) return;
    try {
      await zeigeBauteileImModell(api, batch);
      setAngezeigtGuid(guid);
    } catch { /* ignore */ }
  }

  return (
    <div style={{ background: "#fafbfc", border: "1px solid var(--tc-border-light)", borderTop: "none", padding: "6px 14px 10px", fontSize: 10 }}>
      <div style={{ fontWeight: 600, color: "var(--tc-text-2)", marginBottom: 6 }}>Bauteile {gewerk.label}</div>
      {laden ? (
        <div style={{ color: "var(--tc-text-3)", padding: "4px 0" }}>Lade Bauteile…</div>
      ) : eintraege.length === 0 ? (
        <div style={{ color: "var(--tc-text-3)", padding: "4px 0" }}>Keine Bauteile in der Auswertung von „{gewerk.label}".</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "16px 1fr 90px 60px", columnGap: 10, rowGap: 3, alignItems: "center", maxWidth: 540 }}>
          <div />
          <div style={{ fontWeight: 600, color: "var(--tc-text-3)" }}>Bauteil</div>
          <div style={{ fontWeight: 600, color: "var(--tc-text-3)" }}>Wert</div>
          <div style={{ fontWeight: 600, color: "var(--tc-text-3)" }}>Einheit</div>
          {erg.objekte.map(o => {
            const werte = attrMap?.get(o.guid);
            const name = werte?.["Product||Product Name"] || werte?.["Reference Object||Common Type"] || `Bauteil ${o.guid.split(":::")[1] ?? o.guid}`;
            const farbe = o.quelle === "auto" ? "var(--tc-blue)" : o.quelle === "fehler" ? "var(--tc-red)" : "#333";
            const augeAktiv = angezeigtGuid === o.guid;
            const augeDisabled = !api;
            return (
              <Fragment key={o.guid}>
                <span onClick={() => !augeDisabled && bauteilImModellZeigen(o.guid)}
                  title={augeDisabled ? "3D-Modell nicht verbunden" : augeAktiv ? "3D-Ansicht zurücksetzen" : "Bauteil im 3D-Modell zeigen und markieren"}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", cursor: augeDisabled ? "default" : "pointer", color: augeDisabled ? "#c7d0d8" : augeAktiv ? "var(--tc-blue)" : "var(--tc-text-3)" }}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
                    <circle cx="12" cy="12" r="3" fill={augeAktiv ? "currentColor" : "none"} />
                  </svg>
                </span>
                <div title={o.grund} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: o.quelle === "fehler" ? "var(--tc-red)" : "var(--tc-text-2)" }}>
                  {name}{o.quelle === "fehler" && " ⚠"}
                </div>
                <ZahlFeld disabled={readOnly} wert={o.wert}
                  title={o.grund}
                  onWert={v => overrideAendern(o.guid, v)}
                  onFocus={mengenBearbeitungStart} onBlur={mengenBearbeitungEnde} onKeyDown={mengenEnterCommit}
                  style={{ width: 84, fontSize: 10, padding: "2px 4px", border: `1px solid ${o.quelle === "fehler" ? "var(--tc-red)" : "#d4dce4"}`, fontFamily: "inherit", color: farbe, fontWeight: o.quelle !== "auto" ? 600 : 400 }} />
                <div style={{ color: "var(--tc-text-3)" }}>{gewerk.einheit}</div>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
