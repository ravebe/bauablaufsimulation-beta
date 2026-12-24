import { describe, expect, it } from "vitest";
import type { SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { schweizerFeiertage } from "./kalenderHelpers";
import { basisplanErstellen } from "./basisplan";
import { bauteileMelden, taskMelden } from "./istStand";
import { prognose, sollIst } from "./sollIst";

const bauteileFertigSetzen = (s: SimProjekt, ids: string[], guids: string[], datum: string) => bauteileMelden(s, ids, guids, "fertig", datum);
const taskFertigSetzen = (s: SimProjekt, id: string, datum: string) => taskMelden(s, id, "fertig", datum);
const kalender = { feiertage: schweizerFeiertage(2027), ferien: [] };
const stammdaten = { ...LEERE_STAMMDATEN, gewerke: [{ key: "beton", label: "Beton", einheit: "m³", raten: [{ kuerzel: "WB", bezeichnung: "Wand", leistungswert: 1, chfProEinheit: 100 }] }] } as unknown as Stammdaten;
const teile = (id: string, n: number) => Array.from({ length: n }, (_, i) => `m:::${id}${i}`);
const task = (id: string, start: string, end: string, n = 0, extra: Partial<Task> = {}): Task =>
  ({ id, name: `Task ${id}`, start, end, typ: "neubau", objektGuids: teile(id, n), outlineLevel: 2, ...extra }) as Task;
const gruppe = (id: string, extra: Partial<Task> = {}): Task => ({ ...task(id, "", ""), name: `Gruppe ${id}`, isGroup: true, outlineLevel: 1, ...extra });
const sim = (tasks: Task[], extra: Partial<SimProjekt> = {}): SimProjekt => ({ id: "s", name: "Sim", erstelltAm: "2027-01-01", tasks, modelle: [], kalender, stammdaten, ...extra });
/** a Mo–Fr, b Mo–Do danach, c Fr–Di danach */
const kette = () => sim([gruppe("g"), task("a", "2027-03-01", "2027-03-05", 5, { bauteilKuerzel: "WB", mengen: { beton: 50 } }),
  task("b", "2027-03-08", "2027-03-11", 4, { predecessorId: "a", bauteilKuerzel: "WB", mengen: { beton: 40 } }), task("c", "2027-03-12", "2027-03-16", 0, { predecessorId: "b" })]);
const termine = (tasks: Task[], id: string) => { const t = tasks.find(x => x.id === id)!; return [t.start, t.end]; };
const zeile = (s: SimProjekt, stichtag: string, id: string) => sollIst(s, stichtag)!.zeilen.find(z => z.task.id === id)!;

describe("prognose", () => {
  it("im Plan ändert sich nichts", () => {
    const s = taskFertigSetzen(kette(), "a", "2027-03-05");
    expect(prognose(s.tasks, "2027-03-05", kalender).slice(2)).toEqual(s.tasks.slice(2));
    expect(sollIst(s, "2027-03-05")!.abwEnde).toBe(0);
  });
  it("offene Tasks beginnen nach dem Stichtag und nach ihren Vorgängern, die Dauer bleibt", () => {
    const p = prognose(kette().tasks, "2027-03-05", kalender); // Freitag, nichts gemeldet
    expect(termine(p, "a")).toEqual(["2027-03-08", "2027-03-12"]);
    expect(termine(p, "b")).toEqual(["2027-03-15", "2027-03-18"]);
    expect(termine(p, "c")).toEqual(["2027-03-19", "2027-03-23"]);
  });
  it("begonnene Tasks brauchen noch den offenen Anteil, auf ganze Tage aufgerundet", () => {
    const s = bauteileFertigSetzen(kette(), ["a"], ["m:::a0", "m:::a1"], "2027-03-04"); // 3 von 5 offen
    expect(termine(prognose(s.tasks, "2027-03-05", kalender), "a")).toEqual(["2027-03-08", "2027-03-10"]);
  });
  it("in Arbeit, noch nichts fertig: die Tage seit dem Beginn zählen, mindestens einer bleibt", () => {
    const p = (beginn: string, stichtag: string) => termine(prognose(taskMelden(kette(), "a", "arbeit", beginn).tasks, stichtag, kalender), "a")[1];
    expect(p("2027-03-01", "2027-03-02")).toBe("2027-03-05"); // wie geplant
    expect(p("2027-03-03", "2027-03-05")).toBe("2027-03-09"); // zwei Tage später begonnen
    expect(p("2027-03-01", "2027-03-10")).toBe("2027-03-11");
  });
  it("Meldungen nach dem Stichtag zählen noch nicht; früher fertig zieht nichts vor", () => {
    const s = taskFertigSetzen(kette(), "a", "2027-03-03");
    expect(termine(prognose(s.tasks, "2027-03-02", kalender), "a")).toEqual(["2027-03-03", "2027-03-09"]);
    expect(termine(prognose(s.tasks, "2027-03-03", kalender), "b")).toEqual(["2027-03-08", "2027-03-11"]);
  });
  it("Vorgänger einer Gruppe verschieben deren Inhalt, auch Tasks ohne eigene Vorgänger", () => {
    const tasks = [gruppe("g1"), task("a", "2027-03-01", "2027-03-05"), gruppe("g2", { predecessorId: "g1" }), task("x", "2027-03-08", "2027-03-09"), task("y", "2027-03-10", "2027-03-11")];
    const p = prognose(tasks, "2027-03-05", kalender);
    expect(termine(p, "x")).toEqual(["2027-03-15", "2027-03-16"]);
    expect(termine(p, "y")).toEqual(["2027-03-17", "2027-03-18"]);
  });
  it("im Plan überlappende Tasks bleiben gleich viel überlappt", () => {
    const tasks = [task("a", "2027-03-01", "2027-03-05"), task("b", "2027-03-04", "2027-03-09", 0, { predecessorId: "a" })];
    expect(termine(prognose(tasks, "2027-02-26", kalender), "b")).toEqual(["2027-03-04", "2027-03-09"]);
    expect(termine(prognose(tasks, "2027-03-02", kalender), "b")).toEqual(["2027-03-08", "2027-03-11"]); // a zwei Tage später
  });
  it("Meilenstein liegt auf dem Ende seines Vorgängers", () => {
    const s = kette().tasks.concat(task("m", "2027-03-16", "2027-03-16", 0, { predecessorId: "c", meilenstein: true, startZeit: "17:00" }));
    expect(termine(prognose(s, "2027-03-05", kalender), "m")).toEqual(["2027-03-23", "2027-03-23"]);
    expect(termine(prognose(s, "2027-03-01", kalender), "a")).toEqual(["2027-03-02", "2027-03-08"]);
  });
  it("hält Zirkelbezüge aus und lässt Bestand und Tasks ohne Termine stehen", () => {
    const tasks = [task("a", "2027-03-01", "2027-03-02", 0, { predecessorId: "b" }), task("b", "2027-03-03", "2027-03-04", 0, { predecessorId: "a" }), task("o", "", ""), task("z", "2027-01-04", "2027-01-05", 0, { typ: "bestand" })];
    const p = prognose(tasks, "2027-03-05", kalender);
    expect(p[2]).toBe(tasks[2]);
    expect(p[3]).toBe(tasks[3]);
    expect(p[0].end > "2027-03-05").toBe(true);
  });
});

describe("sollIst", () => {
  it("zeigt, wo die Zeit verloren ging und wer sie nur geerbt hat", () => {
    const s = taskFertigSetzen(kette(), "a", "2027-03-09"); // Fr → Di: 2 Arbeitstage
    const u = sollIst(s, "2027-03-09")!;
    expect(u.zeilen.map(z => [z.task.id, z.abw, z.verloren, z.grund?.art])).toEqual([["a", 2, 2, "verloren"], ["b", 2, 0, "geerbt"], ["c", 2, 0, "geerbt"]]);
    expect(u.zeilen[1].grund).toEqual({ art: "geerbt", wegen: "Task a" });
    expect([u.sollEnde, u.ende, u.abwEnde]).toEqual(["2027-03-16", "2027-03-18", 2]);
    expect(zeile(kette(), "2027-03-09", "a").grund).toEqual({ art: "verloren", ueberfaellig: true });
  });
  it("vergleicht mit dem Basisplan und nennt Verschiebungen im Plan", () => {
    const s = kette(), b = basisplanErstellen(s, "V");
    const neu = { ...s, basisplan: b, tasks: s.tasks.map(t => t.id === "c" ? { ...t, start: "2027-03-15", end: "2027-03-17" } : t) };
    const z = zeile(neu, "2027-02-26", "c");
    expect([z.abw, z.verloren, z.grund]).toEqual([1, 1, { art: "plan" }]);
  });
  it("Bauteile laut Soll: laufende Tasks anteilig", () => {
    const u = sollIst(bauteileFertigSetzen(kette(), ["a"], ["m:::a0"], "2027-03-02"), "2027-03-03")!;
    expect([u.ist, u.sollFertig, u.einheit]).toEqual([{ fertig: 1, alle: 9 }, 3, "bauteile"]); // 3 von 5 Tagen
  });
  it("Ertrag nach Anzahl Bauteile, Prognose endet beim ganzen Ertrag", () => {
    const e = sollIst(bauteileFertigSetzen(kette(), ["a"], ["m:::a0"], "2027-03-02"), "2027-03-03")!.ertrag!;
    expect(e.ist).toBeCloseTo(1000); // 5000 / 5 Bauteile
    expect(e.soll).toBeCloseTo(3000); // 3 von 5 Tagen
    expect(e.linien.ist.at(-1)).toBeCloseTo(9000);
    expect(e.linien.soll!.at(-1)).toBeCloseTo(9000);
    expect(e.linien.tage[e.linien.stichtagIdx]).toBe("2027-03-03");
  });
  it("ohne Preise kein Ertrag; Basisplan ohne Preise: kein Soll", () => {
    const ohne = { ...kette(), stammdaten: undefined };
    expect(sollIst(ohne, "2027-03-03")!.ertrag).toBeUndefined();
    const e = sollIst({ ...kette(), basisplan: basisplanErstellen(ohne, "V") }, "2027-03-03")!.ertrag!;
    expect(e.soll).toBeUndefined();
    expect(sollIst(sim([]), "2027-03-03")).toBeUndefined();
  });
  it("alles fertig", () => {
    const s = ["a", "b", "c"].reduce((x, id) => taskFertigSetzen(x, id, "2027-03-17"), kette());
    const u = sollIst(s, "2027-03-17")!;
    expect([u.allesFertig, u.abwEnde]).toEqual([true, 1]);
  });
});
