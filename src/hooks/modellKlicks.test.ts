import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { angeklickt, modellKlicks } from "./modellKlicks";

const g = (...ids: number[]) => ids.map(i => `m:::${i}`);
const TASK = g(1, 2, 3), ART = g(1, 2, 3, 4, 5, 6);

/** Viewer, der verzögert markiert und nur geladene Bauteile kennt */
function aufbau(start: string[], soll: string[] | null, { verzug = 0, geladen = ART.concat(g(9)) } = {}) {
  const v = { auswahl: start, soll, klicks: [] as string[][], gesetzt: 0 };
  const k = modellKlicks({
    lesen: async () => [{ modelId: "m", objectRuntimeIds: v.auswahl.map(x => Number(x.split(":::")[1])) }],
    setzen: async guids => { v.gesetzt++; setTimeout(() => { v.auswahl = guids.filter(x => geladen.includes(x)); }, verzug); },
    soll: () => v.soll, behalten: () => false, onKlick: x => v.klicks.push(x) });
  const uhr = setInterval(k.takt, 200);
  return { v, wechseln: (s: string[]) => { v.soll = s; k.sollGeaendert(); }, ende: () => { k.stop(); clearInterval(uhr); } };
}
const warte = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("modellKlicks", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([0, 700])("markiert beim Wechseln die betroffenen Bauteile, ohne dass das als Klick zählt (Verzug %i ms)", async verzug => {
    const { v, wechseln, ende } = aufbau(g(1), g(1), { verzug });
    await warte(1500);
    expect(v.gesetzt).toBe(0);
    for (const s of [TASK, ART, g(1), TASK]) { wechseln(s); await warte(1500); expect(v.auswahl).toEqual(s); }
    expect(v.klicks).toEqual([]);
    ende();
  });

  it("zählt beim raschen Hin- und Herwechseln nichts als Klick", async () => {
    const { v, wechseln, ende } = aufbau(g(1), g(1), { verzug: 300 });
    await warte(400);
    for (const s of [TASK, ART, g(1), ART, TASK, g(1)]) { wechseln(s); await warte(250); }
    await warte(3000);
    expect(v.auswahl).toEqual(g(1));
    expect(v.klicks).toEqual([]);
    ende();
  });

  it("meldet Klicks innerhalb und ausserhalb der markierten Bauteile und markiert danach wieder alle", async () => {
    const { v, wechseln, ende } = aufbau(g(1), TASK);
    await warte(1000);
    v.auswahl = g(2); await warte(1200);
    expect(v.klicks).toEqual([g(2)]);
    expect(v.auswahl).toEqual(TASK);
    v.auswahl = [...TASK, ...g(9)]; await warte(200); // mit Ctrl
    wechseln([...TASK, ...g(9)]);
    v.auswahl = g(5); await warte(300); // rasch danach
    expect(v.klicks).toEqual([g(2), g(9), g(5)]);
    ende();
  });

  it("nicht geladene Bauteile lösen weder Klicks noch dauerndes Markieren aus", async () => {
    const { v, ende } = aufbau(g(1), TASK, { geladen: g(1, 2) });
    await warte(5000);
    expect([v.klicks, v.gesetzt, v.auswahl]).toEqual([[], 1, g(1, 2)]);
    ende();
  });

  it("ohne soll: löscht die alte Markierung und meldet jeden Klick", async () => {
    const { v, ende } = aufbau(g(1), null);
    await warte(500);
    expect(v.auswahl).toEqual([]);
    v.auswahl = g(4); await warte(1000);
    expect([v.klicks, v.auswahl]).toEqual([[g(4)], g(4)]);
    ende();
  });

  it("mit Ctrl abgewählt ist kein Klick", () => expect(angeklickt(g(1, 2), TASK)).toEqual([]));
});
