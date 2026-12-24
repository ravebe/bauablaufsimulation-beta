// modellVersionHelpers.ts — Wechsel der Modellversion einer Simulation inkl. Bauteil-Zuordnungen.
// Task.objektGuids speichert "modelId:::runtimeId". Runtime-IDs vergibt der Viewer aber je Version neu —
// nach einem reinen Versionswechsel zeigen sie auf andere (oder keine) Bauteile. Darum: Runtime-IDs in
// der Quellversion → IFC-GUIDs (stabil über Versionen) → Runtime-IDs in der Zielversion.
import type { Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { batchConvertToObjectIds, batchConvertToRuntimeIds } from "../hooks/useApi";
import { istBauteile, istJeBauteil } from "./istStand";

export type Pause = (ms: number) => Promise<unknown>;
const warten: Pause = ms => new Promise(r => setTimeout(r, ms));

/** Zugeordnetes Bauteil, das es in der Zielversion nicht mehr gibt (ohne ifcGuid: schon in der Quellversion nicht auffindbar) */
export interface FehlendesBauteil { guid: string; ifcGuid?: string }

export interface Umstellung {
  mapping: Map<string, string>; // alter objektGuid → neuer objektGuid
  umgestellt: number;
  nichtGefunden: number;
  fehlend: FehlendesBauteil[];
}

/** Runtime-IDs dieses Modells über alle Tasks */
export function runtimeIdsDesModells(tasks: Task[], mid: string): number[] {
  const ids = new Set<number>();
  for (const t of tasks) for (const g of t.objektGuids) {
    if (!g.startsWith(`${mid}:::`)) continue;
    const n = Number(g.slice(mid.length + 3));
    if (!isNaN(n)) ids.add(n);
  }
  return [...ids];
}

/** Wiederholt eine Abfrage, bis sich das Ergebnis nicht mehr ändert — ist ein Modell erst teilweise geladen, sähen vorhandene Bauteile
 *  sonst wie gelöscht aus. Vollständige Ergebnisse werden einmal, unvollständige zweimal bestätigt. */
async function bisStabil<K, V>(erstes: Map<K, V>, erwartet: number, abfrage: () => Promise<Map<K, V>>, pause: Pause): Promise<Map<K, V>> {
  let letztes = erstes;
  for (let versuch = 0, gleich = 0; versuch < 10 && gleich < (letztes.size >= erwartet ? 1 : 2); versuch++) {
    await pause(3000);
    const neu = await abfrage();
    gleich = neu.size === letztes.size && [...neu].every(([k, v]) => letztes.get(k) === v) ? gleich + 1 : 0;
    letztes = neu;
  }
  return letztes;
}

/** Lädt eine Version im Viewer (wiederholt, falls TC sie noch verarbeitet) */
export async function ladeModellVersion(api: ApiInstance, mid: string, versionId: string | undefined, pause: Pause = warten): Promise<void> {
  let letzter: unknown = null;
  for (let i = 0; i < 3; i++) {
    try { await api.viewer.toggleModelVersion({ id: mid, versionId }, true, false); return; }
    catch (e) { letzter = e; await pause(3000); }
  }
  throw new Error(`Version konnte nicht geladen werden: ${letzter instanceof Error ? letzter.message : String(letzter)}`);
}

/** Runtime-ID → IFC-GUID in der (zu ladenden) Quellversion */
export async function ifcGuidsInVersion(api: ApiInstance, mid: string, versionId: string | undefined, rIds: number[],
  onVersuch?: (n: number) => void, pause: Pause = warten): Promise<Map<number, string>> {
  await ladeModellVersion(api, mid, versionId, pause);
  if (rIds.length === 0) return new Map();
  for (let versuch = 1; versuch <= 12; versuch++) {
    const map = await batchConvertToObjectIds(api, mid, rIds);
    if (map.size >= rIds.length) return map;
    if (map.size > 0) return bisStabil(map, rIds.length, () => batchConvertToObjectIds(api, mid, rIds), pause);
    onVersuch?.(versuch);
    await pause(5000);
  }
  throw new Error("Keine IFC-GUIDs aus der bisherigen Version erhalten.");
}

/** Lädt die Zielversion und baut alter objektGuid → neuer objektGuid über die IFC-GUIDs auf */
export async function ordneInVersionZu(api: ApiInstance, mid: string, versionId: string, tasks: Task[],
  guidById: Map<number, string>, onVersuch?: (n: number) => void, maxVersuche = 18, pause: Pause = warten): Promise<Umstellung> {
  const guids = [...new Set(guidById.values())];
  let neueIds = new Map<string, number>();
  for (let versuch = 1; versuch <= maxVersuche; versuch++) {
    try { await api.viewer.toggleModelVersion({ id: mid, versionId }, true, false); } catch { /* evtl. noch in Verarbeitung */ }
    if (guids.length === 0) break;
    neueIds = await batchConvertToRuntimeIds(api, mid, guids);
    if (neueIds.size > 0) { neueIds = await bisStabil(neueIds, guids.length, () => batchConvertToRuntimeIds(api, mid, guids), pause); break; }
    onVersuch?.(versuch);
    await pause(10000);
  }
  if (guids.length > 0 && neueIds.size === 0) throw new Error("Die Bauteile wurden in der Zielversion nicht gefunden (Version nicht ladbar?).");

  const mapping = new Map<string, string>();
  const fehlend = new Map<string, FehlendesBauteil>();
  for (const t of tasks) for (const g of t.objektGuids) {
    if (!g.startsWith(`${mid}:::`) || mapping.has(g) || fehlend.has(g)) continue;
    const ifcGuid = guidById.get(Number(g.slice(mid.length + 3)));
    const neuId = ifcGuid ? neueIds.get(ifcGuid) : undefined;
    if (neuId === undefined) fehlend.set(g, ifcGuid ? { guid: g, ifcGuid } : { guid: g });
    else mapping.set(g, `${mid}:::${neuId}`);
  }
  return { mapping, umgestellt: mapping.size, nichtGefunden: fehlend.size, fehlend: [...fehlend.values()] };
}

/** objektGuids und die Schlüssel der Einzelmengen (mengenObjekte) und des Baufortschritts (Task.ist) gemäss Mapping umschreiben. Bauteile aus fehlend verlassen ihre
 *  Tasks — ihre alte Runtime-ID kann in der neuen Version zu einem anderen Bauteil gehören. Ohne fehlend (Reparatur) bleiben nicht
 *  gefundene stehen. Immer aus den alten Daten neu aufgebaut: eine alte ID kann gleich lauten wie die neue eines anderen Bauteils. */
export function wendeUmstellungAn(tasks: Task[], mapping: Map<string, string>, fehlend: FehlendesBauteil[] = []): Task[] {
  const weg = new Set(fehlend.map(f => f.guid));
  if (mapping.size === 0 && weg.size === 0) return tasks;
  const betroffen = (g: string) => mapping.has(g) || weg.has(g);
  return tasks.map(t => {
    const einzel = Object.values(t.mengenObjekte ?? {});
    if (!t.objektGuids.some(betroffen) && !einzel.some(w => Object.keys(w).some(betroffen)) && !istBauteile(t.ist).some(betroffen)) return t;
    const umschreiben = <W,>(werte: Record<string, W>) => Object.fromEntries(Object.entries(werte).filter(([g]) => !weg.has(g)).map(([g, w]) => [mapping.get(g) ?? g, w]));
    const neu: Task = { ...t, objektGuids: t.objektGuids.filter(g => !weg.has(g)).map(g => mapping.get(g) ?? g) };
    // leere Einträge ({}) behalten: ohne sie gälte die Summe als von Hand gesetzt und würde nicht mehr berechnet (mengenBerechnung.ts)
    if (t.mengenObjekte) neu.mengenObjekte = Object.fromEntries(Object.entries(t.mengenObjekte).map(([gewerk, werte]) => [gewerk, umschreiben(werte)]));
    if (t.ist) neu.ist = istJeBauteil(t.ist, umschreiben);
    return neu;
  });
}

/** Kompletter Wechsel: Bauteile der Quellversion (Zuordnungen stammen von dort) in der Zielversion
 *  wiederfinden. Für einen normalen Wechsel ist quelle = bisher gepinnte Version; zur Reparatur nach
 *  einem Wechsel ohne Neuverknüpfung die Version, in der die Bauteile ursprünglich erfasst wurden. */
export async function stelleVersionUm(api: ApiInstance, mid: string, quelleVersionId: string | undefined, zielVersionId: string,
  tasks: Task[], onSchritt?: (text: string) => void, pause: Pause = warten): Promise<Umstellung> {
  onSchritt?.("Bauteile in der bisherigen Version lesen …");
  const guidById = await ifcGuidsInVersion(api, mid, quelleVersionId, runtimeIdsDesModells(tasks, mid),
    n => onSchritt?.(`Bauteile in der bisherigen Version lesen … (Versuch ${n + 1})`), pause);
  onSchritt?.("Neue Version laden und Bauteile zuordnen …");
  return ordneInVersionZu(api, mid, zielVersionId, tasks, guidById,
    n => onSchritt?.(`Neue Version laden und Bauteile zuordnen … (Versuch ${n + 1})`), undefined, pause);
}
