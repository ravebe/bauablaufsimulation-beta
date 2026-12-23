import { describe, expect, it } from "vitest";
import type { SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { schweizerFeiertage } from "./kalenderHelpers";
import { abweichung, abwText, basisplanErstellen, basisplanUebersicht, basisplanVergleich, verlaufAufGemeinsamerAchse } from "./basisplan";

const kalender = { feiertage: schweizerFeiertage(2027), ferien: [] };
const task = (id: string, start: string, end: string, extra: Partial<Task> = {}): Task =>
  ({ id, name: `Task ${id}`, start, end, typ: "neubau", objektGuids: [], outlineLevel: 2, ...extra }) as Task;
const gruppe = (id: string, outlineLevel = 1): Task => ({ ...task(id, "", ""), name: `Gruppe ${id}`, isGroup: true, outlineLevel });
const sim = (tasks: Task[], extra: Partial<SimProjekt> = {}): SimProjekt =>
  ({ id: "s", name: "Sim", erstelltAm: "2027-01-01", tasks, modelle: [], kalender, ...extra });

const start = () => sim([
  gruppe("g1"), task("a", "2027-03-01", "2027-03-05"), task("b", "2027-03-08", "2027-03-10"), task("c", "2027-03-11", "2027-03-12"),
  gruppe("g2"), task("d", "2027-03-19", "2027-03-25"),
]);
const mitTask = (s: SimProjekt, id: string, neu: Partial<Task>) => ({ ...s, tasks: s.tasks.map(t => t.id === id ? { ...t, ...neu } : t) });

describe("abweichung", () => {
  it("zählt über Wochenende und Feiertage nur Arbeitstage", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    const abw = (id: string, end: string) => abweichung({ ...s.tasks.find(t => t.id === id)!, end }, b, kalender);
    expect(abw("b", "2027-03-15")).toBe(3); // Mi → Mo: Do, Fr, Mo
    expect(abw("d", "2027-04-01")).toBe(3); // Karfreitag, Wochenende und Ostermontag zählen nicht
    expect(abw("b", "2027-03-08")).toBe(-2);
    expect(Object.is(abw("b", "2027-03-10"), 0)).toBe(true);
  });
  it("ist null ohne Gegenstück oder ohne Termine", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    expect(abweichung(task("x", "2027-03-01", "2027-03-01"), b, kalender)).toBeNull();
    expect(abweichung({ ...s.tasks[1], end: "" }, b, kalender)).toBeNull();
  });
});

describe("basisplanErstellen", () => {
  it("speichert nur Tasks und bleibt unverändert, wenn der Plan, die Mengen oder die Preise ändern", () => {
    const stammdaten: Stammdaten = { ...LEERE_STAMMDATEN, gewerke: [{ key: "beton", label: "Beton", einheit: "m³", raten: [{ kuerzel: "WB", bezeichnung: "Wand", leistungswert: 1, chfProEinheit: 100 }] } as unknown as Stammdaten["gewerke"][number]] };
    const s = { ...mitTask(start(), "a", { bauteilKuerzel: "WB", mengen: { beton: 10 } }), stammdaten };
    const b = basisplanErstellen(s, " Vertrag ", "Rave");
    expect(Object.keys(b.tasks).sort()).toEqual(["a", "b", "c", "d"]);
    expect(b).toMatchObject({ name: "Vertrag", von: "Rave" });
    expect(b.verlauf[b.verlauf.length - 1].ertragKum).toBeCloseTo(1000, 2);
    const kopie = structuredClone(b);
    s.tasks[1].mengen!.beton = 99;
    s.tasks[1].end = "2027-05-05";
    s.stammdaten.gewerke[0].raten[0].chfProEinheit = 500;
    expect(b).toEqual(kopie);
  });
});

describe("basisplanVergleich", () => {
  it("Gruppen: Soll aus den Tasks darin", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    const z = basisplanVergleich(mitTask(s, "c", { end: "2027-03-16" }).tasks, b, kalender);
    expect(z.find(x => x.id === "g1")).toMatchObject({ art: "gruppe", soll: { start: "2027-03-01", end: "2027-03-12" }, ist: { end: "2027-03-16" }, abw: 2 });
    expect(z.find(x => x.id === "g2")).toMatchObject({ abw: 0 });
  });
  it("neue und entfallene Tasks: an der früheren Stelle, Übersicht zählt sie", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    const tasks = [...s.tasks.filter(t => t.id !== "b"), task("n", "2027-03-30", "2027-04-02")];
    const z = basisplanVergleich(tasks, b, kalender);
    expect(z.map(x => `${x.id}:${x.art}`)).toEqual(["g1:gruppe", "a:gleich", "b:entfallen", "c:gleich", "g2:gruppe", "d:gleich", "n:neu"]);
    expect(z.map(abwText)).toEqual(["0", "0", "entfallen", "0", "+4", "0", "neu"]);
    expect(basisplanUebersicht(z, kalender)).toMatchObject({ sollEnde: "2027-03-25", istEnde: "2027-04-02", neu: 1, entfallen: 1, alle: 5, imBasisplan: 4 });
  });
  it("ganze Gruppe entfallen: am Ende, ohne Fehler; leerer Plan ebenso", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    const z = basisplanVergleich(s.tasks.slice(4), b, kalender);
    expect(z.map(x => x.id)).toEqual(["g2", "d", "a", "b", "c"]);
    expect(basisplanVergleich([], b, kalender)).toHaveLength(4);
    expect(basisplanUebersicht(basisplanVergleich([], b, kalender), kalender)).toMatchObject({ istEnde: undefined, abwEnde: null });
  });
  it("erster Task einer Gruppe entfallen: direkt unter der Gruppe", () => {
    const s = start(), b = basisplanErstellen(s, "V");
    const z = basisplanVergleich(s.tasks.filter(t => t.id !== "a"), b, kalender);
    expect(z.slice(0, 3).map(x => x.id)).toEqual(["g1", "a", "b"]);
    expect(z[1]).toMatchObject({ gruppen: ["g1"], ebene: 2 });
  });
  it("Task ohne Termine ist «offen» statt «neu»", () => {
    const s = mitTask(start(), "a", { start: "", end: "" }), b = basisplanErstellen(s, "V");
    expect(basisplanVergleich(start().tasks, b, kalender)[1]).toMatchObject({ art: "offen", abw: null });
  });
});

describe("verlaufAufGemeinsamerAchse", () => {
  const v = (tag: string, w: number) => ({ tag, ertragKum: w, kostenKum: w / 2 });
  it("erweitert die Achse vorne und hinten", () => {
    const r = verlaufAufGemeinsamerAchse([v("2027-03-02", 5), v("2027-03-03", 9)], [v("2027-03-01", 2), v("2027-03-02", 4)]);
    expect(r.aktuell.map(e => e.ertragKum)).toEqual([0, 5, 9]);
    expect(r.basis.map(e => e.ertragKum)).toEqual([2, 4, 4]);
  });
  it("läuft ohne Lücke über die Zeitumstellung", () => {
    const r = verlaufAufGemeinsamerAchse([v("2027-03-27", 1)], [v("2027-03-30", 1)]);
    expect(r.aktuell.map(e => e.tag)).toEqual(["2027-03-27", "2027-03-28", "2027-03-29", "2027-03-30"]);
  });
});
