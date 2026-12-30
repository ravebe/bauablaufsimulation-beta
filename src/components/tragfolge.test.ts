// tragfolge.test.ts — Stützen und Wände kommen vor der Decke darüber, auch über Etappen hinweg und bei anderer Gliederung.
import { describe, it, expect } from "vitest";
import type { AblaufRegel, Task } from "../types";
import { vorgaengerListe } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { Grundriss } from "./sammelAufteilen";
import { regelnAnwenden } from "./ablaufRegeln";
import { lageLueckenhaft, regelAusnahmenSetzen, tragfolgeErgaenzen, tragfolgeBremsen, verstreuteTasks } from "./tragfolge";
import { STANDARD_BEGRIFFE } from "./begriffe";

const t = (id: string, kuerzel: string | undefined, guids: string[], extra: Partial<Task> = {}): Task =>
  ({ id, name: id, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: guids, bauteilKuerzel: kuerzel, ...extra });
const rate = (kuerzel: string, bezeichnung: string) => ({ kuerzel, bezeichnung });
const stamm = { gewerke: [{ key: "beton", label: "Beton", einheit: "m³", raten: [rate("D", "Decke"), rate("S", "Stütze"), rate("M", "Mauerwerk nicht tragend"), rate("F", "Slab")] }] } as unknown as Stammdaten;
const q = (x: number, y: number, breite: number, z1: number, z2: number): Grundriss => ({ x1: x - breite / 2, x2: x + breite / 2, y1: y - breite / 2, y2: y + breite / 2, z1, z2 });
const boxen = new Map<string, Grundriss>([
  ["d1", q(5, 5, 10, 3, 3.3)], ["d2", q(15, 5, 10, 3, 3.3)], ["d1oben", q(5, 5, 10, 6.3, 6.6)],
  ["s1", q(2, 2, 0.4, 0, 3)], ["s2", q(12, 2, 0.4, 0, 2.95)], ["dorn", q(3, 3, 0.1, 2.8, 3.1)], ["m", q(4, 4, 3, 0, 3)],
]);
const vor = (tasks: Task[], id: string) => vorgaengerListe(tasks.find(x => x.id === id)!).map(v => v.id);

describe("tragfolge", () => {
  it("setzt die Stütze vor die Decke darüber, nicht vor andere Decken", () => {
    const e = tragfolgeErgaenzen([t("D1", "D", ["d1"]), t("D2", "D", ["d2"]), t("Doben", "D", ["d1oben"]), t("S1", "S", ["s1"]), t("S2", "S", ["s2"])], stamm, boxen);
    expect(vor(e.tasks, "D1")).toEqual(["S1"]);
    expect(vor(e.tasks, "D2")).toEqual(["S2"]);
    expect(vor(e.tasks, "Doben")).toEqual([]);
    expect(e).toMatchObject({ decken: 2, verknuepfungen: 2 });
    expect(e.tasks[0].autoVorgaenger).toEqual(["S1"]);
  });

  it("lässt nicht tragende, zu kleine und Bauteile ohne Lage weg", () => {
    const tasks = [t("D1", "D", ["d1"]), t("M", "M", ["m"]), t("Dorn", "S", ["dorn"]), t("ohne", "S", ["fehlt"])];
    expect(tragfolgeErgaenzen(tasks, stamm, boxen).tasks).toBe(tasks);
  });

  it("ergänzt nichts, was schon gesichert ist, und erzeugt keinen Zirkelbezug", () => {
    const gesichert = [t("D1", "D", ["d1"], { predecessorId: "Z" }), t("Z", undefined, [], { predecessorId: "S1" }), t("S1", "S", ["s1"])];
    expect(tragfolgeErgaenzen(gesichert, stamm, boxen).tasks).toBe(gesichert);
    const zirkel = [t("D1", "D", ["d1"]), t("S1", "S", ["s1"], { predecessorId: "D1" })];
    expect(tragfolgeErgaenzen(zirkel, stamm, boxen).tasks).toBe(zirkel);
  });

  it("ein beim Optimieren ergänzter Vorgänger zählt nicht als gesichert, er wird zum festen", () => {
    const tasks = [t("D1", "D", ["d1"], { predecessorId: "S1", optimierung: { vorgaenger: ["S1"] } as Task["optimierung"] }), t("S1", "S", ["s1"])];
    const e = tragfolgeErgaenzen(tasks, stamm, boxen).tasks[0];
    expect(vorgaengerListe(e)).toEqual([{ id: "S1", lagDays: 0 }]);
    expect(e.autoVorgaenger).toEqual(["S1"]);
    expect(e.optimierung?.vorgaenger).toEqual([]);
  });

  it("richtet sich nach den Begriffen des Projekts", () => {
    const tasks = [t("D1", "F", ["d1"]), t("S1", "S", ["s1"])];
    expect(tragfolgeErgaenzen(tasks, stamm, boxen).verknuepfungen).toBe(0);
    expect(tragfolgeErgaenzen(tasks, stamm, boxen, { ...STANDARD_BEGRIFFE, platten: ["Slab"] }).verknuepfungen).toBe(1);
    expect(tragfolgeErgaenzen(tasks, stamm, boxen, { ...STANDARD_BEGRIFFE, platten: ["Slab"], nichtTragend: ["Stütze"] }).verknuepfungen).toBe(0);
  });

  // schräg liegendes Gebäude: die Quader der Decken links (Mitte x = 0) und rechts (Mitte x = 10) überlappen sich
  const schraeg = (x: number) => new Map<string, Grundriss>([["li", q(0, 0, 16, 3, 3.3)], ["re", q(10, 0, 16, 3, 3.3)], ["s", q(x, 0, 0.4, 0, 3)]]);
  const zwei = (extra: Partial<Task> = {}) => [t("Links", "D", ["li"], extra), t("Rechts", "D", ["re"]), t("S", "S", ["s"])];

  it("bei überlappenden Quadern wartet nur die Decke, bei deren Mitte die Stütze steht", () => {
    const e = tragfolgeErgaenzen(zwei(), stamm, schraeg(3));
    expect(e.paare).toEqual([{ decke: "Links", traeger: "S" }]);
    // auch wenn die andere Decke schon wartet (Stütze in der falschen Etappe)
    expect(tragfolgeErgaenzen(zwei({ predecessorId: "S" }), stamm, schraeg(7)).paare).toEqual([{ decke: "Rechts", traeger: "S" }]);
  });

  it("steht die Stütze zwischen zwei Decken, reicht es, wenn eine davon schon wartet", () => {
    const tasks = zwei({ predecessorId: "S" });
    expect(tragfolgeErgaenzen(tasks, stamm, schraeg(5.2)).tasks).toBe(tasks);
    expect(tragfolgeErgaenzen(zwei(), stamm, schraeg(5.2)).paare).toEqual([{ decke: "Rechts", traeger: "S" }]);
  });

  it("wartet nie auf Nachzügler", () => {
    const tasks = zwei();
    expect(tragfolgeErgaenzen(tasks, stamm, schraeg(3), STANDARD_BEGRIFFE, new Set(["S"])).tasks).toBe(tasks);
  });

  it("nennt, um wie viele Tage eine Decke länger wartet als wegen ihrer übrigen Vorgänger", () => {
    const tasks = [t("D1", "D", [], { predecessorId: "S1", weitereVorgaenger: [{ id: "W", lagDays: 0 }] }), t("W", "S", [], { end: "2026-01-10" }), t("S1", "S", [], { end: "2026-01-20" })];
    expect(tragfolgeBremsen([{ decke: "D1", traeger: "S1" }], tasks).map(b => [b.decke.id, b.traeger.id, b.tage])).toEqual([["D1", "S1", 10]]);
    expect(tragfolgeBremsen([{ decke: "D1", traeger: "W" }], tasks)).toEqual([]);
  });

  it("auf Tasks mit Bauteilen aus mehreren Geschossen wartet keine Decke, einzelne Ausreisser zählen nicht", () => {
    const etagen = new Map<string, Grundriss>([["d0", q(5, 5, 10, 3, 3.3)], ...[0, 1, 2, 3].map(l => [`k${l}`, q(5, 5, 0.4, l * 3.3, l * 3.3 + 3)] as const)]);
    const verteilt = [t("D0", "D", ["d0"]), t("K", "S", ["k0", "k1", "k2", "k3"])];
    const e = tragfolgeErgaenzen(verteilt, stamm, etagen);
    expect(e.tasks).toBe(verteilt);
    expect(e.gemischt).toEqual(["K"]);
    etagen.set("k1b", q(6, 5, 0.4, 3.3, 6.3)).set("k1c", q(4, 5, 0.4, 3.3, 6.3));
    const ausreisser = [t("D0", "D", ["d0"]), t("K", "S", ["k0", "k1", "k1b", "k1c"])];
    expect(tragfolgeErgaenzen(ausreisser, stamm, etagen)).toMatchObject({ tasks: ausreisser, gemischt: [] });
  });

  it("wartet nicht auf eine Stütze, die selbst auf eine Decke auf gleicher Höhe oder darüber wartet", () => {
    const tasks = [t("D1", "D", ["d1"]), t("D2", "D", ["d2"]), t("Doben", "D", ["d1oben"]), t("S1", "S", ["s1"], { predecessorId: "D2" })];
    expect(tragfolgeErgaenzen(tasks, stamm, boxen).tasks).toBe(tasks);
    expect(tragfolgeErgaenzen(tasks.map(x => x.id === "S1" ? { ...x, predecessorId: "Doben" } : x), stamm, boxen).verknuepfungen).toBe(0);
  });

  describe("Stützen und Wände nach der Decke darunter", () => {
    // Decken zweier Etappen nebeneinander, darauf die Wände einer einzigen Etappe
    const lage = new Map<string, Grundriss>([["u1", q(5, 5, 10, 0, 0.3)], ["u2", q(15, 5, 10, 0, 0.3)], ["w1", q(5, 5, 2, 0.3, 3)], ["w2", q(15, 5, 2, 0.32, 3)], ["b", q(15, 6, 1, 0.3, 1.2)]]);
    const decken = (extra: Partial<Task> = {}) => [t("U1", "D", ["u1"]), t("U2", "D", ["u2"], { start: "2026-01-12", end: "2026-01-16", ...extra })];
    const wand = (extra: Partial<Task> = {}) => t("W", "S", ["w1", "w2"], { start: "2026-01-07", end: "2026-01-09", predecessorId: "U1", ...extra });

    it("wartet auch auf die Decke der Nachbaretappe und meldet, dass sie heute zu früh beginnt", () => {
      const e = tragfolgeErgaenzen([...decken(), wand()], stamm, lage);
      expect(vor(e.tasks, "W")).toEqual(["U2", "U1"]);
      expect(e.tasks[2].autoVorgaenger).toEqual(["U2"]);
      expect(e).toMatchObject({ decken: 0, verknuepfungen: 1, stehtAuf: [{ task: "W", decke: "U2" }], zuFrueh: [{ task: "W", decke: "U2" }] });
    });

    it("lässt Gesichertes, Zirkelbezüge und Nachzügler weg", () => {
      const gesichert = [...decken(), wand({ predecessorId: "U2", weitereVorgaenger: [{ id: "U1", lagDays: 0 }], start: "2026-01-19", end: "2026-01-20" })];
      expect(tragfolgeErgaenzen(gesichert, stamm, lage)).toMatchObject({ tasks: gesichert, stehtAuf: [], zuFrueh: [] });
      const zirkel = [...decken({ predecessorId: "W" }), wand()];
      // nicht verknüpft, aber gemeldet
      expect(tragfolgeErgaenzen(zirkel, stamm, lage)).toMatchObject({ stehtAuf: [], zuFrueh: [{ task: "W", decke: "U2" }] });
      expect(tragfolgeErgaenzen([...decken(), wand()], stamm, lage, STANDARD_BEGRIFFE, new Set(["U2"])).verknuepfungen).toBe(0);
    });

    it("auch Brüstungen und Dachaufbauten warten, am Rand und bündig mit der Decke; Einlagen, Dämmung darunter und Bauteile neben einer Treppe nicht", () => {
      const l = new Map<string, Grundriss>([...lage, ["rand", { x1: 20, x2: 20.2, y1: 0, y2: 10, z1: 0, z2: 1.1 }], ["dach", q(15, 5, 9, 0.3, 0.5)], ["einlage", q(15, 5, 0.2, 0.1, 0.35)], ["unten", q(15, 5, 9, -0.2, 0)],
        ["treppe", q(40, 5, 4, 0, 3)], ["tw", q(40, 5, 1, 0, 1.2)]]);
      const e = tragfolgeErgaenzen([...decken(), t("T", "D", ["treppe"]), ...["b", "rand", "dach", "einlage", "unten", "tw"].map(g => t(`Brüstung ${g}`, "S", [g]))], stamm, l);
      expect(e.stehtAuf).toEqual(["b", "rand", "dach"].map(g => ({ task: `Brüstung ${g}`, decke: "U2" })));
    });
  });

  describe("Regel «Decke nach Wänden», wenn Decke und Wände darauf im selben Geschoss geführt sind", () => {
    // Dach: Wand unter D1, Decken D1 (tief) und D2 (hoch, getragen von der Wand auf D1), darauf nochmals eine Wand
    const l = new Map<string, Grundriss>([["w0", q(5, 5, 2, 0, 3)], ["d1", q(5, 5, 10, 3, 3.3)], ["w1", q(5, 5, 2, 3.3, 6)], ["d2", q(5, 5, 10, 6, 6.3)], ["w2", q(5, 5, 2, 6.3, 8)]]);
    const g = (id: string, k: string, o: string[]) => t(id, k, o, { outlineLevel: 2 });
    const tasks = [t("DA", undefined, [], { isGroup: true, outlineLevel: 1 }), g("W0", "S", ["w0"]), g("W1", "S", ["w1"]), g("W2", "S", ["w2"]), g("D1", "D", ["d1"]), g("D2", "D", ["d2"])];
    const regel: AblaufRegel = { id: "r", name: "Decke nach Wänden", aktiv: true, bezug: "gleich", ebene: 1, wartetage: 0, vor: [{ feld: "kuerzel", werte: ["S"] }], nach: [{ feld: "kuerzel", werte: ["D"] }] };
    const davor = (alle: Task[], id: string, erg = new Set<string>()): Set<string> => { for (const v of vor(alle, id)) if (!erg.has(v)) { erg.add(v); davor(alle, v, erg); } return erg; };

    it("die Lage geht vor, auch wenn die Regel später nochmals angewendet wird", () => {
      const alt = regelnAnwenden(tasks, [regel], stamm);
      expect(vor(alt.tasks, "D1").sort()).toEqual(["W0", "W1", "W2"]);
      const neu = regelnAnwenden(regelAusnahmenSetzen(alt.tasks, stamm, l), [regel], stamm);
      const fertig = regelnAnwenden(tragfolgeErgaenzen(neu.tasks, stamm, l).tasks, [regel], stamm);
      expect(fertig.zirkel).toBe(0);
      expect(["D1", "W1", "D2", "W2"].map(id => [...davor(fertig.tasks, id)].sort().join())).toEqual(["W0", "D1,W0", "D1,W0,W1", "D1,D2,W0,W1"]);
      expect(regelAusnahmenSetzen(fertig.tasks, stamm, l)).toBe(fertig.tasks);
    });

    it("steht nur ein Teil des Tasks auf der Decke oder fehlt eine Lage, bleibt die Regel", () => {
      const beide = [...tasks.slice(0, 1), g("W", "S", ["w0", "w1"]), g("D1", "D", ["d1"])], ohne = [...tasks.slice(0, 1), g("W", "S", ["w1", "fehlt"]), g("D1", "D", ["d1"])];
      for (const x of [beide, ohne]) expect(regelAusnahmenSetzen(x, stamm, l)).toBe(x);
    });
  });

  it("meldet eine lückenhafte Lage erst, wenn mehr als einzelne Bauteile fehlen", () => {
    const t = (fehlt: number) => ({ tasks: [], decken: 0, verknuepfungen: 0, paare: [], stehtAuf: [], zuFrueh: [], gemischt: [], ohneLage: { fehlt, von: 100 } });
    expect([lageLueckenhaft(null), lageLueckenhaft(t(0)), lageLueckenhaft(t(5)), lageLueckenhaft(t(6))]).toEqual([false, false, false, true]);
  });

  describe("verstreuteTasks", () => {
    // vier Geschosse zu 3.3 m, je eine Decke darüber
    const haus = new Map<string, Grundriss>([0, 1, 2, 3].map(l => [`d${l}`, q(5, 5, 10, l * 3.3 + 3, l * 3.3 + 3.3)] as const));
    const decken = [0, 1, 2, 3].map(l => t(`D${l}`, "D", [`d${l}`]));
    const stuetzen = (name: string, etagen: number[]) => t(name, "S", etagen.map((l, i) => { haus.set(`${name}${i}`, q(1 + (i % 8), 5, 0.4, l * 3.3, l * 3.3 + 3)); return `${name}${i}`; }));
    const ids = (tasks: Task[], ohne?: Set<string>) => verstreuteTasks(tasks, stamm, haus, STANDARD_BEGRIFFE, ohne);

    it("meldet einen Task, dessen Mehrheit stimmt, sobald ein Teil in einem anderen Geschoss liegt", () => {
      const a = stuetzen("A", [3, 3, 3, 3, 3, 3, 3, 0, 1, 2]), b = stuetzen("B", [1, 1, 1, 1]);
      expect(tragfolgeErgaenzen([...decken, a, b], stamm, haus).gemischt).toEqual([]);
      expect(ids([...decken, a, b])).toEqual([{ id: "A", ausserhalb: 3 }]);
      expect(ids([...decken, a, b], new Set(["A"]))).toEqual([]);
    });

    it("meldet kleine Bauteile ebenso, ein einzelnes unter vielen aber nicht", () => {
      const klein = t("K", "S", [0, 2, 2].map((l, i) => { haus.set(`klein${i}`, q(3, 3, 0.2, l * 3.3 + 1, l * 3.3 + 1.2)); return `klein${i}`; }));
      expect(ids([...decken, klein])).toEqual([{ id: "K", ausserhalb: 1 }]);
      expect(ids([...decken, stuetzen("V", [0, ...Array<number>(29).fill(1)])])).toEqual([]);
    });

    it("schweigt bei Höhenunterschieden im selben Geschoss, wenn keine Decke dazwischen liegt", () => {
      haus.set("halleUnten", q(30, 5, 0.4, 0, 1)).set("halleOben", q(30, 5, 0.4, 9, 10)); // hohe Halle neben den Geschossen
      haus.set("sockel", q(5, 5, 0.4, 0, 0.3)).set("sturz", q(5, 5, 0.4, 2.7, 3)); // unten und oben im selben Geschoss
      haus.set("einlage", q(5, 5, 0.2, 3.05, 3.25)).set("darauf", q(5, 5, 0.4, 3.3, 6.3)); // in der Decke und darauf
      expect(ids([...decken, t("Halle", "S", ["halleUnten", "halleOben"]), t("EG", "S", ["sockel", "sturz"]), t("OG", "S", ["einlage", "darauf"])])).toEqual([]);
    });

    it("schweigt, wenn das Modell nicht nach Geschossen gegliedert ist", () => {
      const etappen = ["E1", "E2", "E3"].map(n => stuetzen(n, [0, 1, 2, 3]));
      expect(ids([...decken, ...etappen])).toEqual([]);
      expect(ids([t("D", "D", ["d0", "d1", "d2", "d3"]), stuetzen("S", [1, 1])])).toEqual([{ id: "D", ausserhalb: 1 }]);
    });

    it("schweigt ohne Decken im Modell", () => expect(ids([stuetzen("O", [0, 3])])).toEqual([]));
  });
});
