// useTragfolge.ts — Simulation mit den Vorgängern aus der Lage im Modell (tragfolge.ts): Stützen und Wände vor der Decke darüber und nach der
// darunter. Einmal für die ganze App, damit Tab Taskmanager und Tab Bauablauf mit denselben gemerkten Lagen rechnen.
import { useRef } from "react";
import type { SimProjekt } from "../types";
import type { ApiInstance } from "./useApi";
import { LEERE_STAMMDATEN } from "../components/stammdatenHelpers";
import { ladeBoxen } from "../components/sammelAufteilen";
import type { Grundriss } from "../components/sammelAufteilen";
import { lageLueckenhaft, regelAusnahmenSetzen, tragfolgeErgaenzen, verstreuteTasks } from "../components/tragfolge";
import type { Tragfolge } from "../components/tragfolge";
import { begriffeVon } from "../components/begriffe";
import { nachzuegler, simRegelnAnwenden } from "../components/ablaufRegeln";

export type MitTragfolge = (sim: SimProjekt) => Promise<{ basis: SimProjekt; tragfolge: Tragfolge | null }>;

/** Ist die Lage nicht lesbar (Modell nicht geladen, keine Verbindung), kommt die Simulation unverändert zurück und tragfolge ist null.
 *  Gemerkt, solange Modell (modellStand) bzw. Simulation gleich sind: die Vorschau rechnet oft neu. */
export function useTragfolge(api: ApiInstance | null, modellStand: unknown): MitTragfolge {
  const lageMerk = useRef<{ stand: unknown; boxen: Map<string, Grundriss> } | null>(null);
  const tragMerk = useRef<{ stand: unknown; sim: SimProjekt; basis: SimProjekt; tragfolge: Tragfolge | null } | null>(null);
  return async sim => {
    const gemerkt = tragMerk.current?.sim === sim && tragMerk.current.stand === modellStand ? tragMerk.current : null;
    if (gemerkt && !lageLueckenhaft(gemerkt.tragfolge)) return gemerkt;
    let tragfolge: Tragfolge | null = null, basis = sim;
    try {
      if (!lageMerk.current || lageMerk.current.stand !== modellStand) lageMerk.current = { stand: modellStand, boxen: new Map() };
      const boxen = lageMerk.current.boxen, vorher = boxen.size;
      const alle = [...new Set(sim.tasks.flatMap(t => t.objektGuids))], fehlt = alle.filter(g => !boxen.has(g));
      if (api && fehlt.length) for (const [g, r] of await ladeBoxen(api, fehlt)) boxen.set(g, r);
      if (gemerkt && boxen.size === vorher) return gemerkt; // nichts dazugekommen (Modell lädt noch oder fehlt)
      if (boxen.size) {
        const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, begriffe = begriffeVon(sim), ausnahmen = regelAusnahmenSetzen(sim.tasks, stammdaten, boxen, begriffe);
        // Ablaufregeln neu anwenden: was auf einer Decke steht, stellen sie nicht mehr vor sie
        if (ausnahmen !== sim.tasks) basis = simRegelnAnwenden({ ...sim, tasks: ausnahmen });
        const spaet = nachzuegler(basis.tasks, sim.ablaufRegeln ?? [], stammdaten);
        tragfolge = { ...tragfolgeErgaenzen(basis.tasks, stammdaten, boxen, begriffe, spaet), verstreut: verstreuteTasks(basis.tasks, stammdaten, boxen, begriffe, spaet),
          ohneLage: { fehlt: alle.filter(g => !boxen.has(g)).length, von: alle.length } };
      }
    } catch (e) { console.warn("[Optimieren] Lage der Bauteile nicht lesbar", e); }
    const erg = { stand: modellStand, sim, basis: tragfolge?.verknuepfungen ? { ...basis, tasks: tragfolge.tasks } : basis, tragfolge };
    if (tragfolge) tragMerk.current = erg; // sonst beim nächsten Mal nochmals versuchen
    return erg;
  };
}
