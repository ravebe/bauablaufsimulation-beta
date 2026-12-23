// optimierWorker.ts — Web Worker zu optimierLauf.ts. Hat eigene Modulwerte: die Arbeitszeit der Simulation muss hier gesetzt werden,
// so wie App.tsx es für die Seite tut.
import { rechneLauf } from "./optimierLauf";
import type { OptimierLauf, WorkerAntwort } from "./optimierLauf";
import { setzeArbeitszeit } from "./zeitHelpers";
import { effektiveArbeitszeit } from "./stammdatenHelpers";

self.onmessage = (e: MessageEvent<OptimierLauf>) => {
  let antwort: WorkerAntwort;
  try {
    const l = e.data;
    setzeArbeitszeit(effektiveArbeitszeit(l.stammdaten), l.simEinheit);
    const r = rechneLauf(l);
    antwort = { ...r, tasks: r.tasks.map((t, i) => t === l.tasks[i] ? null : t) };
  } catch (f) { antwort = { fehler: f instanceof Error ? f.message : String(f) }; }
  self.postMessage(antwort);
};
