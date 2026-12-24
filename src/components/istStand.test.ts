import { describe, expect, it } from "vitest";
import type { SimProjekt, Task } from "../types";
import { basisplanErstellen } from "./basisplan";
import { gleicheGanttAb } from "./ganttAbgleich";
import { wendeUmstellungAn } from "./modellVersionHelpers";
import { anzahlGemeldet, bauteileFertigSetzen, bauteileOffenSetzen, bauteilStatus, findeInListe, fortschritt, ganttFortschritt, istEnde, istMitnehmen, istUebersicht, prozent, status, taskFertigSetzen, taskOffenSetzen } from "./istStand";

const task = (id: string, start: string, end: string, objektGuids: string[] = [], extra: Partial<Task> = {}): Task =>
  ({ id, name: `Task ${id}`, start, end, typ: "neubau", objektGuids, outlineLevel: 2, ...extra }) as Task;
const gruppe = (id: string, outlineLevel = 1): Task => ({ ...task(id, "", ""), isGroup: true, outlineLevel });
const sim = (tasks: Task[], extra: Partial<SimProjekt> = {}): SimProjekt => ({ id: "s", name: "Sim", erstelltAm: "2027-01-01", tasks, modelle: [], ...extra });
const start = () => sim([gruppe("g"), task("a", "2027-03-01", "2027-03-05", ["m:::1", "m:::2", "m:::3"]), task("b", "2027-03-08", "2027-03-10", ["m:::3", "m:::4"]), task("m", "2027-03-11", "2027-03-11", [], { meilenstein: true })]);
const von = (s: SimProjekt, id: string) => s.tasks.find(t => t.id === id)!;

describe("fortschritt", () => {
  it("0 %, teilweise und 100 %", () => {
    let s = start();
    expect(prozent(fortschritt(von(s, "a")))).toBe(0);
    s = bauteileFertigSetzen(s, ["a"], ["m:::1", "m:::4"], "2027-03-02"); // 4 liegt nicht im Task
    expect(fortschritt(von(s, "a"))).toEqual({ fertig: 1, alle: 3 });
    expect(von(s, "a").ist).toEqual({ fertig: { "m:::1": "2027-03-02" } });
    expect(istEnde(von(s, "a"))).toBeUndefined();
    s = taskFertigSetzen(s, "a", "2027-03-04");
    expect(prozent(fortschritt(von(s, "a")))).toBe(100);
    expect(von(s, "a").ist!.fertig!["m:::1"]).toBe("2027-03-02"); // frühere Meldung bleibt
    expect(istEnde(von(s, "a"))).toBe("2027-03-04");
    expect(istEnde(von(s, "a"), "2027-03-03")).toBeUndefined();
  });
  it("rundet nie auf 0 oder 100", () => {
    expect(prozent({ fertig: 999, alle: 1000 })).toBe(99);
    expect(prozent({ fertig: 1, alle: 1000 })).toBe(1);
  });
  it("Task ohne Bauteile: ganz oder gar nicht", () => {
    const s = taskFertigSetzen(start(), "m", "2027-03-11");
    expect(fortschritt(von(s, "m"))).toEqual({ fertig: 1, alle: 1 });
    expect(taskOffenSetzen(s, "m").tasks[3]).not.toHaveProperty("ist");
  });
  it("«Wieder offen» lässt keine leeren Reste zurück", () => {
    const s = bauteileFertigSetzen(start(), ["a"], ["m:::1"], "2027-03-02");
    expect(bauteileOffenSetzen(s, ["a"], ["m:::1"])).toEqual(start());
  });
});

describe("findeInListe", () => {
  const suche = (s: SimProjekt, ...guids: string[]) => { const f = findeInListe(istUebersicht(s.tasks, "2027-03-31").zeilen, guids); return f && [f.zeile.task.id, f.guid, f.zeile.pfad]; };
  it("findet Task und Gruppen des Bauteils", () => {
    expect(suche(start(), "m:::4")).toEqual(["b", "m:::4", ["g"]]);
    expect(suche(start(), "fremd:::1", "m:::1")).toEqual(["a", "m:::1", ["g"]]);
    expect(suche(start(), "fremd:::1")).toBeNull();
  });
  it("Bauteil in mehreren Tasks: der erste, in dem es noch offen ist", () => {
    expect(suche(start(), "m:::3")![0]).toBe("a");
    const s = taskFertigSetzen(start(), "a", "2027-03-05");
    expect(suche(s, "m:::3")![0]).toBe("b");
    expect(suche(taskFertigSetzen(s, "b", "2027-03-10"), "m:::3")![0]).toBe("a");
  });
});

describe("status", () => {
  const fertig = (tag: string) => von(taskFertigSetzen(start(), "a", tag), "a");
  const teil = von(bauteileFertigSetzen(start(), ["a"], ["m:::1"], "2027-03-02"), "a");
  it("ohne Basisplan gilt der aktuelle Plan", () => {
    expect(status(fertig("2027-03-04"), "2027-03-04")).toBe("fertig");
    expect(status(fertig("2027-02-26"), "2027-03-04")).toBe("voraus");
    expect(status(teil, "2027-03-05")).toBe("arbeit"); // letzter Tag des Solls ist noch nicht verspätet
    expect(status(teil, "2027-03-06")).toBe("spaet");
    expect(status(von(start(), "a"), "2027-03-03")).toBe("offen");
    expect(status(von(start(), "a"), "2027-03-06")).toBe("spaet");
    expect(status({ ...von(start(), "a"), ist: { start: "2027-03-01" } }, "2027-03-03")).toBe("arbeit");
  });
  it("mit Basisplan gelten dessen Termine", () => {
    const b = basisplanErstellen(start(), "V"), verschoben = (t: Task): Task => ({ ...t, start: "2027-04-01", end: "2027-04-09" });
    expect(status(verschoben(teil), "2027-03-06")).toBe("arbeit");
    expect(status(verschoben(teil), "2027-03-06", b)).toBe("spaet");
    expect(status(verschoben(fertig("2027-03-04")), "2027-03-06")).toBe("voraus");
    expect(status(verschoben(fertig("2027-03-04")), "2027-03-06", b)).toBe("fertig");
    expect(status(task("neu", "2027-03-01", "2027-03-02"), "2027-03-06", b)).toBe("spaet"); // nicht im Basisplan → aktueller Plan
  });
  it("Meldungen nach dem Stichtag zählen noch nicht", () => {
    expect(status(fertig("2027-03-04"), "2027-03-03")).toBe("offen");
    expect(bauteilStatus(teil, "2027-03-01").get("m:::1")).toBe("offen");
  });
});

describe("istUebersicht", () => {
  it("zählt jedes Bauteil einmal; in zwei Tasks erst fertig, wenn beide fertig sind", () => {
    const s = bauteileFertigSetzen(start(), ["a"], ["m:::1", "m:::3"], "2027-03-02"), u = istUebersicht(s.tasks, "2027-03-03");
    expect(u.gesamt).toEqual({ fertig: 1, alle: 4 });
    expect(Object.fromEntries(u.bauteile)).toEqual({ "m:::1": "fertig", "m:::2": "arbeit", "m:::3": "arbeit", "m:::4": "offen" });
    expect(u.zeilen[0]).toMatchObject({ gruppe: true, fortschritt: { fertig: 2, alle: 5 } });
    expect(u.zeilen[1].pfad).toEqual(["g"]);
  });
  it("lässt Bestand weg und zählt ohne Bauteile die Tasks", () => {
    const u = istUebersicht([gruppe("g"), task("x", "2027-03-01", "2027-03-02", ["m:::9"], { typ: "bestand" }), gruppe("h"), task("y", "2027-03-01", "2027-03-02")], "2027-03-05");
    expect(u.zeilen.map(z => z.task.id)).toEqual(["h", "y"]);
    expect(u).toMatchObject({ einheit: "tasks", gesamt: { fertig: 0, alle: 1 }, zaehler: { spaet: 1 } });
  });
  it("ohne Meldungen bleibt das Gantt unverändert", () => {
    expect(ganttFortschritt(start().tasks)).toBeUndefined();
    const s = bauteileFertigSetzen(start(), ["a", "b"], ["m:::3"], "2027-03-02");
    expect(ganttFortschritt(s.tasks)!.get("g")).toEqual({ fertig: 2, alle: 5 });
    expect(anzahlGemeldet(s.tasks)).toEqual({ bauteile: 1, tasks: 0 });
  });
});

describe("Ist-Stand übersteht Änderungen", () => {
  const s = bauteileFertigSetzen(start(), ["a"], ["m:::1", "m:::2"], "2027-03-02");
  it("Modellwechsel mit vertauschten IDs und entfallenem Bauteil", () => {
    const tasks = wendeUmstellungAn(s.tasks, new Map([["m:::1", "m:::3"], ["m:::3", "m:::1"]]), [{ guid: "m:::2" }]);
    expect(tasks[1]).toMatchObject({ objektGuids: ["m:::3", "m:::1"], ist: { fertig: { "m:::3": "2027-03-02" } } });
    expect(istMitnehmen(s.tasks, { ...s, tasks })).toMatchObject({ tasks }); // nichts gewandert
  });
  it("Gantt-Import übernimmt die Meldungen samt Tasks ohne Bauteile", () => {
    const alt = taskFertigSetzen(s, "m", "2027-03-11").tasks;
    const neu = alt.map(t => { const n = { ...t, id: `n-${t.id}`, objektGuids: [] }; delete n.ist; return n; });
    const r = gleicheGanttAb(alt, neu).tasks;
    expect(r.map(t => t.ist)).toEqual(alt.map(t => t.ist));
  });
  it("Speichern und Laden", () => { expect(JSON.parse(JSON.stringify(s))).toEqual(s); });
  it("umgehängtes Bauteil nimmt seine Meldung mit", () => {
    const tasks = s.tasks.map(t => t.id === "a" ? { ...t, objektGuids: ["m:::2", "m:::3"] } : t.id === "b" ? { ...t, objektGuids: [...t.objektGuids, "m:::1"] } : t);
    const r = istMitnehmen(s.tasks, { ...s, tasks });
    expect(von(r, "a").ist).toEqual({ fertig: { "m:::2": "2027-03-02" } });
    expect(von(r, "b").ist).toEqual({ fertig: { "m:::1": "2027-03-02" } });
  });
  it("gelöschter Task: Meldung geht in den neuen; entferntes Bauteil behält sie für die Rückkehr", () => {
    const ersetzt = istMitnehmen(s.tasks, { ...s, tasks: [task("z", "2027-03-01", "2027-03-05", ["m:::1"])] });
    expect(ersetzt.tasks[0].ist).toEqual({ fertig: { "m:::1": "2027-03-02" } });
    const ohne = { ...s, tasks: s.tasks.map(t => t.id === "a" ? { ...t, objektGuids: ["m:::2"] } : t) };
    expect(istMitnehmen(s.tasks, ohne)).toBe(ohne);
    expect(fortschritt(von(ohne, "a"))).toEqual({ fertig: 1, alle: 1 });
  });
});
