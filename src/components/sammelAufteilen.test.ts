import { describe, it, expect, vi } from "vitest";
import type { Task } from "../types";
import { vorgaengerListe } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { aufteilbareGruppen, etappeNachLage, ladeBoxen, sammelAufteilen } from "./sammelAufteilen";
import { etappeUnbekannt } from "./gruppieren";
import type { Grundriss } from "./sammelAufteilen";
import { gruppenJeTask } from "./gruppenReihenfolge";

const g = (id: string, name: string, outlineLevel: number): Task => ({ id, name, outlineLevel, isGroup: true, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: [] });
const t = (id: string, name: string, objektGuids: string[], p: Partial<Task> = {}): Task => ({ id, name, outlineLevel: 3, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids, ...p });
const r = (x: number, y: number, b = 0.4, h = b): Grundriss => ({ x1: x - b / 2, x2: x + b / 2, y1: y - h / 2, y2: y + h / 2, z1: 0, z2: 3 });

// Et. 1 links (x 0–10), Et. 2 rechts (10–20); Et. 2 hat kein 2. OG
const tasks = (): Task[] => [
  g("e1", "Et. 1", 1), g("e1o1", "1. OG", 2), t("d11", "Decke _ 1. OG_Et. 1", ["d11"], { bauteilKuerzel: "DB" }), g("e1o2", "2. OG", 2), t("d12", "Decke _ 2. OG_Et. 1", ["d12"], { bauteilKuerzel: "DB" }),
  g("e2", "Et. 2", 1), g("e2o1", "1. OG", 2), t("d21", "Decke _ 1. OG_Et. 2", ["d21"], { bauteilKuerzel: "DB", predecessorId: "s", lagDays: 2 }), g("e2o3", "3. OG", 2), t("w", "Wand _ 3. OG_Et. 2", ["w"]),
  g("x", "X", 1), g("xo2", "2. OG", 2), t("s", "Stütze_02 _ 2. OG_X", ["s1", "s2", "s3"], { bauteilKuerzel: "EM", mengen: { e: 10 }, mengenObjekte: { e: { s3: 4 } }, berechneteDauerManuell: 1 }),
];
const boxen = new Map<string, Grundriss>([["d11", r(5, 5, 10)], ["d12", r(5, 5, 10)], ["d21", r(15, 5, 10)], ["w", r(15, 5)], ["s1", r(2, 2)], ["s2", r(8, 8)], ["s3", r(15, 2)]]);

describe("Sammelgruppen nach Lage aufteilen", () => {
  it("findet Sammelgruppen; nur «X» heisst Etappe unbekannt", () => {
    expect(aufteilbareGruppen(tasks())).toEqual(["X"]);
    expect(["X", "Et. X", "alle", "Et. 1-14"].map(w => etappeUnbekannt(w))).toEqual([true, true, false, false]);
  });

  it("Decke im eigenen Geschoss, sonst darunter; ohne Lage keine Zuteilung", () => {
    expect([...etappeNachLage(tasks(), ["X"], ["DB"], boxen)]).toEqual([["s1", "Et. 1"], ["s2", "Et. 1"], ["s3", "Et. 2"]]);
    const ohne = new Map(boxen); ohne.delete("s2");
    expect(etappeNachLage(tasks(), ["X"], ["DB"], ohne).has("s2")).toBe(false);
  });

  it("überlappende Decken (schräges Gebäude): die nächsten Bauteile entscheiden", () => {
    const schraeg = new Map<string, Grundriss>([["d1", r(8, 8, 16)], ["d2", r(12, 12, 16)], ["a", r(9, 9)], ["b", r(13, 13)], ["s", r(12, 12)]]);
    const liste = [g("e1", "Et. 1", 1), g("o1", "1. OG", 2), t("d1", "D", ["d1"], { bauteilKuerzel: "DB" }), t("a", "W", ["a"]),
      g("e2", "Et. 2", 1), g("o2", "1. OG", 2), t("d2", "D", ["d2"], { bauteilKuerzel: "DB" }), t("b", "W", ["b"]), g("x", "X", 1), g("ox", "1. OG", 2), t("s", "S", ["s"])];
    expect(etappeNachLage(liste, ["X"], ["DB"], schraeg).get("s")).toBe("Et. 2");
  });

  it("teilt Mengen, Namen und Vorgänger auf, legt fehlende Geschosse an und entfernt leere Gruppen", () => {
    const neu = sammelAufteilen(tasks(), ["X"], etappeNachLage(tasks(), ["X"], ["DB"], boxen));
    const lage = gruppenJeTask(neu), teile = neu.filter(x => x.name.startsWith("Stütze"));
    expect(teile.map(x => [x.name, x.objektGuids, lage.get(x.id)!.get(1), lage.get(x.id)!.get(2)])).toEqual([
      ["Stütze_02 _ 2. OG_Et. 1", ["s1", "s2"], "Et. 1", "2. OG"], ["Stütze_02 _ 2. OG_Et. 2", ["s3"], "Et. 2", "2. OG"]]);
    expect(teile.reduce((s, x) => s + x.mengen!.e, 0)).toBeCloseTo(10, 9);
    expect(teile.map(x => x.berechneteDauerManuell)).toEqual([1, 1]);
    expect(teile[1].mengenObjekte).toEqual({ e: { s3: 4 } });
    expect(neu.filter(x => x.isGroup).map(x => x.name)).toEqual(["Et. 1", "1. OG", "2. OG", "Et. 2", "1. OG", "2. OG", "3. OG"]);
    expect(vorgaengerListe(neu.find(x => x.id === "d21")!)).toEqual(teile.map(x => ({ id: x.id, lagDays: 2 })));
  });

  it("Bauteile ohne Zuteilung bleiben in der Sammelgruppe", () => {
    const neu = sammelAufteilen(tasks(), ["X"], new Map([["s3", "Et. 2"]]));
    expect(neu.find(x => x.id === "s")).toMatchObject({ name: "Stütze_02 _ 2. OG_X", objektGuids: ["s1", "s2"] });
    expect(neu.some(x => x.id === "x")).toBe(true);
    const gleich = tasks();
    expect(sammelAufteilen(gleich, ["X"], new Map())).toBe(gleich);
  });

  it("lädt die Quader je Modell in Paketen, ungültige fallen weg", async () => {
    const box = vi.fn(async (_m: string, ids: number[]) => ids.map(id => ({ id, boundingBox: { min: { x: id === 7 ? Infinity : 1, y: 1, z: 0 }, max: { x: id === 7 ? -Infinity : 2, y: 2, z: 1 } } })));
    const api = { viewer: { getObjectBoundingBoxes: box } } as unknown as ApiInstance;
    const erg = await ladeBoxen(api, [...Array.from({ length: 600 }, (_, i) => `m:::${i}`), "n:::7", "n:::8", "kaputt"]);
    expect(box.mock.calls.map(c => [c[0], c[1].length])).toEqual([["m", 500], ["m", 100], ["n", 2]]);
    expect(erg.get("n:::8")).toEqual({ x1: 1, y1: 1, x2: 2, y2: 2, z1: 0, z2: 1 });
    expect(erg.has("n:::7")).toBe(false);
  });
});
