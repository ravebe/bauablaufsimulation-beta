import { describe, it, expect } from "vitest";
import type { Task, SimProjekt, Kran, AblaufRegel } from "../types";
import { vorgaengerListe } from "../types";
import type { Stammdaten, Rate } from "./stammdatenHelpers";
import { berechneMenge, formelAlsAttributMalFaktor, einheitFaktor } from "./formelHelpers";
import { mengenBefunde, mengenKorrigieren, kraeneZuteilen, kranBefund, leereTasks, ueberholteTasks, tasksOhneAufwand, ersatzVorschlag, fehlendeKuerzel, fragwuerdigePreise, fundamentRegel, bodenplatteRegel, deckeRegel, deckeUeberWaenden, kranaussparungRegel, vorbereiten } from "./vorbereiten";
import { optimiereAuslastung, terminSignatur } from "./auslastungOptimieren";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { simRegelnAnwenden, regelnAnwenden, ohneVerbindungDarunter, parseBauablaufJson, regelnAlsJson } from "./ablaufRegeln";
import { istSammelgruppe, werteSortieren, quellenVorschlag, gruppiere, simGruppieren } from "./gruppieren";
import { begriffeVon } from "./begriffe";
import { LEERER_KALENDER } from "./kalenderHelpers";

const rate = (kuerzel: string, bezeichnung: string, lw: number, formel?: string, p: Partial<Rate> = {}): Rate =>
  ({ kuerzel, bezeichnung, leistungswertHProEinheit: lw, anzahlPersonen: 4, chfProEinheit: 50, unternehmer: "Baumeister", kranpflichtig: true, kranzeitProzent: 30, formel, ...p });
const vol = "{Mengen||Volumen netto}";
const stammdaten: Stammdaten = { arbeitszeitStdProTag: 8.5, gewerke: [
  { key: "schalung", label: "Schalung", einheit: "m²", raten: [rate("FU", "Fundamentschalung", 0.55, "{Mengen||Abschalung}"), rate("WB", "Wandschalung", 0.4)] },
  { key: "bewehrung", label: "Bewehrung", einheit: "kg", raten: [rate("BPL", "Bodenplattenbewehrung", 0.0035, vol + "*158"), rate("DB", "Deckenbewehrung", 0.0035, "158*" + vol)] },
  { key: "beton", label: "Beton", einheit: "m³", raten: [rate("BPL", "Bodenplattenbeton", 0.2, vol), rate("DB", "Deckenbeton", 0.28, vol, { chfProEinheit: 2 }), rate("WB", "Wandbeton", 0.9), rate("FU", "Fundamentbeton", 0.3)] },
] };
const task = (id: string, name: string, bauteilKuerzel?: string, mengen?: Record<string, number>, p: Partial<Task> = {}): Task =>
  ({ id, name, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: bauteilKuerzel ? ["a" + id, "b" + id] : [], bauteilKuerzel, mengen, kraene: ["k1", "k2"], ...p });
const kraene: Kran[] = ["k1", "k2", "k3"].map(id => ({ id, name: id, personal: [{ id: "p" + id, unternehmer: "Baumeister", personen: 10 }] })) as Kran[];
// zwei Etappen mit FU → UG → EG, flach und in unlogischer Reihenfolge
const flach = (): Task[] => ["Et. 1", "Et. 2"].flatMap(e => [
  task(`dEG${e}`, `Geschossdecke_00 _ EG_${e}`, "DB", { bewehrung: 100, beton: 100 }),
  task(`dUG${e}`, `Geschossdecke_99 _ UG_${e}`, "DB", { bewehrung: 15800, beton: 100 }),
  task(`wEG${e}`, `Wand_00 _ EG_${e}`, "WB", { schalung: 200, beton: 25 }, { kraene: undefined }),
  task(`wUG${e}`, `Wand_99 _ UG_${e}`, "WB", { schalung: 200, beton: 25 }),
  task(`b${e}`, `Bodenplatte_97 _ FU_${e}`, "BPL", { bewehrung: 1000, beton: 50 }),
  // Fundament hängt von Hand an seiner Bodenplatte — verkehrt herum
  task(`f${e}`, `Fundament_97 _ FU_${e}`, "FU", { schalung: 40e6, beton: 10 }, { predecessorId: `b${e}`, lagDays: 0 }),
]).concat([task("asd", "ASD", undefined, undefined, { kraene: undefined })]);
const regel = (id: string, vor: string[], nach: string[], ebene: number): AblaufRegel => ({ id, name: id, aktiv: true, vor: [{ feld: "kuerzel", werte: vor }], nach: [{ feld: "kuerzel", werte: nach }], bezug: "gleich", ebene, wartetage: 0 });
const sim = (): SimProjekt => ({ id: "s", name: "s", tasks: flach(), stammdaten, kraene, ablaufRegeln: [regel("fu", ["FU"], ["BPL"], 1), regel("wd", ["WB"], ["DB"], 2)] }) as unknown as SimProjekt;

describe("Bauablauf erstellen", () => {
  it("Einheiten: mm² und mm³ werden erkannt, plausible Werte bleiben", () => {
    expect(einheitFaktor("m²", [500000, 2e6, 4e6]).faktor).toBe(1e-6);
    expect(einheitFaktor("m³", [2e9]).faktor).toBe(1e-9);
    expect(einheitFaktor("m²", [5, 900]).faktor).toBe(1);
    expect(einheitFaktor("kg", [50000]).faktor).toBe(1);
    const e = [1, 2].map(i => ({ guid: `${i}`, werte: { "Mengen||Abschalung": "1500000" } }));
    expect(berechneMenge("{Mengen||Abschalung}", e, undefined, "m²").wert).toBe(3);
    expect(berechneMenge("{Mengen||Abschalung}", e).wert).toBe(3000000);
  });

  it("Formel als Attribut × Faktor", () => {
    expect(formelAlsAttributMalFaktor("{A||B}*158")).toEqual({ attribut: "A||B", faktor: 158 });
    expect(formelAlsAttributMalFaktor("2*{A||B}")).toEqual({ attribut: "A||B", faktor: 2 });
    expect(formelAlsAttributMalFaktor("{A||B}+1")).toBeNull();
  });

  it("Mengen: falsche Einheit und fehlende Bewehrung, richtige Tasks bleiben", () => {
    const b = mengenBefunde(flach(), stammdaten);
    expect(b.map(x => [x.id, x.alt, x.neu])).toEqual([
      ["bewehrung|DB|formel", 31800, 63200], ["bewehrung|BPL|formel", 2000, 15800], ["schalung|FU|einheit", 80e6, 80]]);
    const neu = mengenKorrigieren(flach(), b);
    expect(neu.find(t => t.id === "fEt. 1")!.mengen!.schalung).toBe(40);
    expect(neu.find(t => t.id === "dUGEt. 1")!.mengenQuelle?.bewehrung).toBeUndefined();
    expect(neu.find(t => t.id === "dEGEt. 1")!.mengenQuelle?.bewehrung).toBe("manuell");
    expect(mengenBefunde(neu, stammdaten)).toEqual([]);
  });

  it("Kräne, leere Tasks, fehlende Positionen, Preise", () => {
    const k = kranBefund(flach(), kraene, stammdaten);
    expect(k.ohne.map(t => t.id)).toEqual(["wEGEt. 1", "wEGEt. 2"]);
    expect(k.unbenutzt.map(x => x.id)).toEqual(["k3"]);
    expect(kraeneZuteilen(flach(), kraene, stammdaten, false).find(t => t.id === "wEGEt. 1")!.kraene).toEqual(["k1", "k2"]);
    expect(kraeneZuteilen(flach(), kraene, stammdaten, true).filter(t => t.bauteilKuerzel).every(t => t.kraene!.length === 3)).toBe(true);
    expect(leereTasks(flach()).map(t => t.id)).toEqual(["asd"]);
    expect(fehlendeKuerzel([task("x", "x", "WBE")], stammdaten)).toEqual(new Map([["WBE", 1]]));
    expect(fragwuerdigePreise(flach(), stammdaten).map(p => p.bezeichnung)).toEqual(["Deckenbeton"]);
  });

  it("alles zusammen: nach dem Optimieren baut jede Etappe von unten nach oben", () => {
    const s = sim();
    const e = vorbereiten(s, { gruppen: ["name:3", "name:2"], mengen: mengenBefunde(s.tasks, stammdaten).map(b => b.id), kraene: true, unbenutzteKraene: true,
      loeschen: ["asd"], kuerzelErsatz: {}, baubeginn: "2026-01-05", geschossRegel: true, altVorgaenger: true });
    expect(e.zirkel).toBe(0);
    expect(e.widersprueche.map(w => w.vorgaenger)).toEqual(["Bodenplatte_97 _ FU_Et. 1", "Bodenplatte_97 _ FU_Et. 2"]);
    expect(e.sim.tasks.filter(t => t.isGroup)).toHaveLength(8);
    expect(e.sim.ablaufRegeln).toHaveLength(3);
    expect(s.tasks).toEqual(flach()); // Eingabe unverändert
    const opt = optimiereAuslastung(e.sim.tasks, stammdaten, LEERER_KALENDER, "tage", kraene, "gruppen", true, { gruppen: bauablaufReihenfolge(e.sim), abBeginn: true, baubeginn: e.sim.baubeginn });
    const t = new Map(opt.map(x => [x.id, x]));
    for (const et of ["Et. 1", "Et. 2"]) {
      const kette = ["f", "b", "wUG", "dUG", "wEG", "dEG"].map(k => t.get(k + et)!);
      for (let i = 1; i < kette.length; i++) expect(kette[i].start > kette[i - 1].end, `${kette[i].name} nach ${kette[i - 1].name}`).toBe(true);
    }
    expect(ohneVerbindungDarunter(opt, bauablaufReihenfolge(e.sim))).toEqual([]);
    expect(vorgaengerListe(t.get("wUGEt. 1")!).map(v => v.id)).toContain("bEt. 1");
  });

  it("legt ohne eigene Regeln alle an: Fundament → Bodenplatte → Wand → Decke → nächstes Geschoss", () => {
    const leer = { ...sim(), ablaufRegeln: undefined, tasks: flach().map(t => ({ ...t, predecessorId: undefined })) } as SimProjekt;
    const quellen = quellenVorschlag(leer.tasks, begriffeVon(leer)).filter(Boolean);
    const e = vorbereiten(leer, { gruppen: quellen, mengen: mengenBefunde(leer.tasks, stammdaten).map(b => b.id), kraene: true, unbenutzteKraene: true, loeschen: ["asd"], kuerzelErsatz: {},
      baubeginn: "2026-01-05", geschossRegel: true, fundamentRegel: true, bodenplatteRegel: true, deckeRegel: true, altVorgaenger: true });
    expect(e.sim.ablaufRegeln!.map(r => r.name)).toEqual(["Geschoss nach Platte darunter", "Bodenplatte nach Fundamenten", "Decke nach Wänden und Stützen"]);
    expect(e.zirkel).toBe(0);
    const fertig = new Map(optimiereAuslastung(e.sim.tasks, stammdaten, LEERER_KALENDER, "tage", kraene, "gruppen", true, { gruppen: bauablaufReihenfolge(e.sim), abBeginn: true, baubeginn: "2026-01-05" }).map(t => [t.id, t]));
    for (const et of ["Et. 1", "Et. 2"]) for (const [a, b] of [["f", "b"], ["b", "wUG"], ["wUG", "dUG"], ["dUG", "wEG"], ["wEG", "dEG"]])
      expect(fertig.get(b + et)!.start > fertig.get(a + et)!.end, `${a} vor ${b} in ${et}`).toBe(true);
    // zweites Mal: alles schon geregelt
    expect([bodenplatteRegel(e.sim, e.sim.tasks, 2), deckeRegel(e.sim, e.sim.tasks, 2)]).toEqual([null, null]);
  });

  it("eigene Regeln werden nicht verdoppelt, die Lage im Modell zeigt die Decke unter den Wänden", () => {
    const s = sim(), g = simGruppieren(s, gruppiere(s.tasks, quellenVorschlag(s.tasks, begriffeVon(s)).filter(Boolean), begriffeVon(s)), []);
    expect([bodenplatteRegel(g, g.tasks, 2), deckeRegel(g, g.tasks, 2)]).toEqual([null, null]);
    const ohne = { ...g, ablaufRegeln: [] }, r = deckeRegel(ohne, g.tasks, 2)!;
    const boxen = (deckeOben: boolean) => new Map(g.tasks.flatMap(t => t.objektGuids.map(id => { const z = (t.bauteilKuerzel === "DB") === deckeOben ? 3 : 0; return [id, { x1: 0, x2: 1, y1: 0, y2: 1, z1: z, z2: z + 0.3 }] as const; })));
    expect(deckeUeberWaenden(r, g.tasks, boxen(true))).toBe(true);
    expect(deckeUeberWaenden(r, g.tasks, boxen(false))).toBe(false);
    expect(deckeUeberWaenden(r, g.tasks, new Map())).toBeUndefined();
  });

  it("Mengen: Anzahl Bauteile × Faktor wird in beide Richtungen ersetzt und ist nie Grundlage", () => {
    const g = (n: number) => Array.from({ length: n }, (_, i) => `g${i}`);
    const ts = [task("1", "D_1", "DB", { bewehrung: 43 * 158, beton: 249.14 }, { objektGuids: g(43) }), task("2", "D_2", "DB", { bewehrung: 158, beton: 57.15 }, { objektGuids: g(1) }),
      task("3", "D_3", "DB", { bewehrung: 10 * 158, beton: 2.2 }, { objektGuids: g(10) })];
    const b = mengenBefunde(ts, stammdaten);
    expect(b.map(x => x.id)).toEqual(["bewehrung|DB|formel"]);
    expect(b[0].grund).toContain("Anzahl Bauteile");
    expect(mengenKorrigieren(ts, b).map(t => t.mengen!.bewehrung)).toEqual([39364.12, 9029.7, 347.6]);
    expect(mengenBefunde(mengenKorrigieren(ts, b), stammdaten)).toEqual([]);
  });

  it("leere Tasks: überholte und Versuche werden erkannt, andere bleiben", () => {
    const l = [task("a", "Dorn_02 _ 2. OG_Et. X"), task("b", "Dorn_02 _ 2. OG_X", undefined, undefined, { objektGuids: ["d"] }), task("c", "Dorn_03 _ 3. OG_Et. X"), task("d", "ASD")];
    expect([...ueberholteTasks(l)]).toEqual(["a", "d"]);
    expect(tasksOhneAufwand(l).map(t => t.id)).toEqual(["b"]);
    expect(ersatzVorschlag([task("1", "Wand_1 _ UG_Et. 1", "WB"), task("2", "Wand_1 _ FU_Et. 6", "WBE")], stammdaten, "WBE")).toBe("WB");
  });

  it("Sammelgruppen und Etappen ohne eigenes Geschoss darunter", () => {
    expect(["X", "Et. X", "Et. 1- 14", "Et. 1", "Et. Rampe", "EG"].map(w => istSammelgruppe(w))).toEqual([true, true, true, false, false, false]);
    expect(werteSortieren(["Et. 2", "Et. Rampe", "Et. 1", "Kranfund. 1"])).toEqual(["Kranfund. 1", "Et. 1", "Et. 2", "Et. Rampe"]);
    const s = sim();
    s.tasks = [...s.tasks, task("stX", "Stahlstütze_00 _ EG_Et. X", "EM", { beton: 5 }), task("bX", "Bodenplatte_97 _ FU_Et. X", "BPL", { beton: 5 }),
      task("dK", "Geschossdecke_99 _ UG_Et. Kranaussparung", "DB", { beton: 5 }), task("dorn", "Dorn_00 _ EG_X", undefined, undefined, { objektGuids: ["z"] })];
    s.ablaufRegeln = [regel("fu", ["FU"], ["BPL"], 1), regel("wd", ["WB", "EM"], ["DB"], 2)];
    const o = { gruppen: ["name:3", "name:2"], sammel: ["X", "Et. X"], festeDauer: true, mengen: [], kraene: false, unbenutzteKraene: false, loeschen: ["asd"], kuerzelErsatz: {}, geschossRegel: true, altVorgaenger: true };
    const e = vorbereiten(s, o);
    const v = (id: string) => vorgaengerListe(e.sim.tasks.find(t => t.id === id)!).map(x => x.id).sort();
    expect(e.zirkel).toBe(0);
    expect(e.ohneHalt).toEqual([]);
    expect(v("stX")).toEqual(["dK", "dUGEt. 1", "dUGEt. 2"]);  // Stützen für alle Etappen: nach allen Decken darunter
    expect(v("dorn")).toEqual(v("stX"));
    expect(v("dEGEt. 1")).toContain("stX");                       // … und vor allen Decken darüber
    expect(v("dK")).toEqual(["bEt. 1", "bEt. 2", "bX"]);          // keine eigene Bodenplatte: alle
    expect(v("wUGEt. 1")).toEqual(["bEt. 1"]);                    // Et. X hat eigene Bodenplatte, hält Etappe 1 nicht auf
    expect(vorbereiten(s, { ...o, sammel: [] }).sim.tasks.find(t => t.id === "dEGEt. 1")!.regelVorgaenger).not.toContain("stX");
    const j = parseBauablaufJson(regelnAlsJson(e.sim.ablaufRegeln!, e.sim.gruppenReihenfolge));
    expect(j.gruppenReihenfolge!.stufen[0].sammel).toEqual(["Et. X", "X"]);
    expect(j.regeln[2].sonstAlle).toBe(true);
  });

  it("Frostriegel im UG: nach den Fundamenten derselben Etappe, ohne Zirkelbezug", () => {
    const s = sim();
    s.tasks = [...s.tasks, task("frost", "Frostriegel_99 _ UG_Et. 1", "FU", { beton: 5 })];
    const o = { gruppen: ["name:3", "name:2"], mengen: [], kraene: false, unbenutzteKraene: false, loeschen: ["asd"], kuerzelErsatz: {}, geschossRegel: true, altVorgaenger: true };
    const v = (e: ReturnType<typeof vorbereiten>, id: string) => vorgaengerListe(e.sim.tasks.find(t => t.id === id)!).map(x => x.id);
    const ohne = vorbereiten(s, o);
    expect(ohne.zirkel).toBe(1);
    expect(ohne.ohneHalt).toEqual(["Frostriegel_99 _ UG_Et. 1"]);
    const e = vorbereiten(s, { ...o, fundamentRegel: true });
    expect(e.zirkel).toBe(0);
    expect(e.ohneHalt).toEqual([]);
    expect(v(e, "frost")).toEqual(["fEt. 1"]);
    expect(v(e, "bEt. 1")).toEqual(["frost"]);
    expect(v(e, "wUGEt. 1")).toEqual(["bEt. 1"]);
    // auch bei einer Simulation, die «Geschoss nach Platte darunter» schon hat, und nur einmal
    const nach = vorbereiten(ohne.sim, { ...o, gruppen: [], loeschen: [], fundamentRegel: true });
    expect(nach.zirkel).toBe(0);
    expect(v(nach, "frost")).toEqual(["fEt. 1"]);
    expect(vorbereiten(nach.sim, { ...o, gruppen: [], loeschen: [], fundamentRegel: true }).sim.ablaufRegeln).toEqual(nach.sim.ablaufRegeln);
    expect(fundamentRegel(sim(), vorbereiten(sim(), o).sim.tasks, 2)).toBeNull(); // nur ein Geschoss mit Fundamenten
  });

  it("Kranaussparung: Decken erst nach allen Arbeiten mit Kran, niemand wartet auf sie", () => {
    const s = sim();
    s.tasks = [...s.tasks, task("kUG", "Geschossdecke_99 _ UG_Et. Kranaussparung", "DB", { beton: 5 }), task("kEG", "Geschossdecke_00 _ EG_Et. Kranaussparung", "DB", { beton: 5 }),
      task("rampe", "Wand_00 _ EG_Et. Rampe", "WB", { beton: 5 }), task("dorn", "Dorn_00 _ EG_X", undefined, undefined, { objektGuids: ["z"] })];
    const o = { gruppen: ["name:3", "name:2"], sammel: ["X"], festeDauer: true, mengen: ["schalung|FU|einheit"], kraene: true, unbenutzteKraene: false, loeschen: ["asd"], kuerzelErsatz: {}, geschossRegel: true, altVorgaenger: true, kranaussparungRegel: true };
    const e = vorbereiten(s, o), v = (x: SimProjekt, id: string) => vorgaengerListe(x.tasks.find(t => t.id === id)!);
    expect(e.zirkel).toBe(0);
    expect(e.ohneHalt).toEqual([]);
    expect(v(e.sim, "kUG").map(x => [x.id, x.lagDays]).sort()).toEqual([["dEGEt. 1", 2], ["dEGEt. 2", 2], ["rampe", 2]]); // nur die letzten Arbeiten
    expect(v(e.sim, "kEG").map(x => x.id)).toContain("kUG");
    for (const id of ["rampe", "dorn", "wEGEt. 1"]) expect(v(e.sim, id).map(x => x.id)).not.toContain("kUG");
    expect(kranaussparungRegel(e.sim, e.sim.tasks)).toBeNull();
    expect(kranaussparungRegel(sim(), flach())).toBeNull(); // keine Aussparung im Projekt
    expect(parseBauablaufJson(regelnAlsJson(e.sim.ablaufRegeln!)).regeln.at(-1)).toMatchObject({ nachKran: true, wartetage: 2, vor: [] });
    // in jeder Reihenfolge am Schluss, und nach dem Optimieren bleiben die Regeln unverändert
    for (const r of ["gruppen", "kritischerPfad", "startdatum", "gantt"] as const) {
      const opt = optimiereAuslastung(e.sim.tasks, stammdaten, LEERER_KALENDER, "stunden", kraene, r, false, { gruppen: bauablaufReihenfolge(e.sim) });
      const k = opt.find(t => t.id === "kUG")!, letzte = opt.filter(t => t.bauteilKuerzel && !t.id.startsWith("k")).map(t => t.end).sort().at(-1)!;
      expect(k.start > letzte).toBe(true);
      expect(opt.find(t => t.id === "kEG")!.start >= k.end).toBe(true);
      const nach = simRegelnAnwenden({ ...e.sim, tasks: opt });
      expect(terminSignatur(nach.tasks)).toBe(terminSignatur(opt));
    }
  });

  it("Kranaussparung: Regel nachträglich — alter automatischer Vorgänger auf die Aussparung ergibt keinen Zirkelbezug", () => {
    const ts = [task("k", "Decke Kranaussparung", "DB", { beton: 5 }), task("w", "Wand", "WB", { beton: 5 }, { predecessorId: "k", lagDays: 0, optimierung: { vorgaenger: ["k"] } as Task["optimierung"] })];
    const e = regelnAnwenden(ts, [kranaussparungRegel({ ...sim(), ablaufRegeln: [] }, ts)!], stammdaten);
    expect(e.zirkel).toBe(0);
    expect(e.tasks.map(t => vorgaengerListe(t).map(v => v.id))).toEqual([["w"], []]);
    const r = regel("dämmung", ["DÄMH"], ["DB"], 1);
    expect([...regelnAnwenden(ts, [{ ...r, bezug: "ueberall" }, { ...r, id: "x", nach: r.vor, bezug: "ueberall" }], stammdaten).ohneTreffer]).toEqual([["dämmung", "vor"], ["x", "beide"]]);
  });

  it("Sammelgruppe über viele Etappen: alle Vorgänger bleiben, Regeln nach dem Optimieren unverändert", () => {
    // 12 Etappen × 3 Wände = 36 Vorgänger der Sammel-Stütze «X»; früher fielen ab 30 die übrigen still weg
    const etappen = Array.from({ length: 12 }, (_, i) => `Et. ${i + 1}`);
    const tasks = etappen.flatMap(e => [
      task(`b${e}`, `Bodenplatte_97 _ FU_${e}`, "BPL", { beton: 50 }),
      ...["UG", "EG"].flatMap(g => [
        ...[1, 2, 3].map(w => task(`w${w}${g}${e}`, `Wand ${w}_0 _ ${g}_${e}`, "WB", { schalung: 90, beton: 12 })),
        task(`d${g}${e}`, `Geschossdecke_0 _ ${g}_${e}`, "DB", { beton: 60 })]),
    ]).concat([task("sX", "Stahlstütze_0 _ EG_X", "FU", { beton: 5 }),
      task("dorn", "Dorn_0 _ EG_Et. 99", "BPL", { beton: 5 })]); // Etappe ohne Platte darunter → sonstAlle
    const s = { ...sim(), tasks, ablaufRegeln: [regel("sw", ["WB"], ["FU"], 2), regel("ds", ["WB", "FU"], ["DB"], 2)] };
    const v = vorbereiten(s, { gruppen: ["name:3", "name:2"], sammel: ["X"], mengen: [], kraene: false, unbenutzteKraene: false, loeschen: [], kuerzelErsatz: {}, geschossRegel: true, altVorgaenger: true }).sim;
    expect(vorgaengerListe(v.tasks.find(t => t.id === "sX")!)).toHaveLength(36);
    const opt = optimiereAuslastung(v.tasks, stammdaten, LEERER_KALENDER, "tage", kraene, "gruppen", true, { gruppen: bauablaufReihenfolge(v), abBeginn: true, baubeginn: "2026-01-05" });
    expect(vorgaengerListe(opt.find(t => t.id === "dorn")!).length).toBeGreaterThan(0);
    const danach = simRegelnAnwenden({ ...v, tasks: opt });
    expect(terminSignatur(danach.tasks)).toBe(terminSignatur(opt));
  });
});
