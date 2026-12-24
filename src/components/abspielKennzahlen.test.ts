import { describe, it, expect } from "vitest";
import type { Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { ERTRAG, PERSONAL, indexAnPosition, kennzahlenBerechnen, kennzahlenWahl, kennzahlText } from "./abspielKennzahlen";

const rate = (chfProEinheit: number | null, leistungswertHProEinheit = 0.5) =>
  ({ kuerzel: "WB", bezeichnung: "Wand", leistungswertHProEinheit, anzahlPersonen: 4, chfProEinheit });
const sd: Stammdaten = { arbeitszeitStdProTag: 8, gewerke: [
  { key: "sch", label: "Schalung", einheit: "m²", raten: [rate(50)] },
  { key: "bew", label: "Bewehrung", einheit: "kg", raten: [rate(2, 0.01)] },
  { key: "bet", label: "Beton", einheit: "m3", raten: [rate(200)] },
] };
const task = (id: string, start: string, end: string, extra: Partial<Task> = {}): Task =>
  ({ id, name: id, start, end, typ: "neubau", objektGuids: [], bauteilKuerzel: "WB", mengen: { sch: 100, bew: 1000, bet: 20 }, ...extra });
// Mo 4.1. bis Fr 8.1.2027, Mo 11.1. bis Mi 13.1.
const tasks = [task("a", "2027-01-04", "2027-01-08"), task("b", "2027-01-11", "2027-01-13")];
const alle = ["menge:sch", "menge:bew", "menge:bet", PERSONAL, ERTRAG];
const rechne = (t: Task[], s = sd, ids = alle) => kennzahlenBerechnen(t, s, LEERER_KALENDER, ids)!;
const von = (k: ReturnType<typeof rechne>, id: string) => k.liste.find(x => x.id === id)!;

describe("Kennzahlen beim Abspielen", () => {
  it("am letzten Tag stimmen Mengen und Ertrag mit den Totalen überein", () => {
    const k = rechne(tasks);
    expect(von(k, "menge:sch").werte.at(-1)).toBeCloseTo(200);
    expect(von(k, "menge:bet").werte.at(-1)).toBeCloseTo(40);
    expect(von(k, ERTRAG).gesamt).toBe(2 * (100 * 50 + 1000 * 2 + 20 * 200));
    expect(von(k, ERTRAG).werte.at(-1)).toBeCloseTo(von(k, ERTRAG).gesamt!);
    expect(k.liste.every(x => !x.ohneTag)).toBe(true);
  });

  it("Tasks ohne Termin zählen zum Total und werden ausgewiesen", () => {
    const b = von(rechne([...tasks, task("c", "", "")]), "menge:bet");
    expect(b.gesamt).toBe(60);
    expect(b.ohneTag).toBeCloseTo(20);
  });

  it("Mengen auf einer Gruppe werden nicht doppelt gezählt", () => {
    const g = [task("g", "2027-01-04", "2027-01-13", { outlineLevel: 1 }), ...tasks.map(t => ({ ...t, outlineLevel: 2 }))];
    expect(von(rechne(g), "menge:bet").gesamt).toBe(40);
  });

  it("schlägt über das Datum nach, vor dem Anfang gilt der erste und nach dem Ende der letzte Tag", () => {
    const k = rechne(tasks), min = new Date(2027, 0, 4);
    expect([-1, 0, 0.9, 7, 9, 10].map(p => indexAnPosition(k, min, p))).toEqual([0, 0, 0, 7, 9, 9]);
    // Schieber beginnt früher als die Auswertung
    expect(indexAnPosition(k, new Date(2027, 0, 2), 9)).toBe(7);
  });

  it("über die Zeitumstellung hinweg derselbe Kalendertag", () => {
    const k = rechne([task("a", "2027-03-26", "2027-03-30")]);
    expect([0, 1, 2, 3, 4].map(p => indexAnPosition(k, new Date(2027, 2, 26), p))).toEqual([0, 1, 2, 3, 4]);
  });

  it("Standard: erste Kategorie in m³ und m², Personal, Ertrag", () => {
    expect(kennzahlenWahl(tasks, sd).filter(w => w.standard).map(w => w.label)).toEqual(["Schalung", "Beton", "Personal", "Ertrag"]);
  });

  it("ohne m³ und m² die ersten zwei Kategorien, ohne Preise kein Ertrag, ohne Mengen nichts", () => {
    const kg: Stammdaten = { ...sd, gewerke: sd.gewerke.map(g => ({ ...g, einheit: "kg", raten: [rate(null)] })) };
    expect(kennzahlenWahl(tasks, kg).filter(w => w.standard).map(w => w.label)).toEqual(["Schalung", "Bewehrung", "Personal"]);
    expect(kennzahlenWahl(tasks.map(t => ({ ...t, mengen: undefined })), sd)).toEqual([]);
    expect(kennzahlenBerechnen(tasks, sd, LEERER_KALENDER, [])).toBeNull();
  });

  it("Beträge ab einer Million in Mio., kleine Mengen mit einer Stelle", () => {
    const k = { id: ERTRAG, label: "", einheit: "CHF", werte: [], gesamt: 6_200_000 };
    expect(kennzahlText(k, 1_800_000)).toBe("1.80 Mio.");
    expect(kennzahlText({ ...k, gesamt: 500_000 }, 1234)).toMatch(/^1.234$/);
    expect(kennzahlText({ ...k, id: "menge:x", gesamt: 40 }, 12.34)).toBe("12.3");
  });
});
