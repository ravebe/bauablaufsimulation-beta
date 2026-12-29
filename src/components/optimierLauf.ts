// optimierLauf.ts — «Auslastung optimieren» ausserhalb des Seiten-Threads: ein Lauf dauert bei einigen hundert Tasks rund eine
// Sekunde, die Vorschau rechnet bis zu drei, der Vergleich der Reihenfolgen vier und «Kräne vorschlagen» bis 24 davon. Im Web Worker
// (optimierWorker.ts) bleibt die Extension dabei bedienbar, und unabhängige Läufe rechnen gleichzeitig. Geht kein Worker (alter
// Browser, Datei nach einem Update nicht mehr da), wird wie früher auf der Seite gerechnet, ein Lauf nach dem andern.
import type { Task, Kran } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { Kalender } from "./kalenderHelpers";
import type { Zeiteinheit } from "./zeitHelpers";
import { optimiereAuslastung } from "./auslastungOptimieren";
import type { FestWiderspruch, OptimierReihenfolge, OptimierOptionen } from "./auslastungOptimierenKran";

export interface OptimierLauf {
  tasks: Task[]; stammdaten: Stammdaten; kalender: Kalender; kraene: Kran[];
  /** Zeiteinheit, in der gerechnet wird */ einheit: Zeiteinheit;
  /** Zeiteinheit der Simulation — wie in App.tsx für das Einrasten der Zeiten (zeitHelpers.ts) */ simEinheit?: Zeiteinheit;
  reihenfolge: OptimierReihenfolge; luecken: boolean;
  optionen: Omit<OptimierOptionen, "bericht" | "status">;
}
export interface LaufErgebnis { tasks: Task[]; gelockert: string[]; /** Ursachen dazu */ widersprueche: FestWiderspruch[]; abgebrochen: boolean }
/** Antwort des Workers: je Task der neue Stand, null = unverändert */
export type WorkerAntwort = { tasks: (Task | null)[]; gelockert: string[]; widersprueche: FestWiderspruch[]; abgebrochen: boolean } | { fehler: string };

export function rechneLauf(l: OptimierLauf): LaufErgebnis {
  const bericht = { gelockert: [] as string[], widersprueche: [] as FestWiderspruch[] }, status: { abgebrochen?: boolean } = {};
  const tasks = optimiereAuslastung(l.tasks, l.stammdaten, l.kalender, l.einheit, l.kraene, l.reihenfolge, l.luecken, { ...l.optionen, bericht, status });
  return { tasks, gelockert: bericht.gelockert, widersprueche: bericht.widersprueche, abgebrochen: !!status.abgebrochen };
}

interface Auftrag { lauf: OptimierLauf; signal?: AbortSignal; fertig: (e: LaufErgebnis | null) => void; fehler: (e: unknown) => void }
const warteschlange: Auftrag[] = [];
const frei: Worker[] = [];
let anzahl = 0; // laufende und freie Worker
let ohneWorker = typeof Worker === "undefined";
let kette: Promise<unknown> = Promise.resolve(); // Läufe auf der Seite nacheinander

/** Ein Kern bleibt für die Seite */
const hoechstens = () => Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));

function aufDerSeite(a: Auftrag): void {
  kette = kette.then(() => new Promise(weiter => setTimeout(weiter, 20))).then(() => {
    if (a.signal?.aborted) return a.fertig(null);
    try { a.fertig(rechneLauf(a.lauf)); } catch (e) { a.fehler(e); }
  });
}

function weiter(): void {
  while (warteschlange.length) {
    if (ohneWorker) { aufDerSeite(warteschlange.shift()!); continue; }
    if (!frei.length && anzahl >= hoechstens()) return;
    const a = warteschlange.shift()!;
    if (a.signal?.aborted) { a.fertig(null); continue; }
    let w = frei.pop();
    if (!w) {
      try { w = new Worker(new URL("./optimierWorker.ts", import.meta.url), { type: "module" }); anzahl++; }
      catch { ohneWorker = true; aufDerSeite(a); continue; }
    }
    imWorker(a, w);
  }
}

function imWorker(a: Auftrag, w: Worker): void {
  const loesen = () => { w.onmessage = w.onerror = w.onmessageerror = null; a.signal?.removeEventListener("abort", abbrechen); };
  const beenden = () => { loesen(); w.terminate(); anzahl--; };
  const abbrechen = () => { beenden(); a.fertig(null); weiter(); };
  // Worker lässt sich nicht laden oder antwortet nicht lesbar → ab jetzt auf der Seite rechnen
  const aufgeben = () => { beenden(); ohneWorker = true; aufDerSeite(a); weiter(); };
  w.onmessage = (e: MessageEvent<WorkerAntwort>) => {
    loesen();
    frei.push(w);
    const r = e.data;
    if ("fehler" in r) a.fehler(new Error(r.fehler));
    // unveränderte Tasks behalten ihre Identität
    else a.fertig({ tasks: r.tasks.map((t, i) => t ?? a.lauf.tasks[i]), gelockert: r.gelockert, widersprueche: r.widersprueche, abgebrochen: r.abgebrochen });
    weiter();
  };
  w.onerror = e => { e.preventDefault(); aufgeben(); };
  w.onmessageerror = aufgeben;
  a.signal?.addEventListener("abort", abbrechen);
  try { w.postMessage(a.lauf); } catch { aufgeben(); }
}

/** Einen Lauf im Hintergrund rechnen — null, wenn er über signal abgebrochen wurde */
export function optimiereImHintergrund(lauf: OptimierLauf, signal?: AbortSignal): Promise<LaufErgebnis | null> {
  return new Promise((fertig, fehler) => { warteschlange.push({ lauf, signal, fertig, fehler }); weiter(); });
}
