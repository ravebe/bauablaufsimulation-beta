// istStand.ts — Baufortschritt (Ist): welche Bauteile wann fertig wurden, Fortschritt und Status je Task und Bauteil.
// Reine Logik; Oberfläche: TabBaufortschritt.tsx, GanttChart.tsx (dunkles Band, Spalte «Fertig»).
//  - Gespeichert wird nur Task.ist (je Task und Bauteil das Fertig-Datum); Prozent, Ist-Ende und Status werden berechnet.
//  - Es zählen nur Einträge, deren Bauteil noch in objektGuids steht: ein entferntes und wieder aufgenommenes Bauteil
//    behält so seinen Stand.
//  - Soll = Basisplan, falls der Task darin vorkommt, sonst der aktuelle Terminplan.
//  - Tasks vom Typ «bestand» stehen schon und haben keinen Fortschritt.
import type { Basisplan, SimProjekt, Task } from "../types";
import { getOutlineLevel, istGruppe, normalizeDatum, parseDateUniversal } from "../types";

export type IstStatus = "fertig" | "voraus" | "arbeit" | "spaet" | "offen";
export const IST_STATUS: Record<IstStatus, { label: string; symbol: string; farbe: string; text: string }> = {
  fertig: { label: "Fertig", symbol: "✓", farbe: "#6cc07a", text: "#12351b" },
  voraus: { label: "Voraus", symbol: "»", farbe: "#7a4fc4", text: "#ffffff" },
  arbeit: { label: "In Arbeit", symbol: "▸", farbe: "#2d7dbd", text: "#ffffff" },
  spaet: { label: "Verspätet", symbol: "!", farbe: "#b0243a", text: "#ffffff" },
  offen: { label: "Offen", symbol: "○", farbe: "#cfd6dd", text: "#333333" },
};
/** Reihenfolge in Balken und Filter */
export const IST_REIHENFOLGE: IstStatus[] = ["fertig", "voraus", "arbeit", "spaet", "offen"];

/** Farbe des Fortschritts-Bands im Gantt */
export const FORTSCHRITT_FARBE = "#1f4d2b";

export interface Fortschritt { fertig: number; alle: number }

const zaehltMit = (t: Task) => t.typ !== "bestand";

/** Fertig-Datum eines Bauteils bzw. (ohne guid) eines Tasks ohne Bauteile; mit stichtag nur, wenn es bis dahin fertig war */
function fertigAm(t: Task, guid?: string, stichtag?: string): string | undefined {
  const d = guid === undefined ? t.ist?.fertigOhneBauteile : t.ist?.fertig?.[guid];
  return d && (!stichtag || d <= stichtag) ? d : undefined;
}

/** Fertige Bauteile eines Tasks; ein Task ohne Bauteile (auch ein Meilenstein) zählt als eines */
export function fortschritt(t: Task, stichtag?: string): Fortschritt {
  if (t.objektGuids.length === 0) return { fertig: fertigAm(t, undefined, stichtag) ? 1 : 0, alle: 1 };
  const guids = new Set(t.objektGuids);
  let fertig = 0;
  for (const g of guids) if (fertigAm(t, g, stichtag)) fertig++;
  return { fertig, alle: guids.size };
}

/** Ganze Prozent; 0 und 100 nur, wenn wirklich nichts bzw. alles fertig ist */
export function prozent({ fertig, alle }: Fortschritt): number {
  if (fertig === 0 || alle === 0) return 0;
  return fertig === alle ? 100 : Math.min(99, Math.max(1, Math.round((fertig / alle) * 100)));
}

/** Letztes Fertig-Datum, sobald alles fertig ist */
export function istEnde(t: Task, stichtag?: string): string | undefined {
  const daten = t.objektGuids.length ? t.objektGuids.map(g => fertigAm(t, g, stichtag)) : [fertigAm(t, undefined, stichtag)];
  return daten.every(d => d) ? daten.reduce((a, b) => (b! > a! ? b : a)) : undefined;
}

/** Hat der Task Ist-Werte, die zählen? */
export const hatIst = (t: Task) => !!t.ist && fortschritt(t).fertig > 0;

/** Soll-Termine: aus dem Basisplan, sonst aus dem aktuellen Plan (neu = Basisplan vorhanden, aber ohne diesen Task) */
export function sollTermine(t: Task, basisplan?: Basisplan): { start?: string; end?: string; neu: boolean } {
  const b = basisplan?.tasks[t.id], quelle = b ?? t;
  const iso = (s: string) => (parseDateUniversal(s) ? normalizeDatum(s) : undefined);
  return { start: iso(quelle.start), end: iso(quelle.end), neu: !!basisplan && !b };
}

function statusAus(fertig: string | undefined, begonnen: boolean, soll: { start?: string; end?: string }, stichtag: string): IstStatus {
  if (fertig) return soll.start && fertig < soll.start ? "voraus" : "fertig";
  if (soll.end && soll.end < stichtag) return "spaet";
  return begonnen ? "arbeit" : "offen";
}

const begonnen = (t: Task, stichtag: string) => (!!t.ist?.start && t.ist.start <= stichtag) || fortschritt(t, stichtag).fertig > 0;

/** Status des ganzen Tasks am Stichtag (YYYY-MM-DD) */
export function status(t: Task, stichtag: string, basisplan?: Basisplan): IstStatus {
  return statusAus(istEnde(t, stichtag), begonnen(t, stichtag), sollTermine(t, basisplan), stichtag);
}

/** Status jedes Bauteils in diesem Task am Stichtag */
export function bauteilStatus(t: Task, stichtag: string, basisplan?: Basisplan): Map<string, IstStatus> {
  const soll = sollTermine(t, basisplan), laeuft = begonnen(t, stichtag);
  return new Map(t.objektGuids.map(g => [g, statusAus(fertigAm(t, g, stichtag), laeuft, soll, stichtag)]));
}

/** Ein Bauteil in mehreren Tasks: fertig erst, wenn es überall fertig ist; sonst zählt der dringendste offene Stand */
function zusammen(liste: IstStatus[]): IstStatus {
  const offen = liste.filter(s => s !== "fertig" && s !== "voraus");
  if (offen.length === 0) return liste.includes("fertig") ? "fertig" : "voraus";
  if (offen.includes("spaet")) return "spaet";
  return offen.includes("arbeit") || offen.length < liste.length ? "arbeit" : "offen";
}

export interface IstZeile {
  task: Task;
  gruppe: boolean;
  ebene: number;
  /** IDs der Gruppen darüber (zum Einklappen) */
  pfad: string[];
  fortschritt: Fortschritt;
  /** nur Tasks */
  status?: IstStatus;
}
export interface IstUebersicht {
  zeilen: IstZeile[];
  /** Status je Bauteil über alle Tasks — für die Farben im 3D */
  bauteile: Map<string, IstStatus>;
  zaehler: Record<IstStatus, number>;
  gesamt: Fortschritt;
  /** gezählt werden Bauteile; hat der Plan keine, die Tasks */
  einheit: "bauteile" | "tasks";
}

/** Fortschritt je Gruppe: Bauteile der Tasks darin; Tasks ohne Bauteile zählen nur, wenn es in der Gruppe sonst nichts gibt */
function summe(tasks: Task[], stichtag?: string): Fortschritt {
  const mit = tasks.filter(t => t.objektGuids.length > 0);
  return (mit.length ? mit : tasks).map(t => fortschritt(t, stichtag))
    .reduce((a, b) => ({ fertig: a.fertig + b.fertig, alle: a.alle + b.alle }), { fertig: 0, alle: 0 });
}

/** Wo steht das erste dieser Bauteile in der Liste? Liegt es in mehreren Tasks, gilt der erste, in dem es noch nicht fertig ist */
export function findeInListe(zeilen: IstZeile[], guids: string[]): { zeile: IstZeile; guid: string } | null {
  for (const guid of guids) {
    const mit = zeilen.filter(z => !z.gruppe && z.task.objektGuids.includes(guid));
    if (mit.length) return { zeile: mit.find(z => !z.task.ist?.fertig?.[guid]) ?? mit[0], guid };
  }
  return null;
}

/** Alle Zeilen mit Fortschritt in der Reihenfolge des Gantts; Bestand und Gruppen nur mit Bestand fehlen */
export function istUebersicht(tasks: Task[], stichtag: string, basisplan?: Basisplan): IstUebersicht {
  const offen: { id: string; ebene: number }[] = [], darin = new Map<string, Task[]>();
  const roh: Omit<IstZeile, "fortschritt">[] = tasks.flatMap((task, i) => {
    const ebene = getOutlineLevel(task), gruppe = !!task.isGroup || istGruppe(tasks, i);
    while (offen.length && offen[offen.length - 1].ebene >= ebene) offen.pop();
    const pfad = offen.map(g => g.id);
    if (gruppe) { offen.push({ id: task.id, ebene }); darin.set(task.id, []); }
    else {
      if (!zaehltMit(task)) return [];
      for (const g of pfad) darin.get(g)!.push(task);
    }
    return [{ task, gruppe, ebene, pfad }];
  });
  const zeilen = roh.filter(z => !z.gruppe || darin.get(z.task.id)!.length > 0).map((z): IstZeile => z.gruppe
    ? { ...z, fortschritt: summe(darin.get(z.task.id)!, stichtag) }
    : { ...z, fortschritt: fortschritt(z.task, stichtag), status: status(z.task, stichtag, basisplan) });

  const je = new Map<string, IstStatus[]>();
  for (const z of zeilen) if (!z.gruppe) for (const [g, s] of bauteilStatus(z.task, stichtag, basisplan)) { const l = je.get(g); if (l) l.push(s); else je.set(g, [s]); }
  const bauteile = new Map([...je].map(([g, l]) => [g, zusammen(l)]));
  const einheit = bauteile.size ? "bauteile" as const : "tasks" as const;
  const zaehler: Record<IstStatus, number> = { fertig: 0, voraus: 0, arbeit: 0, spaet: 0, offen: 0 };
  for (const s of einheit === "bauteile" ? bauteile.values() : zeilen.flatMap(z => z.status ? [z.status] : [])) zaehler[s]++;
  return { zeilen, bauteile, zaehler, einheit, gesamt: { fertig: zaehler.fertig + zaehler.voraus, alle: Object.values(zaehler).reduce((a, b) => a + b, 0) } };
}

/** Fortschritt je Task und Gruppe fürs Gantt (Stand heute, alle Meldungen) — undefined, solange nichts gemeldet ist */
export function ganttFortschritt(tasks: Task[]): Map<string, Fortschritt> | undefined {
  if (!tasks.some(t => zaehltMit(t) && hatIst(t))) return undefined;
  return new Map(istUebersicht(tasks, "9999-12-31").zeilen.map(z => [z.task.id, z.fortschritt]));
}

/** Anzahl Bauteile mit einer Fertigmeldung in mindestens einem Task (Hinweis vor dem Optimieren) */
export function anzahlGemeldet(tasks: Task[]): { bauteile: number; tasks: number } {
  const guids = new Set<string>();
  let ohne = 0;
  for (const t of tasks) {
    if (t.objektGuids.length === 0) { if (t.ist?.fertigOhneBauteile) ohne++; }
    else for (const g of t.objektGuids) if (t.ist?.fertig?.[g]) guids.add(g);
  }
  return { bauteile: guids.size, tasks: ohne };
}

// --- Ändern: immer eine neue Simulation, unveränderte Tasks bleiben dieselben Objekte ---

function mitIst(t: Task, ist: NonNullable<Task["ist"]>): Task {
  const neu = { ...t }, fertig = ist.fertig && Object.keys(ist.fertig).length ? ist.fertig : undefined;
  delete neu.ist;
  if (ist.start || fertig || ist.fertigOhneBauteile) neu.ist = {
    ...(ist.start ? { start: ist.start } : {}), ...(fertig ? { fertig } : {}), ...(ist.fertigOhneBauteile ? { fertigOhneBauteile: ist.fertigOhneBauteile } : {}),
  };
  return neu;
}

function tasksAendern(sim: SimProjekt, ids: string[], fn: (t: Task) => Task): SimProjekt {
  const wahl = new Set(ids);
  return { ...sim, tasks: sim.tasks.map(t => wahl.has(t.id) ? fn(t) : t) };
}

/** Bauteile in diesen Tasks als fertig melden; Bauteile, die nicht im Task liegen, werden übergangen */
export function bauteileFertigSetzen(sim: SimProjekt, taskIds: string[], guids: string[], datum: string): SimProjekt {
  const wahl = new Set(guids);
  return tasksAendern(sim, taskIds, t => {
    const neu = t.objektGuids.filter(g => wahl.has(g));
    return neu.length ? mitIst(t, { ...t.ist, fertig: { ...t.ist?.fertig, ...Object.fromEntries(neu.map(g => [g, datum])) } }) : t;
  });
}

export function bauteileOffenSetzen(sim: SimProjekt, taskIds: string[], guids: string[]): SimProjekt {
  const wahl = new Set(guids);
  return tasksAendern(sim, taskIds, t => t.ist?.fertig && Object.keys(t.ist.fertig).some(g => wahl.has(g))
    ? mitIst(t, { ...t.ist, fertig: Object.fromEntries(Object.entries(t.ist.fertig).filter(([g]) => !wahl.has(g))) }) : t);
}

/** Alles, was im Task am Stichtag noch offen ist, als fertig melden — frühere Meldungen behalten ihr Datum */
export function taskFertigSetzen(sim: SimProjekt, taskId: string, datum: string, stichtag?: string): SimProjekt {
  const t = sim.tasks.find(x => x.id === taskId);
  if (!t) return sim;
  if (t.objektGuids.length === 0) return tasksAendern(sim, [taskId], x => mitIst(x, { ...x.ist, fertigOhneBauteile: datum }));
  return bauteileFertigSetzen(sim, [taskId], t.objektGuids.filter(g => !fertigAm(t, g, stichtag)), datum);
}

/** Meldung eines Tasks ohne Bauteile zurücknehmen */
export function taskOffenSetzen(sim: SimProjekt, taskId: string): SimProjekt {
  return tasksAendern(sim, [taskId], t => mitIst(t, { ...t.ist, fertigOhneBauteile: undefined }));
}

/** Wandern Bauteile in einen anderen Task (umhängen, Task aufteilen, zusammenlegen, löschen), geht ihre Fertigmeldung mit.
 *  Läuft in useUndo.ts nach jeder Änderung. Bei einem Modellwechsel, der die IDs umschreibt, ist nichts gewandert: Bauteile und
 *  Meldungen wurden dort gemeinsam umgeschrieben (wendeUmstellungAn). */
export function istMitnehmen(vorher: Task[], sim: SimProjekt): SimProjekt {
  if (vorher === sim.tasks || !vorher.some(t => t.ist?.fertig)) return sim;
  const neuById = new Map(sim.tasks.map(t => [t.id, t]));
  const gewandert = new Map<string, string>();
  for (const t of vorher) {
    if (!t.ist?.fertig) continue;
    const n = neuById.get(t.id);
    if (n?.objektGuids === t.objektGuids) continue;
    const noch = new Set(n?.objektGuids);
    for (const g of t.objektGuids) {
      const d = t.ist.fertig[g];
      if (!d || noch.has(g) || (n && !n.ist?.fertig?.[g])) continue;
      if (d > (gewandert.get(g) ?? "")) gewandert.set(g, d);
    }
  }
  if (gewandert.size === 0) return sim;
  const altById = new Map(vorher.map(t => [t.id, t])), vergeben = new Set<string>();
  const verteilt = sim.tasks.map(t => {
    const alt = altById.get(t.id);
    if (alt?.objektGuids === t.objektGuids) return t;
    const davor = new Set(alt?.objektGuids);
    const dazu = t.objektGuids.filter(g => gewandert.has(g) && !davor.has(g));
    dazu.forEach(g => vergeben.add(g));
    return dazu.length ? mitIst(t, { ...t.ist, fertig: { ...Object.fromEntries(dazu.map(g => [g, gewandert.get(g)!])), ...t.ist?.fertig } }) : t;
  });
  if (vergeben.size === 0) return sim;
  // am alten Ort löschen — sonst gälte die alte Meldung wieder, wenn das Bauteil später zurückkommt
  return { ...sim, tasks: verteilt.map(t => {
    const alt = altById.get(t.id), f = t.ist?.fertig;
    if (!alt?.ist?.fertig || !f || alt.objektGuids === t.objektGuids) return t;
    const da = new Set(t.objektGuids), weg = alt.objektGuids.filter(g => vergeben.has(g) && !da.has(g) && f[g]);
    return weg.length ? mitIst(t, { ...t.ist, fertig: Object.fromEntries(Object.entries(f).filter(([g]) => !weg.includes(g))) }) : t;
  }) };
}
