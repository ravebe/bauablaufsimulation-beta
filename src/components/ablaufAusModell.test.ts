import { describe, expect, it } from "vitest";
import type { SimProjekt, Task } from "../types";
import type { Bauteil } from "./modellErkennung";
import { artAusText, artVonBauteil, modellErkennen } from "./modellErkennung";
import { ablaufErstellen, anzahlTasks, einordnen, etappenJeKran, formelFuer } from "./ablaufAusModell";
import type { KranWahl } from "./ablaufAusModell";
import { rechneLauf } from "./optimierLauf";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { berechneMenge } from "./formelHelpers";
import { etappenNr } from "./gruppieren";
import { artNamen } from "./erstNach";
import { standardStammdaten } from "./stammdatenHelpers";
import { kuerzelVorschlag } from "./bauteilkatalogHelpers";

const sim = { id: "s", name: "Test", tasks: [], modelle: [{ id: "m", name: "m" }] } as unknown as SimProjekt;
const box = (x: number, z: number, h = 1) => ({ x1: x, y1: 0, x2: x + 5, y2: 5, z1: z, z2: z + h });
let nr = 0;
const teil = (werte: Record<string, string>, b?: Bauteil["box"], klasse?: string): Bauteil => ({ guid: `m:::${++nr}`, werte, klasse, box: b });

/** Aufbau A: eigene Psets mit «A», «B», «C» und Bauteiltyp */
function eigenePsets(): Bauteil[] {
  const l: Bauteil[] = [];
  ["A", "B", "C"].forEach((e, i) => {
    const t = (typ: string, g: string, z: number, mehr: Record<string, string> = {}) => l.push(teil({ "Ablauf||Etappe": e, "Ablauf||Geschoss": g, "Ausmass||Bauteiltyp": typ, "Ausmass||Volumen netto": "20", "Ablauf||Nr": String(l.length), ...mehr }, box(i * 20, z)));
    t("Magerbeton", "UG", -1.2); t("Einzelfundament", "UG", -1); t("Bodenplatte", "UG", 0);
    t("Ortbetonwand", "UG", 1, { "Ausmass||Schalungsfläche Wände": "160", "Ausmass||Schalungsfläche Leibungen": "4" });
    t("Ortbetondecke", "UG", 3); t("Ortbetonwand", "EG", 4, { "Ausmass||Schalungsfläche Wände": "160" }); t("Ortbetondecke", "EG", 6);
  });
  return l;
}
/** Aufbau B: «Et. 1», Geschoss mit Nummer, Art nur im Namen */
function nurNamen(): Bauteil[] {
  return ["Et. 1", "Et. 2"].flatMap((e, i) => [["Fundament", "01 UG", -1], ["Bodenplatte", "01 UG", 0], ["Wand", "01 UG", 1], ["Decke", "01 UG", 3], ["Wand", "02 EG", 4], ["Decke", "02 EG", 6]]
    .map(([n, g, z]) => teil({ "Product||Product Name": `${n} 30cm`, "Planung||Bauetappe": e, "Lage||Stockwerk": String(g), "BaseQuantities||NetVolume": "12" }, box(i * 20, Number(z)))));
}
const planen = (teile: Bauteil[], kraene: (etappen: string[]) => KranWahl[], nacheinander = true) => {
  const e = einordnen(teile, modellErkennen(teile).wahl, sim), r = ablaufErstellen(sim, e, { baubeginn: "2027-01-01", etappen: e.etappen, kraene: kraene(e.etappen), nacheinander, mitteZuletzt: true }), s = r.sim;
  const l = rechneLauf({ tasks: s.tasks, stammdaten: s.stammdaten!, kalender: s.kalender!, kraene: s.kraene!, einheit: "tage", reihenfolge: "gruppen", luecken: true, optionen: { gruppen: bauablaufReihenfolge(s), abBeginn: true, baubeginn: s.baubeginn } });
  const task = (n: string): Task => { const t = l.tasks.find(x => x.name === n); if (!t) throw new Error(`${n} fehlt: ${l.tasks.map(x => x.name).join(", ")}`); return t; };
  return { ...r, e, task, abgebrochen: l.abgebrochen };
};

describe("Modell erkennen", () => {
  it("findet Etappe, Geschoss und Art in eigenen Psets", () => {
    expect(modellErkennen(eigenePsets()).wahl).toEqual({ etappe: "Ablauf||Etappe", geschoss: "Ablauf||Geschoss", art: "Ausmass||Bauteiltyp", einheit: "" });
  });
  it("findet sie auch bei anderem Aufbau", () => {
    expect(modellErkennen(nurNamen()).wahl).toEqual({ etappe: "Planung||Bauetappe", geschoss: "Lage||Stockwerk", art: "Product||Product Name", einheit: "" });
  });
  it("NPK-Abschnitte sind keine Etappe, wählbar bleibt trotzdem jedes Attribut", () => {
    const e = modellErkennen(["Wand", "Decke", "Wand"].map((t, i) => teil({ "NPK||NPK Abschnitt Beton": "600 Beton", "NPK||NPK Abschnitt Schalung": i ? "200 Schalungen" : "300 Schalungen", "Bauablauf||Bauteil-Nr": `W0${i}`, "Mengen||Bauteiltyp": t })));
    expect(e.wahl.etappe).toBe("");
    expect(e.angebot.etappe).toEqual([]);
    expect(e.alle.map(a => a.key)).toEqual(["Bauablauf||Bauteil-Nr", "Mengen||Bauteiltyp", "NPK||NPK Abschnitt Beton", "NPK||NPK Abschnitt Schalung"]);
  });
  it("liest die Bauteilart aus Text und IFC-Klasse", () => {
    expect(["Ortbetonwand", "Dämmung unter Bodenplatte", "Frostriegel", "Lichtschacht", "Fertigteil-Stütze", "Xyz"].map(t => artAusText(t))).toEqual(["WB", "DÄMH", "FU", "LS", "ES", null]);
    expect(artVonBauteil(teil({}, undefined, "IfcColumn"))).toBe("SB");
    expect(artVonBauteil(teil({ "Mengen||Bauteiltyp": "Stütze", "Mengen||Herstellung": "Fertigteil" }))).toBe("ES");
  });
  it("Etappen mit Buchstaben und Nummern", () => {
    expect([etappenNr("Etappe A"), etappenNr("Etappe B"), etappenNr("Et. 3")].every(x => x !== null)).toBe(true);
    expect(etappenNr("Etappen")).toBeNull();
    expect(etappenNr("A")).toBeNull();
    expect(etappenNr("A", undefined, true)).not.toBeNull();
  });
});

describe("einordnen", () => {
  it("«A/B» kommt zur ersten Etappe, Fehlendes nach der Lage", () => {
    const l = eigenePsets(), beide = teil({ "Ablauf||Etappe": "A/B", "Ausmass||Bauteiltyp": "Ortbetonwand", "Ablauf||Geschoss": "UG" }, box(18, 1)), ohne = teil({ "Ausmass||Bauteiltyp": "Ortbetonwand" }, box(41, 4));
    const e = einordnen([...l, beide, ohne], modellErkennen(l).wahl, sim), von = (t: Bauteil) => e.teile.find(x => x.t === t)!;
    expect(e.etappen).toEqual(["Etappe A", "Etappe B", "Etappe C"]);
    expect(von(beide).etappe).toBe("Etappe A");
    expect([von(ohne).etappe, von(ohne).geschoss, e.nachLage]).toEqual(["Etappe C", "EG", 2]);
  });
  it("ohne Geschoss-Attribut zählen die Höhen der Decken", () => {
    expect(einordnen(eigenePsets(), { etappe: "Ablauf||Etappe", geschoss: "", art: "Ausmass||Bauteiltyp", einheit: "" }, sim).geschosse).toEqual(["Ebene 1", "Ebene 2"]);
  });
});

describe("versetztes Geschoss", () => {
  const versetzt = () => {
    const w = (typ: string) => ({ "Ablauf||Etappe": "A", "Ablauf||Geschoss": "UG", "Ausmass||Bauteiltyp": typ, "Ausmass||Volumen netto": "10" });
    return [...eigenePsets(), teil(w("Ortbetonwand"), box(0, 4, 1.4)), teil(w("Ortbetondecke"), box(0, 5.4, 0.3))];
  };
  it("der höhere Teil wird «UG oben» und kommt nach der unteren Decke", () => {
    const p = planen(versetzt(), e => [{ wochen: 0, etappen: e }]);
    expect(p.e.geschosse).toEqual(["UG", "UG oben", "EG"]);
    const folge = ["Wände UG", "Decke UG", "Wände UG oben", "Decke UG oben", "Wände EG"].map(x => p.task(`${x} Etappe A`));
    for (let i = 1; i < folge.length; i++) expect(folge[i].start > folge[i - 1].end, folge[i].name).toBe(true);
  });
  it("ein Podest ohne Wände darauf teilt das Geschoss nicht", () => {
    expect(einordnen([...eigenePsets(), teil({ "Ablauf||Etappe": "A", "Ablauf||Geschoss": "UG", "Ausmass||Bauteiltyp": "Podest" }, box(0, 5.4, 0.3))], modellErkennen(eigenePsets()).wahl, sim).geschosse).toEqual(["UG", "EG"]);
  });
});

describe("Bauteile auf einer Decke desselben Geschosses", () => {
  /** Dachdecken auf zwei Höhen, darauf Brüstungen, Dämmung und Wand, alles im selben Geschoss */
  const dach = (g: string) => {
    const l: Bauteil[] = [], t = (typ: string, geschoss: string, [x1, y1, x2, y2, z1, z2]: number[], einheit = "") =>
      l.push(teil({ "Ablauf||Etappe": "A", "Ablauf||Geschoss": geschoss, "Ablauf||Betonageeinheit": einheit, "Ausmass||Bauteiltyp": typ, "Ausmass||Volumen netto": "8" }, { x1, y1, x2, y2, z1, z2 }));
    t("Brüstung", g, [10, 0, 10.2, 8, 3, 4.1], "B-tief"); // bündig am Rand der tiefen Decke
    t("Wand", "EG", [0, 0, 10, 0.25, 0, 3], "W-EG"); t("Decke", "EG", [0, 0, 5, 8, 3, 3.25], "D-EG");
    t("Wand", g, [0, 0, 0.25, 8, 3.25, 6], "W-unter-hoch"); t("Decke", g, [0, 0, 5, 8, 6, 6.25], "D-hoch"); t("Decke", g, [5, 0, 10, 8, 3, 3.25], "D-tief");
    t("Brüstung", g, [0, 0, 5, 0.2, 6.25, 7], "B-hoch"); t("Dämmung", g, [0, 0, 5, 8, 6.25, 6.45]); t("Wand", g, [6, 2, 6.25, 6, 3.25, 5.5], "W-tief");
    return l;
  };
  for (const g of ["DA", "1. OG", "Dach", "Haus Nord"]) for (const jeEinheit of [false, true]) it(`${g}: zuerst die Decke${jeEinheit ? ", je Betonageeinheit" : ""}`, () => {
    const l = dach(g), e = einordnen(l, modellErkennen(l).wahl, sim), s = ablaufErstellen(sim, e, { baubeginn: "2027-01-04", etappen: e.etappen, kraene: [{ wochen: 0, etappen: e.etappen }], nacheinander: true, jeEinheit }).sim;
    expect(e.geschosse).toEqual(["EG", g, `${g} oben`]);
    const o = rechneLauf({ tasks: s.tasks, stammdaten: s.stammdaten!, kalender: s.kalender!, kraene: s.kraene!, einheit: "tage", reihenfolge: "gruppen", luecken: true, optionen: { gruppen: bauablaufReihenfolge(s), abBeginn: true, baubeginn: s.baubeginn } });
    const von = (i: number) => o.tasks.find(t => t.objektGuids.includes(l[i].guid))!;
    for (const [decke, darauf] of [[4, 6], [4, 7], [5, 0], [5, 8]]) expect(von(darauf).start > von(decke).end, `${von(darauf).name} nach ${von(decke).name}`).toBe(true);
    expect(von(4).start > von(3).end).toBe(true); // die hohe Decke weiterhin nach der Wand, die sie trägt
  });
  it("trägt die Wand auf der Decke eine weitere, folgen deren Aufbauten noch eine Stufe höher", () => {
    const l = [...dach("DA"), teil({ "Ablauf||Etappe": "A", "Ablauf||Geschoss": "DA", "Ausmass||Bauteiltyp": "Decke" }, { x1: 5, y1: 0, x2: 10, y2: 8, z1: 5.5, z2: 5.75 }),
      teil({ "Ablauf||Etappe": "A", "Ablauf||Geschoss": "DA", "Ausmass||Bauteiltyp": "Brüstung" }, { x1: 5, y1: 0, x2: 10, y2: 0.2, z1: 5.75, z2: 6.5 })];
    const e = einordnen(l, modellErkennen(l).wahl, sim);
    expect(e.geschosse).toEqual(["EG", "DA", "DA oben", "DA oben 2"]);
    expect(e.teile.slice(-2).map(x => x.geschoss)).toEqual(["DA oben", "DA oben 2"]);
  });
});

it("Bauteilarten heissen in den Regeln ohne Geschoss und Etappe", () => {
  const p = planen(eigenePsets(), e => [{ wochen: 0, etappen: e }]);
  expect(Object.fromEntries(artNamen(p.sim.tasks, p.sim.stammdaten!))).toMatchObject({ FU: "Fundamente", BPL: "Bodenplatte", WB: "Wände", DB: "Decke" });
});

describe("etappenJeKran", () => {
  it("die Etappe auf der Grenze bauen beide Kräne", () => {
    expect(etappenJeKran(["A", "B", "C"], 2)).toEqual([["A", "B"], ["B", "C"]]);
    expect(etappenJeKran(["A", "B"], 2)).toEqual([["A"], ["B"]]);
    expect(etappenJeKran(["A", "B"], 1)).toEqual([["A", "B"]]);
  });
});

describe("Mengen", () => {
  it("addiert Schalungsflächen desselben Psets, fehlende zählen nicht", () => {
    const f = formelFuer("schalung", "WB", eigenePsets().filter(t => t.werte["Ausmass||Bauteiltyp"] === "Ortbetonwand"))!;
    expect(f).toEqual({ formel: "SUM({Ausmass||Schalungsfläche Leibungen}, {Ausmass||Schalungsfläche Wände})", geschaetzt: false });
    expect(berechneMenge(f.formel, [{ guid: "1", werte: { "Ausmass||Schalungsfläche Wände": "160" } }]).wert).toBe(160);
    expect(berechneMenge(f.formel, [{ guid: "1", werte: {} }]).objekte[0].quelle).toBe("fehler");
  });
  it("schätzt die Bewehrung aus dem Volumen", () => {
    expect(formelFuer("bewehrung", "WB", eigenePsets())).toEqual({ formel: "{Ausmass||Volumen netto}*100", geschaetzt: true });
  });
});

describe("Bauablauf aus Modell", () => {
  const zweiKraene = (e: string[]) => etappenJeKran(e, 2).map((etappen, i) => ({ wochen: i * 3, etappen }));
  it("zwei Kräne, der zweite 3 Wochen später, Start mit Etappe A", () => {
    const p = planen(eigenePsets(), zweiKraene);
    expect([p.abgebrochen, p.bericht.start, p.bericht.tasks, p.bericht.ohneArt, p.bericht.ohneMenge]).toEqual([false, "2027-01-04", 21, 0, 0]);
    expect(p.sim.kraene!.map(k => k.verfuegbarVon)).toEqual([undefined, "2027-01-25"]);
    expect(p.task("Magerbeton UG Etappe A").start).toBe("2027-01-04");
    expect(p.task("Magerbeton UG Etappe B").kraene).toHaveLength(2);
    expect(p.task("Magerbeton UG Etappe B").start > p.task("Bodenplatte UG Etappe A").end).toBe(true);
    expect(p.task("Magerbeton UG Etappe C").start >= "2027-01-25").toBe(true);
  });
  it("die Decke der gemeinsamen Etappe kommt je Geschoss nach beiden Nachbarn", () => {
    const p = planen(eigenePsets(), zweiKraene);
    for (const g of ["UG", "EG"]) for (const n of ["A", "C"]) expect(p.task(`Decke ${g} Etappe B`).start > p.task(`Decke ${g} Etappe ${n}`).end, `${g} ${n}`).toBe(true);
    expect(p.task("Wände UG Etappe B").start < p.task("Decke UG Etappe C").end).toBe(true); // nur die Decke wartet, nicht die ganze Etappe
    // die Regel wirkt nur innerhalb desselben Geschosses
    expect(p.task("Decke UG Etappe B").start < p.task("Decke EG Etappe C").end).toBe(true);
    expect(planen(eigenePsets(), e => [{ wochen: 0, etappen: e }]).sim.ablaufRegeln!.some(r => r.bezug === "quer")).toBe(false);
  });
  it("baut in der richtigen Folge, bei beiden Modellaufbauten", () => {
    for (const [l, folge] of [[eigenePsets(), ["Magerbeton UG", "Fundamente UG", "Bodenplatte UG", "Wände UG", "Decke UG", "Wände EG", "Decke EG"].map(x => `${x} Etappe A`)],
      [nurNamen(), ["Fundamente 01 UG", "Bodenplatte 01 UG", "Wände 01 UG", "Decke 01 UG", "Wände 02 EG", "Decke 02 EG"].map(x => `${x} Et. 1`)]] as const) {
      const p = planen(l, e => [{ wochen: 0, etappen: e }]);
      for (let i = 1; i < folge.length; i++) expect(p.task(folge[i]).start > p.task(folge[i - 1]).end, `${folge[i]} nach ${folge[i - 1]}`).toBe(true);
    }
  });
  it("auf Wunsch ein Task je Betonageeinheit, nur für Ortbeton", () => {
    const w = (typ: string, einheit: string, z: number) => teil({ "Bauablauf||Geschoss": "EG", "Bauablauf||Betonageeinheit": einheit, "Mengen||Bauteiltyp": typ, "Mengen||Volumen netto": "5" }, box(0, z));
    const l = [w("Wand", "W10_EG", 0), w("Wand", "W2_EG", 0), w("Wand", "W2_EG", 0), w("Decke", "Decke Küche", 3), w("Dämmung", "DA1", 3), w("Dämmung", "DA2", 3)];
    const wahl = modellErkennen(l).wahl, e = einordnen(l, wahl, sim), namen = (jeEinheit: boolean) => ablaufErstellen(sim, e, { baubeginn: "2027-01-01", etappen: e.etappen, kraene: [], nacheinander: true, jeEinheit }).sim.tasks.filter(t => !t.isGroup);
    expect(wahl).toEqual({ etappe: "", geschoss: "Bauablauf||Geschoss", art: "Mengen||Bauteiltyp", einheit: "Bauablauf||Betonageeinheit" });
    expect(namen(true).map(t => [t.name, t.objektGuids.length])).toEqual([["Wand W2_EG", 2], ["Wand W10_EG", 1], ["Dämmung EG", 2], ["Decke Küche", 1]]);
    expect(namen(false).map(t => t.name)).toEqual(["Wände EG", "Dämmung EG", "Decke EG"]);
    expect([anzahlTasks(e, true), anzahlTasks(e, false)]).toEqual([namen(true).length, namen(false).length]);
    expect(artNamen(namen(true), standardStammdaten()).get("WB")).toBe("Wand");
  });
  it("rechnet auch ohne Kran, ohne Etappen und mit unbekannten Bauteilen", () => {
    const l = [teil({ "Product||Product Name": "Wand" }, box(0, 0)), teil({ "Product||Product Name": "Zz" }, box(0, 0))], p = planen(l, () => []);
    expect([p.abgebrochen, p.bericht.tasks, p.bericht.ohneArt, p.sim.kraene!.length]).toEqual([false, 2, 1, 0]);
  });
});

it("kuerzelVorschlag erkennt die Bauteilart ohne passenden Katalog", async () => {
  const api = { viewer: { getObjectProperties: async (_m: string, ids: number[]) => ids.map(id => ({ id, class: "IfcWall", properties: [{ name: "Mengen", properties: [{ name: "Bauteiltyp", value: "Ortbetonwand" }] }] })) } };
  expect(JSON.stringify(await kuerzelVorschlag(api as never, ["m:::1"], sim))).toContain("WB");
});
