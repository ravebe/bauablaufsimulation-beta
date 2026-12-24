import { describe, it, expect } from "vitest";
import type { SimProjekt, Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import type { Stammdaten } from "./stammdatenHelpers";
import { modellwechselRechnen, modellwechselUebernehmen, modellwechselVorbereiten } from "./modellwechselAblauf";
import { bauteilBericht, mengenBericht, pruefGruppen, weichtAb, zuVieleFehlen } from "./modellwechselBericht";
import { mengenStandJetzt, modelleMitAltenMengen } from "./mengenBerechnung";

// Viewer-Attrappe: je Version Runtime-ID → [IFC-GUID, Volumen]; ohne Volumen fehlt das Attribut
type Version = Record<number, [string, number?]>;
function fakeApi(versionen: Record<string, Version>) {
  let geladen = "v1";
  const api = { viewer: {
    toggleModelVersion: async (m: { versionId?: string }) => { geladen = m.versionId ?? ""; },
    convertToObjectIds: async (_: string, ids: number[]) => ids.map(i => versionen[geladen][i]?.[0]),
    convertToObjectRuntimeIds: async (_: string, guids: string[]) => guids.map(g => Object.entries(versionen[geladen]).find(([, x]) => x[0] === g)?.[0]),
    getObjects: async () => [{ objectRuntimeIds: Object.keys(versionen[geladen]).map(Number) }],
    getObjectProperties: async (_: string, ids: number[]) => ids.map(id => ({ id, class: versionen[geladen][id][0] === "RAUM" ? "IfcSpace" : "IfcWall",
      properties: [{ name: "Q", properties: versionen[geladen][id][1] === undefined ? [] : [{ name: "V", value: versionen[geladen][id][1] }] }] })),
    getLayers: async () => [],
  } } as unknown as ApiInstance;
  return { api, geladen: () => geladen };
}
const stammdaten = { arbeitszeitStdProTag: 8, umsatzChfProMannstunde: 100, gewerke: [{ key: "beton", label: "Beton", einheit: "m³",
  raten: [{ kuerzel: "W", leistungswertHProEinheit: 1, anzahlPersonen: 1, chfProEinheit: 200, formel: "{Q||V}" }] }] } as unknown as Stammdaten;
const task = (id: string, objektGuids: string[], p: Partial<Task> = {}): Task =>
  ({ id, name: id, start: "2026-01-05", end: "2026-01-06", typ: "neubau", bauteilKuerzel: "W", objektGuids, ...p });
const auto = (m: number): Partial<Task> => ({ mengen: { beton: m }, mengenQuelle: { beton: "auto" } });
const ohneWarten = async () => {};
const still = () => {};

const V: Record<string, Version> = {
  v1: { 1: ["A", 8], 2: ["B", 16], 3: ["C", 4], 4: ["D", 5], 5: ["LOS", 1], 6: ["E", 3], 7: ["AUS", 1] },
  // A und B tauschen die Runtime-ID, C ist weg (ID 3 gehört nun NEU), D ohne Volumen, RAUM ist kein Bauteil
  v2: { 1: ["B", 24], 2: ["A", 8], 3: ["NEU", 9], 4: ["D"], 5: ["LOS", 1], 6: ["E", 3], 8: ["RAUM"] },
};
const sim = (): SimProjekt => ({ id: "s", name: "S", erstelltAm: "", stammdaten, modelle: [{ id: "m", name: "M.ifc", versionId: "v1" }, { id: "x", name: "X.ifc", versionId: "x1" }],
  ausgeschlossen: [{ guid: "m:::7" }],
  tasks: [
    task("a", ["m:::1"], auto(8)), task("b", ["m:::2"], auto(16)), task("d", ["m:::4"], auto(5)),
    task("hand", ["m:::3", "m:::6"], { mengen: { beton: 50 }, mengenQuelle: { beton: "manuell" } }),
    task("fremd", ["x:::1"], auto(77)),
  ] });

async function plan(s = sim()) {
  const { api, geladen } = fakeApi(V);
  const v = await modellwechselVorbereiten(api, s, "m", "v2", still, ohneWarten);
  return { p: await modellwechselRechnen(api, s, v, still), geladen };
}

describe("Modellwechsel", () => {
  it("rechnet Bauteile, neue Bauteile und Mengen, ohne die Simulation zu ändern", async () => {
    const s = sim(), kopie = structuredClone(s);
    const { p, geladen } = await plan(s);
    expect(s).toEqual(kopie);
    expect(geladen()).toBe("v2");
    expect(p.bauteile).toEqual({ zugeordnet: 4, fehlend: 1, fehlendJeTask: [{ taskId: "hand", name: "hand", anzahl: 1, leer: false }], fehlendAusgeschlossen: 1 });
    expect(p.neue).toEqual(["m:::3"]); // LOS war schon vorher da, RAUM ist kein Bauteil
    expect(p.bericht.aenderungen).toEqual([{ taskId: "b", name: "b", dauerAlt: 2, dauerNeu: 3, zeilen: [{ gewerk: "Beton", einheit: "m³", alt: 16, neu: 24 }] }]);
    expect(p.bericht.pruefen.map(x => [x.taskId, x.art, x.alt, x.neu])).toEqual([["d", "keinWert", 5, null], ["hand", "vonHand", 50, 50]]);
    expect(p.bericht.ertrag.neu - p.bericht.ertrag.alt).toBe((8 - 5) * 200);
    expect(p.bericht.lohn.neu - p.bericht.lohn.alt).toBe((8 - 5) * 100);
  });

  it("kennzeichnet Unterschiede, die schon die bisherige Version hätte (alte Berechnung)", async () => {
    const s = sim();
    s.tasks[0] = task("a", ["m:::1"], auto(99)); // v1 und v2 liefern beide 8
    s.tasks.push(task("los", ["m:::5"], auto(7)));
    const { p } = await plan(s);
    expect(p.bericht.aenderungen.map(t => [t.taskId, !!t.zeilen[0].nichtVomModell])).toEqual([["a", true], ["b", false], ["los", true]]);
    expect(p.bericht.pruefen.find(x => x.taskId === "d")?.nichtVomModell).toBeUndefined(); // v1 hat hier einen Wert
  });

  it("wartet, wenn der Viewer die Objektliste nach dem Laden noch leer liefert", async () => {
    const { api } = fakeApi(V);
    const echt = api.viewer.getObjects;
    let leer = 0;
    (api.viewer as unknown as { getObjects: unknown }).getObjects = async (...a: unknown[]) => leer++ % 4 < 2 ? [] : (echt as (...x: unknown[]) => unknown)(...a);
    expect((await modellwechselVorbereiten(api, sim(), "m", "v2", still, ohneWarten)).neue).toEqual(["m:::3"]);
  });

  it("übernimmt alles auf einmal: Tasks, Ausschlüsse, Version und Mengen", async () => {
    const neu = modellwechselUebernehmen(sim(), (await plan()).p, true);
    expect(neu.tasks.map(t => t.objektGuids)).toEqual([["m:::2"], ["m:::1"], ["m:::4"], ["m:::6"], ["x:::1"]]);
    expect(neu.tasks.map(t => t.mengen?.beton)).toEqual([8, 24, undefined, 50, 77]);
    expect(neu.ausgeschlossen).toEqual([]);
    expect(neu.modelle.map(m => m.versionId)).toEqual(["v2", "x1"]);
    expect(modelleMitAltenMengen(neu)).toEqual([]);
  });

  it("ohne neue Mengen: alte Werte bleiben, «Mengen veraltet» meldet sich bis zur nächsten Berechnung", async () => {
    const neu = modellwechselUebernehmen(sim(), (await plan()).p, false);
    expect(neu.tasks.map(t => t.mengen?.beton)).toEqual([8, 16, 5, 50, 77]);
    expect(neu.tasks[1].objektGuids).toEqual(["m:::1"]);
    expect(modelleMitAltenMengen(neu)).toEqual(["M.ifc"]);
    expect(modelleMitAltenMengen({ ...neu, mengenModellStand: mengenStandJetzt(neu) })).toEqual([]);
  });

  it("ältere Projekte ohne Mengenstand: keine Meldung", () => {
    expect(modelleMitAltenMengen(sim())).toEqual([]);
  });

  it("Abbrechen im Schritt bricht die Rechnung ab", async () => {
    const { api } = fakeApi(V);
    await expect(modellwechselVorbereiten(api, sim(), "m", "v2", s => { if (s === "zuordnen") throw new Error("ab"); }, ohneWarten)).rejects.toThrow("ab");
  });
});

describe("Bericht", () => {
  it("lässt Rundung unter 0.1 % weg", () => {
    expect(weichtAb(1000, 1000.9)).toBe(false);
    expect(weichtAb(1000, 1002)).toBe(true);
    expect(weichtAb(null, 3)).toBe(true);
    expect(weichtAb(0, 0)).toBe(false);
  });
  it("Task ohne verbleibende Bauteile ist als leer markiert", () => {
    expect(bauteilBericht({ tasks: [task("a", ["m:::1"])] }, { mapping: new Map(), fehlend: [{ guid: "m:::1" }] }).fehlendJeTask[0].leer).toBe(true);
  });
  it("warnt erst über 20 % fehlender Bauteile", () => {
    const b = (zugeordnet: number, fehlend: number) => zuVieleFehlen({ zugeordnet, fehlend, fehlendJeTask: [], fehlendAusgeschlossen: 0 });
    expect(b(80, 20)).toBe(false);
    expect(b(79, 21)).toBe(true);
    expect(b(0, 0)).toBe(false);
  });
  it("neu fehlerhafte Bauteile bei vorhandener Summe: «teilweise»", () => {
    const vor = task("a", ["m:::1", "m:::2"], auto(10));
    const nach: Task = { ...vor, mengen: { beton: 6 }, mengenQuelle: { beton: "fehler" }, mengenInfo: { beton: "1 von 2" } };
    expect(mengenBericht([vor], [nach], stammdaten).pruefen).toMatchObject([{ art: "teilweise", info: "1 von 2", alt: 10, neu: 6 }]);
  });
  it("Prüfpunkte mit gleicher Ursache werden ein Eintrag, Ursachen aus dem Modell zuerst", () => {
    const p = (taskId: string, gewerk: string, info: string, nichtVomModell?: boolean) =>
      ({ taskId, name: taskId, gewerk, einheit: "m³", alt: 1, neu: null, art: "keinWert" as const, info, bauteileWeg: 0, nichtVomModell });
    const g = pruefGruppen([p("a", "Beton", "7 von 7 Bauteilen ohne Wert für M||V", true), p("a", "Bewehrung", "7 von 7 Bauteilen ohne Wert für M||V", true),
      p("b", "Beton", "6 von 6 Bauteilen ohne Wert für M||V", true), p("c", "Beton", "1 von 1 Bauteilen ohne Wert für M||V")]);
    expect(g.map(x => [x.nichtVomModell, x.grund, x.tasks.map(t => [t.taskId, t.punkte.length])])).toEqual([
      [false, "Bauteile ohne Wert für M › V", [["c", 1]]], [true, "Bauteile ohne Wert für M › V", [["a", 2], ["b", 1]]]]);
  });
});
