// modellwechselAblauf.ts — Wechsel der Modellversion in zwei Schritten: erst alles lesen und rechnen (Viewer zeigt danach die neue
// Version, die Simulation ist unverändert), dann nach Bestätigung im ModellwechselDialog in einem Schritt übernehmen.
import type { SimProjekt, Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { alleIfcGuids } from "../hooks/useApi";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { berechneAlleMengen } from "./mengenBerechnung";
import { clearModellCaches, getModellObjekte, nurEchteBauteile } from "./modelHelpers";
import type { Pause, Umstellung } from "./modellVersionHelpers";
import { ifcGuidsInVersion, ordneInVersionZu, runtimeIdsDesModells, wendeUmstellungAn } from "./modellVersionHelpers";
import { ausgeschlosseneGuids, ausschluesseUmstellen, mitAusschlussTask } from "./ausschlussHelpers";
import type { BauteilBericht, MengenBericht } from "./modellwechselBericht";
import { bauteilBericht, mengenBericht } from "./modellwechselBericht";

export type Schritt = "lesen" | "zuordnen" | "mengen";
export type OnSchritt = (schritt: Schritt, zusatz?: string) => void;

export interface Vorbereitung {
  modellId: string;
  zielVersionId: string;
  umstellung: Umstellung;
  bauteile: BauteilBericht;
  /** in der neuen Version dazugekommene Bauteile ("modelId:::runtimeId"); null = liess sich nicht bestimmen */
  neue: string[] | null;
  /** Tasks nach der Umstellung, noch mit den alten Mengen */
  tasks: Task[];
  /** Mengen, die die bisherige Version mit den heutigen Formeln liefert — zeigt, welche Unterschiede nicht vom Modell kommen */
  bisherGerechnet: Task[];
}
export interface Wechselplan extends Vorbereitung { tasksMitMengen: Task[]; bericht: MengenBericht }

const warten: Pause = ms => new Promise(r => setTimeout(r, ms));

/** Direkt nach dem Laden einer Version liefert der Viewer manchmal noch eine leere Objektliste */
async function objekteSicher(api: ApiInstance, mid: string, pause: Pause): Promise<number[]> {
  for (let versuch = 0; ; versuch++) {
    const ids = await getModellObjekte(api, mid);
    if (ids.length > 0 || versuch === 5) return ids;
    await pause(3000);
  }
}

/** Mengen der Tasks mit Bauteilen dieses Modells aus der Version rechnen, die der Viewer gerade zeigt */
async function mengenDesModells(api: ApiInstance, sim: SimProjekt, tasks: Task[], mid: string, onSchritt: OnSchritt, schritt: Schritt, text = ""): Promise<Task[]> {
  const nur = new Set(sim.tasks.filter(t => t.objektGuids.some(g => g.startsWith(`${mid}:::`))).map(t => t.id));
  return (await berechneAlleMengen(api, { ...sim, tasks }, sim.stammdaten ?? LEERE_STAMMDATEN,
    { nur, onFortschritt: (n, total) => onSchritt(schritt, `${text}Task ${n} von ${total}`) })).tasks;
}

/** Schritt 1: Bauteile der bisherigen Version lesen und in der neuen wiederfinden. onSchritt darf werfen (Abbrechen). */
export async function modellwechselVorbereiten(api: ApiInstance, sim: SimProjekt, modellId: string, zielVersionId: string,
  onSchritt: OnSchritt, pause: Pause = warten): Promise<Vorbereitung> {
  const quelle = sim.modelle.find(m => m.id === modellId)?.versionId;
  const alle = mitAusschlussTask(sim);
  onSchritt("lesen");
  const melden = (s: Schritt) => (n: number) => onSchritt(s, `Versuch ${n + 1}`);
  const guidById = await ifcGuidsInVersion(api, modellId, quelle, runtimeIdsDesModells(alle, modellId), melden("lesen"), pause);
  // auch die nicht zugeordneten: nur so ist «neu im Modell» von «war schon vorher nicht verknüpft» zu unterscheiden
  const altGuids = new Set((await alleIfcGuids(api, modellId, await objekteSicher(api, modellId, pause))).values());
  const bisherGerechnet = await mengenDesModells(api, sim, sim.tasks, modellId, onSchritt, "lesen", "Mengen, ");

  onSchritt("zuordnen");
  const umstellung = await ordneInVersionZu(api, modellId, zielVersionId, alle, guidById, melden("zuordnen"), undefined, pause);
  clearModellCaches(modellId);
  const tasks = wendeUmstellungAn(sim.tasks, umstellung.mapping, umstellung.fehlend);
  onSchritt("zuordnen");
  for (const g of altGuids.size ? guidById.values() : []) altGuids.add(g);
  return { modellId, zielVersionId, umstellung, bauteile: bauteilBericht(sim, umstellung), tasks, bisherGerechnet,
    neue: altGuids.size ? await neueBauteile(api, modellId, altGuids, pause, { tasks, ausgeschlossen: ausschluesseUmstellen(sim.ausgeschlossen, umstellung.mapping, umstellung.fehlend) }) : null };
}

async function neueBauteile(api: ApiInstance, mid: string, altGuids: Set<string>, pause: Pause, sim: Pick<SimProjekt, "tasks" | "ausgeschlossen">): Promise<string[] | null> {
  const ids = await objekteSicher(api, mid, pause);
  if (ids.length === 0) return null;
  const belegt = ausgeschlosseneGuids(sim);
  for (const t of sim.tasks) for (const g of t.objektGuids) belegt.add(g);
  const kandidaten = [...await alleIfcGuids(api, mid, ids)].filter(([id, g]) => !altGuids.has(g) && !belegt.has(`${mid}:::${id}`)).map(([id]) => id);
  return (await nurEchteBauteile(api, mid, kandidaten, ids)).map(id => `${mid}:::${id}`);
}

/** Schritt 2: Mengen der Tasks mit Bauteilen dieses Modells aus der neuen Version rechnen (sie muss im Viewer geladen sein) */
export async function modellwechselRechnen(api: ApiInstance, sim: SimProjekt, v: Vorbereitung, onSchritt: OnSchritt): Promise<Wechselplan> {
  onSchritt("mengen");
  const tasksMitMengen = await mengenDesModells(api, sim, v.tasks, v.modellId, onSchritt, "mengen");
  return { ...v, tasksMitMengen, bericht: mengenBericht(sim.tasks, tasksMitMengen, sim.stammdaten ?? LEERE_STAMMDATEN, sim.zeiteinheit, v.bisherGerechnet) };
}

/** Schritt 3: alles auf einmal übernehmen — ein Schritt für «Rückgängig» */
export function modellwechselUebernehmen(sim: SimProjekt, plan: Wechselplan, mitMengen: boolean): SimProjekt {
  const { modellId, zielVersionId, umstellung } = plan;
  const bisher = sim.mengenModellStand?.[modellId] ?? sim.modelle.find(m => m.id === modellId)?.versionId ?? "";
  return {
    ...sim,
    tasks: mitMengen ? plan.tasksMitMengen : plan.tasks,
    ausgeschlossen: ausschluesseUmstellen(sim.ausgeschlossen, umstellung.mapping, umstellung.fehlend),
    modelle: sim.modelle.map(m => m.id === modellId ? { ...m, versionId: zielVersionId } : m),
    mengenModellStand: { ...sim.mengenModellStand, [modellId]: mitMengen ? zielVersionId : bisher },
  };
}
