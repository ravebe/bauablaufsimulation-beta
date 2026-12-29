// vorschlaege.test.ts — die App findet von sich aus den Engpass beim Personal und die schnellere Reihenfolge und schlägt nach dem
// Übernehmen nichts mehr vor.
import { describe, it, expect } from "vitest";
import type { Kran, SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { besteReihenfolge, standHeute, mitMehrPersonal, sofortVorschlaege, ueberRichtwert, zeitVorschlaege, MIN_TAGE, wahlUmschalten } from "./vorschlaege";
import { optimierungUebernehmen } from "./auslastungOptimieren";

const rate = (unternehmer: string, leistung: number, personen: number, schritt: string) =>
  ({ kuerzel: "X1", bezeichnung: "Irgendwas", leistungswertHProEinheit: leistung, anzahlPersonen: personen, chfProEinheit: 10, unternehmer, kranpflichtig: true, kranzeitProzent: 5, schritt });
const stammdaten = { arbeitszeitStdProTag: 8.5, gewerke: [
  { key: "s", label: "Schalung", einheit: "m²", raten: [rate("Firma A", 0.5, 3, "1")] },
  { key: "b", label: "Bewehrung", einheit: "kg", raten: [rate("Firma B", 0.05, 3, "2")] },
] } as unknown as Stammdaten;
const kran = (a: number, b: number): Kran => ({ id: "K1", name: "K1", personal: [{ id: "a", unternehmer: "Firma A", personen: a }, { id: "b", unternehmer: "Firma B", personen: b }] } as Kran);
// 20 gleiche Bauteile, nacheinander über ein Jahr verteilt; Bewehrung braucht viel mehr Stunden als Schalung
const tasks: Task[] = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Teil ${i}`, start: `2026-${String(1 + Math.floor(i / 2)).padStart(2, "0")}-${i % 2 ? 19 : "05"}`,
  end: `2026-${String(1 + Math.floor(i / 2)).padStart(2, "0")}-${i % 2 ? 23 : "09"}`, typ: "neubau", objektGuids: [`g${i}`], bauteilKuerzel: "X1", mengen: { s: 60, b: 3000 }, kraene: ["K1"] } as Task));
const simMit = (k: Kran, t = tasks) => ({ id: "s", name: "s", tasks: t, stammdaten, kraene: [k], baubeginn: "2026-01-05" }) as unknown as SimProjekt;
const rechne = (s: SimProjekt) => zeitVorschlaege(s, s, new AbortController().signal, false);

describe("zeitVorschlaege", () => {
  it("nennt den Unternehmer, auf den die andern warten, nicht den mit freien Leuten", async () => {
    const v = (await rechne(simMit(kran(9, 3))))!;
    expect(v.reihenfolge!.tage).toBeGreaterThanOrEqual(MIN_TAGE);
    expect(v.personal).toMatchObject({ unternehmer: "Firma B", mehr: 3, proKran: 15 });
    expect(v.personal!.ende < v.reihenfolge!.ende).toBe(true);
    expect(ueberRichtwert(v.personal!)).toBe(true);
    expect(v.personal!.variante.kraene[0].personal!.map(p => p.personen)).toEqual([9, 6]);
    expect(v.personal!.heute.ende).toBe(v.reihenfolge!.ende);
  });

  it("schlägt nach dem Übernehmen dieselbe Reihenfolge nicht nochmals vor", async () => {
    const s = simMit(kran(9, 3)), v = (await rechne(s))!;
    const danach = { ...s, tasks: optimierungUebernehmen(s.tasks, v.personal!.heute.tasks) };
    expect((await rechne(danach))!.reihenfolge).toBeUndefined();
  });

  it("schlägt nicht noch mehr Leute vor, wenn schon mehr als der Richtwert unter dem Kran sind", async () => {
    expect((await rechne(simMit(kran(9, 6))))!.personal).toBeUndefined();
  });

  it("ohne Personal unter den Kränen nur die Reihenfolge, ohne Termine nichts", async () => {
    expect((await rechne(simMit({ id: "K1", name: "K1" } as Kran)))!.personal).toBeUndefined();
    expect(await rechne(simMit(kran(9, 3), []))).toEqual({ heute: "" });
  });

  it("lässt sich abbrechen", async () => {
    const a = new AbortController(); a.abort();
    const s = simMit(kran(9, 3));
    expect(await zeitVorschlaege(s, s, a.signal)).toBeNull();
  });
});

describe("Grundlagen", () => {
  it("meldet nichts, wenn alles stimmt", () => expect(sofortVorschlaege(simMit(kran(9, 3)))).toEqual([]));
  it("meldet Tasks ohne Kran, fehlende Position und fehlenden Aufwand", () => {
    const s = simMit(kran(9, 3), [{ ...tasks[0], kraene: undefined }, tasks[1], { ...tasks[2], bauteilKuerzel: "Neu", mengen: undefined }, { ...tasks[3], bauteilKuerzel: undefined, mengen: undefined }]);
    s.kraene!.push({ id: "K2", name: "K2" } as Kran);
    expect(sofortVorschlaege(s).map(g => g.id)).toEqual(["kran", "position", "aufwand"]);
  });
  it("mitMehrPersonal ändert nur diesen Unternehmer und nicht die Eingabe", () => {
    const k = [kran(9, 3)];
    expect(mitMehrPersonal(k, "Firma B", 2)[0].personal!.map(p => p.personen)).toEqual([9, 5]);
    expect(k[0].personal![1].personen).toBe(3);
  });
});

describe("besteReihenfolge", () => {
  it("nennt Bauende und Auslastung der schnellsten Reihenfolge, ohne die Simulation zu ändern", async () => {
    const s = simMit(kran(9, 3)), vorher = JSON.stringify(s);
    const w = (await besteReihenfolge(s, s, new AbortController().signal))!, v = (await rechne(s))!;
    expect(w).toMatchObject({ reihenfolge: v.reihenfolge!.reihenfolge, ende: v.reihenfolge!.ende, auslastung: v.reihenfolge!.auslastung });
    expect(w.ende < standHeute(s).ende).toBe(true);
    expect(JSON.stringify(s)).toBe(vorher);
    const abbruch = new AbortController(); abbruch.abort();
    expect(await besteReihenfolge(s, s, abbruch.signal)).toBeNull();
  });
});

describe("Haken unter «Was soll die App ändern?»", () => {
  const start = { reihenfolge: true, personal: false, grundlagen: false };
  it("mehr Personal nimmt die Reihenfolge mit, ohne Reihenfolge auch kein Personal", () => {
    const mit = wahlUmschalten({ ...start, reihenfolge: false }, "personal", true);
    expect(mit).toEqual({ reihenfolge: true, personal: true, grundlagen: false });
    expect(wahlUmschalten(mit, "reihenfolge", true)).toEqual({ reihenfolge: false, personal: false, grundlagen: false });
  });
  it("gibt es nur einen der beiden Vorschläge, bleibt der andere Haken unberührt", () => {
    expect(wahlUmschalten({ ...start, reihenfolge: false }, "personal", false)).toEqual({ reihenfolge: false, personal: true, grundlagen: false });
    expect(wahlUmschalten(start, "grundlagen", true)).toEqual({ ...start, grundlagen: true });
  });
});
