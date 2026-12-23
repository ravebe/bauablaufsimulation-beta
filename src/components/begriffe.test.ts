import { describe, it, expect } from "vitest";
import type { Task, SimProjekt } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import type { Stammdaten } from "./stammdatenHelpers";
import { STANDARD_BEGRIFFE, begriffeVon, begriffSetzen, enthaeltBegriff, reihenfolgeFestlegen } from "./begriffe";
import { gruppiere, gruppenQuellen, geschossRang, istSammelgruppe, etappeUnbekannt, quellenVorschlag, unbekannteWerte, werteSortieren } from "./gruppieren";
import { vorbereiten, plattenKuerzel, kranaussparungRegel, preisFraglich } from "./vorbereiten";
import { istKranfundament } from "./auslastungOptimierenKran";
import { kranFruehestens } from "./kranVorschlag";

const task = (id: string, name: string, p: Partial<Task> = {}): Task =>
  ({ id, name, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: [id], ...p });
const mit = (b: SimProjekt["begriffe"]) => begriffeVon({ begriffe: b });

describe("Begriffe je Projekt", () => {
  it("speichert nur, was vom Standard abweicht", () => {
    expect(begriffeVon({})).toBe(STANDARD_BEGRIFFE);
    const b = begriffSetzen(undefined, "platten", ["Slab"]);
    expect(b).toEqual({ platten: ["Slab"] });
    expect(mit(b).fundamente).toEqual(["Fundament"]);
    expect(begriffSetzen(b, "platten", STANDARD_BEGRIFFE.platten)).toBeUndefined();
  });

  it("sortiert Geschosse mit Wort und Nummer, auch in Untergeschossen", () => {
    expect(werteSortieren(["Level 10", "Level 2", "Level -1", "Level 1"])).toEqual(["Level -1", "Level 1", "Level 2", "Level 10"]);
    expect(werteSortieren(["3. Stock", "1. Stock", "EG"])).toEqual(["EG", "1. Stock", "3. Stock"]);
    expect(geschossRang("E01")).toBeNull();
    expect(werteSortieren(["E02", "E00", "E01"], mit({ geschosse: ["E"] }))).toEqual(["E00", "E01", "E02"]);
  });

  it("meldet Gruppen ohne bekannten Platz, bis die Reihenfolge festgelegt ist", () => {
    const werte = ["Galerie", "Sockel", "Halle"];
    expect(unbekannteWerte(werte)).toEqual(werte);
    const b = mit(reihenfolgeFestlegen(undefined, ["Sockel", "Halle", "Galerie"]));
    expect(werteSortieren(werte, b)).toEqual(["Sockel", "Halle", "Galerie"]);
    expect(unbekannteWerte(werte, b)).toEqual([]);
    expect(unbekannteWerte([...werte, "Turm"], b)).toEqual(["Turm"]); // neu im Modell: wieder prüfen
    expect(werteSortieren([...werte, "Turm"], b)).toHaveLength(4);
    expect(unbekannteWerte(["UG", "EG", "1. OG", "Attika"])).toEqual([]);
    expect(unbekannteWerte(["Et. 1", "Et. X", "Et. 1-14", "Kranfund. 1", "Et. Kranaussparung"])).toEqual([]);
    expect(unbekannteWerte(["Halle"])).toEqual([]); // eine Gruppe braucht keine Reihenfolge
  });

  it("legt die Reihenfolge je Ebene fest, ohne die andere zu verlieren", () => {
    const b = reihenfolgeFestlegen(reihenfolgeFestlegen(undefined, ["Ost", "West"]), ["Sockel", "Halle"]);
    expect(reihenfolgeFestlegen(b, ["West", "Ost"])?.reihenfolge).toEqual(["Sockel", "Halle", "West", "Ost"]);
  });

  it("Platzhalter für fehlende Etappen sind einstellbar; ein echtes «X» lässt sich ausnehmen", () => {
    expect(etappeUnbekannt("Et. X")).toBe(true);
    expect(etappeUnbekannt("Et. X", mit({ ohneEtappe: ["offen"] }))).toBe(false);
    expect(istSammelgruppe("X", mit({ ohneEtappe: [] }))).toBe(false);
    expect(etappeUnbekannt("Zone offen", mit({ etappen: ["Zone"], ohneEtappe: ["offen"] }))).toBe(true);
    expect(istSammelgruppe("Zone 1-3", mit({ etappen: ["Zone"] }))).toBe(true);
    expect(istSammelgruppe("Diverses")).toBe(true);
  });

  it("Sonderzeichen in Begriffen werden wörtlich genommen, leere Listen schalten aus", () => {
    expect(etappeUnbekannt("(?)", mit({ ohneEtappe: ["(?)"] }))).toBe(true);
    expect(enthaeltBegriff("Decke", [])).toBe(false);
    expect(enthaeltBegriff("Decke", [" "])).toBe(false);
    expect(istKranfundament(task("k", "Kranfund. 1"), [])).toBe(false);
  });

  it("anderer Trenner im Task-Namen", () => {
    const ts = [task("a", "Slab | Level 1 | Zone 2"), task("b", "Wall | Level 0 | Zone 1"), task("c", "Wall | Level 1 | Zone 1")];
    const b = mit({ trenner: "|", etappen: ["Zone"] });
    expect(gruppenQuellen(ts)).toEqual([]);
    expect(quellenVorschlag(ts, b)).toEqual(["name:2", "name:1"]);
    expect(gruppiere(ts, ["name:2", "name:1"], b).ebenen).toEqual([["Zone 1", "Zone 2"], ["Level 0", "Level 1"]]);
  });
});

describe("Bauablauf vorbereiten mit einem anders benannten Modell", () => {
  const stammdaten = { ...LEERE_STAMMDATEN, arbeitszeitStdProTag: 8, gewerke: [{ key: "bet", label: "Concrete", einheit: "m3", raten: [
    { kuerzel: "S", bezeichnung: "Slab", leistungswertHProEinheit: 1, anzahlPersonen: 2, chfProEinheit: 5 },
    { kuerzel: "W", bezeichnung: "Wall", leistungswertHProEinheit: 1, anzahlPersonen: 2, chfProEinheit: 200 }] }] } as Stammdaten;
  const tasks = ["Level 1", "Level 0", "Level 2"].flatMap((g, i) => [["Slab", "S"], ["Wall", "W"]].map(([n, k]) =>
    task(`${n}${i}`, `${n}|${g}|Zone 1`, { bauteilKuerzel: k, mengen: { bet: 10 } }))).concat(task("p", "Opening tower|Level 0|Zone 1", { bauteilKuerzel: "S", mengen: { bet: 1 } }));
  const begriffe = { trenner: "|", etappen: ["Zone"], platten: ["Slab"], kranaussparung: ["Opening tower"], kranabbauTage: 5 };
  const sim = { id: "s", name: "s", erstelltAm: "", tasks, modelle: [], stammdaten, begriffe } as unknown as SimProjekt;
  const optionen = { gruppen: ["name:2", "name:1"], mengen: [], kraene: false, unbenutzteKraene: false, loeschen: [], kuerzelErsatz: {}, geschossRegel: true, kranaussparungRegel: true, altVorgaenger: true };

  it("ordnet die Geschosse und legt die Regeln an", () => {
    const { sim: neu } = vorbereiten(sim, optionen);
    expect(neu.tasks.filter(t => t.isGroup).map(t => t.name)).toEqual(["Zone 1", "Level 0", "Level 1", "Level 2"]);
    expect(neu.ablaufRegeln!.map(r => [r.name, r.wartetage])).toEqual([["Geschoss nach Platte darunter", 0], ["Kranaussparung nach dem Kranabbau", 5]]);
    // Wand im Level 2 wartet auf die Decke im Level 1
    expect(neu.tasks.find(t => t.id === "Wall2")!.regelVorgaenger).toEqual(["Slab0"]);
    expect(neu.begriffe).toEqual(begriffe);
  });
  it("ohne diese Begriffe wird nichts davon erkannt", () => {
    const ohne = { ...sim, begriffe: undefined };
    expect(plattenKuerzel(tasks, stammdaten)).toEqual([]);
    expect(kranaussparungRegel(ohne, tasks)).toBeNull();
  });
  it("Kranfundament, Tage bis zum Kran und Preisgrenze gelten je Projekt", () => {
    const ts = [task("c", "Crane base", { end: "2026-02-10" })];
    expect(kranFruehestens(ts)).toBeNull();
    expect(kranFruehestens(ts, mit({ kranfundament: ["Crane base"], kranfundamentTage: 7 }))).toBe("2026-02-17");
    const [g] = stammdaten.gewerke;
    expect([preisFraglich(g, g.raten[0]), preisFraglich(g, g.raten[0], 10)]).toEqual([false, true]);
  });
});
