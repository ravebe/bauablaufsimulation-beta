// useBasisplanAnzeige.ts — Vergleich mit dem Basisplan für das Gantt (graue Balken, Spalte «Abw.») samt Option
// "Gemerkten Plan ausblenden" (⋮ → Optionen). zeilen bleibt gleich, solange sich Plan, Basisplan und Kalender nicht
// ändern — sonst würde das Gantt beim Abspielen ständig neu gezeichnet.
import { useMemo } from "react";
import type { SimProjekt } from "../types";
import { basisplanVergleich } from "../components/basisplan";
import { useGanttOption } from "./useGanttOption";

export function useBasisplanAnzeige(sim: SimProjekt | null | undefined, projectId: string | null) {
  const [aus, setAus] = useGanttOption("4d-gantt-basisplan-aus", projectId);
  const { tasks, basisplan, kalender } = sim ?? {};
  const zeilen = useMemo(() => (aus || !basisplan || !tasks ? undefined : basisplanVergleich(tasks, basisplan, kalender)), [aus, basisplan, tasks, kalender]);
  const menue = basisplan ? [{
    label: aus ? "Gemerkten Plan einblenden" : "Gemerkten Plan ausblenden",
    title: `Graue Balken und Abweichung zum gemerkten Plan «${basisplan.name}» im Gantt zeigen bzw. ausblenden`,
    onClick: () => setAus(!aus),
  }] : [];
  return { zeilen, menue };
}
