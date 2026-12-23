import { describe, it, expect } from "vitest";
import type { Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { stelleVersionUm, wendeUmstellungAn, runtimeIdsDesModells } from "./modellVersionHelpers";

// Viewer-Attrappe: je Version eigene Runtime-IDs für dieselben IFC-GUIDs
function fakeApi(versionen: Record<string, Record<number, string>>): ApiInstance {
  let geladen = "";
  return {
    viewer: {
      toggleModelVersion: async (m: { versionId?: string }) => { geladen = m.versionId ?? ""; },
      convertToObjectIds: async (_mid: string, ids: number[]) => ids.map(i => versionen[geladen][i]),
      convertToObjectRuntimeIds: async (_mid: string, guids: string[]) =>
        guids.map(g => Number(Object.entries(versionen[geladen]).find(([, x]) => x === g)?.[0] ?? NaN)),
    },
  } as unknown as ApiInstance;
}

const OHNE_WARTEN = async () => {};
const task = (id: string, objektGuids: string[]): Task => ({ id, name: id, start: "2026-01-01", end: "2026-01-02", typ: "neubau", objektGuids });

describe("modellVersionHelpers", () => {
  it("überträgt Zuordnungen über IFC-GUIDs auf die neuen Runtime-IDs", async () => {
    const api = fakeApi({ v1: { 1: "WAND", 2: "DECKE", 3: "ALT" }, v2: { 10: "DECKE", 11: "WAND" } });
    const tasks = [task("a", ["m:::1", "x:::1"]), task("b", ["m:::2", "m:::3"])];
    expect(runtimeIdsDesModells(tasks, "m")).toEqual([1, 2, 3]);
    const u = await stelleVersionUm(api, "m", "v1", "v2", tasks, undefined, OHNE_WARTEN);
    expect(u.umgestellt).toBe(2);
    expect(u.fehlend).toEqual([{ guid: "m:::3", ifcGuid: "ALT" }]);
    const neu = wendeUmstellungAn(tasks, u.mapping, u.fehlend);
    expect(neu[0].objektGuids).toEqual(["m:::11", "x:::1"]); // anderes Modell unberührt
    expect(neu[1].objektGuids).toEqual(["m:::10"]);           // nicht mehr vorhanden → aus dem Task
    // Reparatur (ohne fehlend): nichts entfernen
    expect(wendeUmstellungAn(tasks, u.mapping)[1].objektGuids).toEqual(["m:::10", "m:::3"]);
  });

  it("entfernt fehlende Bauteile auch, wenn sonst nichts umzustellen ist", () => {
    const t = task("a", ["m:::1"]);
    expect(wendeUmstellungAn([t], new Map(), [{ guid: "m:::1" }])[0].objektGuids).toEqual([]);
  });

  it("tauscht 1 → 2 und 2 → 1 richtig, auch bei den Einzelmengen", () => {
    const t = { ...task("a", ["m:::1"]), mengenObjekte: { beton: { "m:::1": 5, "m:::2": 7, "x:::1": 9 } } };
    const neu = wendeUmstellungAn([t, task("b", ["m:::2"])], new Map([["m:::1", "m:::2"], ["m:::2", "m:::1"]]));
    expect(neu.map(x => x.objektGuids)).toEqual([["m:::2"], ["m:::1"]]);
    expect(neu[0].mengenObjekte).toEqual({ beton: { "m:::2": 5, "m:::1": 7, "x:::1": 9 } });
  });

  it("eine frei gewordene alte ID gehört nachher nur noch dem neuen Bauteil", () => {
    // Bauteil 1 fällt weg, Bauteil 2 heisst neu 1
    const t1 = { ...task("a", ["m:::1"]), mengenObjekte: { beton: { "m:::1": 5 } } };
    const t2 = { ...task("b", ["m:::2"]), mengenObjekte: { beton: { "m:::2": 7 } } };
    const neu = wendeUmstellungAn([t1, t2], new Map([["m:::2", "m:::1"]]), [{ guid: "m:::1" }]);
    expect(neu.map(x => x.objektGuids)).toEqual([[], ["m:::1"]]);
    expect(neu.map(x => x.mengenObjekte)).toEqual([{ beton: {} }, { beton: { "m:::1": 7 } }]);
  });

  it("fragt fehlende Bauteile nochmals ab, solange das Modell noch lädt", async () => {
    const versionen = { v1: { 1: "A", 2: "B" }, v2: { 5: "A" } as Record<number, string> };
    const api = fakeApi(versionen);
    let abfragen = 0;
    const u = await stelleVersionUm(api, "m", "v1", "v2", [task("a", ["m:::1", "m:::2"])], undefined,
      async () => { if (++abfragen === 2) versionen.v2[6] = "B"; });
    expect(u.fehlend).toEqual([]);
    expect([...u.mapping.values()]).toEqual(["m:::5", "m:::6"]);
  });
});
