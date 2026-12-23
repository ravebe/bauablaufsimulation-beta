import { afterEach, describe, it, expect } from "vitest";
import type { Kran, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { optimiereAuslastung, terminSignatur } from "./auslastungOptimieren";
import { setzeArbeitszeit } from "./zeitHelpers";
import { optimierteTasks, zeitplanAbweichendeTasks, zeitplanHatAenderungen } from "./zeitplanUebernahmeHelpers";

const KAL = { feiertage: [], ferien: [] };
const task = (id: string, start: string, end: string, p: Partial<Task> = {}): Task =>
  ({ id, name: id, start, end, typ: "neubau", objektGuids: [], ...p });
// Schalung WB: 1 h/m², 4 Personen, 8 h/Tag → 32 m² = 1 Tag
const stammdaten: Stammdaten = {
  ...LEERE_STAMMDATEN, arbeitszeitStdProTag: 8,
  gewerke: [{ key: "sch", label: "Schalung", einheit: "m2", raten: [{ kuerzel: "WB", bezeichnung: "Wand", leistungswertHProEinheit: 1, anzahlPersonen: 4, chfProEinheit: null }] }],
} as Stammdaten;

afterEach(() => setzeArbeitszeit(undefined));

describe("Hinweis: Tasks, deren Gantt-Termine von der berechneten Dauer abweichen", () => {
  it("nur Tasks mit anderer Dauer bzw. über die Vorgänger-Kette verschobene Tasks", () => {
    const tasks = [
      task("A", "2026-11-09", "2026-11-09", { bauteilKuerzel: "WB", mengen: { sch: 32 } }),                       // 1 Tag = berechnet
      task("B", "2026-11-10", "2026-11-11", { bauteilKuerzel: "WB", mengen: { sch: 32 }, predecessorId: "A" }),  // 2 Tage, berechnet 1
      task("C", "2026-11-12", "2026-11-12", { bauteilKuerzel: "WB", mengen: { sch: 32 }, predecessorId: "B" }),  // rückt nach vorne
      task("D", "2026-11-20", "2026-11-20"),                                                                    // ohne Kalkulation
    ];
    expect(zeitplanAbweichendeTasks(tasks, stammdaten, KAL).map(t => t.id)).toEqual(["B", "C"]);
    expect(zeitplanHatAenderungen(tasks, stammdaten, KAL)).toBe(true);
    expect(zeitplanHatAenderungen(tasks.slice(0, 1), stammdaten, KAL)).toBe(false);
  });

  it("nach dem Optimieren zählen nur Tasks, die seither geändert wurden", () => {
    // 8 Personen unter dem Kran statt der Kolonne von 4: jeder Task dauert halb so lang wie berechnet
    const kran = [{ id: "k", name: "Kran 1", personal: [{ id: "p", unternehmer: "BM", personen: 8 }] }] as Kran[];
    const sd = { ...stammdaten, gewerke: [{ ...stammdaten.gewerke[0], raten: [{ ...stammdaten.gewerke[0].raten[0], kranpflichtig: true, kranzeitProzent: 25, unternehmer: "BM" }] }] } as Stammdaten;
    const tasks = optimiereAuslastung(["A", "B", "C"].map((id, i) => task(id, "2026-11-09", "2026-11-12",
      { bauteilKuerzel: "WB", mengen: { sch: 128 }, kraene: ["k"], ...(i ? { predecessorId: "AB"[i - 1] } : {}) })), sd, KAL, "tage", kran);
    const stand = terminSignatur(tasks);
    const zaehle = (ts: Task[], st: string | undefined = stand) =>
      zeitplanAbweichendeTasks(ts, sd, KAL, "tage", optimierteTasks(ts, st, sd, KAL)).map(t => t.id);
    expect(tasks.every(t => t.tagesArbeit)).toBe(true);
    expect(zaehle(tasks)).toEqual([]);
    expect(zeitplanAbweichendeTasks(tasks, sd, KAL).length).toBe(3); // ohne Optimierung gerechnet wichen alle ab

    const verschoben = tasks.map(t => t.id === "C" ? { ...t, start: "2026-12-01", end: "2026-12-02" } : t);
    expect(terminSignatur(verschoben)).not.toBe(stand);
    expect(zaehle(verschoben)).toEqual(["C"]);
    const mehrMenge = verschoben.map(t => t.id === "A" ? { ...t, mengen: { sch: 256 } } : t);
    expect(zaehle(mehrMenge)).toEqual(["A", "C"]);
    expect(zaehle(verschoben, "")).toEqual(["A", "B", "C"]); // «Nur Dauern übernehmen» löscht den Stand
  });

  it("feste Dauer ohne Leistungsposition (Dorne), optimiert mit gerundetem Start: das Zeitraster des Optimierens ist keine Abweichung", () => {
    // 8.5 h je Tag: das Stundenraster verschiebt sich je Tag um eine halbe Stunde, A endet am 2. Tag um 09:30. Früher rundete
    // der Optimierer den Start auf 09:00; solche gespeicherten Stände dürfen nicht als abweichend gelten
    setzeArbeitszeit({ beginn: "08:00", mittagVon: "12:00", mittagBis: "13:00", ende: "17:30" }, "stunden");
    const kran = [{ id: "k", name: "Kran 1", personal: [{ id: "p", unternehmer: "BM", personen: 4 }] }] as Kran[];
    const sd = { ...stammdaten, arbeitszeitStdProTag: 8.5, gewerke: [{ ...stammdaten.gewerke[0], raten: [{ ...stammdaten.gewerke[0].raten[0], kranpflichtig: true, kranzeitProzent: 25, unternehmer: "BM" }] }] } as Stammdaten;
    const roh = [task("A", "2026-11-09", "2026-11-09", { bauteilKuerzel: "WB", mengen: { sch: 40 }, kraene: ["k"] }),
      task("Dorn", "2026-11-09", "2026-11-10", { berechneteDauerManuell: 1, predecessorId: "A" }), task("Z", "2026-11-20", "2026-11-20")];
    const tasks = optimiereAuslastung(roh, sd, KAL, "stunden", kran).map(t => t.id === "Dorn"
      ? { ...t, startZeit: "09:00", optimierung: { ...t.optimierung!, start: t.optimierung!.start.replace("09:30", "09:00") } } : t);
    const stand = terminSignatur(tasks);
    const zaehle = (ts: Task[]) => zeitplanAbweichendeTasks(ts, sd, KAL, "stunden", optimierteTasks(ts, stand, sd, KAL, "stunden")).map(t => t.id);
    const anders = tasks.map(t => t.id === "Z" ? { ...t, start: "2026-11-23", end: "2026-11-23" } : t); // Signatur ungültig
    expect([tasks[0].endZeit, tasks[1].startZeit]).toEqual(["09:30", "09:00"]);
    expect(tasks[1].tagesArbeit).toBeUndefined();
    expect(zeitplanAbweichendeTasks(anders, sd, KAL, "stunden", new Set(["A"])).map(t => t.id)).toEqual(["Dorn"]); // ohne Raster-Regel gemeldet
    expect(zaehle(anders)).toEqual([]);
    expect(zaehle(anders.map(t => t.id === "Dorn" ? { ...t, start: "2026-11-16", end: "2026-11-17" } : t))).toEqual(["Dorn"]);
    expect(zaehle(anders.map(t => t.id === "Dorn" ? { ...t, end: "2026-11-13" } : t))).toEqual(["Dorn"]);
  });
});
