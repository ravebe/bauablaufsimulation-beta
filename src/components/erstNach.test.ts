// erstNach.test.ts — markierte Bauteile erst nach der zugehörigen Decke, auch bei anderer oder fehlender Gliederung.
import { describe, it, expect } from "vitest";
import type { AblaufRegel, SimProjekt, Task } from "../types";
import { vorgaengerListe } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { Grundriss } from "./sammelAufteilen";
import { nachzuegler, simRegelnAnwenden } from "./ablaufRegeln";
import type { ApiInstance } from "../hooks/useApi";
import { auswahlTeile, erstNach as einordnen, spaetereTrennen, mengenAnteile, zielArten, zielFinden } from "./erstNach";

const rate = (kuerzel: string, bezeichnung: string) => ({ kuerzel, bezeichnung, stdProEinheit: 1, minPersonen: 1 });
const stammdaten = { arbeitszeitStdProTag: 8, gewerke: [{ key: "beton", label: "Beton", einheit: "m³", raten: [rate("BP", "Bodenplatte"), rate("FR", "Frostriegel"), rate("WB", "Wand"), rate("DE", "Geschossdecke")] }] } as unknown as Stammdaten;
const g = (id: string, name: string, outlineLevel: number): Task => ({ id, name, start: "2026-01-05", end: "2026-01-05", typ: "neubau", objektGuids: [], isGroup: true, outlineLevel });
const t = (id: string, name: string, kuerzel: string, start: string, end: string, guids: string[], extra: Partial<Task> = {}): Task =>
  ({ id, name, start, end, typ: "neubau", objektGuids: guids, bauteilKuerzel: kuerzel, outlineLevel: 3, ...extra });
const etappe = (nr: number, extra: Partial<Task> = {}): Task[] => [
  g(`E${nr}`, `Et. ${nr}`, 1), g(`U${nr}`, "UG", 2),
  t(`F${nr}`, `Frostriegel _ UG_Et. ${nr}`, "FR", "2026-01-05", "2026-01-06", [`f${nr}a`, `f${nr}b`, `f${nr}c`, `f${nr}d`], { mengen: { beton: 40 }, ...extra }),
  t(`B${nr}`, `Bodenplatte _ UG_Et. ${nr}`, "BP", "2026-01-07", "2026-01-08", [`b${nr}`], { mengen: { beton: 10 } }),
  t(`W${nr}`, `Wand _ UG_Et. ${nr}`, "WB", "2026-01-09", "2026-01-12", [`w${nr}`], { mengen: { beton: 10 } }),
  t(`D${nr}`, `Decke _ UG_Et. ${nr}`, "DE", "2026-01-13", "2026-01-14", [`d${nr}`], { mengen: { beton: 10 } }),
];
const regel = (id: string, vor: string, nach: string): AblaufRegel => ({ id, name: id, aktiv: true, vor: [{ feld: "kuerzel", werte: [vor] }], nach: [{ feld: "kuerzel", werte: [nach] }], bezug: "gleich", ebene: 2, wartetage: 0 });
const regeln = [regel("r1", "FR", "BP"), regel("r2", "BP", "WB"), regel("r3", "WB", "DE")];
const sim = (tasks: Task[], extra: Partial<SimProjekt> = {}) => ({ id: "s", name: "s", modelle: [], tasks, stammdaten, ablaufRegeln: regeln, ...extra }) as unknown as SimProjekt;
const vor = (tasks: Task[], id: string) => vorgaengerListe(tasks.find(x => x.id === id)!).map(v => v.id);
const wahl = (s: SimProjekt, guids: string[], kuerzel = "DE", boxen = new Map<string, Grundriss>()) => { const teile = auswahlTeile(s.tasks, new Set(guids)); return teile.map(x => ({ ...x, ziele: zielFinden(s.tasks, x, kuerzel, boxen)?.ids ?? [] })); };

const erstNach = (...a: Parameters<typeof einordnen>) => einordnen(...a).sim;

describe("erstNach", () => {
  it("trennt die markierten Bauteile je Etappe ab und hängt sie an die Decke derselben Etappe", () => {
    const s = simRegelnAnwenden(sim([...etappe(1), ...etappe(2)]));
    const erg = simRegelnAnwenden(erstNach(s, wahl(s, ["f1a", "f2b", "f2c"])));
    const neu = erg.tasks.filter(x => x.erstNach);
    expect(neu.map(x => [x.name, x.objektGuids, x.erstNach, x.mengen])).toEqual([
      ["Frostriegel (nach Decke) _ UG_Et. 1", ["f1a"], ["D1"], { beton: 10 }],
      ["Frostriegel (nach Decke) _ UG_Et. 2", ["f2b", "f2c"], ["D2"], { beton: 20 }]]);
    expect(neu.every(x => x.start > "2026-01-14" && x.bauteilKuerzel === "FR" && x.outlineLevel === 3)).toBe(true);
    const rest = erg.tasks.find(x => x.id === "F1")!;
    expect([rest.name, rest.objektGuids, rest.mengen, rest.start, rest.end]).toEqual(["Frostriegel _ UG_Et. 1", ["f1b", "f1c", "f1d"], { beton: 30 }, "2026-01-05", "2026-01-06"]);
    // direkt hinter dem Rest, also in derselben Gruppe
    expect(erg.tasks.findIndex(x => x.id === neu[0].id)).toBe(erg.tasks.findIndex(x => x.id === "F1") + 1);
  });

  it("nimmt den gewählten Namen, oder verschiebt auf Wunsch den ganzen Task", () => {
    const s = simRegelnAnwenden(sim(etappe(1))), [teil] = wahl(s, ["f1a"]);
    expect(erstNach(s, [{ ...teil, name: " Zwischenwände " }]).tasks.find(x => x.erstNach)).toMatchObject({ name: "Zwischenwände", objektGuids: ["f1a"] });
    expect(erstNach(s, [{ ...teil, name: "  " }]).tasks.find(x => x.erstNach)?.name).toBe("Frostriegel (nach Decke) _ UG_Et. 1");
    const ganz = erstNach(s, [{ ...teil, ganz: true }]).tasks;
    expect(ganz).toHaveLength(s.tasks.length);
    expect(ganz.find(x => x.id === "F1")).toMatchObject({ erstNach: ["D1"], objektGuids: ["f1a", "f1b", "f1c", "f1d"] });
  });

  it("die Ablaufregeln bleiben ganz: Niemand wartet auf die herausgelösten Bauteile", () => {
    const s = simRegelnAnwenden(sim(etappe(1)));
    for (const guids of [["f1a"], ["f1a", "f1b", "f1c", "f1d"], ["b1"]]) {
      const erg = simRegelnAnwenden(erstNach(s, wahl(s, guids))), neu = erg.tasks.find(x => x.erstNach)!;
      expect(erg.tasks.some(x => vor(erg.tasks, x.id).includes(neu.id))).toBe(false);
      expect(vor(erg.tasks, "D1")).toEqual(["W1"]);
      expect(vor(erg.tasks, neu.id)).toContain("D1");
      expect(erg.tasks.find(x => x.id === "D1")!.end).toBe("2026-01-14");
      expect(nachzuegler(erg.tasks, regeln, stammdaten)).toEqual(new Set([neu.id]));
    }
    // ganze Bodenplatte später: die Wände warten weiterhin auf die Frostriegel davor
    expect(vor(simRegelnAnwenden(erstNach(s, wahl(s, ["b1"]))).tasks, "W1")).toEqual(["F1"]);
    // Vorgänger von Hand gelöscht: wieder ein gewöhnlicher Task
    const erg = simRegelnAnwenden(erstNach(s, wahl(s, ["b1"])));
    const ohne = simRegelnAnwenden({ ...erg, tasks: erg.tasks.map(x => x.id === "B1" ? { ...x, predecessorId: undefined, weitereVorgaenger: undefined } : x) });
    expect(vor(ohne.tasks, "W1")).toContain("B1");
  });

  it("ein ganz markierter Task bleibt derselbe; wartet das Ziel von Hand auf ihn, ist es ein Konflikt", () => {
    const s = sim(etappe(1)), erg = erstNach(s, wahl(s, ["b1"]));
    expect(erg.tasks).toHaveLength(s.tasks.length);
    expect(erg.tasks.find(x => x.id === "B1")).toMatchObject({ name: "Bodenplatte _ UG_Et. 1", start: "2026-01-15", erstNach: ["D1"] });
    const hand = sim(etappe(1).map(x => x.id === "D1" ? { ...x, predecessorId: "W1" } : x.id === "W1" ? { ...x, predecessorId: "B1" } : x));
    expect(einordnen(hand, wahl(hand, ["b1"])).konflikte).toEqual([{ task: "B1", frueher: "D1", spaeter: "B1" }]);
    expect(erstNach(hand, [{ ...auswahlTeile(hand.tasks, new Set(["b1"]))[0], ziele: [] }])).toBe(hand);
  });

  it("Mengen nach Anteil, die Summe bleibt; Einzelwerte und Meldungen gehen mit ihren Bauteilen", () => {
    const s = sim(etappe(1, { mengenObjekte: { beton: { f1a: 3, f1b: 5 } }, ist: { fertig: { f1a: "2026-01-06", f1b: "2026-01-06" } }, optimierung: { freigabe: "x", start: "x", vorgaenger: ["Z"] }, predecessorId: "Z", weitereVorgaenger: [{ id: "D1", lagDays: 2 }] }));
    const erg = erstNach(s, wahl(s, ["f1a"]), new Map([["F1", { beton: 0.3 }]]));
    const neu = erg.tasks.find(x => x.erstNach)!, rest = erg.tasks.find(x => x.id === "F1")!;
    expect([neu.mengen, rest.mengen]).toEqual([{ beton: 12 }, { beton: 28 }]);
    expect([neu.mengenObjekte, rest.mengenObjekte]).toEqual([{ beton: { f1a: 3 } }, { beton: { f1b: 5 } }]);
    expect([neu.ist?.fertig, rest.ist?.fertig]).toEqual([{ f1a: "2026-01-06" }, { f1b: "2026-01-06" }]);
    // der vom Optimieren gesetzte Vorgänger wird nicht vererbt, die Wartetage zur Decke bleiben
    expect(vorgaengerListe(neu)).toEqual([{ id: "D1", lagDays: 2 }]);
  });

  it("liest die Anteile aus den Formeln, ohne Formel oder Attribut keine", async () => {
    const api = { viewer: { getObjectProperties: async (_: string, ids: number[]) => ids.map(id => ({ id, properties: [{ name: "Q", properties: id === 9 ? [] : [{ name: "V", value: id }] }] })), getLayers: async () => [] } } as unknown as ApiInstance;
    const mitFormel = { ...stammdaten, gewerke: stammdaten.gewerke.map(x => ({ ...x, raten: x.raten.map(r => ({ ...r, formel: "{Q||V}" })) })) };
    const s = sim([t("F", "Riegel", "FR", "2026-01-05", "2026-01-06", ["m:::1", "m:::2", "m:::3", "m:::4"]), t("O", "Platte", "BP", "2026-01-05", "2026-01-06", ["m:::8", "m:::9"])], { stammdaten: mitFormel });
    const a = await mengenAnteile(api, s, auswahlTeile(s.tasks, new Set(["m:::1", "m:::2", "m:::8"])));
    expect([...a]).toEqual([["F", { beton: 0.3 }], ["O", {}]]);
  });

  it("ohne passende Gruppe entscheidet die Lage, ohne Lage nichts", () => {
    const flach = [t("F", "Riegel", "FR", "2026-01-05", "2026-01-06", ["f"]), t("X", "Slab A", "DE", "2026-01-07", "2026-01-08", ["x"]), t("Y", "Slab B", "DE", "2026-01-07", "2026-01-08", ["y"])].map(x => ({ ...x, outlineLevel: 1 }));
    const q = (x: number, z: number): Grundriss => ({ x1: x, x2: x + 5, y1: 0, y2: 5, z1: z, z2: z + 0.3 });
    const teil = auswahlTeile(flach, new Set(["f"]))[0];
    expect(zielFinden(flach, teil, "DE", new Map([["f", q(20, 0)], ["x", q(0, 3)], ["y", q(18, 3)]]))).toEqual({ ids: ["Y"], wie: "lage" });
    expect(zielFinden(flach, teil, "DE", new Map())).toBeNull();
    // gleiche Etappe, aber dort keine Decke im UG: die nächste derselben Etappe
    const nurEg = [...etappe(1).filter(x => x.id !== "D1"), g("EG", "EG", 2), t("Deg", "Decke EG", "DE", "2026-02-01", "2026-02-02", ["deg"]), ...etappe(2)];
    expect(zielFinden(nurEg, auswahlTeile(nurEg, new Set(["f1a"]))[0], "DE", new Map([["f1a", q(0, 0)], ["deg", q(0, 6)], ["d2", q(40, 3)]]))).toEqual({ ids: ["Deg"], wie: "lage" });
  });

  it("schlägt die Decke vor, nicht die Bodenplatte", () => {
    const tasks = [...etappe(1), ...etappe(2)], teile = auswahlTeile(tasks, new Set(["f1a", "f2a"]));
    const { arten, vorschlag } = zielArten(tasks, teile, stammdaten);
    expect(vorschlag).toBe("DE");
    expect(arten.map(a => a.label)).toEqual(["Bodenplatte (BP)", "Decke (DE)", "Wand (WB)"]);
  });

  it("zwischen zwei andere: nach der Decke, aber vor einem Teil der Wand darüber", () => {
    const eg = [g("EG1", "EG", 2), t("WE", "Wand _ EG_Et. 1", "WB", "2026-01-15", "2026-01-16", ["we1", "we2"], { mengen: { beton: 10 } }), t("DE1", "Decke _ EG_Et. 1", "DE", "2026-01-19", "2026-01-20", ["de1"], { mengen: { beton: 10 } })];
    const s = simRegelnAnwenden(sim([...etappe(1), ...eg]));
    const getrennt = spaetereTrennen(s, new Set(["we2"])), spaet = getrennt.ids[0];
    expect(getrennt.sim.tasks.find(x => x.id === spaet)).toMatchObject({ name: "Wand (später) _ EG_Et. 1", objektGuids: ["we2"], mengen: { beton: 5 } });
    expect(vor(getrennt.sim.tasks, "DE1")).toEqual(["WE", spaet]);
    const r = einordnen(getrennt.sim, auswahlTeile(getrennt.sim.tasks, new Set(["f1a"])).map(x => ({ ...x, ziele: ["D1"], vor: getrennt.ids })));
    const erg = simRegelnAnwenden(r.sim).tasks, neu = erg.find(x => x.erstNach)!, von = (id: string) => erg.find(x => x.id === id)!;
    expect(r.konflikte).toEqual([]);
    expect(vor(erg, spaet)).toContain(neu.id);
    expect([neu.start > von("D1").end, von(spaet).start > neu.end, von("DE1").start > von(spaet).end, von("WE").start]).toEqual([true, true, true, "2026-01-15"]);
    expect(vor(erg, "DE1").sort()).toEqual(["WE", spaet].sort());
  });

  it("meldet, was nicht geht: Die Wand im UG kommt schon vor der Decke", () => {
    const s = simRegelnAnwenden(sim(etappe(1))), teil = auswahlTeile(s.tasks, new Set(["f1a"]))[0];
    expect(einordnen(s, [{ ...teil, ziele: ["D1"], vor: ["W1"] }]).konflikte).toEqual([{ task: "F1", frueher: "D1", spaeter: "W1" }]);
    expect(einordnen(s, [{ ...teil, ziele: ["D1"], vor: ["D1"] }]).konflikte).toEqual([{ task: "F1", frueher: "D1", spaeter: "D1" }]);
    // nur vom Optimieren ergänzt: kein Hindernis, der Vorgänger fällt weg
    const opt = sim(etappe(1).map(x => x.id === "D1" ? { ...x, predecessorId: "W1", optimierung: { freigabe: "x", start: "x", vorgaenger: ["W1"] } } : x), { ablaufRegeln: [] });
    const r = einordnen(opt, [{ ...teil, ziele: ["D1"], vor: ["W1"] }]);
    expect([r.konflikte, vor(r.sim.tasks, "D1")]).toEqual([[], []]);
  });

  it("im selben Task: ein Bauteil nach dem einen und vor dem andern", () => {
    const s = simRegelnAnwenden(sim(etappe(1))), g2 = spaetereTrennen(s, new Set(["f1c"]));
    const r = einordnen(g2.sim, auswahlTeile(g2.sim.tasks, new Set(["f1b"])).map(x => ({ ...x, ziele: ["F1"], vor: g2.ids }))), erg = simRegelnAnwenden(r.sim).tasks;
    expect(r.konflikte).toEqual([]);
    const mit = (guid: string) => erg.find(x => x.objektGuids.includes(guid))!;
    expect([mit("f1a").id, mit("f1a").objektGuids]).toEqual(["F1", ["f1a", "f1d"]]);
    expect([mit("f1b").start > mit("f1a").end, mit("f1c").start > mit("f1b").end, mit("b1").start > mit("f1c").end]).toEqual([true, true, true]);
    expect(erg.reduce((x, y) => x + (y.bauteilKuerzel === "FR" ? y.mengen!.beton : 0), 0)).toBe(40);
  });

  it("nur vor: Die Auswahl bleibt ein gewöhnlicher Task, andere warten weiterhin auf sie", () => {
    const s = simRegelnAnwenden(sim(etappe(1))), erg = simRegelnAnwenden(erstNach(s, auswahlTeile(s.tasks, new Set(["f1a"])).map(x => ({ ...x, ziele: [], vor: ["W1"] })))).tasks;
    const neu = erg.find(x => x.objektGuids.includes("f1a"))!;
    expect([neu.name, neu.erstNach, vor(erg, "W1").includes(neu.id), vor(erg, "B1").includes(neu.id)]).toEqual(["Frostriegel (vor Wand) _ UG_Et. 1", undefined, true, true]);
  });

  it("Bauteile aus verschiedenen Etappen und Geschossen auf allen Seiten", () => {
    const eg = [g("EG1", "EG", 2), t("WE", "Wand _ EG_Et. 1", "WB", "2026-01-15", "2026-01-16", ["we1", "we2"], { mengen: { beton: 10 } })];
    const s = simRegelnAnwenden(sim([...etappe(1), ...etappe(2).filter(x => !sim(etappe(1)).tasks.some(y => y.id === x.id)), ...eg]));
    const guid = (id: string) => s.tasks.find(x => x.id === id)!.objektGuids[0];
    const g2 = spaetereTrennen(s, new Set([guid("WE")]));
    const r = einordnen(g2.sim, auswahlTeile(g2.sim.tasks, new Set([guid("F1"), guid("F2")])).map(x => ({ ...x, ziele: ["D1", "D2"], vor: g2.ids })));
    const erg = simRegelnAnwenden(r.sim).tasks, neue = erg.filter(x => x.erstNach), ende = (id: string) => erg.find(x => x.id === id)!.end;
    expect(r.konflikte).toEqual([]);
    expect(neue.map(x => x.objektGuids)).toEqual([[guid("F1")], [guid("F2")]]);
    for (const x of neue) expect([x.start > ende("D1"), x.start > ende("D2"), erg.find(y => y.id === g2.ids[0])!.start > x.end]).toEqual([true, true, true]);
  });
});
