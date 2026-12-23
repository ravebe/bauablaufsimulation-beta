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
}
export interface Wechselplan extends Vorbereitung { tasksMitMengen: Task[]; bericht: MengenBericht }

const warten: Pause = ms => new Promise(r => setTimeout(r, ms));

/** Schritt 1: Bauteile der bisherigen Version lesen und in der neuen wiederfinden. onSchritt darf werfen (Abbrechen). */
export async function modellwechselVorbereiten(api: ApiInstance, sim: SimProjekt, modellId: string, zielVersionId: string,
  onSchritt: OnSchritt, pause: Pause = warten): Promise<Vorbereitung> {
  const quelle = sim.modelle.find(m => m.id === modellId)?.versionId;
  const alle = mitAusschlussTask(sim);
  onSchritt("lesen");
  const melden = (s: Schritt) => (n: number) => onSchritt(s, `Versuch ${n + 1}`);
  const guidById = await ifcGuidsInVersion(api, modellId, quelle, runtimeIdsDesModells(alle, modellId), melden("lesen"), pause);
  // auch die nicht zugeordneten: nur so ist «neu im Modell» von «war schon vorher nicht verknüpft» zu unterscheiden
  const altGuids = new Set((await alleIfcGuids(api, modellId, await getModellObjekte(api, modellId))).values());
  for (const g of guidById.values()) altGuids.add(g);

  onSchritt("zuordnen");
  const umstellung = await ordneInVersionZu(api, modellId, zielVersionId, alle, guidById, melden("zuordnen"), undefined, pause);
  clearModellCaches(modellId);
  const tasks = wendeUmstellungAn(sim.tasks, umstellung.mapping, umstellung.fehlend);
  onSchritt("zuordnen");
  return { modellId, zielVersionId, umstellung, bauteile: bauteilBericht(sim, umstellung), tasks,
    neue: altGuids.size ? await neueBauteile(api, modellId, altGuids, { tasks, ausgeschlossen: ausschluesseUmstellen(sim.ausgeschlossen, umstellung.mapping, umstellung.fehlend) }) : null };
}

async function neueBauteile(api: ApiInstance, mid: string, altGuids: Set<string>, sim: Pick<SimProjekt, "tasks" | "ausgeschlossen">): Promise<string[] | null> {
  const ids = await getModellObjekte(api, mid);
  if (ids.length === 0) return null;
  const belegt = ausgeschlosseneGuids(sim);
  for (const t of sim.tasks) for (const g of t.objektGuids) belegt.add(g);
  const kandidaten = [...await alleIfcGuids(api, mid, ids)].filter(([id, g]) => !altGuids.has(g) && !belegt.has(`${mid}:::${id}`)).map(([id]) => id);
  return (await nurEchteBauteile(api, mid, kandidaten, ids)).map(id => `${mid}:::${id}`);
}

/** Schritt 2: Mengen der Tasks mit Bauteilen dieses Modells aus der neuen Version rechnen (sie muss im Viewer geladen sein) */
export async function modellwechselRechnen(api: ApiInstance, sim: SimProjekt, v: Vorbereitung, onSchritt: OnSchritt): Promise<Wechselplan> {
  onSchritt("mengen");
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const nur = new Set(sim.tasks.filter(t => t.objektGuids.some(g => g.startsWith(`${v.modellId}:::`))).map(t => t.id));
  const erg = await berechneAlleMengen(api, { ...sim, tasks: v.tasks }, stammdaten,
    { nur, onFortschritt: (n, total) => onSchritt("mengen", `Task ${n} von ${total}`) });
  return { ...v, tasksMitMengen: erg.tasks, bericht: mengenBericht(sim.tasks, erg.tasks, stammdaten, sim.zeiteinheit) };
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
