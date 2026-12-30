// ganttDock.ts — Projekt-App: der Gantt steht als eigene Fläche unter dem 3D-Viewer statt an der Stelle der Liste.
// Die Tabs Taskmanager und Abspielen zeichnen ihn weiterhin selbst (gleiche Daten und Bedienung), nur an diesen Ort.
// Im Seitenpanel gibt es keinen Dock (null) und der Knopf «Gantt» wechselt wie bisher zwischen Liste und Gantt.
import { createContext, useContext } from "react";

export interface GanttDock {
  /** Element unter dem Viewer; null = Gantt ausgeschaltet */
  ziel: HTMLElement | null;
  hoehe: number;
  /** Leiste zwischen Viewer und Gantt für die Abspielsteuerung; null, solange die Liste links offen ist (dann steht sie im Tab Abspielen) */
  leiste: HTMLElement | null;
  /** Kopfzeile über die ganze Breite: hierhin kommt der Kopf der App */
  kopf: HTMLElement | null;
}

export const GanttDockContext = createContext<GanttDock | null>(null);
export const useGanttDock = () => useContext(GanttDockContext);
