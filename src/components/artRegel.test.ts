import { describe, expect, it } from "vitest";
import type { SimProjekt, Task } from "../types";
import { simRegelnAnwenden } from "./ablaufRegeln";
import { artenVon, artRegel, artRegelnPruefen, woAuswahl, woVorschlag, woWert } from "./artRegel";

const gruppe = (id: string, name: string, outlineLevel: number): Task => ({ id, name, start: "", end: "", typ: "neubau", objektGuids: [], isGroup: true, outlineLevel }) as Task;
const task = (id: string, bauteilKuerzel: string): Task => ({ id, name: id, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: [`m:::${id}`], bauteilKuerzel, outlineLevel: 3 }) as Task;
const sim = { id: "s", name: "s", modelle: [], tasks: [1, 2].flatMap(e => [gruppe(`E${e}`, `Et. ${e}`, 1), ...["UG", "EG"].flatMap(g =>
  [gruppe(`${g}${e}`, g, 2), task(`W${g}${e}`, "WB"), task(`D${g}${e}`, "DE")])]) } as unknown as SimProjekt;
const t = (id: string) => sim.tasks.find(x => x.id === id)!;
const namen = new Map([["WB", "Wand"], ["DE", "Decke"]]);

describe("Regel aus angeklickten Bauteilen", () => {
  it("wo sie gilt, folgt aus der Lage der angeklickten Tasks", () => {
    expect(woVorschlag(sim, t("WUG1"), t("DUG1"))).toEqual({ bezug: "gleich", ebene: 2 });
    expect(woVorschlag(sim, t("DUG1"), t("WEG1"))).toEqual({ bezug: "darunter", ebene: 2 });
    expect(woVorschlag(sim, t("DEG1"), t("WUG1"))).toEqual({ bezug: "gleich", ebene: 1 }); // darüber: nur dieselbe Etappe
    expect(woVorschlag(sim, t("DUG1"), t("WUG2"))).toEqual({ bezug: "ueberall" });
    expect(woVorschlag(sim, undefined, t("WUG2"))).toEqual({ bezug: "gleich", ebene: 2 });
    expect(woVorschlag({ ...sim, tasks: [task("A", "WB"), task("B", "DE")] }, undefined, undefined)).toEqual({ bezug: "ueberall" });
  });

  it("Auswahl mit Beispielen aus der eigenen Gliederung, der Vorschlag ist immer darunter", () => {
    expect(woAuswahl(sim, t("WEG2")).map(x => x.label)).toEqual(["In derselben Gruppe (z.B. Et. 2, EG)", "In derselben Gruppe (z.B. Et. 2)",
      "Gruppe darunter (z.B. UG vor EG)", "Gruppe darunter (z.B. Et. 1 vor Et. 2)", "Überall, auf alle warten"]);
    expect(woAuswahl(sim).map(x => woWert(x.wo))).toContain(woWert(woVorschlag(sim, t("DUG1"), t("WEG1"))));
  });

  it("gilt für alle Tasks der Art und nennt sich nach ihnen", () => {
    const r = artRegel("r", artenVon([t("WUG1"), t("WEG1")]), ["DE"], { bezug: "gleich", ebene: 2 }, namen);
    expect(r.name).toBe("Decke nach Wand");
    const p = artRegelnPruefen(sim, [r]);
    expect([p.vorgaenger, p.stellen, p.gleich]).toEqual([4, [], undefined]);
    expect(p.sim.ablaufRegeln![0].geaendert).toBeTruthy();
    expect(simRegelnAnwenden(p.sim).tasks.filter(x => x.predecessorId).map(x => [x.id, x.predecessorId])).toEqual([["DUG1", "WUG1"], ["DEG1", "WEG1"], ["DUG2", "WUG2"], ["DEG2", "WEG2"]]);
  });

  it("meldet Widerspruch und eine gleiche Regel", () => {
    const r = artRegel("r", ["WB"], ["DE"], { bezug: "gleich", ebene: 2 }, namen), mit = artRegelnPruefen(sim, [r]).sim;
    expect(artRegelnPruefen(mit, [{ ...r, id: "x", name: "anders" }]).gleich?.id).toBe("r");
    const um = artRegelnPruefen(mit, [artRegel("u", ["DE"], ["WB"], { bezug: "gleich", ebene: 2 }, namen, " Umgekehrt ")]);
    expect([um.vorgaenger, um.stellen.length, um.sim.ablaufRegeln![1].name]).toEqual([0, 4, "Umgekehrt"]);
  });
});
