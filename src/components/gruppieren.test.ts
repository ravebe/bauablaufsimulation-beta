import { describe, it, expect } from "vitest";
import type { Task, SimProjekt, AblaufRegel } from "../types";
import { vorgaengerListe } from "../types";
import { gruppiere, gruppenQuellen, quellenVorschlag, simGruppieren, werteSortieren, nameTeile } from "./gruppieren";
import { regelnAnwenden } from "./ablaufRegeln";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";

const task = (id: string, name: string, bauteilKuerzel?: string, p: Partial<Task> = {}): Task =>
  ({ id, name, start: "2026-01-05", end: "2026-01-06", typ: "neubau", objektGuids: ["g" + id], bauteilKuerzel, ...p });
// Namen wie im Projekt «test mpk»: Bauteil_Code _ Geschoss_Etappe, flach und durcheinander
const flach = (): Task[] => [
  task("bg", "Baugrube", "ERD"),
  task("d10", "Geschossdecke_01 _ 1. OG_Et. 1", "DB"),
  task("w0", "Wand_00 _ EG_Et. 1", "WB"),
  task("b", "Bodenplatte_97 _ FU_Et. 1", "BPL"),
  task("f", "Einzelfundament_97 _ FU_Et. 1", "FU"),
  task("w2", "Wand_00 _ EG_Et. 2", "WB"),
  task("w10", "Wand_00 _ EG_Et. 10", "WB"),
  task("dUG", "Geschossdecke_99 _ UG_Et. 1", "DB"),
  task("wUG", "Wand_99 _ UG_Et. 1", "WB"),
  task("r", "Wand_99 _ UG_Rampe", "WB"),
  task("t", "Wand_08 _ Technik_Et. 1", "WB"),
];
const baum = (ts: Task[]) => ts.map(t => " ".repeat((t.outlineLevel ?? 1) - 1) + (t.isGroup ? t.name : t.id));
const regel = (p: Partial<AblaufRegel>): AblaufRegel => ({ id: "r", name: "r", aktiv: true, vor: [], nach: [], bezug: "ueberall", wartetage: 0, ...p });

describe("Tasks gruppieren", () => {
  it("erkennt Etappe und Geschoss im Namen", () => {
    expect(nameTeile("Bodenplatte_97 _ FU_Et. 1")).toEqual(["Bodenplatte", "97", "FU", "Et. 1"]);
    expect(quellenVorschlag(flach())).toEqual(["name:3", "name:2"]);
    expect(gruppenQuellen(flach()).map(q => q.label)).toEqual(["Task-Name, Teil 1", "Task-Name, Teil 2", "Task-Name, Teil 3", "Task-Name, Teil 4"]);
  });

  it("sortiert Geschosse von unten nach oben und Etappen nach Nummer", () => {
    expect(werteSortieren(["Technik", "2. OG", "EG", "FU", "Attika", "UG", "1. OG", "2. UG"])).toEqual(["FU", "2. UG", "UG", "EG", "1. OG", "2. OG", "Attika", "Technik"]);
    expect(werteSortieren(["Rampe", "Et. 10", "X", "Et. 2", "Et. 1"])).toEqual(["Et. 1", "Et. 2", "Et. 10", "Rampe", "X"]);
  });

  it("gliedert Etappe → Geschoss, ohne Wert bleibt zuoberst, Tasks sonst unverändert", () => {
    const e = gruppiere(flach(), ["name:3", "name:2"]);
    expect(baum(e.tasks)).toEqual(["bg", "Et. 1", " FU", "  b", "  f", " UG", "  dUG", "  wUG", " EG", "  w0", " 1. OG", "  d10", " Technik", "  t",
      "Et. 2", " EG", "  w2", "Et. 10", " EG", "  w10", "Rampe", " UG", "  r"]);
    expect(e.ohne.map(t => t.id)).toEqual(["bg"]);
    const vorher = new Map(flach().map(t => [t.id, t]));
    for (const t of e.tasks.filter(x => !x.isGroup)) expect({ ...t, outlineLevel: undefined }).toEqual({ ...vorher.get(t.id), outlineLevel: undefined });
  });

  it("erneutes Gruppieren behält die Gruppenzeilen, andere Gliederung löst sie samt ihren Vorgängern auf", () => {
    const erst = gruppiere(flach(), ["name:3", "name:2"]).tasks;
    const nochmals = gruppiere(erst, ["name:3", "name:2"]);
    expect(nochmals.tasks).toEqual(erst);
    expect(nochmals.aufgeloest).toBe(0);
    const et2 = erst.find(t => t.name === "Et. 2")!;
    const mitLink = erst.map(t => t.id === "w10" ? { ...t, predecessorId: et2.id, lagDays: 0 } : t);
    const anders = gruppiere(mitLink, ["name:2"]);
    expect(anders.tasks.filter(t => t.isGroup).map(t => t.name)).toEqual(["FU", "UG", "EG", "1. OG", "Technik"]);
    expect(anders.vorgaengerWeg).toBe(1);
    expect(vorgaengerListe(anders.tasks.find(t => t.id === "w10")!)).toEqual([]);
  });

  it("die Reihenfolge gilt über alle Etappen von unten nach oben, Bauteilart-Einstellungen bleiben", () => {
    const kuerzel = { quelle: "kuerzel" as const, werte: ["FU", "BPL", "WB", "DB", "ERD"], aktiv: false };
    const sim = { id: "s", tasks: flach(), gruppenReihenfolge: { stufen: [kuerzel] } } as unknown as SimProjekt;
    const neu = simGruppieren(sim, gruppiere(sim.tasks, ["name:3", "name:2"]));
    expect(neu.gruppenReihenfolge!.stufen.map(s => s.werte)).toEqual([["Et. 1", "Et. 2", "Et. 10", "Rampe"], ["FU", "UG", "EG", "1. OG", "Technik"], kuerzel.werte]);
    expect(neu.gruppenReihenfolge!.stufen[2].aktiv).toBe(false);
    // Regeln: flach wirkungslos, gegliedert je Etappe und Geschoss
    const gleich = regel({ id: "g", vor: [{ feld: "kuerzel", werte: ["WB"] }], nach: [{ feld: "kuerzel", werte: ["DB"] }], bezug: "gleich", ebene: 2 });
    const darunter = regel({ id: "d", vor: [{ feld: "kuerzel", werte: ["DB"] }], nach: [{ feld: "kuerzel", werte: ["WB"] }], bezug: "darunter", ebene: 2 });
    const vor = (ts: Task[], id: string) => vorgaengerListe(ts.find(t => t.id === id)!).map(v => v.id);
    const f = regelnAnwenden(flach(), [gleich, darunter]);
    expect(vor(f.tasks, "dUG")).toEqual([]);
    expect(f.ohneGruppe).toEqual(new Map([["g", 2], ["d", 6]]));
    const g = regelnAnwenden(neu.tasks, [gleich, darunter], undefined, bauablaufReihenfolge(neu));
    expect(g.ohneGruppe.size).toBe(0);
    expect(vor(g.tasks, "dUG")).toEqual(["wUG"]);
    expect(vor(g.tasks, "w0")).toEqual(["dUG"]);
    expect(vor(g.tasks, "w2")).toEqual([]);
    expect(vor(g.tasks, "t")).toEqual(["d10"]);
  });
});
