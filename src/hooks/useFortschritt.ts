// useFortschritt.ts — Baufortschritt für das Gantt (dunkles Band, Spalte «Fertig»). Bleibt gleich, solange sich der Plan nicht
// ändert — sonst würde das Gantt beim Abspielen ständig neu gezeichnet. undefined, solange nichts gemeldet ist.
import { useMemo } from "react";
import type { SimProjekt } from "../types";
import { ganttFortschritt } from "../components/istStand";

export function useFortschritt(sim: SimProjekt | null | undefined) {
  const tasks = sim?.tasks;
  return useMemo(() => (tasks ? ganttFortschritt(tasks) : undefined), [tasks]);
}
