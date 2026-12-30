// bauablaufTab.test.ts — Tab Bauablauf: Bauteile, Satz und Änderungszeit einer Regel, Reihenfolgen aus «Erst nach …», Vorschau von
// «Aktualisieren» und Wirkung einer Regel auf das Bauende.
import { describe, it, expect } from "vitest";
import type { AblaufRegel, Kran, SimProjekt, Task } from "../types";
import { vorgaengerListe } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { MitTragfolge } from "../hooks/useTragfolge";
import { geaendertText, parseRegelnJson, regelnAlsJson, regelnStempeln, regelOptionen, regelSatz, regelTasks, simRegelnAnwenden } from "./ablaufRegeln";
import { auswahlTeile, einzelRegeln, erstNach, erstNachLoesen } from "./erstNach";
import { aktualisierenRechnen, letzteEinstellungen, nichtsZuUebernehmen, regelWirkung } from "./bauablaufAktualisieren";

const rate = (kuerzel: string, bezeichnung: string) => ({ kuerzel, bezeichnung, leistungswertHProEinheit: 1, anzahlPersonen: 2, chfProEinheit: 10, unternehmer: "F", kranpflichtig: true, kranzeitProzent: 5 });
const stammdaten = { arbeitszeitStdProTag: 8, gewerke: [{ key: "beton", label: "Beton", einheit: "m³", raten: [rate("WB", "Wand"), rate("ST", "Stütze"), rate("DE", "Geschossdecke")] }] } as unknown as Stammdaten;
const g = (id: string, name: string, outlineLevel: number): Task => ({ id, name, start: "2026-01-05", end: "2026-01-05", typ: "neubau", objektGuids: [], isGroup: true, outlineLevel });
const t = (id: string, kuerzel: string, start: string, end: string, extra: Partial<Task> = {}): Task =>
  ({ id, name: `${id} Teil`, start, end, typ: "neubau", objektGuids: [`${id}1`, `${id}2`], bauteilKuerzel: kuerzel, outlineLevel: 2, mengen: { beton: 32 }, kraene: ["K1"], ...extra });
const tasks = (): Task[] => [g("A", "UG", 1), t("W", "WB", "2026-01-05", "2026-01-06"), t("S", "ST", "2026-01-05", "2026-01-06"), t("D", "DE", "2026-01-07", "2026-01-08"),
  g("B", "EG", 1), t("X", "WB", "2026-01-09", "2026-01-12")];
const regel = (p: Partial<AblaufRegel> = {}): AblaufRegel => ({ id: "r", name: "Decke nach Wand", aktiv: true, vor: [{ feld: "kuerzel", werte: ["WB", "ST"] }], nach: [{ feld: "kuerzel", werte: ["DE"] }], bezug: "gleich", ebene: 1, wartetage: 0, ...p });
const kran = { id: "K1", name: "K1", personal: [{ id: "a", unternehmer: "F", personen: 4 }] } as Kran;
const sim = (extra: Partial<SimProjekt> = {}) => ({ id: "s", name: "s", modelle: [], tasks: tasks(), stammdaten, kraene: [kran], baubeginn: "2026-01-05", ablaufRegeln: [regel()], ...extra }) as unknown as SimProjekt;
const ids = (l: Task[]) => l.map(x => x.id);

describe("Regel anzeigen", () => {
  it("findet die Tasks beider Seiten, auch wenn die Regel aus ist, und keine ohne Wert", () => {
    const r = regelTasks(regel({ aktiv: false }), tasks(), stammdaten);
    expect([ids(r.vor), ids(r.nach)]).toEqual([["W", "S", "X"], ["D"]]);
    expect(regelTasks(regel({ vor: [{ feld: "kuerzel", werte: [] }] }), tasks(), stammdaten)).toEqual({ vor: [], nach: [] });
    expect(ids(regelTasks(regel({ vor: [], nachKran: true }), tasks(), stammdaten).vor)).toEqual(["W", "S", "X"]);
  });

  it("liest sich als Satz", () => {
    const o = regelOptionen(tasks(), stammdaten), namen = new Map([["WB", "Wand"], ["ST", "Stütze"], ["DE", "Decke"]]);
    expect(regelSatz(regel(), o, namen)).toBe("Decke erst, wenn Wand und Stütze in derselben Gruppe (z.B. UG) fertig sind");
    expect(regelSatz(regel({ vor: [{ feld: "kuerzel", werte: ["DE"] }], nach: [{ feld: "kuerzel", werte: ["WB"] }, { feld: "name", werte: ["Bopla"], nicht: true }], bezug: "darunter", wartetage: 2 }), o, namen))
      .toBe("Wand (ausser «Bopla») erst, wenn Decke in der Gruppe darunter (z.B. UG vor EG) fertig ist, plus 2 Tage");
  });

  it("stempelt nur neue und geänderte Regeln, auch über Export und Import hinweg", () => {
    const a = regel({ id: "a", geaendert: "2026-01-01T10:00:00Z" }), b = regel({ id: "b" });
    const neu = regelnStempeln([a, b], [{ ...b, wartetage: 3 }, a, regel({ id: "c" })], "JETZT");
    expect(neu.map(r => [r.id, r.geaendert])).toEqual([["b", "JETZT"], ["a", "2026-01-01T10:00:00Z"], ["c", "JETZT"]]);
    expect(regelnStempeln([a], [{ ...a, aktiv: false }], "JETZT")[0].geaendert).toBe("JETZT");
    expect(parseRegelnJson(regelnAlsJson([a]))[0].geaendert).toBe("2026-01-01T10:00:00Z");
    expect(geaendertText("2026-12-29T08:05:00")).toBe("29.12.2026, 08:05");
    expect([geaendertText(undefined), geaendertText("kaputt")]).toEqual(["", ""]);
  });
});

describe("Einzelne Bauteile", () => {
  const vor = (s: SimProjekt, id: string) => vorgaengerListe(s.tasks.find(x => x.id === id)!).map(v => v.id);
  it("zeigt «Erst nach …» mit beiden Seiten und löst es wieder, ohne fremde Vorgänger anzufassen", () => {
    const s = simRegelnAnwenden(sim());
    const { sim: mit } = erstNach(s, auswahlTeile(s.tasks, new Set(["W1"])).map(x => ({ ...x, ziele: ["S"], vor: ["X"] })));
    const [e] = einzelRegeln(mit.tasks);
    expect([e.task.objektGuids, ids(e.nach), ids(e.vor)]).toEqual([["W1"], ["S"], ["X"]]);
    expect(e.task.erstNachAm).toMatch(/^\d{4}-/);
    const ohne = erstNachLoesen(mit, e.task.id);
    expect(einzelRegeln(ohne.tasks)).toEqual([]);
    expect(ohne.tasks.find(x => x.id === e.task.id)).toMatchObject({ objektGuids: ["W1"] });
    expect([vor(ohne, e.task.id), vor(ohne, "X"), vor(ohne, "D").sort()]).toEqual([[], [], ["S", "W"]]);
  });

  it("lässt weg, was im Gantt inzwischen gelöst wurde", () => {
    expect(einzelRegeln([t("W", "WB", "", "", { erstNach: ["S"] }), t("S", "ST", "", "")])).toEqual([]);
  });
});

describe("Aktualisieren", () => {
  const ohneLage: MitTragfolge = async s => ({ basis: s }) as unknown as Awaited<ReturnType<MitTragfolge>>;
  const signal = new AbortController().signal;

  it("rechnet mit der Reihenfolge des letzten Optimierens und ändert den Ausgangsstand nicht", async () => {
    const s = sim({ optimiertMit: { reihenfolge: "kritischerPfad", luecken: true } }), kopie = JSON.stringify(s);
    const v = (await aktualisierenRechnen(s, ohneLage, signal))!;
    expect(v).toMatchObject({ vorgeschlagen: false, einstellungen: { reihenfolge: "kritischerPfad" } });
    expect(JSON.stringify(s)).toBe(kopie);
    expect(v.neu.optimiertMit?.reihenfolge).toBe("kritischerPfad");
    expect(letzteEinstellungen({ ...s, autoNachfuehren: { reihenfolge: "gantt", luecken: false } })?.reihenfolge).toBe("gantt");
    expect((await aktualisierenRechnen(s, ohneLage, signal, "startdatum"))!.einstellungen.reihenfolge).toBe("startdatum");
  });

  it("meldet nach dem Übernehmen, dass es nichts mehr zu übernehmen gibt, und nennt Änderungen ausser den Terminen", async () => {
    const erst = (await aktualisierenRechnen(sim(), ohneLage, signal, "kritischerPfad"))!;
    expect(nichtsZuUebernehmen(erst)).toBe(false);
    const danach = JSON.parse(JSON.stringify(erst.neu)) as SimProjekt; // wie gespeichert und neu geladen
    const v = (await aktualisierenRechnen(danach, ohneLage, signal))!;
    expect([v.verschoben, v.sonst, nichtsZuUebernehmen(v)]).toEqual([0, [], true]);
    const ohneTag = { ...danach, tasks: danach.tasks.map(x => ({ ...x, tagesArbeit: undefined })) };
    expect((await aktualisierenRechnen(ohneTag, ohneLage, signal))!.sonst).toEqual(["der Tagesablauf im Tab AVOR"]);
    expect((await aktualisierenRechnen(danach, ohneLage, signal, "gantt"))!.sonst).toContain("die gemerkte Reihenfolge");
  });

  it("schlägt ohne gemerkte Reihenfolge die schnellste vor, und ohne Mengen gelten nur die Regeln", async () => {
    const v = (await aktualisierenRechnen(sim(), ohneLage, signal))!;
    expect(v.vorgeschlagen).toBe(true);
    for (const r of ["gruppen", "kritischerPfad", "startdatum", "gantt"] as const) expect(v.nachher <= (await aktualisierenRechnen(sim(), ohneLage, signal, r))!.nachher).toBe(true);
    const leer = (await aktualisierenRechnen(sim({ tasks: tasks().map(x => x.id === "S" ? { ...x, mengenQuelle: { beton: "fehler" as const } } : x) }), ohneLage, signal))!;
    expect(leer.ohne).toBe("mengen");
  });

  it("nennt, wie viele Tage eine Regel kostet", async () => {
    const s = simRegelnAnwenden(sim({ ablaufRegeln: [regel({ wartetage: 14 })] })), w = await regelWirkung(s, s.ablaufRegeln![0], signal);
    expect(w).toMatchObject({ tage: expect.any(Number) });
    expect((w as { tage: number }).tage).toBeGreaterThan(0);
    expect(await regelWirkung(sim({ tasks: tasks().map(x => ({ ...x, mengenQuelle: { beton: "fehler" as const } })) }), regel(), signal)).toBe("mengen");
  });
});
