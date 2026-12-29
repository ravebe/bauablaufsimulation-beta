// wasFehlt.ts — was in Tab Ressourcen und Tab Kalkulation noch fehlt (gelbe Karte oben, WasFehltKarte.tsx) und die Gruppen der
// Task-Liste in Tab Kalkulation. Gemeldet wird nur, was Tasks dieses Projekts betrifft: unbenutzte Leistungspositionen stören nicht.
import type { SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, gewerkeFuerKuerzel } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { kraeneDesTasks, kranLuecken } from "./kranHelpers";
import { brauchtKran, echteTasks, fehlendeKuerzel, tasksOhneAufwand } from "./vorbereiten";
import { nameTeile } from "./gruppieren";
import { FormelFehler, parseFormel } from "./formelHelpers";

const tasksText = (n: number, ein: string, mehr: string) => n === 1 ? `1 Task ${ein}` : `${n} Tasks ${mehr}`;
const tageText = (n: number) => n === 1 ? "1 Tag" : `${n} Tagen`;

/** Fehlende Angabe in Tab Ressourcen; gewerk/rate = Zeile der Leistungsposition, zu der «Eintragen» springt */
export interface RessourcenLuecke {
  id: string; art: "leistungswert" | "position" | "doppelt" | "formel" | "kran" | "kranPersonal";
  titel: string; text: string; gewerk?: number; rate?: number; kuerzel?: string;
}

export function ressourcenLuecken(sim: SimProjekt): RessourcenLuecke[] {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kraene = sim.kraene ?? [], erg: RessourcenLuecke[] = [];
  if (!stammdaten.gewerke.length) return erg;
  const tasks = echteTasks(sim.tasks).filter(t => !t.meilenstein);
  const jeKuerzel = new Map<string, Task[]>();
  for (const t of tasks) if (t.bauteilKuerzel) jeKuerzel.set(t.bauteilKuerzel, [...(jeKuerzel.get(t.bauteilKuerzel) ?? []), t]);

  for (const [kuerzel, n] of fehlendeKuerzel(tasks, stammdaten))
    erg.push({ id: `position|${kuerzel}`, art: "position", kuerzel, titel: `Leistungsposition ${kuerzel} ist nicht angelegt`, text: `${tasksText(n, "verwendet", "verwenden")} sie.` });
  stammdaten.gewerke.forEach((g, gewerk) => g.raten.forEach((r, rate) => {
    const betroffen = jeKuerzel.get(r.kuerzel);
    if (!betroffen) return;
    const erste = g.raten.findIndex(x => x.kuerzel.trim() === r.kuerzel.trim());
    const name = `${r.bezeichnung.trim() || r.kuerzel} (${g.label})`, zeile = { gewerk, rate, kuerzel: r.kuerzel };
    if (erste !== rate) { // nur die erste Zeile zählt, die übrigen brauchen keine Werte
      erg.push({ id: `doppelt|${g.key}|${rate}`, art: "doppelt", ...zeile, titel: `Leistungsposition ${r.kuerzel} steht doppelt in ${g.label}`, text: "Nur die erste Zeile zählt." });
      return;
    }
    const ohneDauer = betroffen.filter(t => t.berechneteDauerManuell == null).length;
    if (r.leistungswertHProEinheit === null && ohneDauer)
      erg.push({ id: `lw|${g.key}|${rate}`, art: "leistungswert", ...zeile, titel: `${name} hat keinen Leistungswert`, text: `Bei ${tasksText(ohneDauer, "", "").trim()} fehlt diese Arbeit in der Dauer.` });
    if (r.formel?.trim()) {
      try { parseFormel(r.formel); }
      catch (e) { erg.push({ id: `formel|${g.key}|${rate}`, art: "formel", ...zeile, titel: `Die Formel von ${name} hat einen Fehler`, text: e instanceof FormelFehler ? e.message : "Ungültige Formel" }); }
    }
  }));

  const luecken = kranLuecken(tasks, kraene, stammdaten, sim.kalender ?? LEERER_KALENDER);
  if (luecken.ohneKran.tage.length)
    erg.push(kraene.length
      ? { id: "kran", art: "kran", titel: `An ${tageText(luecken.ohneKran.tage.length)} fehlt ein Kran`, text: `${tasksText(luecken.ohneKran.taskIds.length, "braucht", "brauchen")} dann einen.` }
      : { id: "kran", art: "kran", titel: "Noch kein Kran angelegt", text: `${tasksText(luecken.ohneKran.taskIds.length, "braucht", "brauchen")} einen.` });
  for (const k of kraene) {
    const ganzOhne = !(k.personal ?? []).some(p => p.unternehmer.trim() && p.personen > 0);
    const n = ganzOhne ? tasks.filter(t => brauchtKran(t, stammdaten) && kraeneDesTasks(t, kraene).includes(k.id)).length : 0;
    const l = luecken.ohnePersonal.get(k.id);
    if (n) erg.push({ id: `personal|${k.id}`, art: "kranPersonal", titel: `${k.name} hat kein Personal`, text: `${tasksText(n, "hängt", "hängen")} an diesem Kran.` });
    else if (l) erg.push({ id: `personal|${k.id}`, art: "kranPersonal", titel: `${k.name} hat an ${tageText(l.tage.length)} kein Personal`, text: `${tasksText(l.taskIds.length, "ist", "sind")} betroffen.` });
  }
  return erg;
}

export type KalkulationsArt = "ohnePosition" | "unbekannt" | "ohneMenge" | "mengeFehler" | "vonHand";

/** Tasks, denen in Tab Kalkulation etwas fehlt — jeder Task steht nur bei seinem ersten Punkt */
export function kalkulationsLuecken(tasks: Task[], stammdaten: Stammdaten): Record<KalkulationsArt, string[]> {
  const erg: Record<KalkulationsArt, string[]> = { ohnePosition: tasksOhneAufwand(tasks).map(t => t.id), unbekannt: [], ohneMenge: [], mengeFehler: [], vonHand: [] };
  for (const t of echteTasks(tasks)) {
    if (!t.bauteilKuerzel || t.meilenstein) continue;
    const gewerke = gewerkeFuerKuerzel(stammdaten, t.bauteilKuerzel);
    const leer = gewerke.filter(g => t.mengen?.[g.key] == null && t.mengenQuelle?.[g.key] !== "fehler");
    if (!gewerke.length) erg.unbekannt.push(t.id);
    else if (t.objektGuids.length && leer.some(g => g.raten.find(r => r.kuerzel === t.bauteilKuerzel)?.formel?.trim())) erg.ohneMenge.push(t.id);
    else if (gewerke.some(g => t.mengenQuelle?.[g.key] === "fehler")) erg.mengeFehler.push(t.id);
    // ohne Formel darf eine einzelne Kategorie leer bleiben, gar keine Menge heisst aber: keine Dauer
    else if (leer.length === gewerke.length && t.berechneteDauerManuell == null) erg.vonHand.push(t.id);
  }
  return erg;
}

export interface TaskGruppe { key: string; label: string; taskIds: string[]; menge: number | null; einheit: string }

/** Tasks nach Bauteilart: je Leistungsposition eine Gruppe, in der Reihenfolge der Tasks. Heissen die meisten ihrer Tasks vorne
 *  gleich («Wand tragend_99 _ UG_Et. 1»), ist das der Titel, sonst das Kürzel. Menge: Kategorie in m³, sonst die erste mit Menge. */
export function taskGruppen(tasks: Task[], stammdaten: Stammdaten, trenner: string): TaskGruppe[] {
  const gruppen = new Map<string, Task[]>();
  for (const t of tasks) { const k = t.bauteilKuerzel ?? ""; const l = gruppen.get(k); if (l) l.push(t); else gruppen.set(k, [t]); }
  return [...gruppen].map(([key, liste]) => {
    const namen = new Map<string, number>();
    for (const t of liste) { const teile = nameTeile(t.name, trenner); if (teile.length > 1) namen.set(teile[0], (namen.get(teile[0]) ?? 0) + 1); }
    const [haeufigster, n] = [...namen].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    const summen = gewerkeFuerKuerzel(stammdaten, key).map(g => ({ einheit: g.einheit, menge: liste.reduce((s, t) => s + (t.mengen?.[g.key] ?? 0), 0) })).filter(s => s.menge > 0);
    const summe = summen.find(s => /^m(³|3)$/i.test(s.einheit.trim())) ?? summen[0];
    return { key, label: !key ? "Ohne Leistungsposition" : n > liste.length / 2 ? haeufigster : key, taskIds: liste.map(t => t.id), menge: summe?.menge ?? null, einheit: summe?.einheit ?? "" };
  });
}
