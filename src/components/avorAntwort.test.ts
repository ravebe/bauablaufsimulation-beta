import { describe, expect, it } from "vitest";
import { avorAntwort } from "./avorAntwort";
import type { AvorTag } from "./avorAntwort";

const tag = (iso: string, x: Partial<AvorTag> = {}): AvorTag => ({ iso, arbeit: 80, dauer: 8, imEinsatz: 10, eingeplant: 10, ...x });
const basis = { std: 8.5, ueberstunden: 0, kranZeitraeume: [], raster: "woche" as const, ohneKran: [], ohneKranPersonal: [], auslastung: 0.95, optimiert: null };

describe("Reichen Leute und Kräne?", () => {
  it("sagt Ja, wenn alles aufgeht", () => {
    expect(avorAntwort({ ...basis, tage: [tag("2026-01-05"), tag("2026-01-06", { arbeit: 0, dauer: 0, imEinsatz: 0 })] }))
      .toEqual({ gut: true, antwort: "Ja", text: "Die Arbeit wird jeden Tag rechtzeitig fertig, mit höchstens 10 Personen gleichzeitig.", eng: [], luft: [] });
  });
  it("nennt jeden Engpass mit seinen Tagen", () => {
    const a = avorAntwort({ ...basis, ueberstunden: 12.4, ohneKranPersonal: ["2026-01-07"], kranZeitraeume: [{ start: "2026-01-05", end: "2026-01-11" }],
      tage: [tag("2026-01-04", { arbeit: 0, dauer: 0 }), tag("2026-01-06", { dauer: 9.2 }), tag("2026-01-07", { imEinsatz: 12, dauer: 8.6 })] });
    expect(a.gut).toBe(false);
    expect(a.text).toBe("An keinem Arbeitstag wird die Arbeit rechtzeitig fertig.");
    expect(a.antwort).toBe("Nein");
    expect(a.eng.map(p => [p.id, p.diagramm, p.tage])).toEqual([["ohneKranPersonal", "kran", [2]], ["spaet", "personal", [1, 2]], ["zuWenig", "personal", [2]], ["kran", "kran", [1]]]);
    expect(a.eng[1].text).toBe("2 Tage, zusammen 12 Überstunden");
  });
  it("sagt «Nicht immer», wenn nur einzelne Tage nicht aufgehen", () => {
    expect(avorAntwort({ ...basis, tage: [tag("2026-01-05"), tag("2026-01-06", { dauer: 9.2 })] }))
      .toMatchObject({ antwort: "Nicht immer", text: "An 1 von 2 Arbeitstagen wird die Arbeit nicht rechtzeitig fertig." });
  });
  it("zeigt Luft erst unter 90 % und die Verbesserung nur, wenn sie sichtbar ist", () => {
    const tage = [tag("2026-01-05"), tag("2026-01-06", { arbeit: 20 })];
    expect(avorAntwort({ ...basis, tage, auslastung: 0.614, optimiert: 0.68 }).luft).toEqual([{ id: "luft", titel: "Leute nicht ausgelastet", text: "Im Schnitt 61 % ausgelastet, mit «Optimieren» 68 %", diagramm: "personal", tage: [1] }]);
    expect(avorAntwort({ ...basis, tage, auslastung: 0.614, optimiert: 0.6141 }).luft[0].text).toBe("Im Schnitt 61 % ausgelastet");
    expect(avorAntwort({ ...basis, tage, auslastung: null }).luft).toEqual([]);
  });
  it("verspricht nichts, solange nichts berechenbar ist", () => {
    expect(avorAntwort({ ...basis, tage: [tag("2026-01-05", { arbeit: 0, dauer: 0, imEinsatz: 0 })] })).toMatchObject({ gut: false, antwort: "Noch nicht berechenbar", eng: [] });
  });
});
