import { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo, memo } from "react";
import { lsGet, lsSet } from "../hooks/lokalSpeicher";
import { createPortal } from "react-dom";
import type { Task, VorgaengerLink } from "../types";
import { vorgaengerKandidaten, vorgaengerZiele, vorgaengerListe, vorgaengerTitel, automatischeVorgaenger, VORGAENGER_FARBE, vorgaengerEingabe, parseWartetage, parseVorgaengerText, massgebenderVorgaenger, letzterVorgaengerEintrag, ersetzeLetztenVorgaengerEintrag, zeitraumVerschieben, parseDateUniversal, getOutlineLevel, istGruppe, gruppenDaten, berechneNummern, gueltigeVorgaenger, sucheSortiereTasks, nsKey, TASK_TYP_FARBE } from "../types";
import type { Kalender } from "./kalenderHelpers";
import { istArbeitstag, LEERER_KALENDER, getKW, arbeitstageZwischen, arbeitsBloecke } from "./kalenderHelpers";
import type { BasisplanZeile } from "./basisplan";
import { abwFarbe, abwText, BASISPLAN_FARBE, spanne } from "./basisplan";
import type { Fortschritt } from "./istStand";
import { FORTSCHRITT_FARBE, prozent } from "./istStand";
import DatePicker from "./DatePicker";
import { useGanttDock } from "../projekt/ganttDock";
import { useDoppelklickHinweis } from "../hooks/useDoppelklickHinweis";
import { ZoomControls } from "./cockpitCharts";
import type { Zeiteinheit } from "./zeitHelpers";
import { startZeitpunkt, endZeitpunkt, arbeitsMinutenZwischen, naechsteArbeitszeit, letzteArbeitszeit, endeAusArbeitsMinuten, uhrzeitAusTagesAnteil, rasteUhrzeit, vergleicheZeitpunkte, zeitFelder, schrittTage, schrittMinuten, tagesAnteil, dauerTage, fmtDauer, fmtZeitZusatz, zeitZuMin, ARBEITSBEGINN_MIN, ARBEITSENDE_MIN } from "./zeitHelpers";
import { markiereInhalt } from "./markiereInhalt";
import { bindeListenScroll, folgeScroll, useSelektionFokus } from "./listenScroll";

interface Props {
  projectId?: string | null;
  tasks: Task[];
  currentTag: number;
  totalTage: number;
  minDate: Date | null;
  laeuft: boolean;
  /** Fliessende Abspiel-Position (Tage, mit Nachkommastellen): Die Nadel wird während des Abspielens direkt im DOM bewegt, ohne React-Render pro Frame — sonst ruckelt/zittert sie, weil der ganze Gantt 60× pro Sekunde neu gezeichnet würde */
  tagRef?: React.MutableRefObject<number>;
  /** laufende Tasks (Tab Abspielen): im Blick behalten; stabil halten */
  folgeIds?: string[];
  onTaskClick?: (idx: number, event?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => void;
  onSliderChange?: (tag: number) => void;
  onNadelClick?: (tag: number) => void;
  selTaskId?: string | null;
  selectedIds?: string[];
  selGuids?: Set<string>;
  /** Neue Bauteil-Selektion im Modell → Task vertikal + Gantt horizontal zentrieren ("einzeln"), bzw. bei mehreren Bauteilen zusätzlich Liste nach oben ("alle") */
  selektionFokus?: "einzeln" | "alle";
  taskSort?: "gantt" | "datum" | "aktiv" | "name" | "nummer";
  height?: number;
  editable?: boolean;
  /** aktion: je Zug am Balken eine Kennung — der Zug meldet laufend Änderungen, soll aber ein Rückgängig-Schritt sein */
  onDateChange?: (taskId: string, newStart: string, newEnd: string, startZeit?: string, endZeit?: string, aktion?: string) => void;
  /** Tage (Standard) / Halbtage / Uhrzeit — Raster beim Ziehen und Anzeige der Dauer */
  zeiteinheit?: Zeiteinheit;
  onTaskReorder?: (fromIdx: number, toIdx: number) => void;
  onTaskRename?: (taskId: string, newName: string) => void;
  /** Vorgänger setzen — Liste (bis 30) mit eigenen Wartetagen, leer = keine */
  onSetPredecessor?: (taskId: string, liste: VorgaengerLink[]) => void;
  showObjektCount?: boolean;
  suchQuery?: string;
  nadelStil?: "normal" | "ghost";
  dateColor?: string;
  kalender?: Kalender;
  /** Arbeitsfreie Tage (Wochenende, Ferien, Feiertage) auf der Zeitachse einklappen (⋮ → Optionen) */
  freieTageAusblenden?: boolean;
  /** Vergleich mit dem Basisplan (useBasisplanAnzeige): grauer Balken unter jedem Task und Spalte «Abw.»; fehlt = Gantt wie ohne Basisplan */
  basisplanZeilen?: BasisplanZeile[];
  /** Baufortschritt je Task und Gruppe (useFortschritt): dunkles Band im Balken und Spalte «Fertig»; fehlt = Gantt wie ohne Meldungen */
  fortschritt?: Map<string, Fortschritt>;
}

/** Zeile des Gantts; entfallen = nur im Basisplan (dann origIdx −1, task ist ein Platzhalter) */
type Zeile = { task: Task; origIdx: number; entfallen?: BasisplanZeile };

const FARBEN: Record<string, string> = TASK_TYP_FARBE;
const ROW_H = 28;
const HEAD_H = 34;
const ABW_W = 40; // Breite der Spalte «Abw.» (nur mit Basisplan)
const FERTIG_W = 44; // Breite der Spalte «Fertig» (nur mit Fertigmeldungen)
const tageZwischen = (von: Date, bis: Date) => Math.round((bis.getTime() - von.getTime()) / 86400000);
const MIN_PX = 0.3;
const MAX_PX = 40;
const LS_LABEL_W = "4d-gantt-label-w";
const LS_ZOOM = "4d-gantt-zoom";
const MONAT_VOLL = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const MONAT_KURZ = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const WE_BG = "#f2f3f5"; // Wochenende Hintergrund

function fmtISO(d: Date): string { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }
function fmtDatum(d: Date, lang: boolean): string {
  if (lang) return `${String(d.getDate()).padStart(2,"0")}.${String(d.getMonth()+1).padStart(2,"0")}.${d.getFullYear()}`;
  return `${d.getDate()}.${d.getMonth()+1}`;
}
function fmtDMY(d: Date): string { return `${String(d.getDate()).padStart(2,"0")}.${String(d.getMonth()+1).padStart(2,"0")}.${d.getFullYear()}`; }

function GanttChart({ zeiteinheit = "tage", tagRef, folgeIds, laeuft, selektionFokus, projectId = null, tasks, currentTag: currentTagAussen, totalTage: totalTageAussen, minDate: minDateAussen, onTaskClick, onSliderChange: onSliderChangeAussen, onNadelClick: onNadelClickAussen, selectedIds = [], selGuids, taskSort, height, editable, onDateChange, onTaskReorder, onTaskRename, onSetPredecessor, showObjektCount, suchQuery = "", nadelStil = "normal", dateColor = "#2d7dbd", kalender = LEERER_KALENDER, freieTageAusblenden = false, basisplanZeilen, fortschritt }: Props) {
  // Beginnt oder endet der Basisplan ausserhalb des aktuellen Plans, reicht die Zeitachse weiter als der Abspielbereich:
  // vorlauf = zusätzliche Tage links. Nach aussen (Nadel, Klick, Abspielen) zählen die Tage unverändert ab minDateAussen.
  const minZeitAussen = minDateAussen?.getTime();
  const { minDate, totalTage, vorlauf } = useMemo(() => {
    const min = minZeitAussen === undefined ? null : new Date(minZeitAussen);
    const soll = min && basisplanZeilen ? spanne(basisplanZeilen.flatMap(z => z.soll ? [z.soll] : [])) : undefined;
    const s = soll && parseDateUniversal(soll.start), e = soll && parseDateUniversal(soll.end);
    if (!min || !s || !e) return { minDate: min, totalTage: totalTageAussen, vorlauf: 0 };
    const vor = Math.max(0, tageZwischen(s, min));
    return { minDate: vor ? new Date(min.getFullYear(), min.getMonth(), min.getDate() - vor) : min, totalTage: Math.max(totalTageAussen, tageZwischen(min, e)) + vor, vorlauf: vor };
  }, [minZeitAussen, totalTageAussen, basisplanZeilen]);
  const vorlaufRef = useRef(vorlauf);
  vorlaufRef.current = vorlauf;
  const currentTag = currentTagAussen < 0 ? currentTagAussen : currentTagAussen + vorlauf;
  const nachAussen = useCallback((tag: number) => Math.max(0, Math.min(totalTageAussen, tag - vorlauf)), [totalTageAussen, vorlauf]);
  const onNadelClick = useCallback((tag: number) => onNadelClickAussen?.(nachAussen(tag)), [onNadelClickAussen, nachAussen]);
  const onSliderChange = useCallback((tag: number) => onSliderChangeAussen?.(nachAussen(tag)), [onSliderChangeAussen, nachAussen]);
  const basisNachId = useMemo(() => new Map((basisplanZeilen ?? []).map(z => [z.id, z])), [basisplanZeilen]);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Zeitachse: Tag (ab minDate, mit Nachkommastellen) ↔ Achsen-Einheit (x = Einheit × pxProTag). Ohne Ausblenden identisch;
  // mit Ausblenden haben arbeitsfreie Tage die Breite 0 (eingeklappt). Zoom rechnet in Einheiten und bleibt so unverändert.
  const minZeit = minDate?.getTime();
  const achse = useMemo(() => {
    if (!freieTageAusblenden || minZeit === undefined || totalTage <= 0) return { zuEinheit: (t: number) => t, ausEinheit: (u: number) => u };
    const basis = new Date(minZeit);
    const n = totalTage + 1;
    const w = new Float64Array(n), cum = new Float64Array(n + 1);
    for (let d = 0; d < n; d++) {
      const dt = new Date(basis.getFullYear(), basis.getMonth(), basis.getDate() + d);
      w[d] = istArbeitstag(fmtISO(dt), kalender) ? 1 : 0;
      cum[d + 1] = cum[d] + w[d];
    }
    const zuEinheit = (t: number) => {
      if (t <= 0) return t;
      if (t >= n) return cum[n] + (t - n);
      const d = Math.floor(t);
      return cum[d] + (t - d) * w[d];
    };
    const ausEinheit = (u: number) => {
      if (u <= 0) return u;
      if (u >= cum[n]) return n + (u - cum[n]);
      let lo = 0, hi = n - 1; // letzter Tag mit cum[d] <= u, dann zum nächsten sichtbaren Tag
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m] <= u) lo = m; else hi = m - 1; }
      while (lo < n - 1 && w[lo] === 0) lo++;
      return lo + Math.max(0, u - cum[lo]);
    };
    return { zuEinheit, ausEinheit };
  }, [freieTageAusblenden, minZeit, totalTage, kalender]);
  const achseRef = useRef(achse);
  achseRef.current = achse;
  const headerRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const nadelKopfRef = useRef<SVGGElement>(null);
  // Breite der senkrechten Scrollleiste der Task-Spalte — der Kopf rückt die Spalte "Objekte/Tage" um diese Breite ein,
  // damit Titel und Trennlinie genau über der Spalte der Zeilen stehen
  const [scrollbarBreite, setScrollbarBreite] = useState(0);
  useLayoutEffect(() => {
    const el = labelRef.current;
    const b = el ? el.offsetWidth - el.clientWidth - 1 : 0; // -1: Rahmen rechts
    if (b >= 0 && b !== scrollbarBreite) setScrollbarBreite(b);
  });
  const nadelKoerperRef = useRef<SVGGElement>(null);
  const sortedRef = useRef<Zeile[]>([]);
  useEffect(() => bindeListenScroll(labelRef.current), []); // gleiche erste Zeile wie in der Liste / im anderen Tab
  // Neue Selektion im Modell: ein Bauteil → verknüpften Task vertikal und horizontal zentrieren; mehrere → nach oben (Sortierung "Aktive")
  useSelektionFokus(selGuids, !!selektionFokus, guids => {
    const body = bodyRef.current, label = labelRef.current; if (!body || !label) return;
    if (guids.length > 1) {
      if (selektionFokus === "alle") { label.scrollTop = 0; body.scrollTop = 0; }
      return;
    }
    const idx = sortedRef.current.findIndex(e => e.task.objektGuids.includes(guids[0]));
    if (idx < 0) return;
    const t = sortedRef.current[idx].task;
    const top = Math.max(0, idx * ROW_H + ROW_H / 2 - body.clientHeight / 2);
    label.scrollTop = top; body.scrollTop = top;
    const sd = parseDateUniversal(t.start), ed = parseDateUniversal(t.end);
    if (sd && minDate) {
      const sT = Math.round((sd.getTime() - minDate.getTime()) / 86400000);
      const eT = ed ? Math.round((ed.getTime() - minDate.getTime()) / 86400000) + 1 : sT + 1;
      body.scrollLeft = Math.max(0, ((achseRef.current.zuEinheit(sT) + achseRef.current.zuEinheit(eT)) / 2) * pxRef.current - body.clientWidth / 2);
      if (headerRef.current) headerRef.current.scrollLeft = body.scrollLeft;
    }
  });
  useEffect(() => {
    const body = bodyRef.current, label = labelRef.current;
    if (!body || !label || !folgeIds?.length) return;
    const ids = new Set(folgeIds);
    const bereiche = sortedRef.current.flatMap((e, i) => (ids.has(e.task.id) ? [{ oben: i * ROW_H, unten: (i + 1) * ROW_H }] : []));
    const top = folgeScroll(body.scrollTop, body.clientHeight, bereiche);
    if (top !== body.scrollTop) { label.scrollTop = top; body.scrollTop = top; }
  }, [folgeIds]);
  // Projekt-App: der Gantt ist dort viel breiter als im Seitenpanel, darum eigener Zoom und breitere Namensspalte
  const gross = !!useGanttDock();
  const lsZoomKey = nsKey(gross ? LS_ZOOM + "-gross" : LS_ZOOM, projectId);
  const lsLabelWKey = nsKey(gross ? LS_LABEL_W + "-gross" : LS_LABEL_W, projectId);
  const [pxProTag, setPxProTag] = useState(() => { try { return Number(localStorage.getItem(lsZoomKey)) || 6; } catch { return 6; } });
  const [labelW, setLabelW] = useState(() => { try { return Number(localStorage.getItem(lsLabelWKey)) || (gross ? 300 : 140); } catch { return 140; } });
  const needleDrag = useRef(false);
  const scrollLock = useRef(false);
  const pxRef = useRef(pxProTag);
  useEffect(() => { pxRef.current = pxProTag; }, [pxProTag]);
  const initDone = useRef(false);
  const [calEdit, setCalEdit] = useState<{ taskId: string; field: "start" | "end"; value: string; x: number; y: number } | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [ganttCollapsed, setGanttCollapsed] = useState<Set<string>>(new Set());
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  // Vorgänger-Auswahl (Popover per Portal)
  const [predPickerTaskId, setPredPickerTaskId] = useState<string | null>(null);
  const [predPos, setPredPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [predInput, setPredInput] = useState("");
  const [lagInput, setLagInput] = useState("0");
  const [predListOffen, setPredListOffen] = useState(false);
  const predPopoverRef = useRef<HTMLDivElement>(null);
  const predDropdownRef = useRef<HTMLDivElement>(null);
  const { sichtbar: hinweisSichtbar, pos: hinweisPos, hinweisRef, melden } = useDoppelklickHinweis();

  useEffect(() => {
    if (!predPickerTaskId) return;
    const onDocMouseDown = (e: MouseEvent) => {
      // composedPath() statt e.target/contains(): eine Vorgänger-Auswahl entfernt die Dropdown-Liste
      // (und damit das geklickte Element) noch während desselben Klicks aus dem DOM — ein bereits
      // entferntes Element gilt bei contains() fälschlich als "außerhalb", was das Popover sofort schloss.
      const pfad = e.composedPath ? e.composedPath() : [];
      if (predPopoverRef.current && !pfad.includes(predPopoverRef.current)) setPredPickerTaskId(null);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [predPickerTaskId]);

  // Vorgänger-Popover nach dem Rendern an den Bildschirmrand klemmen, damit er nie abgeschnitten wird
  useLayoutEffect(() => {
    if (!predPickerTaskId) return;
    const el = predPopoverRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 4;
    let left = r.left, top = r.top;
    if (r.right > window.innerWidth - pad) left -= r.right - (window.innerWidth - pad);
    if (left < pad) left = pad;
    if (r.bottom > window.innerHeight - pad) top -= r.bottom - (window.innerHeight - pad);
    if (top < pad) top = pad;
    if (left !== r.left || top !== r.top) setPredPos({ left, top });
  }, [predPickerTaskId]);

  // Vorgänger-Liste beim Öffnen so scrollen, dass der bestehende bzw. naheliegende Vorgänger mittig sichtbar ist
  useLayoutEffect(() => {
    if (!predPickerTaskId || !predListOffen) return;
    const container = predDropdownRef.current;
    const task = tasks.find(t => t.id === predPickerTaskId);
    if (!container || !task) return;
    const nummernLokal = berechneNummern(tasks);
    let zielId = task.predecessorId;
    if (!zielId) {
      const eigeneNr = Number(nummernLokal.get(task.id));
      if (!isNaN(eigeneNr)) {
        const kandidat = gueltigeVorgaenger(tasks, task.id).find(c => Number(nummernLokal.get(c.id)) === eigeneNr - 1);
        zielId = kandidat?.id;
      }
    }
    if (!zielId) return;
    const el = container.querySelector(`[data-cid="${zielId}"]`) as HTMLElement | null;
    if (el) container.scrollTop = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
  }, [predPickerTaskId, predListOffen, tasks]);

  function oeffnePredPicker(t: Task, e: React.MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const POPOVER_W = 190;
    setPredPos({ top: r.bottom + 2, left: Math.min(r.right - POPOVER_W, window.innerWidth - POPOVER_W - 4) });
    setPredPickerTaskId(t.id);
    // Wartetage im Feld (nicht als +n im Text), damit sie beim erneuten Öffnen dort stehen und eine Änderung wirkt
    const eingabe = vorgaengerEingabe(t, nummern);
    setPredInput(eingabe.text);
    setLagInput(String(eingabe.lag));
    // Bei bereits gesetztem Vorgänger gleich Wartetage zeigen statt der Liste (nur bei neuer Auswahl automatisch aufklappen)
    setPredListOffen(!t.predecessorId);
  }

  useEffect(() => { lsSet(lsLabelWKey, String(labelW)); }, [lsLabelWKey, labelW]);
  useEffect(() => { lsSet(lsZoomKey, String(pxProTag)); }, [lsZoomKey, pxProTag]);

  // Drag safety: reset wenn abgebrochen
  useEffect(() => {
    if (dragIdx === null) return;
    const reset = () => { setDragIdx(null); setDropIdx(null); };
    window.addEventListener("dragend", reset);
    window.addEventListener("mouseup", reset);
    return () => { window.removeEventListener("dragend", reset); window.removeEventListener("mouseup", reset); };
  }, [dragIdx]);

  // Initial zoom nur wenn kein gespeicherter Wert
  useEffect(() => {
    if (initDone.current) return; initDone.current = true;
    const saved = Number(lsGet(lsZoomKey));
    if (saved > 0) { setPxProTag(saved); return; }
    if (!bodyRef.current || totalTage <= 0) return;
    setPxProTag(Math.max(MIN_PX, Math.min(10, bodyRef.current.clientWidth / totalTage)));
  }, [totalTage]);

  // Wheel + Strg = Zoom zum Mauszeiger (wie Google Maps); ohne Strg scrollt das Mausrad
  // vertikal in festen Zeilen-Schritten (ROW_H), statt in großen, browserabhängigen
  // Pixel-Sprüngen, damit pro Rad-Tick jeweils genau eine Zeile hinzukommt.
  useEffect(() => {
    const el = bodyRef.current; if (!el) return;
    const handler = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        scrollLock.current = true;
        const rect = el.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const curPx = pxRef.current;
        const dayAtCursor = (el.scrollLeft + mouseX) / curPx;
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        const newPx = Math.max(MIN_PX, Math.min(MAX_PX, curPx * factor));
        pxRef.current = newPx;
        setPxProTag(newPx);
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, dayAtCursor * newPx - mouseX);
          if (headerRef.current) headerRef.current.scrollLeft = el.scrollLeft;
          setTimeout(() => { scrollLock.current = false; }, 100);
        });
        return;
      }
      if (e.deltaY !== 0 && e.deltaX === 0) {
        e.preventDefault();
        el.scrollTop += (e.deltaY > 0 ? 1 : -1) * ROW_H;
      }
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => el.removeEventListener("wheel", handler);
  }, []);

  // Zoom-Buttons: wie Mausrad-Zoom, aber zentriert auf die Mitte des sichtbaren Ausschnitts
  const zoomBy = useCallback((factor: number) => {
    const el = bodyRef.current; if (!el) return;
    scrollLock.current = true;
    const centerX = el.clientWidth / 2;
    const curPx = pxRef.current;
    const dayAtCenter = (el.scrollLeft + centerX) / curPx;
    const newPx = Math.max(MIN_PX, Math.min(MAX_PX, curPx * factor));
    pxRef.current = newPx;
    setPxProTag(newPx);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, dayAtCenter * newPx - centerX);
      if (headerRef.current) headerRef.current.scrollLeft = el.scrollLeft;
      setTimeout(() => { scrollLock.current = false; }, 100);
    });
  }, []);

  // Nadel beim Abspielen: Position pro Frame direkt setzen (ganze Pixel → kein Flimmern durch Teilpixel-Kanten).
  // Das Layout-Effect ohne Abhängigkeiten stellt nach jedem React-Render (z.B. bei Tageswechsel) sofort wieder die
  // aktuelle Position her, noch bevor gezeichnet wird — so springt die Nadel nie kurz zurück.
  const setzeNadel = useCallback(() => {
    if (!tagRef) return;
    const t = `translate(${Math.round(achseRef.current.zuEinheit(tagRef.current + vorlaufRef.current) * pxRef.current)},0)`;
    nadelKopfRef.current?.setAttribute("transform", t);
    nadelKoerperRef.current?.setAttribute("transform", t);
  }, [tagRef]);
  useLayoutEffect(() => { if (laeuft && tagRef) setzeNadel(); });
  useEffect(() => {
    if (!laeuft || !tagRef) return;
    let id = 0;
    // sichtbaren Bereich mitführen, sobald die Nadel ihn verlässt (wie das Zentrieren unten, aber ohne React-Rendern je Tag)
    const mitfuehren = () => {
      const el = bodyRef.current; if (!el || scrollLock.current) return;
      const x = achseRef.current.zuEinheit(tagRef.current + vorlaufRef.current) * pxRef.current, rand = el.clientWidth * 0.15;
      if (x >= el.scrollLeft + rand && x <= el.scrollLeft + el.clientWidth - rand) return;
      el.scrollLeft = Math.max(0, x - el.clientWidth / 2);
      if (headerRef.current) headerRef.current.scrollLeft = el.scrollLeft;
    };
    const schleife = () => { setzeNadel(); mitfuehren(); id = requestAnimationFrame(schleife); };
    id = requestAnimationFrame(schleife);
    return () => cancelAnimationFrame(id);
  }, [laeuft, tagRef, setzeNadel]);

  // Needle centering — nur wenn die Nadel den sichtbaren Bereich verlässt (nicht bei jedem
  // Frame während des Abspielens neu zentrieren, sonst zittert die Ansicht)
  const lastCentered = useRef(-999);
  useEffect(() => {
    if (scrollLock.current) return;
    if (currentTag < 0) return;
    if (currentTag === lastCentered.current) return;
    const el = bodyRef.current; if (!el || !minDate || totalTage <= 0) return;
    const nadelX = achse.zuEinheit(currentTag) * pxProTag;
    const rand = el.clientWidth * 0.15;
    if (nadelX >= el.scrollLeft + rand && nadelX <= el.scrollLeft + el.clientWidth - rand) return;
    lastCentered.current = currentTag;
    el.scrollLeft = Math.max(0, nadelX - el.clientWidth / 2);
    if (headerRef.current) headerRef.current.scrollLeft = el.scrollLeft;
  }, [currentTag]);

  const syncScroll = useCallback(() => {
    const b = bodyRef.current, h = headerRef.current, l = labelRef.current;
    if (b && h) h.scrollLeft = b.scrollLeft;
    if (b && l) l.scrollTop = b.scrollTop;
  }, []);

  // Gleiche Zeilen-weise Scroll-Schrittweite wie im Chart-Body, wenn über der Label-Spalte gescrollt wird
  useEffect(() => {
    const el = labelRef.current; if (!el) return;
    const handler = (e: WheelEvent) => {
      if (e.deltaY === 0 || e.deltaX !== 0) return;
      e.preventDefault();
      el.scrollTop += (e.deltaY > 0 ? 1 : -1) * ROW_H;
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => el.removeEventListener("wheel", handler);
  }, []);

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sw = labelW;
    const onMove = (ev: MouseEvent) => setLabelW(Math.max(60, sw + ev.clientX - sx));
    const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
    document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onUp);
  }, [labelW]);

  const startBarDrag = useCallback((e: React.MouseEvent, taskId: string, mode: "start" | "end" | "move", task: Task) => {
    if (!editable || !minDate || !onDateChange) return;
    e.preventDefault(); e.stopPropagation(); scrollLock.current = true;
    setEditingTaskId(taskId);
    const aktion = `balken-${crypto.randomUUID()}`;
    // Positionen in Tagen ab minDate (mit Tagesanteil: Arbeitsbeginn = 0, Mittag = 0.5, Arbeitsende = 1, siehe tagesAnteil)
    const tagIdx = (iso: string) => { const d = parseDateUniversal(iso); return d ? Math.round((d.getTime() - minDate.getTime()) / 86400000) : 0; };
    const S = startZeitpunkt(task), E = endZeitpunkt(task);
    const sx = e.clientX, oS = tagIdx(S.datum) + tagesAnteil(S.min), oE = tagIdx(E.datum) + tagesAnteil(E.min);
    const dauerMin = arbeitsMinutenZwischen(S, E, kalender);
    const schritt = schrittTage(zeiteinheit); // Raster: ganze Tage, halbe Tage oder Stunden
    const zuZeitpunkt = (n: number, art: "start" | "ende") => {
      let tag = Math.floor(n + 1e-9), anteil = n - tag;
      if (art === "ende" && anteil < 1e-9) { tag -= 1; anteil = 1; } // Ende genau an der Tagesgrenze = Abend des Vortags
      const d = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate() + tag);
      // auf die wählbaren Uhrzeiten der Zeiteinheit einrasten (Halbtage: Beginn/Mittag/Ende, Uhrzeit: volle Stunden)
      return { datum: fmtISO(d), min: rasteUhrzeit(uhrzeitAusTagesAnteil(anteil, art), art, zeiteinheit) };
    };
    const onMove = (ev: MouseEvent) => {
      // Mausweg in Achsen-Einheiten → Tage (eingeklappte freie Tage werden übersprungen)
      const A = achseRef.current;
      const dd = Math.round((A.ausEinheit(A.zuEinheit(oS) + (ev.clientX - sx) / pxProTag) - oS) / schritt) * schritt;
      let nS = oS, nE = oE;
      if (mode === "start") { nS = Math.max(0, oS + dd); if (nS > nE - schritt) nS = nE - schritt; }
      else if (mode === "end") { nE = Math.max(nS + schritt, oE + dd); }
      else { nS = Math.max(0, oS + dd); }
      // Start und Ende nur in der Arbeitszeit an Arbeitstagen; beim Verschieben bleibt die Dauer in ARBEITSZEIT erhalten
      const s = naechsteArbeitszeit(zuZeitpunkt(nS, "start"), kalender);
      let en = mode === "move" ? endeAusArbeitsMinuten(s, dauerMin, kalender) : letzteArbeitszeit(zuZeitpunkt(nE, "ende"), kalender);
      if (vergleicheZeitpunkte(en, s) <= 0) en = endeAusArbeitsMinuten(s, schrittMinuten(zeiteinheit), kalender);
      const f = zeitFelder(s, en);
      onDateChange(taskId, f.start, f.end, f.startZeit, f.endZeit, aktion);
    };
    const onUp = () => { setEditingTaskId(null); setTimeout(() => { scrollLock.current = false; }, 200); document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
    document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onUp);
  }, [editable, minDate, pxProTag, onDateChange, kalender, zeiteinheit]);

  // Klick ins Leere → Nadel setzen + zentrieren
  const handleChartClick = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    if (needleDrag.current) return;
    const el = bodyRef.current; if (!el) return;
    const x = e.clientX - el.getBoundingClientRect().left + el.scrollLeft;
    const tag = Math.max(0, Math.min(totalTage, Math.round(achseRef.current.ausEinheit(x / pxRef.current))));
    onNadelClick(tag);
    onSliderChange(tag);
  }, [totalTage, onNadelClick, onSliderChange]);

  // Nadel-Drag → verschieben + Chart scrollt mit
  const startNeedleDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    needleDrag.current = true; scrollLock.current = true;
    const el = bodyRef.current; if (!el) return;
    const onMove = (ev: MouseEvent) => {
      if (!needleDrag.current || !el) return;
      const tag = Math.max(0, Math.min(totalTage, Math.round(achseRef.current.ausEinheit((ev.clientX - el.getBoundingClientRect().left + el.scrollLeft) / pxRef.current))));
      onNadelClick(tag);
      onSliderChange(tag);
    };
    const onUp = () => {
      needleDrag.current = false;
      setTimeout(() => { scrollLock.current = false; }, 300);
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [totalTage, onNadelClick, onSliderChange]);

  // Muss vor dem frühen return stehen — Hooks dürfen nicht bedingt aufgerufen werden (React würde
  // sonst bei einem Wechsel zwischen "keine Tasks" und "Tasks vorhanden" mit unterschiedlicher
  // Hook-Anzahl pro Render abstürzen).
  const nummern = useMemo(() => berechneNummern(tasks), [tasks]);

  if (!minDate || totalTage <= 0 || tasks.length === 0) return <div style={{ padding: 12, fontSize: 11, color: "#8a9baa", textAlign: "center" }}>Keine Tasks</div>;

  // Sortierung
  let allSorted = tasks.map((t, i) => ({ task: t, origIdx: i }));
  const istSuche = suchQuery.trim().length > 0;
  if (istSuche) {
    allSorted = sucheSortiereTasks(allSorted, e => e.task, suchQuery);
  } else if (taskSort === "datum") allSorted.sort((a, b) => { const sa = parseDateUniversal(a.task.start)?.getTime() ?? 0, sb = parseDateUniversal(b.task.start)?.getTime() ?? 0; return sa !== sb ? sa - sb : (parseDateUniversal(a.task.end)?.getTime() ?? sa) - (parseDateUniversal(b.task.end)?.getTime() ?? sb); });
  else if (taskSort === "aktiv") allSorted.sort((a, b) => { const aH = selGuids?.size && a.task.objektGuids.some(g => selGuids.has(g)) ? 1 : 0; return (selGuids?.size && b.task.objektGuids.some(g => selGuids.has(g)) ? 1 : 0) - aH; });
  else if (taskSort === "name") allSorted.sort((a, b) => a.task.name.localeCompare(b.task.name, "de"));
  else if (taskSort === "nummer") { const ex = (s: string) => { const m = s.match(/\d+/g); return m ? parseInt(m[m.length - 1], 10) : Infinity; }; allSorted.sort((a, b) => { const na = ex(a.task.name), nb = ex(b.task.name); return na !== nb ? na - nb : a.task.name.localeCompare(b.task.name, "de"); }); }

  // Collapse-Filter: Kinder eingeklappter Gruppen ausblenden — bei aktiver Suche übersprungen,
  // damit Treffer aus eingeklappten Gruppen trotzdem angezeigt werden
  const sichtbar: Zeile[] = istSuche ? allSorted : allSorted.filter(({ origIdx }) => {
    let level = getOutlineLevel(tasks[origIdx]);
    for (let p = origIdx - 1; p >= 0; p--) {
      const pLevel = getOutlineLevel(tasks[p]);
      if (pLevel < level) {
        if (ganttCollapsed.has(tasks[p].id)) return false;
        level = pLevel;
      }
    }
    return true;
  });
  // Entfallene Tasks des Basisplans als eigene Zeilen (origIdx −1, nur Anzeige) — nur in der Gantt-Reihenfolge ohne Suche
  const entfallen = !istSuche && (taskSort ?? "gantt") === "gantt" ? (basisplanZeilen ?? []).filter(z => z.art === "entfallen" && !(z.gruppen ?? []).some(g => ganttCollapsed.has(g))) : [];
  const sorted = entfallen.length === 0 ? sichtbar : (() => {
    const nachId = new Map<string | null, Zeile[]>();
    for (const z of entfallen) {
      const zeile: Zeile = { task: { id: `entfallen-${z.id}`, name: z.name, start: "", end: "", typ: "neubau", objektGuids: [], outlineLevel: z.ebene }, origIdx: -1, entfallen: z };
      const l = nachId.get(z.nach ?? null);
      if (l) l.push(zeile); else nachId.set(z.nach ?? null, [zeile]);
    }
    const ids = new Set(sichtbar.map(z => z.task.id));
    const ohneAnker = [...nachId].flatMap(([id, l]) => id !== null && !ids.has(id) ? l : []); // z.B. letzte Gruppe eingeklappt → ans Ende
    return [...(nachId.get(null) ?? []), ...sichtbar.flatMap(z => [z, ...(nachId.get(z.task.id) ?? [])]), ...ohneAnker];
  })();
  /** Ablegen beim Ziehen: Zeile → Stelle in tasks (entfallene Zeilen zählen zur nächsten echten) */
  const zeileZuIndex = (row: number) => { for (let i = row; i < sorted.length; i++) if (sorted[i].origIdx >= 0) return sorted[i].origIdx; return tasks.length; };
  sortedRef.current = sorted;
  const zusatzW = (basisplanZeilen ? ABW_W : 0) + (fortschritt ? FERTIG_W : 0); // Zusatzspalten neben dem Namen
  // Mit Basisplan rücken die Balken etwas nach oben und werden niedriger, darunter liegt der graue Soll-Balken
  const hub = basisplanZeilen ? 3.5 : 0, balkenH = basisplanZeilen ? 15 : ROW_H - 10;

  const X = (t: number) => achse.zuEinheit(t) * pxProTag; // Tag → x
  const chartW = Math.max(X(totalTage + 1), 200); // +1: der letzte Tag wird als ganzer Tag gezeichnet
  const bodyH = sorted.length * ROW_H;
  const longDates = pxProTag >= 8;

  // Zoom-Stufen: welche Details zeigen?
  const showWeekLines = pxProTag >= 1.5;    // Wochen-Trennlinien
  const showKW = pxProTag >= 5;             // Kalenderwochen
  const showDayLines = pxProTag >= 10;      // Tages-Trennlinien
  const showDayNums = pxProTag >= 15;       // Tageszahlen

  // Alle Tage pre-compute
  const allDays: { x: number; w: number; date: Date; dow: number }[] = [];
  for (let d = 0; d <= totalTage; d++) {
    // Kalendertag d ab minDate — nicht "+ d × 24 h": nach der Zeitumstellung (z.B. 25.10.) landet das sonst auf 23:00 des Vortags (Tag doppelt, Schattierung verschoben)
    const dt = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate() + d);
    const x = X(d);
    allDays.push({ x, w: X(d + 1) - x, date: dt, dow: dt.getDay() });
  }

  // Arbeitsfreie Tage (Wochenenden + Feiertage + Ferien aus dem Kalender)
  const weekendBands: { x: number; w: number }[] = [];
  for (const day of allDays) {
    if (day.w > 0 && !istArbeitstag(fmtISO(day.date), kalender)) weekendBands.push({ x: day.x, w: day.w });
  }

  // Monats-Marker
  const rawM: { x: number; m: number; y: number }[] = [];
  for (const day of allDays) { if (day.date.getDate() === 1) rawM.push({ x: day.x, m: day.date.getMonth(), y: day.date.getFullYear() }); }
  if (rawM.length === 0 || rawM[0].x > 20) rawM.unshift({ x: 0, m: minDate.getMonth(), y: minDate.getFullYear() });

  let labelMode: "full" | "short" | "year" = "full";
  if (rawM.length > 1) { const avg = rawM.reduce((s, m, i) => i > 0 ? s + (m.x - rawM[i-1].x) : s, 0) / (rawM.length - 1); if (avg < 22) labelMode = "year"; else if (avg < 48) labelMode = "short"; }

  let hLabels: { x: number; label: string }[] = [];
  if (labelMode === "year") { let ly = -1; for (const m of rawM) { if (m.y !== ly) { hLabels.push({ x: m.x, label: String(m.y) }); ly = m.y; } } }
  else if (labelMode === "short") hLabels = rawM.map(m => ({ x: m.x, label: `${MONAT_KURZ[m.m]} ${String(m.y).slice(2)}` }));
  else hLabels = rawM.map(m => ({ x: m.x, label: `${MONAT_VOLL[m.m]} ${String(m.y).slice(2)}` }));
  if (hLabels.length === 0) hLabels.push({ x: 0, label: `${MONAT_VOLL[minDate.getMonth()]} ${String(minDate.getFullYear()).slice(2)}` });

  // KW-Marker (Montage)
  const kwMarkers: { x: number; label: string }[] = [];
  if (showKW && !showDayNums) {
    for (const day of allDays) {
      if (day.dow === 1) kwMarkers.push({ x: day.x, label: `KW ${getKW(day.date)}` });
    }
  }

  // Tages-Nummern
  const dayNums: { x: number; label: string }[] = [];
  if (showDayNums) {
    for (const day of allDays) { if (day.w > 0 && day.date.getDate() !== 1) dayNums.push({ x: day.x + day.w / 2, label: `${day.date.getDate()}` }); }
  }

  // Wochen-Trennlinien (So→Mo)
  const weekLines: number[] = [];
  if (showWeekLines) { for (const day of allDays) { if (day.dow === 1) weekLines.push(day.x); } }

  // Tages-Trennlinien
  const dayLines: number[] = [];
  if (showDayLines) { for (const day of allDays) { if (day.w > 0 && day.date.getDate() !== 1 && day.dow !== 1) dayLines.push(day.x); } }

  const sollBalken = (z: BasisplanZeile | undefined, y: number) => {
    const s = z?.soll && parseDateUniversal(z.soll.start), e = z?.soll && parseDateUniversal(z.soll.end);
    if (!z?.soll || !s || !e) return null;
    const x = X(tageZwischen(minDate, s) + tagesAnteil(zeitZuMin(z.soll.startZeit, ARBEITSBEGINN_MIN)));
    const x2 = X(tageZwischen(minDate, e) + tagesAnteil(zeitZuMin(z.soll.endZeit, ARBEITSENDE_MIN)));
    return <rect x={x} y={y + ROW_H - 7} width={Math.max(x2 - x, 3)} height={4} rx={1} fill={BASISPLAN_FARBE} style={{ pointerEvents: "none" }} />;
  };
  const basisTip = (id: string) => {
    const z = basisNachId.get(id), s = z?.soll && parseDateUniversal(z.soll.start), e = z?.soll && parseDateUniversal(z.soll.end);
    if (!z) return "";
    return s && e ? `\nGemerkter Plan ${fmtDMY(s)} – ${fmtDMY(e)}${z.abw !== null ? ` · Ende ${abwText(z)} Arbeitstage` : ""}` : z.art === "neu" ? "\nNicht im gemerkten Plan (neu)" : "";
  };
  /** Fortschritts-Band: Anteil der gezeichneten Breite, über die Balkenstücke hinweg */
  const fertigStuecke = (stuecke: { x: number; w: number }[], id: string) => {
    const f = fortschritt?.get(id);
    let rest = f && f.alle ? stuecke.reduce((a, s) => a + s.w, 0) * f.fertig / f.alle : 0;
    return stuecke.flatMap(s => { const w = Math.min(s.w, rest); rest -= w; return w > 0 ? [{ x: s.x, w }] : []; });
  };
  const fertigTip = (id: string) => {
    const f = fortschritt?.get(id);
    return f ? `\nFertig: ${f.fertig} von ${f.alle} (${prozent(f)} %)` : "";
  };

  const nadelX = X(currentTag);
  // Beim Abspielen setzt React die Nadel nur einmal (translate 0); die Position schreibt die rAF-Schleife unten direkt ins DOM
  const imperativ = !!laeuft && !!tagRef;
  const containerH = height ?? 350;

  return (
    <div style={{ display: "flex", flexDirection: "column", border: "1px solid #d4dce4", background: "#fff", height: containerH, overflow: "hidden", position: "relative" }}>
      {/* HEADER */}
      <div style={{ display: "flex", flexShrink: 0 }}>
        <div style={{ width: labelW + zusatzW, flexShrink: 0, height: HEAD_H, background: "#f5f7f9", borderBottom: "1px solid #d4dce4", borderRight: "1px solid #d4dce4", display: "flex", alignItems: "center", padding: "0 6px", position: "relative" }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: "#555" }}>Task</span>
          {fortschritt && <span title="Anteil der fertig gemeldeten Bauteile (Tab Baufortschritt)" style={{ marginLeft: "auto", fontSize: 10, color: "#5b6b79", width: FERTIG_W, textAlign: "right", paddingRight: 4, boxSizing: "border-box" }}>Fertig</span>}
          {basisplanZeilen && <span title="Abweichung zum gemerkten Plan: Ende später (+) oder früher (−), in Arbeitstagen" style={{ marginLeft: fortschritt ? 0 : "auto", fontSize: 10, color: "#5b6b79", width: ABW_W, textAlign: "right", paddingRight: 4, boxSizing: "border-box" }}>Abw.</span>}
          <span style={{ marginLeft: basisplanZeilen || fortschritt ? 0 : "auto", fontSize: 10, color: "#8a9baa", width: 46, boxSizing: "border-box", alignSelf: "stretch", display: "flex", alignItems: "center", justifyContent: "flex-end", borderLeft: "1px solid #e4e8ec", marginRight: scrollbarBreite - 2 }}>{showObjektCount ? "Objekte" : "Dauer"}</span>
          <div onMouseDown={startResize} style={{ position: "absolute", top: 0, right: -3, width: 6, height: "100%", cursor: "col-resize", zIndex: 5 }} />
        </div>
        <div ref={headerRef} style={{ flex: 1, height: HEAD_H, overflow: "hidden", background: "#f5f7f9", borderBottom: "1px solid #d4dce4" }}>
          <svg width={chartW} height={HEAD_H} style={{ display: "block" }}>
            {/* Wochenend-Hintergrund im Header */}
            {weekendBands.map((b, i) => <rect key={`weh${i}`} x={b.x} y={0} width={b.w} height={HEAD_H} fill={WE_BG} />)}
            {/* Monats-Labels */}
            {hLabels.map((m, i) => (<g key={`h${i}`}><line x1={m.x} y1={0} x2={m.x} y2={HEAD_H} stroke="#aab4bd" strokeWidth={1.4} /><text x={m.x + 4} y={14} fontSize={11} fontWeight={600} fill="#555">{m.label}</text></g>))}
            {/* KW-Labels */}
            {kwMarkers.map((m, i) => <text key={`kw${i}`} x={m.x + 2} y={27} fontSize={9} fill="#8a9baa">{m.label}</text>)}
            {/* Tages-Nummern */}
            {dayNums.map((m, i) => <text key={`dn${i}`} x={m.x} y={28} fontSize={10} fill="#888" textAnchor="middle">{m.label}</text>)}
            {/* Nadel-Dreieck */}
            {currentTag >= 0 && <g ref={nadelKopfRef} transform={`translate(${imperativ ? 0 : nadelX},0)`}><polygon points={`-5,${HEAD_H} 5,${HEAD_H} 0,${HEAD_H-6}`} fill={nadelStil === "ghost" ? "#EAB308" : "#e63946"} /></g>}
          </svg>
        </div>
      </div>

      {/* BODY */}
      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        <div ref={labelRef} style={{ width: labelW + zusatzW, flexShrink: 0, overflowY: "auto", overflowX: "hidden", borderRight: "1px solid #d4dce4", position: "relative" }}
          onScroll={() => { const l = labelRef.current, b = bodyRef.current; if (l && b) b.scrollTop = l.scrollTop; }}
          onDragOver={e => {
            if (dragIdx === null) return;
            e.preventDefault();
            const rect = labelRef.current?.getBoundingClientRect();
            if (!rect) return;
            const y = e.clientY - rect.top + (labelRef.current?.scrollTop ?? 0);
            const rowIdx = Math.min(sorted.length, Math.max(0, Math.round(y / ROW_H)));
            const origI = zeileZuIndex(rowIdx);
            setDropIdx(origI);
          }}
          onDrop={e => {
            e.preventDefault();
            if (dragIdx !== null && dropIdx !== null && onTaskReorder) onTaskReorder(dragIdx, dropIdx);
            setDragIdx(null); setDropIdx(null);
          }}>
          <div style={{ height: bodyH }}>
            {sorted.map(({ task: t, origIdx, entfallen: weg }, i) => {
              if (weg) return (
                <div key={t.id} title={`${t.name}\nIm gemerkten Plan, heute entfallen`}
                  style={{ height: ROW_H, display: "flex", alignItems: "center", padding: "0 4px", borderBottom: "1px solid #eef1f4", background: i % 2 === 0 ? "#fafbfc" : "#fff", color: "#5b6b79", fontSize: 12 }}>
                  <span style={{ width: (getOutlineLevel(t) - 1) * 12 + 17, flexShrink: 1, minWidth: 0 }} />
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</span>
                  <span style={{ flexShrink: 0, fontSize: 11 }}>entfallen</span>
                </div>
              );
              const sd = parseDateUniversal(t.start), ed = parseDateUniversal(t.end);
              const dauer = t.meilenstein ? "◆" : sd && ed ? fmtDauer(dauerTage(t, kalender), zeiteinheit) : "1d";
              const isSel = selectedIds.includes(t.id);
              const hasSel = selGuids?.size ? t.objektGuids.some(g => selGuids!.has(g)) : false;
              const isEditing = editingTaskId === t.id || calEdit?.taskId === t.id;
              const isGrp = t.isGroup || istGruppe(tasks, origIdx);
              const gDaten = isGrp ? gruppenDaten(tasks, origIdx, kalender) : null;
              const level = getOutlineLevel(t);
              const indent = (level - 1) * 12;
              const maxC = Math.max(4, Math.floor((labelW - 55 - indent) / 7));
              const lbl = t.name.length > maxC ? t.name.slice(0, maxC - 1) + "…" : t.name;
              const isDropTarget = dropIdx === origIdx;
              const istHover = hoverIdx === i;
              const canDrag = editable && (taskSort === "gantt" || taskSort === "aktiv");
              const collapsed = ganttCollapsed.has(t.id);
              const prevSelected = i > 0 && selectedIds.includes(sorted[i - 1]?.task.id);
              const showDropLine = isDropTarget && dragIdx !== null && dragIdx !== origIdx && !(isSel && prevSelected);
              return (
                <div key={t.id}>
                  {showDropLine && (
                    <div style={{ height: 2, background: "#2d7dbd", margin: "0 4px" }} />
                  )}
                  <div
                    data-taskid={t.id}
                    onMouseDown={(e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault(); }}
                    onClick={(e) => { if (e.detail > 1) return; onTaskClick?.(origIdx, { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }); }} // 2. Klick eines Doppelklicks (Umbenennen) ändert die Auswahl nicht
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(null)}
                    style={{
                      height: ROW_H, display: "flex", alignItems: "center", padding: "0 4px", cursor: "pointer", borderBottom: "1px solid #eef1f4",
                      background: isGrp && isDropTarget && dragIdx !== null ? "#dbeafe" : isEditing ? "#FFF8E1" : isSel ? "#e8f0fe" : hasSel ? "#f0f0f0" : istHover ? "var(--tc-bg-hover)" : i % 2 === 0 ? "#fafbfc" : "#fff",
                      opacity: dragIdx !== null && selectedIds.includes(t.id) ? 0.4 : 1,
                    }}>
                    {/* Einrückung als schrumpfbarer Abstand (statt paddingLeft): bei schmaler Spalte rücken die Icons in eine
                        Flucht, statt Nummer und Tage-Spalte je nach Ebene über den Rand zu schieben */}
                    <span style={{ width: indent, flexShrink: 1, minWidth: 0 }} />
                    {/* Typ-Punkt/Auf-Zuklapp-Dreieck — beim Hover bzw. während des Ziehens vom Drag-Handle überblendet */}
                    <span style={{ width: 12, height: 12, flexShrink: 0, marginRight: 5, display: "flex", alignItems: "center", justifyContent: "center" }}>
                      {canDrag && (dragIdx === origIdx || (istHover && dragIdx === null)) ? (
                        <span
                          draggable
                          onDragStart={e => { setDragIdx(origIdx); e.dataTransfer.effectAllowed = "move"; }}
                          onDragEnd={() => { setDragIdx(null); setDropIdx(null); }}
                          onClick={e => { e.stopPropagation(); if (isGrp) setGanttCollapsed(s => { const n = new Set(s); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n; }); }}
                          style={{ cursor: "grab", color: "#8a9baa", fontSize: 13, userSelect: "none" }}
                          title="Ziehen zum Verschieben"
                        >☰</span>
                      ) : isGrp ? (
                        <span onClick={e => { e.stopPropagation(); setGanttCollapsed(s => { const n = new Set(s); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n; }); }}
                          style={{ display: "inline-block", transform: `scaleX(1.6) rotate(${collapsed ? -90 : 0}deg)`, transition: "transform .15s", fontSize: 9, cursor: "pointer", color: "#555" }}>▼</span>
                      ) : (
                        <span style={{ width: 6, height: 6, borderRadius: "50%", background: isEditing ? "#FF9800" : FARBEN[t.typ] || "#6cc07a" }} />
                      )}
                    </span>
                    {editable && renameId === t.id ? (
                      <input autoFocus value={renameVal}
                        onChange={e => setRenameVal(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter" && renameVal.trim()) { onTaskRename?.(t.id, renameVal.trim()); setRenameId(null); } if (e.key === "Escape") setRenameId(null); }}
                        onBlur={() => { if (renameVal.trim()) onTaskRename?.(t.id, renameVal.trim()); setRenameId(null); }}
                        onClick={e => e.stopPropagation()}
                        style={{ flex: 1, fontSize: 11, padding: "0 2px", border: "1px solid #2d7dbd", outline: "none", fontFamily: "inherit", minWidth: 0, fontWeight: isGrp ? 700 : 400 }} />
                    ) : (
                      <span
                        onDoubleClick={editable ? (e) => { e.stopPropagation(); setRenameId(t.id); setRenameVal(t.name); } : undefined}
                        style={{ flex: 1, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: editable ? "text" : "default", color: isEditing ? "#E65100" : isSel ? "#2d7dbd" : "#333", fontWeight: isEditing || isSel || isGrp ? 600 : 400 }}>{lbl}</span>
                    )}
                    <span style={{ flexShrink: 0, fontSize: 10, marginRight: 8, width: 56, overflow: "hidden", whiteSpace: "nowrap", textAlign: "right", cursor: editable ? "pointer" : "default" }}
                      onClick={e => { e.stopPropagation(); if (editable) oeffnePredPicker(t, e); else melden(`pred-${t.id}`, e.clientX, e.clientY); }}
                      title="Vorgänger festlegen">
                      <span style={{ fontWeight: 500, color: "#666" }}>
                        {nummern.get(t.id) ?? ""}
                      </span>
                      {t.predecessorId && (() => {
                        const mehrere = vorgaengerListe(t).length > 1;
                        const m = mehrere ? massgebenderVorgaenger(tasks, t, kalender) : t.predecessorId;
                        return <span style={{ color: automatischeVorgaenger(t).has(m ?? "") ? VORGAENGER_FARBE.automatisch : VORGAENGER_FARBE.manuell, fontStyle: "italic" }} title={vorgaengerTitel(t, nummern)}> | {nummern.get(m ?? "") ?? "?"}{mehrere ? "+" : ""}</span>;
                      })()}
                      {predPickerTaskId === t.id && (() => {
                        const predUebernehmen = () => {
                          // "26, 27+2" — mehrere Vorgänger mit Komma, je eigene Wartetage als +n (sonst gilt das Feld Wartetage)
                          const { liste, unbekannt } = parseVorgaengerText(predInput, gueltigeVorgaenger(tasks, t.id), nummern, parseWartetage(lagInput));
                          if (unbekannt.length) alert(`Nicht übernommen: ${unbekannt.join(", ")} — unbekannte Nummer oder Zirkelbezug (der Task hängt bereits von diesem ab).`);
                          if (liste.length || !predInput.trim()) onSetPredecessor?.(t.id, liste);
                          setPredPickerTaskId(null);
                        };
                        return createPortal(
                        <div ref={predPopoverRef}
                          style={{ position: "fixed", top: predPos.top, left: predPos.left, zIndex: 1000, background: "#fff",
                            border: "1px solid #d4dce4", boxShadow: "0 2px 8px rgba(0,0,0,.12)", padding: 8, width: 190, fontWeight: 400, fontSize: 11 }}
                          onClick={e => e.stopPropagation()}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); predUebernehmen(); } }}>
                          <div style={{ position: "relative" }}>
                            {(() => { const n = vorgaengerZiele(tasks, selectedIds, t.id).length; return n > 1 ? <div style={{ fontSize: 10, fontWeight: 600, color: "#2d7dbd", marginBottom: 4 }}>Gilt für {n} markierte {istGruppe(tasks, tasks.findIndex(x => x.id === t.id)) ? "Gruppen" : "Tasks"}</div> : null; })()}
                            <div style={{ fontSize: 9, color: "#8a9baa", marginBottom: 2 }}>Vorgänger — mehrere mit Komma, z.B. 26, 27+2</div>
                            <input className="ac-input" style={{ fontSize: 11, padding: "3px 6px", width: "100%" }}
                              placeholder="— kein Vorgänger —"
                              value={predInput}
                              onFocus={() => setPredListOffen(true)}
                              onChange={e => { setPredInput(e.target.value); setPredListOffen(true); }} />
                            {predListOffen && (
                              <div className="ac-dropdown" ref={predDropdownRef} style={{ maxHeight: 120 }}>
                                {vorgaengerKandidaten(tasks, t.id)
                                  .filter(c => {
                                    const lbl = nummern.get(c.id) ?? "";
                                    const tok = letzterVorgaengerEintrag(predInput).toLowerCase();
                                    return !tok || lbl.toLowerCase().startsWith(tok) || c.name.toLowerCase().includes(tok);
                                  })
                                  .map(c => (
                                    <div key={c.id} data-cid={c.id} className="ac-item"
                                      // gesperrt (Zirkelbezug): ausgegraut, nicht wählbar, Grund beim Darüberfahren
                                      style={{ fontSize: 11, padding: "3px 6px", ...(c.sperrPfad ? { color: "#b5bec7", cursor: "not-allowed", background: "none" } : {}) }}
                                      title={c.sperrPfad ? `Nicht wählbar — Zirkelbezug: ${c.sperrPfad.map(id => nummern.get(id) ?? "?").join(" → ")}. ${nummern.get(c.id)} hängt bereits von diesem Task ab; zuerst diese Kette ändern.` : undefined}
                                      onMouseDown={c.sperrPfad ? (e => e.preventDefault()) : (() => { setPredInput(ersetzeLetztenVorgaengerEintrag(predInput, nummern.get(c.id) ?? "")); setPredListOffen(false); })}>
                                      <span style={{ fontWeight: 600 }}>{nummern.get(c.id)}</span> — {c.name}{c.sperrPfad && <span style={{ fontSize: 9, marginLeft: 4 }}>⟲ {c.sperrPfad.map(id => nummern.get(id) ?? "?").join(" → ")}</span>}
                                    </div>
                                  ))}
                              </div>
                            )}
                          </div>
                          <div style={{ fontSize: 9, color: "#8a9baa", marginTop: 6 }}>Wartetage (für Nummern ohne +n)</div>
                          <input type="text" inputMode="numeric" className="ac-input" style={{ fontSize: 11, padding: "3px 6px", width: "100%", marginTop: 2 }}
                        {...markiereInhalt}
                            value={lagInput}
                            onChange={e => setLagInput(e.target.value)} />
                          <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                            <button className="tc-btn-ghost" style={{ flex: 1, fontSize: 10 }}
                              onClick={() => { onSetPredecessor?.(t.id, []); setPredPickerTaskId(null); }}>Entfernen</button>
                            <button className="tc-btn-primary" style={{ flex: 1, fontSize: 10 }}
                              onClick={predUebernehmen}>Übernehmen</button>
                          </div>
                        </div>,
                        document.body
                      );
                      })()}
                    </span>
                    {fortschritt && (() => {
                      const f = fortschritt.get(t.id);
                      return <span title={f ? `${t.name}${fertigTip(t.id)}` : undefined} style={{ flexShrink: 0, width: FERTIG_W, boxSizing: "border-box", paddingRight: 4, textAlign: "right", fontSize: 11, fontWeight: 600, color: f?.fertig ? FORTSCHRITT_FARBE : "#5b6b79" }}>{f ? `${prozent(f)} %` : ""}</span>;
                    })()}
                    {basisplanZeilen && (() => {
                      const z = basisNachId.get(t.id);
                      return <span title={z ? `${t.name}${basisTip(t.id)}` : undefined} style={{ flexShrink: 0, width: ABW_W, boxSizing: "border-box", paddingRight: 4, textAlign: "right", fontSize: 11, fontWeight: 600, color: z ? abwFarbe(z) : undefined }}>{z ? abwText(z) : ""}</span>;
                    })()}
                    {/* Spalte Objekte/Tage — feine Trennlinie über die ganze Zeilenhöhe wie in der Liste */}
                    <span style={{ flexShrink: 0, fontSize: 11, color: "#8a9baa", width: 46, boxSizing: "border-box", alignSelf: "stretch",
                      display: "flex", alignItems: "center", justifyContent: "flex-end", borderLeft: "1px solid #e4e8ec", paddingLeft: 4 }}>{
                      isGrp && showObjektCount
                        ? (() => { const ids: string[] = []; for (let ci = origIdx + 1; ci < tasks.length; ci++) { if (getOutlineLevel(tasks[ci]) <= getOutlineLevel(t)) break; ids.push(...tasks[ci].objektGuids); } const cnt = new Set(ids).size; return cnt > 0 ? `O ${cnt}` : ""; })()
                        : isGrp && gDaten ? fmtDauer(gDaten.tage, zeiteinheit)
                        : showObjektCount ? (t.objektGuids.length > 0 ? `O ${t.objektGuids.length}` : "")
                        : dauer
                    }</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div onMouseDown={startResize} style={{ position: "absolute", top: 0, right: -3, width: 6, height: "100%", cursor: "col-resize", zIndex: 5 }} />
        </div>

        <div ref={bodyRef} onScroll={syncScroll}
          onDragOver={e => {
            if (dragIdx === null) return;
            e.preventDefault();
            const rect = bodyRef.current?.getBoundingClientRect();
            if (!rect) return;
            const y = e.clientY - rect.top + (bodyRef.current?.scrollTop ?? 0);
            const rowIdx = Math.min(sorted.length, Math.max(0, Math.round(y / ROW_H)));
            const origI = zeileZuIndex(rowIdx);
            setDropIdx(origI);
          }}
          onDrop={e => {
            e.preventDefault();
            if (dragIdx !== null && dropIdx !== null && onTaskReorder) onTaskReorder(dragIdx, dropIdx);
            setDragIdx(null); setDropIdx(null);
          }}
          style={{ flex: 1, overflow: "auto", position: "relative" }}>
          <svg width={chartW} height={bodyH} style={{ display: "block" }}
            onClick={handleChartClick}>
            {/* Wochenend-Bänder */}
            {weekendBands.map((b, i) => <rect key={`we${i}`} x={b.x} y={0} width={b.w} height={bodyH} fill={WE_BG} />)}
            {/* Monats-Linien (dicker als Wochen-/Tageslinien, damit der Monatswechsel auffällt) */}
            {rawM.map((m, i) => <line key={`ml${i}`} x1={m.x} y1={0} x2={m.x} y2={bodyH} stroke="#aab4bd" strokeWidth={1.4} />)}
            {/* Wochen-Trennlinien */}
            {weekLines.map((x, i) => <line key={`wl${i}`} x1={x} y1={0} x2={x} y2={bodyH} stroke="#e4e7ea" strokeWidth={0.5} />)}
            {/* Tages-Trennlinien */}
            {dayLines.map((x, i) => <line key={`dl${i}`} x1={x} y1={0} x2={x} y2={bodyH} stroke="#f0f2f4" strokeWidth={0.3} />)}

            {sorted.map(({ task: t, origIdx, entfallen: weg }, i) => {
              if (weg) return (
                <g key={t.id}>
                  <title>{`${t.name}\nIm gemerkten Plan, heute entfallen`}</title>
                  <line x1={0} y1={(i + 1) * ROW_H} x2={chartW} y2={(i + 1) * ROW_H} stroke="#eef1f4" strokeWidth={0.5} />
                  {sollBalken(weg, i * ROW_H)}
                </g>
              );
              const isGrp = t.isGroup || istGruppe(tasks, origIdx);
              const gDaten = isGrp ? gruppenDaten(tasks, origIdx, kalender) : null;
              const effStart = isGrp && gDaten ? gDaten.start : t.start;
              const effEnd = isGrp && gDaten ? gDaten.end : t.end;
              const y = i * ROW_H, sd = parseDateUniversal(effStart), ed = parseDateUniversal(effEnd);
              // Start-/Endzeit (Zeiteinheit Halbtage/Uhrzeit): Balken beginnt/endet innerhalb des Tages; Gruppen immer ganze Tage
              const sMin = isGrp ? ARBEITSBEGINN_MIN : zeitZuMin(t.startZeit, ARBEITSBEGINN_MIN);
              const eMin = isGrp ? ARBEITSENDE_MIN : zeitZuMin(t.endZeit, ARBEITSENDE_MIN);
              const sTag = sd ? Math.max(0, Math.round((sd.getTime() - minDate.getTime()) / 86400000)) : 0;
              const sT = sTag + tagesAnteil(sMin);
              // Ende ist der LETZTE Tag der Dauer → Balken reicht bis zum Arbeitsende dieses Tages; Beschriftung in Arbeitstagen wie Tab Kalkulation/IFC
              const eT = ed ? Math.round((ed.getTime() - minDate.getTime()) / 86400000) + tagesAnteil(eMin) : sT + 1;
              const dauerZahl = sd && ed ? (isGrp ? arbeitstageZwischen(effStart, effEnd, kalender) : dauerTage(t, kalender)) : 1;
              const dauer = fmtDauer(dauerZahl, zeiteinheit);
              const zusatzS = isGrp ? "" : fmtZeitZusatz(sMin, "start", zeiteinheit), zusatzE = isGrp ? "" : fmtZeitZusatz(eMin, "ende", zeiteinheit);
              const tip = sd && ed ? `${t.name}\n${fmtDMY(sd)}${zusatzS} – ${fmtDMY(ed)}${zusatzE} · ${dauer} Arbeitszeit (Start und Ende zählen mit, Wochenenden/Feiertage/Ferien nicht)${basisTip(t.id)}${fertigTip(t.id)}` : t.name;
              const mitte = y + ROW_H / 2 - hub; // Balkenmitte
              const bX = X(sT), bW = Math.max(X(eT) - bX, 3);
              const isSel = selectedIds.includes(t.id), hasSel = selGuids?.size ? t.objektGuids.some(g => selGuids!.has(g)) : false;
              const isEditing = editingTaskId === t.id || calEdit?.taskId === t.id;
              const handleW = Math.min(6, bW / 3);
              const showDates = sd && ed && pxProTag >= 2;
              const barFill = isEditing ? "#FFE0B2" : (FARBEN[t.typ] || "#6cc07a");
              const barStroke = isEditing ? "#FF9800" : (isSel ? "#2d7dbd" : "none");
              const barStrokeW = isEditing ? 2 : (isSel ? 1.5 : 0);

              if (isGrp) {
                // Gruppe: Klammer nach unten (MSP-Stil), dünner + mit Lücke für die Tage-Beschriftung
                const bracketY = mitte - 1.5;
                const bracketH = 4;
                const tickH = 3;
                const zeigeDauerText = !!sd && bW > 40;
                const durText = dauer;
                const barMidX = bX + bW / 2;
                const textGapHalb = zeigeDauerText ? Math.max(0, Math.min(bW / 2 - tickH - 2, durText.length * 3.3 + 4)) : 0;
                return (
                  <g key={t.id}>
                    <title>{tip}</title>
                    <rect x={0} y={y} width={chartW} height={ROW_H} fill={isSel ? "#e8f0fe" : "transparent"} />
                    <line x1={0} y1={y + ROW_H} x2={chartW} y2={y + ROW_H} stroke="#eef1f4" strokeWidth={0.5} />
                    {sollBalken(basisNachId.get(t.id), y)}
                    {sd && <>
                      {textGapHalb > 0 ? (<>
                        <rect x={bX} y={bracketY} width={Math.max(0, barMidX - textGapHalb - bX)} height={bracketH} rx={1} fill="#555" opacity={0.8} />
                        <rect x={barMidX + textGapHalb} y={bracketY} width={Math.max(0, bX + bW - (barMidX + textGapHalb))} height={bracketH} rx={1} fill="#555" opacity={0.8} />
                      </>) : (
                        <rect x={bX} y={bracketY} width={bW} height={bracketH} rx={1} fill="#555" opacity={0.8} />
                      )}
                      <polygon points={`${bX},${bracketY + bracketH} ${bX + tickH},${bracketY + bracketH} ${bX},${bracketY + bracketH + tickH}`} fill="#555" />
                      <polygon points={`${bX + bW},${bracketY + bracketH} ${bX + bW - tickH},${bracketY + bracketH} ${bX + bW},${bracketY + bracketH + tickH}`} fill="#555" />
                    </>}
                    {showDates && <text x={bX - 3} y={mitte + 4} fontSize={11} fill="#888" textAnchor="end">{fmtDatum(sd!, longDates)}</text>}
                    {zeigeDauerText && <text x={barMidX} y={mitte + 4} fontSize={11} fill="#555" fontWeight={600} textAnchor="middle" style={{ pointerEvents: "none" }}>{durText}</text>}
                    {showDates && <text x={bX + bW + 3} y={mitte + 4} fontSize={11} fill="#888">{fmtDatum(ed!, longDates)}</text>}
                  </g>
                );
              }

              // Meilenstein: Raute am Zeitpunkt (Dauer 0), nur verschiebbar
              if (t.meilenstein && sd) {
                const mx = bX, my = mitte, r = 7;
                return (
                  <g key={t.id}>
                    <title>{`${t.name}\nMeilenstein ${fmtDMY(sd)}${zusatzS}`}</title>
                    <rect x={0} y={y} width={chartW} height={ROW_H} fill={isEditing ? "#FFF8E1" : isSel ? "#e8f0fe" : hasSel ? "#f0f0f0" : "transparent"} />
                    <line x1={0} y1={y + ROW_H} x2={chartW} y2={y + ROW_H} stroke="#eef1f4" strokeWidth={0.5} />
                    {sollBalken(basisNachId.get(t.id), y)}
                    <polygon points={`${mx},${my - r} ${mx + r},${my} ${mx},${my + r} ${mx - r},${my}`} fill={isEditing ? "#FF9800" : "#333"}
                      stroke={isSel ? "#2d7dbd" : "none"} strokeWidth={1.5} style={editable ? { cursor: "move" } : undefined}
                      onClick={e => { e.stopPropagation(); if (!editable) melden(`row-${t.id}`, e.clientX, e.clientY); }}
                      onMouseDown={editable ? (e => startBarDrag(e, t.id, "move", t)) : undefined} />
                    {showDates && <text x={mx + r + 4} y={my + 4} fontSize={11} fill={dateColor}
                      style={{ cursor: editable ? "pointer" : "default" }}
                      onClick={editable ? (e) => { e.stopPropagation(); setEditingTaskId(t.id); const rr = (e.target as SVGElement).getBoundingClientRect(); setCalEdit({ taskId: t.id, field: "start", value: fmtDMY(sd), x: rr.left, y: rr.bottom }); } : (e) => melden(`row-${t.id}`, e.clientX, e.clientY)}
                    >{fmtDatum(sd, longDates)}{zusatzS}</text>}
                  </g>
                );
              }

              return (
                <g key={t.id}>
                  <rect x={0} y={y} width={chartW} height={ROW_H} fill={isEditing ? "#FFF8E1" : isSel ? "#e8f0fe" : hasSel ? "#f0f0f0" : "transparent"} />
                  <line x1={0} y1={y + ROW_H} x2={chartW} y2={y + ROW_H} stroke="#eef1f4" strokeWidth={0.5} />
                  {sollBalken(basisNachId.get(t.id), y)}
                  {showDates && <text x={bX - 3} y={mitte + 4} fontSize={11} fill={dateColor} textAnchor="end"
                    style={{ cursor: editable ? "pointer" : "default" }}
                    onClick={editable ? (e) => { e.stopPropagation(); setEditingTaskId(t.id); const r = (e.target as SVGElement).getBoundingClientRect(); setCalEdit({ taskId: t.id, field: "start", value: fmtDMY(sd!), x: r.left, y: r.bottom }); } : (e) => melden(`row-${t.id}`, e.clientX, e.clientY)}
                  >{fmtDatum(sd!, longDates)}{zusatzS}</text>}
                  {sd && (() => {
                    // Ein Task über Wochenende/Feiertag/Ferien wird als mehrere Balkenstücke gezeichnet (Lücke = freie Tage, dünne Linie als Verbindung).
                    // Ziehen an den Enden bleibt am Anfang des ersten und am Ende des letzten Stücks (Anfasser unten).
                    // Bei eingeklappten freien Tagen gibt es keine Lücken → ein durchgehender Balken
                    const bloecke = ed && !freieTageAusblenden ? arbeitsBloecke(effStart, effEnd, kalender) : [];
                    const stuecke = bloecke.length > 1 ? bloecke.map(b => ({ x: (sTag + b.von) * pxProTag, w: (b.bis - b.von + 1) * pxProTag })) : [{ x: bX, w: bW }];
                    if (bloecke.length > 1) {
                      const a0 = tagesAnteil(sMin) * pxProTag, a1 = (1 - tagesAnteil(eMin)) * pxProTag;
                      stuecke[0] = { x: stuecke[0].x + a0, w: Math.max(stuecke[0].w - a0, 3) };
                      const l = stuecke.length - 1;
                      stuecke[l] = { x: stuecke[l].x, w: Math.max(stuecke[l].w - a1, 3) };
                    }
                    const rektHandler = {
                      style: editable && ed ? { cursor: "move" } : undefined,
                      onClick: (e: React.MouseEvent) => { e.stopPropagation(); if (!editable) melden(`row-${t.id}`, e.clientX, e.clientY); },
                      onMouseDown: editable && ed ? (e: React.MouseEvent) => startBarDrag(e, t.id, "move", t) : undefined,
                    };
                    return (<>
                      {stuecke.length > 1 && <line x1={stuecke[0].x + stuecke[0].w} y1={mitte} x2={stuecke[stuecke.length - 1].x} y2={mitte}
                        stroke={barFill} strokeWidth={2} opacity={0.4} style={{ pointerEvents: "none" }} />}
                      {stuecke.map((st, k) => (
                        <rect key={k} x={st.x} y={mitte - balkenH / 2} width={st.w} height={balkenH} rx={3}
                          fill={barFill} opacity={isEditing ? 1 : isSel ? 1 : 0.85}
                          stroke={barStroke} strokeWidth={barStrokeW} {...rektHandler} />
                      ))}
                      {fertigStuecke(stuecke, t.id).map((st, k) => (
                        <rect key={`f${k}`} x={st.x} y={mitte + balkenH / 2 - 5} width={st.w} height={4} fill={FORTSCHRITT_FARBE} style={{ pointerEvents: "none" }} />
                      ))}
                    </>);
                  })()}
                  {sd && bW > 28 && <text x={bX + bW / 2} y={mitte + 4} fontSize={12} fill="#333" fontWeight={600} textAnchor="middle" style={{ pointerEvents: "none" }}>{dauer}</text>}
                  {showDates && <text x={bX + bW + 3} y={mitte + 4} fontSize={11} fill={dateColor}
                    style={{ cursor: editable ? "pointer" : "default" }}
                    onClick={editable ? (e) => { e.stopPropagation(); setEditingTaskId(t.id); const r = (e.target as SVGElement).getBoundingClientRect(); setCalEdit({ taskId: t.id, field: "end", value: fmtDMY(ed!), x: r.left, y: r.bottom }); } : (e) => melden(`row-${t.id}`, e.clientX, e.clientY)}
                  >{fmtDatum(ed!, longDates)}{zusatzE}</text>}
                  {editable && sd && ed && bW > 8 && (<>
                    <rect x={bX} y={mitte - balkenH / 2 - 2} width={handleW} height={balkenH + 4} rx={1} fill="rgba(255,255,255,.3)" style={{ cursor: "ew-resize" }} onMouseDown={e => startBarDrag(e, t.id, "start", t)} />
                    <rect x={bX + bW - handleW} y={mitte - balkenH / 2 - 2} width={handleW} height={balkenH + 4} rx={1} fill="rgba(255,255,255,.3)" style={{ cursor: "ew-resize" }} onMouseDown={e => startBarDrag(e, t.id, "end", t)} />
                  </>)}
                </g>
              );
            })}
            {currentTag >= 0 && (
              <g ref={nadelKoerperRef} transform={`translate(${imperativ ? 0 : nadelX},0)`} style={{ cursor: "ew-resize" }} onMouseDown={startNeedleDrag as any} onClick={e => e.stopPropagation()}>
                <rect x={-10} y={0} width={20} height={bodyH} fill="transparent" />
                <line x1={0} y1={0} x2={0} y2={bodyH} stroke={nadelStil === "ghost" ? "#EAB308" : "#e63946"} strokeWidth={1.5} strokeDasharray={nadelStil === "ghost" ? "6 3" : "none"} />
              </g>
            )}
          </svg>
        </div>
      </div>

      {calEdit && onDateChange && (
        <div style={{ position: "fixed", left: calEdit.x, top: calEdit.y, zIndex: 300 }}>
          {/* ohneAnzeige: das Datum steht schon am Balken; bei Halbtagen/Uhrzeit unter dem Kalender die Zeit wählen */}
          {(() => { const ct = sorted.find(s => s.task.id === calEdit.taskId)?.task; return (
          <DatePicker value={calEdit.value} defaultOpen ohneAnzeige kalender={kalender}
            zeit={ct ? { einheit: zeiteinheit, art: calEdit.field === "start" ? "start" : "ende", min: calEdit.field === "start" ? startZeitpunkt(ct).min : endZeitpunkt(ct).min } : undefined}
            onChange={(val: string, min?: number) => {
            const t = ct;
            if (!t) return;
            const iso = val.split(".").reverse().join("-");
            const paar = zeitraumVerschieben(t, iso, calEdit.field === "start" ? "start" : "end", kalender, min);
            onDateChange(t.id, paar.start, paar.end, paar.startZeit, paar.endZeit);
            setCalEdit(null);
            setEditingTaskId(null);
          }} />); })()}
          <div style={{ position: "fixed", inset: 0, zIndex: -1 }} onClick={() => { setCalEdit(null); setEditingTaskId(null); }} />
        </div>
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

      <ZoomControls onZoomIn={() => zoomBy(1.3)} onZoomOut={() => zoomBy(1 / 1.3)} />
    </div>
  );
}

// memo: beim Abspielen rendert TabAbspielen bei jeder Statusänderung — das Gantt nur, wenn sich seine Props ändern
export default memo(GanttChart);
