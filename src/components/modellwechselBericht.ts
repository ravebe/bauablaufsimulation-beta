// modellwechselBericht.ts — was ein Modellwechsel an der Simulation ändert (reine Logik, testbar): Mengen je Task und Kategorie,
// Dauer, Ertrag und Lohnkosten, vorher gegen nachher. Oberfläche: ModellwechselDialog.tsx, Ablauf: modellwechselAblauf.ts.
import type { SimProjekt, Task } from "../types";
import { istGruppe } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { dauerBerechnetTask, ertragUndLohnJeGewerk } from "./stammdatenHelpers";
import type { Zeiteinheit } from "./zeitHelpers";
import type { Umstellung } from "./modellVersionHelpers";

/** Kleinere Abweichungen sind Rundung (0.1 %) */
const SCHWELLE = 0.001;
/** Ab diesem Anteil fehlender Bauteile zuerst warnen: das Modell ist vermutlich nicht fertig geladen oder hat neue IFC-GUIDs */
export const WARNUNG_AB_ANTEIL = 0.2;

export interface MengenZeile { gewerk: string; einheit: string; alt: number | null; neu: number | null;
  /** die bisherige Version liefert dasselbe wie die neue: «alt» stammt aus einer früheren Berechnung (z.B. andere Formel) */
  nichtVomModell?: boolean }
export interface TaskAenderung { taskId: string; name: string; dauerAlt: number; dauerNeu: number; zeilen: MengenZeile[] }
export interface Pruefpunkt extends MengenZeile {
  taskId: string; name: string;
  /** keinWert: die neue Version liefert nichts · teilweise: ein Teil der Bauteile ohne Wert · vonHand: wird nicht neu berechnet */
  art: "keinWert" | "teilweise" | "vonHand";
  info?: string;
  bauteileWeg: number;
}
export interface Betrag { alt: number; neu: number }
export interface MengenBericht { aenderungen: TaskAenderung[]; pruefen: Pruefpunkt[]; tasksTotal: number; ertrag: Betrag; lohn: Betrag }

const echteTasks = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));

function summen(tasks: Task[], stammdaten: Stammdaten) {
  let ertrag = 0, lohn = 0;
  for (const t of echteTasks(tasks)) for (const w of ertragUndLohnJeGewerk(t, stammdaten).values()) { ertrag += w.ertrag; lohn += w.lohnkosten; }
  return { ertrag, lohn };
}

export function weichtAb(alt: number | null, neu: number | null): boolean {
  if (alt === null || neu === null) return alt !== neu;
  return Math.abs(neu - alt) > SCHWELLE * Math.max(Math.abs(alt), Math.abs(neu));
}

/** Tasks vor dem Wechsel gegen Tasks mit neu berechneten Mengen (gleiche Task-IDs); bisherGerechnet: dieselben aus der bisherigen Version */
export function mengenBericht(vorher: Task[], nachher: Task[], stammdaten: Stammdaten, zeiteinheit: Zeiteinheit = "tage", bisherGerechnet: Task[] = []): MengenBericht {
  const bisherVon = new Map(bisherGerechnet.map(t => [t.id, t]));
  const neuVon = new Map(nachher.map(t => [t.id, t]));
  const aenderungen: TaskAenderung[] = [], pruefen: Pruefpunkt[] = [];
  const liste = echteTasks(vorher);
  for (const a of liste) {
    const n = neuVon.get(a.id);
    if (!n || n === a) continue;
    const bauteileWeg = Math.max(0, a.objektGuids.length - n.objektGuids.length);
    const zeilen: MengenZeile[] = [];
    for (const g of stammdaten.gewerke) {
      const alt = a.mengen?.[g.key] ?? null, neu = n.mengen?.[g.key] ?? null;
      const zeile: MengenZeile = { gewerk: g.label, einheit: g.einheit, alt, neu };
      const bisher = bisherVon.get(a.id);
      if (bisher && weichtAb(alt, neu) && !weichtAb(bisher.mengen?.[g.key] ?? null, neu)) zeile.nichtVomModell = true;
      const punkt = (art: Pruefpunkt["art"]) => pruefen.push({ ...zeile, taskId: a.id, name: a.name, art, info: n.mengenInfo?.[g.key], bauteileWeg });
      if (alt !== null && neu === null) { punkt("keinWert"); continue; }
      const berechnet = n.mengenQuelle?.[g.key] === "auto" || n.mengenQuelle?.[g.key] === "fehler" || !!n.mengenObjekte?.[g.key];
      if (neu !== null && !berechnet && bauteileWeg > 0) punkt("vonHand");
      else if (neu !== null && n.mengenQuelle?.[g.key] === "fehler" && a.mengenQuelle?.[g.key] !== "fehler") punkt("teilweise");
      if (weichtAb(alt, neu)) zeilen.push(zeile);
    }
    if (zeilen.length) aenderungen.push({ taskId: a.id, name: a.name, zeilen,
      dauerAlt: dauerBerechnetTask(a, stammdaten, zeiteinheit), dauerNeu: dauerBerechnetTask(n, stammdaten, zeiteinheit) });
  }
  const alt = summen(vorher, stammdaten), neu = summen(nachher, stammdaten);
  return { aenderungen, pruefen, tasksTotal: liste.length, ertrag: { alt: alt.ertrag, neu: neu.ertrag }, lohn: { alt: alt.lohn, neu: neu.lohn } };
}

export interface BauteilBericht {
  zugeordnet: number;
  /** nicht mehr vorhandene Bauteile, die in einem Task waren */
  fehlend: number;
  /** … je Task; leer = der Task hat danach keine Bauteile mehr */
  fehlendJeTask: { taskId: string; name: string; anzahl: number; leer: boolean }[];
  /** … die aus der Simulation entfernt waren */
  fehlendAusgeschlossen: number;
}

export function bauteilBericht(sim: Pick<SimProjekt, "tasks" | "ausgeschlossen">, u: Pick<Umstellung, "mapping" | "fehlend">): BauteilBericht {
  const weg = new Set(u.fehlend.map(f => f.guid));
  const zugeordnet = new Set<string>(), fehlend = new Set<string>();
  const fehlendJeTask: BauteilBericht["fehlendJeTask"] = [];
  for (const t of sim.tasks) {
    const eigene = new Set(t.objektGuids.filter(g => weg.has(g)));
    for (const g of t.objektGuids) if (u.mapping.has(g)) zugeordnet.add(g);
    for (const g of eigene) fehlend.add(g);
    if (eigene.size) fehlendJeTask.push({ taskId: t.id, name: t.name, anzahl: eigene.size, leer: t.objektGuids.every(g => weg.has(g)) });
  }
  return { zugeordnet: zugeordnet.size, fehlend: fehlend.size, fehlendJeTask, fehlendAusgeschlossen: (sim.ausgeschlossen ?? []).filter(a => weg.has(a.guid)).length };
}

export function zuVieleFehlen(b: BauteilBericht): boolean {
  return b.fehlend > WARNUNG_AB_ANTEIL * (b.fehlend + b.zugeordnet);
}

/** Prüfpunkte mit derselben Ursache: ein Eintrag im Bericht statt einer Zeile je Task und Gewerk */
export interface PruefGruppe {
  art: Pruefpunkt["art"]; nichtVomModell: boolean;
  /** Ursache ohne die Anzahl Bauteile, die je Task verschieden ist */
  grund?: string;
  tasks: { taskId: string; name: string; punkte: Pruefpunkt[] }[];
}

const ursache = (info?: string) => info?.replace(/^\d+ von \d+ Bauteilen/, "Bauteile").replace(/\(davon \d+ mit/, "(teils mit").replaceAll("||", " › ");

/** Was am Modellwechsel liegt, kommt zuerst */
export function pruefGruppen(punkte: Pruefpunkt[]): PruefGruppe[] {
  const gruppen = new Map<string, PruefGruppe>();
  for (const p of punkte) {
    const grund = p.art === "vonHand" ? undefined : ursache(p.info), nichtVomModell = !!p.nichtVomModell;
    const key = JSON.stringify([p.art, nichtVomModell, grund]);
    let g = gruppen.get(key);
    if (!g) gruppen.set(key, g = { art: p.art, nichtVomModell, grund, tasks: [] });
    const t = g.tasks.find(x => x.taskId === p.taskId);
    if (t) t.punkte.push(p); else g.tasks.push({ taskId: p.taskId, name: p.name, punkte: [p] });
  }
  return [...gruppen.values()].sort((a, b) => Number(a.nichtVomModell) - Number(b.nichtVomModell));
}
