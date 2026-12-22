import { describe, it, expect } from "vitest";
import type { Task, SimProjekt, Kran, AblaufRegel } from "../types";
import { vorgaengerListe } from "../types";
import type { Stammdaten, Rate } from "./stammdatenHelpers";
import { berechneMenge, formelAlsAttributMalFaktor, einheitFaktor } from "./formelHelpers";
import { mengenBefunde, mengenKorrigieren, kraeneZuteilen, kranBefund, leereTasks, fehlendeKuerzel, fragwuerdigePreise, vorbereiten } from "./vorbereiten";
import { optimiereAuslastung } from "./auslastungOptimieren";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { ohneVerbindungDarunter } from "./ablaufRegeln";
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

describe("Bauablauf vorbereiten", () => {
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
});
