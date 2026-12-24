import { describe, it, expect } from "vitest";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, stammdatenAlsCsv, stammdatenAlsJson, parseStammdatenCsv, parseStammdatenJson, istRateKranpflichtig, ebkpSetzen, nummernJeKuerzel } from "./stammdatenHelpers";

const rate = (kuerzel: string, kranpflichtig?: boolean, kranzeitProzent?: number) =>
  ({ kuerzel, bezeichnung: kuerzel, leistungswertHProEinheit: 1, anzahlPersonen: 2, chfProEinheit: null, kranpflichtig, kranzeitProzent });

describe("Ressourcen-CSV: Kranpflichtig je Leistungsposition", () => {
  // Kategorie ohne Kran-Flag, Positionen einzeln angehakt (wie Bewehrung: BPL ✓ 5 %, UZ ohne Haken)
  const sd: Stammdaten = { ...LEERE_STAMMDATEN, gewerke: [
    { key: "bew", label: "Bewehrung", einheit: "kg", raten: [rate("BPL", true, 5), rate("UZ", false)] },
  ] } as Stammdaten;

  it("Export schreibt den Haken der Leistungsposition, nicht das Flag der Kategorie", () => {
    const zeilen = stammdatenAlsCsv(sd, []).split("\r\n").slice(1).map(z => z.split(";"));
    expect(zeilen.map(z => [z[4], z[3], z[14]])).toEqual([["BPL", "ja", "5"], ["UZ", "nein", ""]]);
  });

  it("Import liest den Haken je Zeile — hin und zurück unverändert", () => {
    const ohneHaken: Stammdaten = { ...sd, gewerke: [{ ...sd.gewerke[0], raten: sd.gewerke[0].raten.map(r => ({ ...r, kranpflichtig: false })) }] };
    const zurueck = parseStammdatenCsv(stammdatenAlsCsv(sd, []), ohneHaken);
    const g = zurueck.gewerke[0];
    expect(g.raten.map(r => [r.kuerzel, istRateKranpflichtig(r, g), r.kranzeitProzent])).toEqual([["BPL", true, 5], ["UZ", false, undefined]]);
  });
});

describe("Ressourcen-CSV: was nicht in der Datei steht, bleibt erhalten", () => {
  const sd: Stammdaten = { ...LEERE_STAMMDATEN, gewerke: [
    { key: "sch", label: "Schalung", einheit: "m²", raten: [
      { ...rate("WB", true, 30), unternehmer: "Muster AG", schritt: "1/3", ausschlussFilterIds: ["f1"] },
    ] },
  ] };

  it("Zuordnung der Ausschlussfilter", () => {
    expect(parseStammdatenCsv(stammdatenAlsCsv(sd, []), sd).gewerke[0].raten[0].ausschlussFilterIds).toEqual(["f1"]);
  });

  it("ältere Datei ohne Unternehmer, Schritt und Kranzeit", () => {
    const alt = stammdatenAlsCsv(sd, []).split("\r\n").map(z => z.split(";").slice(0, 12).join(";")).join("\r\n");
    expect(parseStammdatenCsv(alt, sd).gewerke[0].raten[0]).toMatchObject({ unternehmer: "Muster AG", schritt: "1/3", kranzeitProzent: 30 });
  });
});

describe("NPK und eBKP je Leistungsposition", () => {
  const sd: Stammdaten = { ...LEERE_STAMMDATEN, gewerke: [
    { key: "sch", label: "Schalung", einheit: "m²", raten: [{ ...rate("WB"), npk: "241.100", ebkp: "C02.01" }, { ...rate("DE"), npk: "001.10, 002.20" }] },
    { key: "bet", label: "Beton", einheit: "m³", raten: [{ ...rate("WB"), npk: "x;\"y\"" }, rate("DE")] },
    { key: "leer", label: "Leer", einheit: "Stk.", raten: [] },
  ] };
  const nummern = (s: Stammdaten) => s.gewerke.map(g => g.raten.map(r => [r.npk, r.ebkp]));

  it("CSV und JSON hin und zurück unverändert, auch wenn Excel die Hülle entfernt hat", () => {
    const csv = stammdatenAlsCsv(sd, []);
    expect(csv).toContain('"=""241.100"""');
    expect(nummern(parseStammdatenCsv(csv, LEERE_STAMMDATEN))).toEqual(nummern(sd));
    expect(nummern(parseStammdatenCsv(csv.replace('"=""241.100"""', "241.100"), LEERE_STAMMDATEN))).toEqual(nummern(sd));
    expect(nummern(parseStammdatenJson(stammdatenAlsJson(sd)))).toEqual(nummern(sd));
    expect(new Set(csv.split("\r\n").filter(z => !z.includes("x;")).map(z => z.split(";").length))).toEqual(new Set([17]));
  });

  it("ältere CSV ohne die Spalten löscht nichts, leere Zellen löschen", () => {
    const zeilen = stammdatenAlsCsv(sd, []).split("\r\n");
    const alt = zeilen.map(z => z.split(";").slice(0, 15).join(";")).join("\r\n");
    expect(nummern(parseStammdatenCsv(alt, sd))).toEqual(nummern(sd));
    const leer = [zeilen[0], ...zeilen.slice(1).map(z => [...z.split(";").slice(0, 15), "", ""].join(";"))].join("\r\n");
    expect(nummern(parseStammdatenCsv(leer, sd)).flat(2).every(n => n === undefined)).toBe(true);
  });

  it("eBKP füllt nur leere Felder desselben Kürzels in anderen Kategorien", () => {
    expect(nummern(ebkpSetzen(sd, 0, 1, "C04.01")).map(g => g.map(r => r[1]))).toEqual([["C02.01", "C04.01"], [undefined, "C04.01"], []]);
    expect(nummern(ebkpSetzen(sd, 1, 0, "C02.02")).map(g => g.map(r => r[1]))).toEqual([["C02.01", undefined], ["C02.02", undefined], []]);
    expect(ebkpSetzen(sd, 0, 0, undefined).gewerke[0].raten[0].ebkp).toBeUndefined();
  });

  it("Text für den IFC-Export", () => {
    const n = nummernJeKuerzel(sd);
    expect(n.get("WB")).toEqual({ npk: 'Schalung: 241.100; Beton: x;"y"', ebkp: "C02.01" });
    expect(n.get("DE")).toEqual({ npk: "Schalung: 001.10, 002.20", ebkp: undefined });
    expect(nummernJeKuerzel(ebkpSetzen(sd, 1, 0, "C02.02")).get("WB")!.ebkp).toBe("Schalung: C02.01; Beton: C02.02");
  });
});
