import { describe, it, expect, afterEach, vi } from "vitest";
import type { Task } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { rechneLauf } from "./optimierLauf";
import type { OptimierLauf } from "./optimierLauf";
import { setzeArbeitszeit } from "./zeitHelpers";

const SD = { ...LEERE_STAMMDATEN, arbeitszeitStdProTag: 8.5, gewerke: [{ key: "sch", label: "Schalung", einheit: "m2",
  raten: [{ kuerzel: "WB", bezeichnung: "Wand", leistungswertHProEinheit: 1, anzahlPersonen: 4, chfProEinheit: null }] }] } as Stammdaten;
const task = (id: string, menge: number, p: Partial<Task> = {}): Task =>
  ({ id, name: id, typ: "neubau", objektGuids: [], start: "2026-11-09", end: "2026-11-09", bauteilKuerzel: "WB", mengen: { sch: menge }, ...p });
const LAUF: OptimierLauf = { tasks: [task("g", 0, { isGroup: true }), task("a", 12), task("b", 20, { predecessorId: "a" })],
  stammdaten: SD, kalender: LEERER_KALENDER, kraene: [], einheit: "stunden", simEinheit: "stunden", reihenfolge: "gantt", luecken: true, optionen: { abBeginn: true } };

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); setzeArbeitszeit(undefined); });

/** Worker-Ersatz: führt das echte Worker-Modul mit eigenen Modulwerten aus, Nachrichten werden wie im Browser kopiert */
async function mitWorker(verhalten: "rechnet" | "laedt nicht" | "antwortet nie") {
  const alle: { beendet: boolean }[] = [];
  const buehne: { onmessage?: (e: { data: unknown }) => void; postMessage?: (x: unknown) => void } = {};
  vi.stubGlobal("self", buehne);
  vi.resetModules();
  await import("./optimierWorker");
  vi.stubGlobal("Worker", class {
    onmessage: ((e: { data: unknown }) => void) | null = null; onerror: ((e: { preventDefault(): void }) => void) | null = null; onmessageerror = null; beendet = false;
    constructor() { alle.push(this); }
    terminate() { this.beendet = true; }
    postMessage(x: unknown) {
      const kopie = structuredClone(x);
      setTimeout(() => {
        if (verhalten === "laedt nicht") this.onerror?.({ preventDefault() {} });
        if (verhalten !== "rechnet") return;
        buehne.postMessage = y => this.onmessage?.({ data: structuredClone(y) });
        buehne.onmessage!({ data: kopie });
      });
    }
  });
  vi.resetModules();
  return { ...await import("./optimierLauf"), alle };
}

describe("Optimieren im Hintergrund", () => {
  it("rechnet im Worker dasselbe wie auf der Seite, auch mit eigener Arbeitszeit", async () => {
    setzeArbeitszeit({ beginn: "07:30", mittagVon: "12:00", mittagBis: "13:00", ende: "17:00" }, "stunden");
    const seite = rechneLauf(LAUF);
    setzeArbeitszeit(undefined);
    expect(rechneLauf(LAUF).tasks).not.toEqual(seite.tasks); // die Arbeitszeit wirkt sich aus
    const { optimiereImHintergrund } = await mitWorker("rechnet");
    const erg = (await optimiereImHintergrund(LAUF))!;
    expect(erg).toEqual(seite);
    expect(erg.tasks[0]).toBe(LAUF.tasks[0]); // unverändert = dasselbe Objekt
  });
  it("rechnet auf der Seite weiter, wenn der Worker nicht geladen werden kann", async () => {
    const { optimiereImHintergrund, alle } = await mitWorker("laedt nicht");
    const erg = await Promise.all([1, 2, 3].map(() => optimiereImHintergrund(LAUF)));
    for (const e of erg) expect(e!.tasks[1].tagesArbeit).toBeDefined();
    expect(alle.every(w => w.beendet)).toBe(true);
  });
  it("bricht laufende und wartende Läufe ab", async () => {
    const { optimiereImHintergrund, alle } = await mitWorker("antwortet nie");
    const abbruch = new AbortController();
    const laeufe = Array.from({ length: 6 }, () => optimiereImHintergrund(LAUF, abbruch.signal));
    abbruch.abort();
    expect(await Promise.all(laeufe)).toEqual(Array(6).fill(null));
    expect(alle.length).toBeGreaterThan(0);
    expect(alle.every(w => w.beendet)).toBe(true);
  });
});
