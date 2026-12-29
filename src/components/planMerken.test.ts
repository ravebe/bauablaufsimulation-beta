import { describe, expect, it } from "vitest";
import type { AblaufRegel, SimProjekt, Task } from "../types";
import { simRegelnAnwenden } from "./ablaufRegeln";
import { basisplanUebersicht, basisplanVergleich, planName } from "./basisplan";
import { simNachfuehren } from "./nachfuehren";
import { planMerken } from "./planMerken";

const task = (id: string, start: string, end: string, p: Partial<Task> = {}): Task => ({ id, name: id, start, end, typ: "neubau", objektGuids: [], ...p });
const gruppe = (id: string, outlineLevel: number): Task => task(id, "", "", { isGroup: true, outlineLevel });
const regel: AblaufRegel = { id: "r", name: "Geschoss nach Decke darunter", aktiv: true, vor: [{ feld: "kuerzel", werte: ["DE"] }], nach: [], bezug: "darunter", ebene: 2, wartetage: 0 };

describe("planMerken", () => {
  it("zeigt direkt nach dem Merken keine Abweichung, auch wenn Ablaufregeln noch Tasks verschieben", () => {
    // die Stütze im EG beginnt vor dem Ende der Decke im UG: die Regel verschiebt sie bei der nächsten Änderung
    const sim: SimProjekt = { id: "s", name: "S", erstelltAm: "2026-11-01", modelle: [], ablaufRegeln: [regel], tasks: [
      gruppe("Etappe A", 1), gruppe("UG", 2), task("UG-DE", "2026-11-09", "2026-11-10", { bauteilKuerzel: "DE", outlineLevel: 3 }),
      gruppe("EG", 2), task("EG-ST", "2026-11-09", "2026-11-09", { bauteilKuerzel: "ST", outlineLevel: 3 })] };
    expect(simRegelnAnwenden(sim).tasks[4].end).not.toBe("2026-11-09");
    const danach = simNachfuehren(simRegelnAnwenden(planMerken(sim))); // was useUndo nach jeder Änderung tut
    const u = basisplanUebersicht(basisplanVergleich(danach.tasks, danach.basisplan!));
    expect([u.alle, u.spaeter, u.frueher, u.neu, u.entfallen]).toEqual([2, 0, 0, 0, 0]);
  });
  it("schlägt einen Namen mit Datum vor", () => expect(planName(new Date(2026, 11, 9))).toBe("Plan vom 09.12.2026"));
});
