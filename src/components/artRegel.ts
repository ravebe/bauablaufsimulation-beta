// artRegel.ts — neue Ablaufregel aus angeklickten Bauteilen: «alle Bauteile dieser Art» erst nach oder vor einer anderen Art. Wo sie gilt
// (dieselbe Gruppe, Gruppe darunter, überall), ergibt sich aus der Lage der angeklickten Tasks in der Gliederung und lässt sich ändern.
import type { AblaufRegel, SimProjekt, Task } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { bauablaufReihenfolge, gruppenJeTask } from "./gruppenReihenfolge";
import { regelnAnwenden, regelnStempeln, regelOptionen } from "./ablaufRegeln";
import type { RegelOptionen } from "./ablaufRegeln";

export type Wo = Pick<AblaufRegel, "bezug" | "ebene">;
export const woWert = (w: Wo): string => w.bezug === "ueberall" ? w.bezug : `${w.bezug}|${w.ebene}`;

/** Bauteilarten der Tasks, ohne Wiederholung */
export const artenVon = (tasks: Task[]): string[] => [...new Set(tasks.flatMap(t => t.bauteilKuerzel || []))];

/** Wo eine Regel gelten kann, die feinste Gruppe zuerst, mit Beispielen aus der Gliederung des angeklickten Tasks */
export function woAuswahl(sim: SimProjekt, eigen?: Task): { wo: Wo; label: string }[] {
  const { ebenen } = regelOptionen(sim.tasks, sim.stammdaten ?? LEERE_STAMMDATEN, bauablaufReihenfolge(sim));
  const pfad = eigen && gruppenJeTask(sim.tasks).get(eigen.id), fein = [...ebenen].reverse();
  const beispiel = (ebene: number) => ebenen.filter(e => e.ebene <= ebene).map(e => pfad?.get(e.ebene) ?? e.werte[0]).filter(Boolean).join(", ");
  return [
    ...fein.map(e => ({ wo: { bezug: "gleich" as const, ebene: e.ebene }, label: `In derselben Gruppe (z.B. ${beispiel(e.ebene)})` })),
    ...fein.filter(e => e.werte.length > 1).map(e => ({ wo: { bezug: "darunter" as const, ebene: e.ebene }, label: `Gruppe darunter (z.B. ${e.werte[0]} vor ${e.werte[1]})` })),
    { wo: { bezug: "ueberall" }, label: "Überall, auf alle warten" },
  ];
}

/** Aus den angeklickten Tasks: gleiche Gruppen → «dieselbe Gruppe», der frühere liegt darunter → «Gruppe darunter», sonst die feinste
 *  gemeinsame Gruppe. Ohne angeklickten Task (Bauteilart gewählt) die feinste Gruppe */
export function woVorschlag(sim: SimProjekt, frueher: Task | undefined, spaeter: Task | undefined): Wo {
  const ebenen: RegelOptionen["ebenen"] = regelOptionen(sim.tasks, sim.stammdaten ?? LEERE_STAMMDATEN, bauablaufReihenfolge(sim)).ebenen;
  if (!ebenen.length) return { bezug: "ueberall" };
  if (!frueher || !spaeter) return { bezug: "gleich", ebene: ebenen[ebenen.length - 1].ebene };
  const je = gruppenJeTask(sim.tasks), a = je.get(frueher.id), b = je.get(spaeter.id);
  let gemeinsam: Wo = { bezug: "ueberall" };
  for (const e of ebenen) {
    const x = a?.get(e.ebene), y = b?.get(e.ebene);
    if (x === undefined || y === undefined) break;
    if (x !== y) { const i = e.werte.indexOf(x); return i >= 0 && i < e.werte.indexOf(y) && e === ebenen[ebenen.length - 1] ? { bezug: "darunter", ebene: e.ebene } : gemeinsam; }
    gemeinsam = { bezug: "gleich", ebene: e.ebene };
  }
  return gemeinsam;
}

const und = (l: string[]) => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} und ${l[l.length - 1]}`;

/** Regel «spaeter erst nach frueher» für ganze Bauteilarten. namen = wie sie im Modell heissen (artNamen) */
export function artRegel(id: string, frueher: string[], spaeter: string[], wo: Wo, namen: ReadonlyMap<string, string>, name?: string): AblaufRegel {
  const text = (l: string[]) => und([...new Set(l.map(k => namen.get(k) ?? k))]);
  return { id, name: name?.trim() || `${text(spaeter)} nach ${text(frueher)}${wo.bezug === "darunter" ? " darunter" : ""}`, aktiv: true,
    vor: [{ feld: "kuerzel", werte: frueher }], nach: [{ feld: "kuerzel", werte: spaeter }], bezug: wo.bezug, ...(wo.ebene !== undefined && { ebene: wo.ebene }), wartetage: 0 };
}

export interface ArtRegelPruefung { /** Simulation mit den neuen Regeln, ihre Vorgänger setzt simRegelnAnwenden */ sim: SimProjekt; /** gesetzte Vorgänger */ vorgaenger: number;
  /** Tasks, die schon in der umgekehrten Reihenfolge stehen (Zirkelbezug) */ stellen: { a: string; b: string }[]; /** eine bestehende Regel sagt dasselbe */ gleich?: AblaufRegel }

/** Neue Regeln hinten anfügen und zeigen, was sie bewirken */
export function artRegelnPruefen(sim: SimProjekt, neue: AblaufRegel[]): ArtRegelPruefung {
  const alt = sim.ablaufRegeln ?? [], regeln = regelnStempeln(alt, [...alt, ...neue]), ids = new Set(neue.map(r => r.id));
  const inhalt = (r: AblaufRegel) => JSON.stringify([r.vor, r.nach, r.bezug, r.bezug === "ueberall" ? 0 : r.ebene ?? 1, r.wartetage]);
  const w = regelnAnwenden(sim.tasks, regeln, sim.stammdaten ?? LEERE_STAMMDATEN, bauablaufReihenfolge(sim), sim.kalender ?? LEERER_KALENDER);
  return { sim: { ...sim, ablaufRegeln: regeln }, vorgaenger: neue.reduce((s, r) => s + (w.anzahl.get(r.id) ?? 0), 0),
    stellen: w.zirkelStellen.filter(s => ids.has(s.regel)), gleich: alt.find(r => r.aktiv && neue.some(x => inhalt(x) === inhalt(r))) };
}
