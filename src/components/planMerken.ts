// planMerken.ts — Tab Soll-Ist, «Plan merken»: den heutigen Plan als Basisplan festhalten. Vorher laufen Ablaufregeln und
// «Automatisch nachführen», wie bei jeder Änderung (useUndo.ts) — sonst verschöben sie Tasks gleich nach dem Merken, und die
// App meldete Abweichungen, die niemand verursacht hat.
import type { SimProjekt } from "../types";
import { simRegelnAnwenden } from "./ablaufRegeln";
import { basisplanErstellen, planName } from "./basisplan";
import { simNachfuehren } from "./nachfuehren";

export function planMerken(sim: SimProjekt, name = planName(), benutzer?: string): SimProjekt {
  const heute = simNachfuehren(simRegelnAnwenden(sim));
  return { ...heute, basisplan: basisplanErstellen(heute, name, benutzer) };
}
