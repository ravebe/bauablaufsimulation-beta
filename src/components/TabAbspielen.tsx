import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { lsSet } from "../hooks/lokalSpeicher";
import { createPortal } from "react-dom";
import type { SimProjekt, Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { projektzeitraum } from "./avorHelpers";
import { formatDatum, parseDateUniversal, getOutlineLevel, istGruppe, gruppenDaten, berechneNummern, nsKey, sucheSortiereTasks, TASK_TYP_FARBE, TASK_TYP_LABEL, vorgaengerListe, vorgaengerTitel, automatischeVorgaenger, VORGAENGER_FARBE, massgebenderVorgaenger } from "../types";
import { LEERER_KALENDER, toIso } from "./kalenderHelpers";
import { dauerTage, fmtDauer, startPos, endPos, datumZeitBeiPos, schrittTage } from "./zeitHelpers";
import GanttChart from "./GanttChart";
import { useGanttDock } from "../projekt/ganttDock";
import { bindeListenScroll, folgeScroll, useSelektionFokus, zentriereZeile } from "./listenScroll";
import { useDoppelklickHinweis } from "../hooks/useDoppelklickHinweis";
import PunkteMenu from "./PunkteMenu";
import { exportEintraege } from "./exportEintraege";
import { useFreieTageAusblenden } from "../hooks/useFreieTageAusblenden";
import { useFortschritt } from "../hooks/useFortschritt";
import { useKennzahlen } from "../hooks/useKennzahlen";
import Kennzahlen from "./Kennzahlen";

interface Props { api: ApiInstance | null; projectId?: string | null; aktiveSim: SimProjekt | null; aktivesModellId: string | null; taskSort?: "gantt" | "datum" | "aktiv" | "name" | "nummer"; sharedNadelTag?: React.MutableRefObject<number>; onIfcExport?: () => void;
  /** Projekt-App: dieser Tab zeichnet den Gantt unter dem 3D-Viewer (sonst Tab Taskmanager) */
  ganttHier?: boolean;
  /** zum Umschalten Ganzer Tag / genau nach Uhrzeit (SimProjekt.genauNachUhrzeit); fehlt im Nur-Lese-Modus */
  updateSim?: (s: SimProjekt) => void;
  /** Tab ist gerade offen: nur dann werden die Kennzahlen gerechnet; beim Verlassen endet die Markierung */
  sichtbar?: boolean;
  /** Abspielleiste (Projekt-App, Liste zu) benutzt: der Gantt dieses Tabs soll erscheinen */
  onLeisteBenutzt?: () => void; }

const FARBEN = TASK_TYP_FARBE;
// Typen mit demselben Zeit-Verhalten wie "temporaer" (sichtbar von Start bis Ende, dann ausgeblendet) —
// baustelleneinrichtung/drittprojekt teilen sich diese Logik überall unten.
function istZeitlichWieTemporaer(typ: Task["typ"]): boolean {
  return typ === "temporaer" || typ === "baustelleneinrichtung" || typ === "drittprojekt";
}

function tagVonDatum(s: string, min: Date): number {
  const d = parseDateUniversal(s);
  if (!d) return 0;
  return Math.round((d.getTime() - min.getTime()) / 86400000);
}

export default function TabAbspielen({ api, projectId = null, aktiveSim, aktivesModellId, taskSort = "gantt", sharedNadelTag, onIfcExport, updateSim, sichtbar: tabOffen = true, ganttHier = true, onLeisteBenutzt }: Props) {
  // Projekt-App: Gantt unter dem 3D-Viewer (Dock), die Liste bleibt stehen
  const dock = useGanttDock();
  const leiste = dock?.leiste ?? null;
  const sichtbar = tabOffen || !!leiste; // die Leiste ist auch bei einem anderen offenen Tab bedienbar
  const [freieTageAus, setFreieTageAus] = useFreieTageAusblenden(projectId);
  const fortschritt = useFortschritt(aktiveSim);
  const { daten: kennzahlen, menue: kennzahlenMenue } = useKennzahlen(aktiveSim, projectId, tabOffen && !leiste);
  const kennzahlenZeigen = useRef<((position: number) => void) | null>(null);
  const kalender = aktiveSim?.kalender ?? LEERER_KALENDER;
  const [sekProTag, setSekProTag] = useState(0.5);
  const [farbModusAktiv, setFarbModusAktiv] = useState(false);
  const farbModusRef = useRef(false);
  useEffect(() => { farbModusRef.current = farbModusAktiv; }, [farbModusAktiv]);
  const [laeuft, setLaeuft] = useState(false);
  const laeuftRef = useRef(false);
  // Datum und Schieberegler beim Abspielen direkt setzen (ohne React-Rendern je Tag)
  const datumRef = useRef<HTMLSpanElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const ganttOffenRef = useRef(false);
  const [currentTag, setCurrentTag] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [aktiveTasksAnzeige, setAktiveTasksAnzeige] = useState<Task[] | null>(null);
  const stopRef = useRef(false);
  const animRef = useRef<number | null>(null);
  const lastTimeRef = useRef(0);
  const currentTagRef = useRef(0);
  const [ganttOffen, setGanttOffen] = useState(false);
  const ganttLokal = !dock && ganttOffen;
  const ganttSichtbar = dock ? !!dock.ziel : ganttOffen;
  ganttOffenRef.current = ganttLokal;
  // Beim Abspielen rückt die Liste jeden Tag nach; der Gantt im Dock behält den Tag vom Start und bewegt nur die Nadel (tagRef),
  // sonst würde er bei jedem Tageswechsel neu gezeichnet und die Nadel stockt
  const [dockTag, setDockTag] = useState(currentTag);
  if (!laeuft && dockTag !== currentTag) setDockTag(currentTag);
  const listeRef = useRef<HTMLDivElement>(null);
  useEffect(() => bindeListenScroll(listeRef.current), [ganttLokal]); // gleiche erste Zeile wie im Gantt / im anderen Tab
  const [selTaskId, setSelTaskId] = useState<string | null>(null);
  const [suchOffen, setSuchOffen] = useState(false);
  const [suchQuery, setSuchQuery] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const lsTaskListHKey = nsKey("4d-list-height-abspielen", projectId);
  const [taskListHeight, setTaskListHeight] = useState(() => {
    try { return Number(localStorage.getItem(lsTaskListHKey)) || 350; } catch { return 350; }
  });
  const resizingRef = useRef(false);

  useEffect(() => { lsSet(lsTaskListHKey, String(taskListHeight)); }, [lsTaskListHKey, taskListHeight]);
  // Tracking: welche Tasks bereits gestartet/beendet wurden
  const gestartet = useRef(new Set<string>());
  const beendet = useRef(new Set<string>());
  // Selection polling
  const [selGuids, setSelGuids] = useState<Set<string>>(new Set());
  const [hoverTaskId, setHoverTaskId] = useState<string | null>(null);
  const { sichtbar: hinweisSichtbar, pos: hinweisPos, hinweisRef, melden } = useDoppelklickHinweis();

  const modellIds = [...new Set([...(aktiveSim?.modelle.map(m => m.id) ?? []), ...(aktivesModellId ? [aktivesModellId] : [])])].filter(Boolean);

  // Alle Tasks mit gültigem Startdatum (aus ALLEN Modellen)
  // stabil (useMemo), damit das Gantt (React.memo) beim Abspielen nicht bei jeder Statusänderung neu zeichnet
  const allTasks = useMemo(() => aktiveSim?.tasks ?? [], [aktiveSim?.tasks]);
  const tasks = useMemo(() => allTasks.filter(t => t.start && parseDateUniversal(t.start)), [allTasks]);
  // Ein einzelnes Bauteil im Modell markiert → verknüpften Task in der Liste vertikal zentrieren (nicht während des Abspielens)
  useSelektionFokus(selGuids, !laeuft, guids => {
    const c = listeRef.current; if (!c || guids.length !== 1) return;
    const t = tasks.find(x => x.objektGuids.includes(guids[0]));
    const row = t ? c.querySelector<HTMLElement>(`[data-taskid="${t.id}"]`) : null;
    if (row) zentriereZeile(c, row);
  });
  const nummern = useMemo(() => berechneNummern(tasks), [tasks]);
  // Laufende Tasks im Blick behalten (Abspielen und Schieberegler): sonst zeigt die Liste nur, was längst vorbei ist
  const laufendeIds = useMemo(() => aktiveTasksAnzeige?.filter(t => t.objektGuids.length > 0).map(t => t.id) ?? [], [aktiveTasksAnzeige]);
  useEffect(() => {
    const c = listeRef.current;
    if (!c || laufendeIds.length === 0) return;
    const ids = new Set(laufendeIds), oben = c.getBoundingClientRect().top - c.scrollTop;
    const bereiche = [...c.querySelectorAll<HTMLElement>("[data-taskid]")].filter(z => ids.has(z.dataset.taskid!))
      .map(z => { const r = z.getBoundingClientRect(); return { oben: r.top - oben, unten: r.bottom - oben }; });
    c.scrollTop = folgeScroll(c.scrollTop, c.clientHeight, bereiche);
  }, [laufendeIds]);

  const { minDate, maxDate, totalTage } = useMemo(() => {
    if (tasks.length === 0) return { minDate: null, maxDate: null, totalTage: 0 };
    const zeitraum = projektzeitraum(tasks);
    if (!zeitraum) return { minDate: null, maxDate: null, totalTage: 0 };
    const { start: min, end: max } = zeitraum;
    // bis zum Arbeitsende des letzten Tages (Tasks sind aktiv für startPos <= Tag < endPos, siehe zeitHelpers.ts)
    return { minDate: min, maxDate: max, totalTage: Math.max(1, Math.round((max.getTime() - min.getTime()) / 86400000)) + 1 };
  }, [tasks]);

  useEffect(() => () => { if (animRef.current) cancelAnimationFrame(animRef.current); }, []);
  useEffect(() => {
    // beim Abspielen führt der Ablauf die fliessende Position im Ref — nicht auf den ganzen Tag zurücksetzen (sonst stockt die Nadel)
    if (!laeuftRef.current) currentTagRef.current = currentTag;
    if (sharedNadelTag && minDate && currentTag >= 0) {
      sharedNadelTag.current = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate() + Math.round(currentTag)).getTime(); // Kalendertag (zeitumstellungssicher)
    }
  }, [currentTag]);

  // Selection polling (nicht während des Abspielens)
  useEffect(() => {
    if (!api || laeuft) return;
    async function check() {
      try {
        const sel = await (api!.viewer as any).getSelection();
        const guids = new Set<string>();
        if (Array.isArray(sel)) for (const s of sel) { const mid = s?.modelId ?? ""; for (const rId of s?.objectRuntimeIds ?? []) guids.add(`${mid}:::${rId}`); }
        setSelGuids(guids);
      } catch { setSelGuids(new Set()); }
    }
    check(); const uhr = setInterval(check, 1500);
    return () => clearInterval(uhr);
  }, [api, laeuft]);

  // Vom Abspielen markierte Bauteile beim Verlassen des Tabs wieder abwählen: sonst bietet Tab Taskmanager an, sie alle einem Task
  // hinzuzufügen. Was seither von Hand im 3D markiert wurde, bleibt.
  const selbstMarkiert = useRef<{ guids: string[]; um: number } | null>(null);
  const markierungAufheben = useRef(() => {});
  useEffect(() => {
    markierungAufheben.current = () => {
      const m = selbstMarkiert.current;
      if (!api || !m || laeuftRef.current) return;
      selbstMarkiert.current = null;
      const s = new Set(m.guids);
      const unveraendert = selGuids.size === s.size && [...s].every(g => selGuids.has(g));
      if (unveraendert || Date.now() - m.um < 3000) (api.viewer as any).setSelection({ modelObjectIds: [] }, "set").catch(() => {}); // frisch markiert: noch nicht gelesen
    };
  });
  useEffect(() => { if (!sichtbar) markierungAufheben.current(); }, [sichtbar, laeuft]);

  // --- API Helpers ---
  function zuBatch(guids: string[]): { modelId: string; objectRuntimeIds: number[] }[] {
    const byModel = new Map<string, Set<number>>();
    for (const g of guids) {
      if (!g.includes(":::")) continue;
      const sep = g.indexOf(":::"); const mid = g.slice(0, sep); const rId = Number(g.slice(sep + 3));
      if (mid && !isNaN(rId)) { if (!byModel.has(mid)) byModel.set(mid, new Set()); byModel.get(mid)!.add(rId); }
    }
    return [...byModel.entries()].map(([modelId, rIds]) => ({ modelId, objectRuntimeIds: [...rIds] }));
  }

  // Aus der Simulation entfernte Bauteile (Tab Taskmanager → "Aus Simulation entfernt") nach JEDEM Einblenden
  // gleich wieder ausblenden: blendet der Viewer z.B. eine Baugruppe ein, kommen sonst auch deren (entfernte)
  // Teile mit — so bleiben sie während der Wiedergabe so gut wie möglich weg.
  const ausgeschlossen = (aktiveSim?.ausgeschlossen ?? []).map(a => a.guid);
  async function ausgeschlosseneNachziehen() {
    if (!api || ausgeschlossen.length === 0) return;
    try { await api.viewer.setObjectState({ modelObjectIds: zuBatch(ausgeschlossen) } as any, { visible: false } as any); } catch {}
  }

  async function setzeZustand(guids: string[], opts: { visible?: boolean; color?: string | null }) {
    if (!api || guids.length === 0) return;
    const batch = zuBatch(guids);
    if (batch.length === 0) return;
    try { await api.viewer.setObjectState({ modelObjectIds: batch } as any, opts as any); } catch {}
    if (opts.visible === true) await ausgeschlosseneNachziehen();
  }

  function setzeZustandAsync(guids: string[], opts: { visible?: boolean; color?: string | null }) {
    if (!api || guids.length === 0) return;
    const batch = zuBatch(guids); if (batch.length === 0) return;
    api.viewer.setObjectState({ modelObjectIds: batch } as any, opts as any)
      .then(() => (opts.visible === true ? ausgeschlosseneNachziehen() : undefined))
      .catch(() => {});
  }

  async function selektieren(guids: string[]) {
    if (!api || guids.length === 0) return;
    selbstMarkiert.current = { guids, um: Date.now() };
    try { await (api.viewer as any).setSelection({ modelObjectIds: zuBatch(guids) }, "set"); } catch {}
  }

  function selektierenAsync(guids: string[]) {
    if (!api || guids.length === 0) return;
    selbstMarkiert.current = { guids, um: Date.now() };
    (api!.viewer as any).setSelection({ modelObjectIds: zuBatch(guids) }, "set").catch(() => {});
  }

  // Ganzer Tag (Standard, wie Tab AVOR/Kosten) oder genau nach Uhrzeit (⋮ → Optionen, nur bei Halbtagen/Uhrzeit): bei ganzem Tag
  // gilt für eine Position der ganze Kalendertag — begonnen hat, was bis Tagesende beginnt (bis), vorbei ist, was vor Tagesbeginn
  // endet (von). Ref für den rAF-Loop des Abspielens.
  const ganzerTag = !aktiveSim?.genauNachUhrzeit || (aktiveSim?.zeiteinheit ?? "tage") === "tage";
  const ganzerTagRef = useRef(ganzerTag);
  ganzerTagRef.current = ganzerTag;
  const bis = (tag: number) => ganzerTagRef.current ? Math.floor(tag + 1e-9) + 1 - 1e-6 : tag;
  const von = (tag: number) => ganzerTagRef.current ? Math.floor(tag + 1e-9) : tag;

  // --- Ist Task aktiv bei Tag? ---
  function istAktiv(t: Task, tag: number): boolean {
    if (!minDate) return false;
    const s = startPos(t, minDate);
    const e = endPos(t, minDate);
    return bis(tag) >= s && von(tag) < e;
  }

  function istVorbei(t: Task, tag: number): boolean {
    if (!minDate) return false;
    return von(tag) >= endPos(t, minDate);
  }

  // --- Startzustand ---
  async function startzustand() {
    if (!api || !aktiveSim) return;
    gestartet.current.clear(); beendet.current.clear();
    setStatus("⟳ Bereit machen…"); setAktiveTasksAnzeige(null);

    // Alle Tasks der Simulation (nicht nur gefilterte)
    const alleTasks = aktiveSim.tasks;

    // Neubau, der am ersten Tag noch nicht begonnen hat, ausblenden: so wächst das Gebäude ab dem Start. Vor dem Einblenden,
    // damit Bauteile sichtbar bleiben, die auch an einem Bestand- oder bereits laufenden Task hängen (wie in zustandBeiTag)
    if (minDate) {
      const neubau = alleTasks.filter(t => t.typ === "neubau" && t.objektGuids.length > 0);
      const begonnen = (t: Task) => bis(0) >= startPos(t, minDate);
      await setzeZustand(neubau.filter(t => !begonnen(t)).flatMap(t => t.objektGuids), { visible: false });
      await setzeZustand(neubau.filter(begonnen).flatMap(t => t.objektGuids), { visible: true });
    }

    // Bestand grau einblenden
    for (const t of alleTasks) {
      if (t.typ === "bestand" && t.objektGuids.length > 0)
        await setzeZustand(t.objektGuids, { visible: true, color: FARBEN.bestand });
      else if ((t.typ === "abbruch" || istZeitlichWieTemporaer(t.typ)) && t.objektGuids.length > 0)
        await setzeZustand(t.objektGuids, { visible: true });
    }
    await ausgeschlosseneNachziehen(); // auch falls der Viewer sie zwischenzeitlich wieder eingeblendet hat
    setCurrentTag(0); currentTagRef.current = 0;
    setStatus("✓ Bereit"); setAktiveTasksAnzeige(null);
  }

  // --- Zustand bei Tag aufbauen (Slider/Klick) — BATCHED ---
  async function zustandBeiTag(tag: number, markierungVorher = selbstMarkiert.current) {
    if (!api || !aktiveSim || !minDate) return;
    const alleTasks = aktiveSim.tasks;
    const farbeEin = farbModusRef.current;

    // Sammle alle Guids in Kategorien (ein Durchlauf, kein API-Call)
    const showGuids: string[] = [];
    const hideGuids: string[] = [];
    const colorBestand: string[] = [];
    const colorAbbruch: string[] = [];
    const colorNeubau: string[] = [];
    const colorTemp: string[] = [];
    const colorBaustelleneinrichtung: string[] = [];
    const colorDrittprojekt: string[] = [];
    const selGuidsLocal: string[] = [];

    for (const t of alleTasks) {
      if (t.objektGuids.length === 0) continue;
      const s = startPos(t, minDate);
      const e = endPos(t, minDate);

      if (t.typ === "neubau") {
        if (bis(tag) >= s) { showGuids.push(...t.objektGuids); if (von(tag) < e) selGuidsLocal.push(...t.objektGuids); if (farbeEin) colorNeubau.push(...t.objektGuids); }
        else hideGuids.push(...t.objektGuids);
      } else if (t.typ === "bestand") {
        showGuids.push(...t.objektGuids); colorBestand.push(...t.objektGuids);
      } else if (t.typ === "abbruch") {
        if (von(tag) >= e) hideGuids.push(...t.objektGuids);
        else { showGuids.push(...t.objektGuids); if (bis(tag) >= s) colorAbbruch.push(...t.objektGuids); }
      } else if (t.typ === "temporaer") {
        if (von(tag) >= e) hideGuids.push(...t.objektGuids);
        else { showGuids.push(...t.objektGuids); if (farbeEin && bis(tag) >= s) colorTemp.push(...t.objektGuids); }
      } else if (t.typ === "baustelleneinrichtung") {
        if (von(tag) >= e) hideGuids.push(...t.objektGuids);
        else { showGuids.push(...t.objektGuids); if (farbeEin && bis(tag) >= s) colorBaustelleneinrichtung.push(...t.objektGuids); }
      } else if (t.typ === "drittprojekt") {
        if (von(tag) >= e) hideGuids.push(...t.objektGuids);
        else { showGuids.push(...t.objektGuids); if (farbeEin && bis(tag) >= s) colorDrittprojekt.push(...t.objektGuids); }
      }
    }

    // Max 9 gebatchte API-Calls statt 610+
    if (hideGuids.length > 0) await setzeZustand(hideGuids, { visible: false });
    if (showGuids.length > 0) await setzeZustand(showGuids, { visible: true });
    if (colorBestand.length > 0) setzeZustandAsync(colorBestand, { color: FARBEN.bestand });
    if (colorAbbruch.length > 0) setzeZustandAsync(colorAbbruch, { color: FARBEN.abbruch });
    if (colorNeubau.length > 0) setzeZustandAsync(colorNeubau, { color: FARBEN.neubau });
    if (colorTemp.length > 0) setzeZustandAsync(colorTemp, { color: FARBEN.temporaer });
    if (colorBaustelleneinrichtung.length > 0) setzeZustandAsync(colorBaustelleneinrichtung, { color: FARBEN.baustelleneinrichtung });
    if (colorDrittprojekt.length > 0) setzeZustandAsync(colorDrittprojekt, { color: FARBEN.drittprojekt });
    if (selGuidsLocal.length > 0) await selektieren(selGuidsLocal);
    else if (selbstMarkiert.current === markierungVorher) markierungAufheben.current(); // nichts im Bau: vorherige Markierung nicht stehen lassen

    const aktive = alleTasks.filter(t => t.objektGuids.length > 0 && istAktiv(t, tag));
    if (aktive.length > 0) { setAktiveTasksAnzeige(aktive); setStatus(aktive.map(t => t.name).join(", ")); }
  }

  // --- Typ-Einfärbung ein/ausschalten (Auge-Button) ---
  function toggleFarbModus() {
    const neu = !farbModusAktiv;
    setFarbModusAktiv(neu);
    farbModusRef.current = neu; // sofort setzen, damit ein laufendes Playback (rAF-Loop) es ohne Verzögerung sieht
    if (!api || !aktiveSim || !minDate) return;
    // Aktuell sichtbare neubau/temporaer/baustelleneinrichtung/drittprojekt-Objekte sofort ein- bzw.
    // zurückfärben (bestand/abbruch bleiben unverändert)
    const colorNeubau: string[] = [];
    const colorTemp: string[] = [];
    const colorBaustelleneinrichtung: string[] = [];
    const colorDrittprojekt: string[] = [];
    const tag = currentTagRef.current;
    for (const t of aktiveSim.tasks) {
      if (t.objektGuids.length === 0) continue;
      const s = startPos(t, minDate);
      const e = endPos(t, minDate);
      if (t.typ === "neubau" && bis(tag) >= s) colorNeubau.push(...t.objektGuids);
      else if (t.typ === "temporaer" && bis(tag) >= s && von(tag) < e) colorTemp.push(...t.objektGuids);
      else if (t.typ === "baustelleneinrichtung" && bis(tag) >= s && von(tag) < e) colorBaustelleneinrichtung.push(...t.objektGuids);
      else if (t.typ === "drittprojekt" && bis(tag) >= s && von(tag) < e) colorDrittprojekt.push(...t.objektGuids);
    }
    if (colorNeubau.length > 0) setzeZustandAsync(colorNeubau, { color: neu ? FARBEN.neubau : "reset" });
    if (colorTemp.length > 0) setzeZustandAsync(colorTemp, { color: neu ? FARBEN.temporaer : "reset" });
    if (colorBaustelleneinrichtung.length > 0) setzeZustandAsync(colorBaustelleneinrichtung, { color: neu ? FARBEN.baustelleneinrichtung : "reset" });
    if (colorDrittprojekt.length > 0) setzeZustandAsync(colorDrittprojekt, { color: neu ? FARBEN.drittprojekt : "reset" });
  }

  // --- Pre-computed Events (sortiert nach Tag) ---
  const events = (() => {
    if (!minDate) return [] as { tag: number; taskId: string; type: "start" | "end" }[];
    const evts: { tag: number; taskId: string; type: "start" | "end" }[] = [];
    for (const t of tasks) {
      evts.push({ tag: startPos(t, minDate), taskId: t.id, type: "start" });
      if (t.end) evts.push({ tag: endPos(t, minDate), taskId: t.id, type: "end" });
    }
    return evts.sort((a, b) => a.tag - b.tag);
  })();

  const letzterEventTag = useRef(-1);

  // --- Playback: Nur bei Event-Grenzen API aufrufen ---
  function pruefeTaskEvents(tag: number) {
    if (!minDate || !api) return;

    // Prüfe ob wir eine neue Event-Grenze überschritten haben
    let neueEvents = false;
    for (const evt of events) {
      if (evt.tag > letzterEventTag.current && evt.tag <= bis(tag)) {
        neueEvents = true;
        break;
      }
    }
    if (!neueEvents && gestartet.current.size > 0) {
      letzterEventTag.current = bis(tag);
      return; // Kein neues Event → nichts tun
    }
    letzterEventTag.current = bis(tag);

    // Neue Events verarbeiten
    const showGuids: string[] = [];
    const hideGuids: string[] = [];
    const selGuidsLocal: string[] = [];
    let statusChanged = false;

    for (const t of tasks) {
      const s = startPos(t, minDate);
      const e = endPos(t, minDate);

      // Start-Event
      if (bis(tag) >= s && !gestartet.current.has(t.id)) {
        gestartet.current.add(t.id);
        statusChanged = true;
        if (t.typ === "neubau") {
          showGuids.push(...t.objektGuids);
          if (farbModusRef.current) setzeZustandAsync(t.objektGuids, { color: FARBEN.neubau });
        } else if (t.typ === "abbruch") {
          // Abbruch wird erst bei End-Event ausgeblendet
          setzeZustandAsync(t.objektGuids, { color: FARBEN.abbruch });
        } else if (istZeitlichWieTemporaer(t.typ)) {
          if (farbModusRef.current) setzeZustandAsync(t.objektGuids, { color: FARBEN[t.typ] });
          selektierenAsync(t.objektGuids);
          setTimeout(() => { (api!.viewer as any).setSelection({ modelObjectIds: [] }, "set").catch(() => {}); }, 1000);
        }
      }

      // Neubau bleibt selektiert während aktiv
      if (t.typ === "neubau" && bis(tag) >= s && von(tag) < e) selGuidsLocal.push(...t.objektGuids);

      // End-Event
      if (von(tag) >= e && !beendet.current.has(t.id)) {
        beendet.current.add(t.id);
        statusChanged = true;
        if (t.typ === "abbruch") {
          hideGuids.push(...t.objektGuids);
        } else if (istZeitlichWieTemporaer(t.typ)) {
          selektierenAsync(t.objektGuids);
          const batch = zuBatch(t.objektGuids); const viewer = api!.viewer;
          setTimeout(() => {
            viewer.setObjectState({ modelObjectIds: batch } as any, { visible: false } as any).catch(() => {});
          }, 1000);
        }
      }
    }

    // Gebatchte API-Calls (maximal 3 statt hunderte)
    if (showGuids.length > 0) setzeZustandAsync(showGuids, { visible: true });
    if (hideGuids.length > 0) setzeZustandAsync(hideGuids, { visible: false });
    if (statusChanged && selGuidsLocal.length > 0) selektierenAsync(selGuidsLocal);

    if (statusChanged) {
      const aktive = tasks.filter(t => istAktiv(t, tag));
      if (aktive.length > 0) { setAktiveTasksAnzeige(aktive); setStatus(aktive.map(t => t.name).join(", ")); }
    }
  }

  // --- Playback ---
  const starten = useCallback(async () => {
    if (!api || !aktiveSim || laeuft || modellIds.length === 0 || tasks.length === 0) return;
    stopRef.current = false; setLaeuft(true); laeuftRef.current = true;
    letzterEventTag.current = -1;
    if (currentTagRef.current <= 0) { await startzustand(); if (stopRef.current) { setLaeuft(false); return; } }
    lastTimeRef.current = performance.now();

    function frame(now: number) {
      if (stopRef.current) return;
      const delta = (now - lastTimeRef.current) / 1000;
      lastTimeRef.current = now;
      const tageProSek = sekProTag > 0 ? 1 / sekProTag : 1;
      const neuerTag = currentTagRef.current + delta * tageProSek;
      if (neuerTag >= totalTage) {
        setCurrentTag(totalTage); currentTagRef.current = totalTage; laeuftRef.current = false;
        setLaeuft(false); setStatus("✓ Simulation abgeschlossen"); setAktiveTasksAnzeige(null); return;
      }
      // Fliessende Position nur im Ref (Gantt-Nadel liest sie per rAF direkt). Datum und Schieberegler direkt im DOM — kein
      // React-Rendern je Tag (das liess die Nadel bei jedem Tageswechsel kurz stocken); nur die Liste braucht den Tag als State
      const tagVorher = Math.floor(currentTagRef.current);
      currentTagRef.current = neuerTag;
      const tagAnzeige = Math.floor(neuerTag);
      if (tagAnzeige !== tagVorher && minDate) {
        const text = datumRef.current?.firstChild; // denselben Textknoten wie React ändern (nicht ersetzen)
        if (text) text.nodeValue = datumZeitBeiPos(minDate, tagAnzeige, ganzerTagRef.current ? "tage" : aktiveSim!.zeiteinheit, totalTage);
        if (sliderRef.current) sliderRef.current.value = String(tagAnzeige);
        kennzahlenZeigen.current?.(tagAnzeige);
        if (!ganttOffenRef.current) setCurrentTag(tagAnzeige);
      }
      pruefeTaskEvents(neuerTag);
      animRef.current = requestAnimationFrame(frame);
    }
    animRef.current = requestAnimationFrame(frame);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, aktiveSim, laeuft, sekProTag, modellIds, tasks, totalTage]);

  function stoppen() {
    stopRef.current = true; laeuftRef.current = false;
    if (animRef.current) { cancelAnimationFrame(animRef.current); animRef.current = null; }
    setCurrentTag(currentTagRef.current);
    setLaeuft(false); setStatus("■ Gestoppt"); setAktiveTasksAnzeige(null);
  }

  // Leertaste = Play/Stop
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
      e.preventDefault();
      if (laeuft) stoppen(); else starten();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [laeuft, starten]);

  const sliderDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function sliderChange(tag: number) {
    if (laeuft) return;
    setCurrentTag(tag); currentTagRef.current = tag;
    const markierungVorher = selbstMarkiert.current; // ein Klick auf eine Gruppe markiert gleich danach neu, das soll bleiben
    // Debounce: nur letzten Wert ausführen
    if (sliderDebounceRef.current) clearTimeout(sliderDebounceRef.current);
    sliderDebounceRef.current = setTimeout(async () => {
      gestartet.current.clear(); beendet.current.clear();
      tasks.forEach(t => { const s = startPos(t, minDate!); const e = endPos(t, minDate!); if (bis(tag) >= s) gestartet.current.add(t.id); if (von(tag) >= e) beendet.current.add(t.id); });
      await zustandBeiTag(tag, markierungVorher);
    }, 150);
  }

  async function zuTask(idx: number) {
    if (laeuft || idx < 0 || idx >= tasks.length || !minDate) return;
    const task = tasks[idx];
    setSelTaskId(task.id);

    const allIdx = allTasks.findIndex(t => t.id === task.id);
    const isGrp = task.isGroup || (allIdx >= 0 && istGruppe(allTasks, allIdx));
    const gDaten = isGrp && allIdx >= 0 ? gruppenDaten(allTasks, allIdx) : null;
    const startDatum = isGrp && gDaten ? gDaten.start : task.start;
    const tag = isGrp ? tagVonDatum(startDatum, minDate) : startPos(task, minDate);
    await sliderChange(tag);

    // Gruppe: nach Timeline-Update alle Kind-Objekte selektieren
    if (isGrp && api && allIdx >= 0) {
      const kinderGuids: string[] = [];
      const myLevel = getOutlineLevel(task);
      for (let k = allIdx + 1; k < allTasks.length; k++) {
        if (getOutlineLevel(allTasks[k]) <= myLevel) break;
        kinderGuids.push(...allTasks[k].objektGuids);
      }
      if (kinderGuids.length > 0) {
        try { await selektieren([...new Set(kinderGuids)]); } catch {}
      }
    }

    if (suchQuery) { setSuchOffen(false); setSuchQuery(""); }
  }

  // stabile Props fürs Gantt (React.memo) — die Funktionen über Refs, damit sie immer den aktuellen Stand sehen
  const zuTaskRef = useRef(zuTask); zuTaskRef.current = zuTask;
  const sliderChangeRef = useRef(sliderChange); sliderChangeRef.current = sliderChange;
  const ganttTaskClick = useCallback((idx: number) => { zuTaskRef.current(idx); }, []);
  const ganttSliderChange = useCallback((tag: number) => { sliderChangeRef.current(tag); }, []);
  const ganttSelectedIds = useMemo(() => selTaskId ? [selTaskId] : [], [selTaskId]);

  if (!aktiveSim) return <div className="tc-empty"><div className="tc-empty-icon">▶</div><div className="tc-empty-title">Keine aktive Simulation</div></div>;

  const aktuellesDatum = minDate ? datumZeitBeiPos(minDate, currentTag, ganzerTag ? "tage" : aktiveSim.zeiteinheit, totalTage) : "";
  const dot = (typ: string) => ({ width: 6, height: 6, borderRadius: "50%" as const, display: "inline-block" as const, margin: "0 8px 0 3px", flexShrink: 0 as const,
    background: (FARBEN as Record<string, string>)[typ] ?? FARBEN.bestand });

  const gantt = (
    <GanttChart
      freieTageAusblenden={freieTageAus}
      fortschritt={fortschritt}
      projectId={projectId}
      zeiteinheit={aktiveSim?.zeiteinheit}
      tasks={tasks}
      currentTag={dock && laeuft ? dockTag : currentTag}
      totalTage={totalTage}
      minDate={minDate}
      laeuft={laeuft}
      tagRef={currentTagRef}
      onTaskClick={ganttTaskClick}
      onSliderChange={ganttSliderChange}
      selectedIds={ganttSelectedIds}
      selGuids={selGuids}
      selektionFokus="einzeln"
      folgeIds={laufendeIds}
      taskSort={taskSort}
      height={dock ? dock.hoehe : taskListHeight}
      dateColor="#333"
      suchQuery={suchQuery}
      kalender={aktiveSim?.kalender}
    />
  );

  // Steuerung: im Tab über der Liste oder, wenn die Liste zu ist, als Leiste zwischen 3D-Viewer und Gantt (Projekt-App)
  const knopf = !laeuft
    ? <button className="tc-btn-green abspiel-knopf" style={leiste ? undefined : { flex: 1 }} disabled={!api || tasks.length === 0} onClick={() => { if (leiste) onLeisteBenutzt?.(); starten(); }}>▶ Starten</button>
    : <button className="tc-btn-danger abspiel-knopf" style={leiste ? undefined : { flex: 1 }} onClick={stoppen}>■ Stoppen</button>;
  const tempo = (
    <input type="number" className="pfeile-immer" min={0.1} max={10} step={0.1} value={sekProTag}
      onChange={e => setSekProTag(Number(e.target.value))} disabled={laeuft}
      title="Sekunden pro Tag"
      style={{ width: 38, height: 28, boxSizing: "border-box", borderRadius: 3, textAlign: "center", border: "1px solid #d4dce4", fontSize: 12, fontFamily: "inherit", padding: 0 }} />
  );
  const schieber = (
    <input ref={sliderRef} type="range" aria-label="Datum" min={0} max={totalTage} step={ganzerTag ? 1 : schrittTage(aktiveSim.zeiteinheit)} value={currentTag}
      onChange={e => { if (leiste) onLeisteBenutzt?.(); sliderChange(Number(e.target.value)); }} disabled={laeuft} style={leiste ? undefined : { width: "100%", margin: "4px 0 0" }} />
  );
  const datum = <span ref={datumRef} className="abspiel-datum" style={leiste ? undefined : { fontSize: 13, fontWeight: 700, color: "var(--tc-text)" }}>{aktuellesDatum}</span>;

  return (
    <div className="tc-setup-content">
      {leiste ? createPortal(
        <div className="abspiel-leiste">
          {knopf}
          {tempo}
          {totalTage > 0 && minDate && maxDate && (<>
            {datum}
            <span>{formatDatum(toIso(minDate))}</span>
            {schieber}
            <span>{formatDatum(toIso(maxDate))}</span>
          </>)}
          {status?.startsWith("⟳") && <span>{status}</span>}
        </div>, leiste) : (<>
        <div style={{ display: "flex", gap: 6 }}>{knopf}{tempo}</div>
        {totalTage > 0 && minDate && maxDate && (
          <div style={{ marginTop: 4 }}>
            {schieber}
            {/* Start | aktuelles Datum | Ende — unter dem Slider */}
            <div style={{ display: "flex", alignItems: "baseline", fontSize: 11, color: "var(--tc-text-3)" }}>
              <span style={{ flex: 1 }}>{formatDatum(toIso(minDate))}</span>
              {datum}
              <span style={{ flex: 1, textAlign: "right" }}>{formatDatum(toIso(maxDate))}</span>
            </div>
            {kennzahlen && <Kennzahlen daten={kennzahlen} minDate={minDate} tagRef={currentTagRef} zeigeRef={kennzahlenZeigen} />}
          </div>
        )}
      </>)}

      <div style={{ display: "flex", alignItems: "center", marginTop: 8, marginBottom: 4, gap: 4 }}>
        {suchOffen ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ fontSize: 13, color: "#8a9baa", flexShrink: 0, cursor: "pointer" }}
              onClick={() => { setSuchOffen(false); setSuchQuery(""); }}>✕</span>
            <input autoFocus placeholder="Task suchen…" value={suchQuery}
              onChange={e => setSuchQuery(e.target.value)}
              style={{ flex: 1, padding: "3px 6px", fontSize: 11, border: "1px solid #d4dce4", fontFamily: "inherit", outline: "none" }}
              onKeyDown={e => { if (e.key === "Escape") { setSuchOffen(false); setSuchQuery(""); } }} />
          </div>
        ) : (
          <>
            <button className="tc-btn-secondary" style={{ fontSize: 12, padding: "2px 6px" }}
              onClick={() => setSuchOffen(true)} title="Tasks suchen">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#333" strokeWidth="1.8"><circle cx="6.5" cy="6.5" r="5"/><line x1="10.2" y1="10.2" x2="14.5" y2="14.5"/></svg>
            </button>
            <div className="detail-block-title" style={{ margin: 0, flex: 1 }}>
              {ganttLokal ? "Gantt-Chart" : "Timeline"} ({tasks.length})
            </div>
          </>
        )}
        {!dock && <button className="tc-btn-secondary" style={{ fontSize: 12, padding: "4px 12px", fontWeight: 600 }}
          onClick={() => setGanttOffen(g => !g)}>
          {ganttOffen ? "☰ Liste" : "▤ Gantt"}
        </button>}
        <PunkteMenu title="Optionen, Kennzahlen, Export" abschnitte={[
          ...((ganttSichtbar || (aktiveSim.zeiteinheit ?? "tage") !== "tage") ? [{ titel: "Optionen", eintraege: [
            ...((aktiveSim.zeiteinheit ?? "tage") !== "tage" && updateSim ? [{
              label: ganzerTag ? "Genau nach Uhrzeit abspielen" : "Ganzen Tag anzeigen",
              title: ganzerTag
                ? "Abspielen folgt der genauen Uhrzeit: sichtbar und markiert ist, was zur jeweiligen Zeit läuft — zeigt den Ablauf innerhalb eines Tages. Gilt auch für Klicks in Tab AVOR und Kosten."
                : "Jeder Tag wird als Ganzes gezeigt (Standard): sichtbar ist, was bis Tagesende begonnen hat, markiert alle Tasks, die an diesem Tag arbeiten — wie die Tagesangaben in Tab AVOR. Gilt auch für Klicks in Tab AVOR und Kosten.",
              onClick: () => updateSim({ ...aktiveSim, genauNachUhrzeit: ganzerTag ? true : undefined }),
            }] : []),
            ...(ganttSichtbar ? [{
              label: freieTageAus ? "Wochenende, Ferien und Feiertage einblenden" : "Wochenende, Ferien und Feiertage ausblenden",
              title: "Arbeitsfreie Tage (graue Bänder) im Gantt einklappen bzw. wieder anzeigen",
              onClick: () => setFreieTageAus(!freieTageAus),
            }] : []),
          ] }] : []),
          ...(kennzahlenMenue.length > 0 ? [{ titel: "Kennzahlen", eintraege: kennzahlenMenue }] : []),
          ...(exportEintraege(aktiveSim, onIfcExport).length > 0 ? [{ titel: "Export", eintraege: exportEintraege(aktiveSim, onIfcExport) }] : []),
        ]} />
      </div>

      {dock?.ziel && ganttHier && createPortal(gantt, dock.ziel)}
      {ganttLokal ? gantt : (
      <div ref={listeRef} className="player-card" style={{ padding: 0, overflow: "hidden", maxHeight: taskListHeight, overflowY: "auto" }}>
        {tasks.length === 0 ? (
          <div style={{ padding: 10, fontSize: 11, color: "var(--tc-text-3)", textAlign: "center" }}>Keine Tasks mit Bauteilen</div>
        ) : (() => {
          let sorted = [...tasks].map((t, i) => ({ task: t, origIdx: i, allIdx: allTasks.indexOf(t) }));
          if (suchQuery.trim()) {
            sorted = sucheSortiereTasks(sorted, e => e.task, suchQuery);
          } else if (taskSort === "datum") {
            sorted.sort((a, b) => {
              const sa = parseDateUniversal(a.task.start)?.getTime() ?? 0;
              const sb = parseDateUniversal(b.task.start)?.getTime() ?? 0;
              if (sa !== sb) return sa - sb;
              const ea = parseDateUniversal(a.task.end)?.getTime() ?? sa;
              const eb = parseDateUniversal(b.task.end)?.getTime() ?? sb;
              return ea - eb;
            });
          } else if (taskSort === "aktiv") {
            sorted.sort((a, b) => {
              const aHat = selGuids.size > 0 && a.task.objektGuids.some(g => selGuids.has(g)) ? 1 : 0;
              const bHat = selGuids.size > 0 && b.task.objektGuids.some(g => selGuids.has(g)) ? 1 : 0;
              return bHat - aHat;
            });
          } else if (taskSort === "name") {
            sorted.sort((a, b) => a.task.name.localeCompare(b.task.name, "de"));
          } else if (taskSort === "nummer") {
            const ex = (s: string) => { const m = s.match(/\d+/g); return m ? parseInt(m[m.length - 1], 10) : Infinity; };
            sorted.sort((a, b) => { const na = ex(a.task.name), nb = ex(b.task.name); return na !== nb ? na - nb : a.task.name.localeCompare(b.task.name, "de"); });
          }
          return sorted.filter(({ task, allIdx }) => {
            // Collapse-Filter
            const level = getOutlineLevel(task);
            for (let p = allIdx - 1; p >= 0; p--) {
              const pLevel = getOutlineLevel(allTasks[p]);
              if (pLevel < level && collapsedGroups.has(allTasks[p].id)) return false;
              if (pLevel < level) break;
            }
            return true;
          }).map(({ task, origIdx, allIdx }) => {
          const aktiv = minDate ? istAktiv(task, currentTag) : false;
          const vorbei = minDate ? istVorbei(task, currentTag) : false;
          const hatSel = selGuids.size > 0 && task.objektGuids.some(g => selGuids.has(g));
          const isGrp = task.isGroup || istGruppe(allTasks, allIdx);
          const gDaten = isGrp ? gruppenDaten(allTasks, allIdx, kalender) : null;
          const sd = parseDateUniversal(isGrp && gDaten ? gDaten.start : task.start);
          const ed = parseDateUniversal(isGrp && gDaten ? gDaten.end : task.end);
          const dauer = task.meilenstein ? "◆" : fmtDauer(isGrp && gDaten ? gDaten.tage : (sd && ed ? dauerTage(task, kalender) : 1), aktiveSim?.zeiteinheit);
          const istSelTask = selTaskId === task.id;
          const level = getOutlineLevel(task);
          const indent = (level - 1) * 12;
          const collapsed = collapsedGroups.has(task.id);
          return (
            <div key={task.id} data-taskid={task.id} style={{
              display: "flex", alignItems: "center", padding: "5px 8px", gap: 6,
              borderBottom: "1px solid #eef1f4", cursor: laeuft ? "default" : "pointer",
              background: istSelTask ? "#e8f0fe" : hatSel ? "#f0f0f0" : aktiv ? (isGrp ? "#f0f0f0" : "#edf7ed") : hoverTaskId === task.id ? "var(--tc-bg-hover)" : "transparent",
              opacity: vorbei ? 0.5 : 1, fontWeight: aktiv || hatSel || istSelTask || isGrp ? 600 : 400,
            }} onClick={() => zuTask(origIdx)}
              onMouseEnter={() => setHoverTaskId(task.id)}
              onMouseLeave={() => setHoverTaskId(null)}>
              {/* Einzug als schrumpfbarer Abstandhalter: bei schmalem Fenster fällt er weg → Icons und Datumsspalten stehen in einer Flucht */}
              <span style={{ width: indent, flexShrink: 1, minWidth: 0, marginRight: -6 }} />
              {isGrp ? (
                <span onClick={e => { e.stopPropagation(); setCollapsedGroups(s => { const n = new Set(s); if (n.has(task.id)) n.delete(task.id); else n.add(task.id); return n; }); }}
                  style={{ display: "inline-block", transform: `scaleX(1.6) rotate(${collapsed ? -90 : 0}deg)`, transition: "transform .15s", fontSize: 9, cursor: "pointer", flexShrink: 0, marginRight: 4, color: "#555" }}>▼</span>
              ) : (<>
                {aktiv && <span style={{ fontSize: 8, color: "#6cc07a" }}>▶</span>}
                <span style={dot(task.typ)} />
              </>)}
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>{task.name}</span>
              <span style={{ flexShrink: 0, fontSize: 10, marginRight: 6, minWidth: 34, textAlign: "right" }}
                onClick={e => { e.stopPropagation(); melden(`pred-${task.id}`, e.clientX, e.clientY); }}>
                <span style={{ fontWeight: 500, color: "#666" }}>{nummern.get(task.id) ?? ""}</span>
                {task.predecessorId && (() => {
                  const mehrere = vorgaengerListe(task).length > 1;
                  const m = mehrere ? massgebenderVorgaenger(allTasks, task, kalender) : task.predecessorId;
                  return <span style={{ color: automatischeVorgaenger(task).has(m ?? "") ? VORGAENGER_FARBE.automatisch : VORGAENGER_FARBE.manuell, fontStyle: "italic" }} title={vorgaengerTitel(task, nummern)}> | {nummern.get(m ?? "") ?? "?"}{mehrere ? "+" : ""}</span>;
                })()}
              </span>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0, lineHeight: 1.3,
                // feine Trennstriche über die ganze Zeilenhöhe (Zeile hat 5px Innenabstand oben/unten)
                width: 90, boxSizing: "border-box", padding: "5px 12px", margin: "-5px 0", borderLeft: "1px solid #e4e8ec", borderRight: "1px solid #e4e8ec", alignSelf: "stretch", justifyContent: "center" }}>
                <span style={{ fontSize: 11, color: isGrp ? "#888" : "#333" }}
                  onClick={e => { e.stopPropagation(); melden(`start-${task.id}`, e.clientX, e.clientY); }}>{sd ? formatDatum(isGrp && gDaten ? gDaten.start : task.start) : ""}</span>
                <span style={{ fontSize: 11, color: isGrp ? "#888" : "#333" }}
                  onClick={e => { e.stopPropagation(); melden(`end-${task.id}`, e.clientX, e.clientY); }}>{ed ? formatDatum(isGrp && gDaten ? gDaten.end : task.end) : ""}</span>
              </span>
              <span style={{ fontSize: 12, color: "#8a9baa", flexShrink: 0, width: 44, textAlign: "right", paddingLeft: 4, boxSizing: "border-box" }}>{dauer}</span>
            </div>
          );
        });
        })()}
      </div>
      )}

      {/* Resize Handle */}
      <div
        style={{ height: 8, cursor: "ns-resize", display: "flex", alignItems: "center", justifyContent: "center", userSelect: "none" }}
        onMouseDown={e => {
          e.preventDefault();
          resizingRef.current = true;
          const startY = e.clientY;
          const startH = taskListHeight;
          const onMove = (ev: MouseEvent) => {
            if (!resizingRef.current) return;
            setTaskListHeight(Math.max(150, startH + ev.clientY - startY));
          };
          const onUp = () => { resizingRef.current = false; document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
          document.addEventListener("mousemove", onMove);
          document.addEventListener("mouseup", onUp);
        }}
      >
        <div style={{ width: 40, height: 3, background: "#ccc", borderRadius: 2 }} />
      </div>

      <div style={{ padding: "4px 0", fontSize: 10, color: "var(--tc-text-3)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span><span style={{ ...dot("neubau"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.neubau}</span>
        <span><span style={{ ...dot("bestand"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.bestand}</span>
        <span><span style={{ ...dot("abbruch"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.abbruch}</span>
        <span><span style={{ ...dot("temporaer"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.temporaer}</span>
        <span><span style={{ ...dot("baustelleneinrichtung"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.baustelleneinrichtung}</span>
        <span><span style={{ ...dot("drittprojekt"), width: 6, height: 6, marginRight: 3 }} />{TASK_TYP_LABEL.drittprojekt}</span>
        <button className="tc-btn-ghost" style={{ marginLeft: "auto", padding: "1px 4px", color: farbModusAktiv ? "var(--tc-blue)" : "#8a9baa", flexShrink: 0 }}
          title={farbModusAktiv ? "Typ-Einfärbung deaktivieren" : "Bauteile nach Typ einfärben"}
          onClick={toggleFarbModus}>
          {farbModusAktiv ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1 8s2.7-4.5 7-4.5S15 8 15 8s-2.7 4.5-7 4.5S1 8 1 8Z"/><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1 8s2.7-4.5 7-4.5S15 8 15 8s-2.7 4.5-7 4.5S1 8 1 8Z"/><circle cx="8" cy="8" r="2"/><line x1="2" y1="14" x2="14" y2="2"/></svg>
          )}
        </button>
      </div>

      {/* Nur Ablauf-Meldungen (Bereit machen / Bereit / abgeschlossen) — keine Liste der aktiven Tasks und kein "Gestoppt" */}
      {status && !aktiveTasksAnzeige && !status.startsWith("■") && (status.startsWith("✓") || status.startsWith("⟳")) && (
        <div className={`alert ${status.startsWith("✓") ? "ok" : "info"}`} style={{ marginTop: 8 }}>{status}</div>
      )}

      {hinweisSichtbar && createPortal(
        <div ref={hinweisRef} style={{ position: "fixed", left: hinweisPos?.left ?? -9999, top: hinweisPos?.top ?? -9999,
          visibility: hinweisPos ? "visible" : "hidden", zIndex: 2000,
          background: "#333", color: "#fff", fontSize: 11, fontFamily: "var(--tc-font)", padding: "4px 8px", borderRadius: 4,
          whiteSpace: "nowrap", pointerEvents: "none", boxShadow: "0 2px 6px rgba(0,0,0,.25)" }}>
          Bearbeitung nur unter „Bauteile" möglich
        </div>,
        document.body
      )}
    </div>
  );
}