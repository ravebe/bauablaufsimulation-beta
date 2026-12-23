// useFreieTageAusblenden.ts — Gantt-Option (⋮ → Optionen) "Wochenende, Ferien und Feiertage ausblenden":
// arbeitsfreie Tage werden auf der Zeitachse eingeklappt. Standard: sichtbar.
import { useGanttOption } from "./useGanttOption";

export const useFreieTageAusblenden = (projectId: string | null) => useGanttOption("4d-gantt-freie-tage-aus", projectId);
