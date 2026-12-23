import { describe, it, expect } from "vitest";
import type { Kran, SimProjekt, Task, UnternehmerPersonal } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { gruppenReihenfolgeAbgleichen } from "./gruppenReihenfolge";
import { kraeneVorschlagen, kranFruehestens, kranText, kranVorFundament, unternehmerNachziehen, groessteKolonnen } from "./kranVorschlag";
import { personalJeUnternehmerAusKraenen, isoPlus, zeitraeumeUeberKapazitaet } from "./kranHelpers";

const stammdaten = { arbeitszeitStdProTag: 8.5, gewerke: [{ key: "s", label: "Schalung", einheit: "m²",
  raten: [{ kuerzel: "WB", bezeichnung: "Wand", leistungswertHProEinheit: 0.5, anzahlPersonen: 4, chfProEinheit: 1, unternehmer: "Bau", kranpflichtig: true, kranzeitProzent: 30 }] }] } as unknown as Stammdaten;
const kran = (id: string, von: string, bis: string, personen = 6): Kran => ({ id, name: id, verfuegbarVon: von, verfuegbarBis: bis, personal: [{ id: "p" + id, unternehmer: "Bau", personen, von, bis }] });
const task = (id: string, name = id): Task => ({ id, name, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: ["a"], bauteilKuerzel: "WB", mengen: { s: 300 }, kraene: ["K1", "K2"] });
const kraene = [kran("K1", "2026-01-05", "2029-12-31"), kran("K2", "2026-08-01", "2029-12-31")];
const tasks = [task("f", "Bodenplatte _ FU_Et. Kranfund."), ...Array.from({ length: 30 }, (_, i) => task("w" + i))];
const mitId = (l: Omit<UnternehmerPersonal, "id">[]) => l.map((z, i) => ({ id: String(i), ...z }));
const sim = { id: "s", name: "s", tasks, stammdaten, kraene, baubeginn: "2026-01-05", unternehmerPersonal: mitId(personalJeUnternehmerAusKraenen(kraene)) } as unknown as SimProjekt;
const optionen = { reihenfolge: "gantt" as const, luecken: true, abBeginn: true, gruppen: gruppenReihenfolgeAbgleichen(undefined, tasks) };

describe("Kräne vorschlagen", () => {
  it("lässt den zweiten Kran nach seinem Fundament kommen und passt Personal und Ende an", async () => {
    const v = (await kraeneVorschlagen(sim, optionen))!;
    expect(v[0].art).toBe("heute");
    expect(v[0].kraene).toBe(kraene);
    expect(v.length).toBeGreaterThan(1);
    const schnell = v.find(x => x.art === "schnell") ?? v[1];
    expect(schnell.ende < v[0].ende).toBe(true);
    expect(schnell.kraene[1].verfuegbarVon! < "2026-08-01").toBe(true);
    for (const x of v.slice(1)) {
      const k2 = x.kraene[1];
      expect(k2.verfuegbarVon! >= kranFruehestens(x.tasks)!).toBe(true); // nie vor dem eigenen Fundament
      expect(k2.verfuegbarBis! >= x.ende).toBe(true);
      expect(k2.verfuegbarBis! <= isoPlus(x.ende, 7)).toBe(true);
      expect(k2.personal![0]).toMatchObject({ von: k2.verfuegbarVon, bis: k2.verfuegbarBis });
      for (const k of x.kraene) { expect(k.personal![0].personen).toBeGreaterThanOrEqual(4); expect(k.personal![0].personen).toBeLessThanOrEqual(13); }
      expect(x.unternehmer).toEqual(personalJeUnternehmerAusKraenen(x.kraene).map(z => ({ id: expect.any(String), ...z })));
    }
    expect(kraene[1].verfuegbarVon).toBe("2026-08-01"); // Eingabe unverändert
    expect(kraene[0].personal![0].personen).toBe(6);
  });

  it("ohne Kranfundament im Gantt bleibt der Beginn der Kräne", async () => {
    const ohne = { ...sim, tasks: tasks.slice(1) } as SimProjekt;
    for (const x of (await kraeneVorschlagen(ohne, optionen))!) expect(x.kraene.map(k => k.verfuegbarVon)).toEqual(["2026-01-05", "2026-08-01"]);
  });

  it("lässt sich abbrechen", async () => {
    let n = 0;
    expect(await kraeneVorschlagen(sim, optionen, () => ++n < 3)).toBeNull();
    expect(n).toBe(3);
  });

  it("eigene Grenzen je Unternehmer bleiben, übernommene ziehen mit", () => {
    const neu = [kran("K1", "2026-01-05", "2027-01-31", 5), kran("K2", "2026-03-01", "2027-01-31", 5)];
    expect(unternehmerNachziehen(sim.unternehmerPersonal, kraene, neu)!.map(z => z.personen)).toEqual([5, 10]);
    const eigene = [{ id: "e", unternehmer: "Bau", personen: 7 }];
    expect(unternehmerNachziehen(eigene, kraene, neu)).toEqual(eigene);
    expect(unternehmerNachziehen(undefined, kraene, neu)).toBeUndefined();
  });

  it("Texte und Hilfen", () => {
    const neu = [kran("K1", "2026-01-05", "2027-01-31", 5), kran("K2", "2026-03-01", "2027-01-31", 5)];
    expect(kranText(kraene, neu)).toBe("Alle Kräne: bis 31.01.2027, Bau 6 → 5 · K2: ab 01.03.2026");
    expect(kranText(kraene, kraene)).toBe("");
    expect(groessteKolonnen(tasks, stammdaten)).toEqual(new Map([["Bau", 4]]));
    expect(zeitraeumeUeberKapazitaet([{ kranId: "a", kranName: "a", bedarf: [42.5000001, 44, 0], kapazitaet: [42.5, 42.5, 0] }])).toEqual([1]);
  });

  it("meldet, wenn der letzte Kran vor dem letzten Kranfundament steht", () => {
    const f = [{ ...task("f", "Bodenplatte _ Et. Kranfund."), start: "2026-05-07", end: "2026-05-12" }];
    const k = (von: string) => [kran("K1", "2026-01-08", "2027-01-31"), kran("K3", von, "2027-01-31")];
    expect(kranVorFundament(f, k("2026-04-14"))).toEqual({ kran: "K3", ab: "2026-04-14", fundament: "2026-05-12" });
    expect(kranVorFundament(f, k("2026-05-26"))).toBeNull();
    expect(kranVorFundament([], k("2026-04-14"))).toBeNull();
  });
});
