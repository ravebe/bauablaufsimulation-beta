// wasFehlt.test.ts — die Karten oben in Tab Ressourcen und Kalkulation melden nur, was Tasks betrifft, und jeden Task einmal.
import { describe, it, expect } from "vitest";
import type { SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { kalkulationsLuecken, ressourcenLuecken, taskGruppen } from "./wasFehlt";

const rate = (kuerzel: string, mehr = {}) => ({ kuerzel, bezeichnung: `Teil ${kuerzel}`, leistungswertHProEinheit: 1, anzahlPersonen: 2, chfProEinheit: 10, kranpflichtig: true, formel: "{A||V}", ...mehr });
const stamm = (...raten: object[]) => ({ arbeitszeitStdProTag: 8.5, gewerke: [
  { key: "s", label: "Schalung", einheit: "m²", raten: [] }, { key: "b", label: "Beton", einheit: "m³", raten }] }) as unknown as Stammdaten;
const task = (id: string, kuerzel: string | undefined, mehr = {}): Task => ({ id, name: `Wand _ UG ${id}`, start: "2026-01-05", end: "2026-01-09", typ: "neubau",
  objektGuids: [id], bauteilKuerzel: kuerzel, mengen: { b: 10 }, kraene: ["K1"], ...mehr }) as Task;
const kran = (id: string, personen: number, mehr = {}) => ({ id, name: `Kran ${id}`, personal: personen ? [{ id: "p", unternehmer: "A", personen }] : [], ...mehr });
const sim = (stammdaten: Stammdaten, tasks: Task[], kraene: object[] = [kran("K1", 5)]) => ({ id: "s", name: "s", tasks, stammdaten, kraene }) as unknown as SimProjekt;
const titel = (s: SimProjekt) => ressourcenLuecken(s).map(l => l.titel);

describe("ressourcenLuecken", () => {
  it("meldet nichts, wenn alles da ist oder nur Unbenutztes fehlt", () => {
    expect(titel(sim(stamm(rate("W"), rate("X", { leistungswertHProEinheit: null })), [task("1", "W")]))).toEqual([]);
  });
  it("meldet Leistungswert, unbekannte und doppelte Position und Formelfehler", () => {
    const s = sim(stamm(rate("W", { leistungswertHProEinheit: null }), rate("W"), rate("D", { formel: "{A||V" })), [task("1", "W"), task("2", "D"), task("3", "Z")]);
    expect(titel(s)).toEqual(["Leistungsposition Z ist nicht angelegt", "Teil W (Beton) hat keinen Leistungswert", "Leistungsposition W steht doppelt in Beton", "Die Formel von Teil D (Beton) hat einen Fehler"]);
    expect(ressourcenLuecken(s)[1]).toMatchObject({ gewerk: 1, rate: 0, text: "Bei 1 Task fehlt diese Arbeit in der Dauer." });
  });
  it("braucht keinen Leistungswert, wenn die Dauer von Hand gesetzt ist", () => {
    expect(titel(sim(stamm(rate("W", { leistungswertHProEinheit: null })), [task("1", "W", { berechneteDauerManuell: 3 })]))).toEqual([]);
  });
  it("meldet Kräne ohne Personal nur mit Tasks, und Tage ohne Kran", () => {
    const st = stamm(rate("W"));
    expect(titel(sim(st, [task("1", "W")], [kran("K1", 0), kran("K2", 0)]))).toEqual(["Kran K1 hat kein Personal"]);
    expect(titel(sim(st, [task("1", "W")], []))).toEqual(["Noch kein Kran angelegt"]);
    expect(titel(sim(st, [task("1", "W")], [kran("K1", 5, { verfuegbarVon: "2027-01-01" })]))[0]).toMatch(/^An \d+ Tagen fehlt ein Kran$/);
  });
});

describe("kalkulationsLuecken", () => {
  it("ordnet jeden Task genau einem Punkt zu", () => {
    const st = stamm(rate("W"), rate("H", { formel: "" }));
    expect(kalkulationsLuecken([task("ok", "W"), task("pos", undefined), task("fremd", "Z"), task("leer", "W", { mengen: {} }), task("fehler", "W", { mengen: {}, mengenQuelle: { b: "fehler" } }),
      task("hand", "H", { mengen: {} }), task("dauer", "H", { mengen: {}, berechneteDauerManuell: 2 }), task("stein", undefined, { meilenstein: true })], st))
      .toEqual({ ohnePosition: ["pos"], unbekannt: ["fremd"], ohneMenge: ["leer"], mengeFehler: ["fehler"], vonHand: ["hand"] });
  });
});

describe("taskGruppen", () => {
  it("nimmt den gemeinsamen Anfang der Namen, sonst das Kürzel", () => {
    const g = taskGruppen([task("1", "W"), task("2", "W"), task("3", "D", { name: "A _ x" }), task("4", "D", { name: "B _ x" }), task("5", undefined)], stamm(rate("W"), rate("D")), "_");
    expect(g.map(x => [x.label, x.taskIds.length, x.menge, x.einheit])).toEqual([["Wand", 2, 20, "m³"], ["D", 2, 20, "m³"], ["Ohne Leistungsposition", 1, null, ""]]);
  });
});
