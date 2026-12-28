// erstNach.ts — «Erst nach …» (ErstNachDialog.tsx): im Modell markierte Bauteile sollen erst gebaut werden, wenn z.B. die Decke ihrer Etappe
// fertig ist. Vorgänger gelten je Task; ist nur ein Teil eines Tasks markiert, wird dieser Teil deshalb als eigener Task abgetrennt (gleiche
// Gruppe und Leistungsposition, Mengen anteilig, Summe gleich). Der Vorgänger gilt als von Hand gesetzt und bleibt beim Optimieren bestehen.
// Task.erstNach merkt sich ihn: Ablaufregeln und Tragfolge lassen die übrigen Tasks nicht auf die herausgelösten Bauteile warten, sonst
// ergäbe z.B. «Wände nach Bodenplatte» einen Zirkelbezug (ablaufRegeln.ts, nachzuegler).
// Braucht keine bestimmte Gliederung: Das Ziel kommt aus den gleichen Gruppen, sonst aus der Lage im Modell, sonst wählt der Benutzer.
import type { SimProjekt, Task } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern, vorgaengerStart, kaskadiereNachfolger, zirkelPfad, taskAufStart } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { mitTimeout } from "../hooks/mitTimeout";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, bezeichnungFuerKuerzel, dauerBerechnetTask, hatKalkulationsWerte } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { MIN_PRO_ARBEITSTAG, schrittMinuten, startZeitpunkt, endeAusArbeitsMinuten, vergleicheZeitpunkte, zeitFelder } from "./zeitHelpers";
import { gruppenJeTask } from "./gruppenReihenfolge";
import { plattenKuerzel } from "./vorbereiten";
import { berechneAlleMengen } from "./mengenBerechnung";
import { istJeBauteil } from "./istStand";
import type { Grundriss } from "./sammelAufteilen";
import { STANDARD_BEGRIFFE } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";

/** Markierte Bauteile eines Tasks */
export interface AuswahlTeil { task: Task; guids: string[]; /** alle Bauteile des Tasks sind markiert */ ganz: boolean }
export interface Ziel { ids: string[]; /** woran es erkannt wurde */ wie: "gruppe" | "lage" }

const blaetter = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));

export function auswahlTeile(tasks: Task[], markiert: ReadonlySet<string>): AuswahlTeil[] {
  return blaetter(tasks).flatMap(task => {
    const guids = task.objektGuids.filter(g => markiert.has(g));
    return guids.length ? [{ task, guids, ganz: guids.length === task.objektGuids.length }] : [];
  });
}

/** Abstand eines Bauteils zu einem anderen: null, wo sie sich im Grundriss überdecken, dazu der Höhenunterschied */
function abstand(a: Grundriss, b: Grundriss): number {
  const luecke = (v1: number, b1: number, v2: number, b2: number) => Math.max(0, v2 - b1, v1 - b2);
  return Math.hypot(luecke(a.x1, a.x2, b.x1, b.x2), luecke(a.y1, a.y2, b.y1, b.y2)) + luecke(a.z1, a.z2, b.z1, b.z2);
}

/** Zugehörige Tasks der Bauteilart: zuerst die in genau denselben Gruppen (z.B. Etappe und Geschoss). Gibt es dort keine, der nächste im
 *  Modell, bevorzugt unter denen mit den meisten gleichen Gruppen. null = nicht erkennbar. ausser: selbst markierte Tasks. */
export function zielFinden(tasks: Task[], teil: AuswahlTeil, kuerzel: string, boxen: ReadonlyMap<string, Grundriss>, ausser: ReadonlySet<string> = new Set()): Ziel | null {
  const gruppen = gruppenJeTask(tasks), eigene = gruppen.get(teil.task.id)!;
  const kandidaten = blaetter(tasks).filter(t => t.bauteilKuerzel === kuerzel && t.id !== teil.task.id && !ausser.has(t.id) && !t.erstNach?.length)
    .map(task => ({ task, gleich: [...eigene].filter(([ebene, name]) => gruppen.get(task.id)?.get(ebene) === name).length }));
  if (!kandidaten.length) return null;
  const meiste = Math.max(...kandidaten.map(k => k.gleich)), beste = kandidaten.filter(k => k.gleich === meiste).map(k => k.task);
  if (eigene.size > 0 && meiste === eigene.size) return { ids: beste.map(t => t.id), wie: "gruppe" };
  const meine = teil.guids.flatMap(g => boxen.get(g) ?? []);
  let naechster: { id: string; d: number } | null = null;
  for (const t of beste) for (const g of t.objektGuids) {
    const r = boxen.get(g);
    if (!r || !meine.length) continue;
    const d = meine.reduce((s, m) => s + abstand(m, r), 0) / meine.length;
    if (!naechster || d < naechster.d) naechster = { id: t.id, d };
  }
  return naechster && { ids: [naechster.id], wie: "lage" };
}

/** Bauteilarten der Simulation und ein Vorschlag, worauf die Auswahl warten soll: Decken und Bodenplatten zuerst, unter ihnen die mit den
 *  meisten Treffern in denselben Gruppen, bei Gleichstand die späteste — die Decke kommt nach der Bodenplatte. */
export function zielArten(tasks: Task[], teile: AuswahlTeil[], stammdaten: Stammdaten, b: AlleBegriffe = STANDARD_BEGRIFFE): { arten: { kuerzel: string; label: string }[]; vorschlag: string } {
  const eigene = new Set(teile.map(t => t.task.bauteilKuerzel)), ausser = new Set(teile.map(t => t.task.id)), alle = blaetter(tasks);
  const kuerzel = [...new Set(alle.filter(t => !ausser.has(t.id) && !t.erstNach?.length).flatMap(t => t.bauteilKuerzel ?? []))];
  const wert = (k: string) => {
    const ziele = teile.map(t => zielFinden(tasks, t, k, new Map(), ausser)).filter(z => !!z), ids = new Set(ziele.flatMap(z => z.ids));
    return { k, treffer: ziele.length, ende: alle.reduce((m, t) => ids.has(t.id) && t.end > m ? t.end : m, "") };
  };
  const platten = plattenKuerzel(tasks, stammdaten, b).filter(k => kuerzel.includes(k) && !eigene.has(k));
  const vorschlag = platten.map(wert).sort((x, y) => y.treffer - x.treffer || y.ende.localeCompare(x.ende))[0]?.k ?? "";
  return { vorschlag, arten: kuerzel.map(k => { const text = bezeichnungFuerKuerzel(stammdaten, k); return { kuerzel: k, label: text && text !== k ? `${text} (${k})` : k }; })
    .sort((x, y) => x.label.localeCompare(y.label, "de")) };
}

/** Automatische Verknüpfungen auf den herausgelösten Task entfernen: Niemand wartet von selbst auf ihn. Wer über eine Regel auf ihn gewartet
 *  hat, wartet stattdessen auf dessen bisherige Vorgänger — sonst begännen z.B. die Wände vor den Fundamenten. */
function ohneAutomatischAuf(tasks: Task[], task: Task): Task[] {
  const opt = new Set(task.optimierung?.vorgaenger ?? []), statt = vorgaengerListe(task).filter(v => !opt.has(v.id));
  return tasks.map(t => {
    const fest = !!t.autoVorgaenger?.includes(task.id) || !!t.regelVorgaenger?.includes(task.id);
    if (t.id === task.id || !(fest || t.optimierung?.vorgaenger?.includes(task.id))) return t;
    const bisher = vorgaengerListe(t).filter(v => v.id !== task.id), dazu = fest ? statt.filter(v => v.id !== t.id && !bisher.some(x => x.id === v.id)) : [];
    const ohne = (l: string[] | undefined) => { const r = l?.filter(id => id !== task.id); return r?.length ? r : undefined; };
    return { ...mitVorgaengern(t, [...bisher, ...dazu]), autoVorgaenger: ohne([...(t.autoVorgaenger ?? []), ...dazu.map(v => v.id)]), regelVorgaenger: ohne(t.regelVorgaenger),
      ...(t.optimierung ? { optimierung: { ...t.optimierung, vorgaenger: ohne(t.optimierung.vorgaenger) ?? [] } } : {}) };
  });
}

/** Wartet ein Ziel über von Hand gesetzte Vorgänger selbst auf den Task, geht «Erst nach …» nicht. Liefert dieses Ziel. Betrifft nur ganz
 *  markierte Tasks: Auf einen neu abgetrennten wartet noch niemand. */
export function wartetSelbst(tasks: Task[], teil: AuswahlTeil, ziele: string[]): string | undefined {
  if (!teil.ganz) return undefined;
  const frei = ohneAutomatischAuf(tasks, teil.task);
  return ziele.find(z => zirkelPfad(frei, teil.task.id, z));
}

/** Zusatz im Namensteil, der keine Gruppe nennt («Frostriegel (nach Decke) _ UG_Et. 3») — so erkennt die Gliederung nach Namen weiterhin
 *  Etappe und Geschoss */
function nameMitZusatz(name: string, gruppen: Iterable<string>, zusatz: string, trenner: string): string {
  const teile = trenner ? name.split(trenner) : [name], namen = new Set(gruppen);
  const i = Math.max(0, teile.findIndex(s => s.trim() && !namen.has(s.trim())));
  return teile.map((s, j) => j === i ? s.replace(/(\s*)$/, (_, leer: string) => ` (${zusatz})${leer}`) : s).join(trenner);
}

/** Anteil der markierten Bauteile an jeder Menge (Gewerk-key → 0 bis 1) */
export type Anteile = ReadonlyMap<string, Record<string, number>>;

/** Anteile aus den Formeln (Tab Ressourcen) mit den Attributen der Bauteile. Fehlt eine Formel oder ein Attribut, teilt erstNach nach Anzahl. */
export async function mengenAnteile(api: ApiInstance, sim: SimProjekt, teile: AuswahlTeil[]): Promise<Anteile> {
  const erg = new Map<string, Record<string, number>>();
  const paare = teile.filter(t => !t.ganz && t.task.bauteilKuerzel).flatMap(({ task, guids }) => {
    const drin = new Set(guids), roh: Task = { ...task, isGroup: undefined, outlineLevel: undefined, mengen: undefined, mengenQuelle: undefined, mengenObjekte: undefined, mengenInfo: undefined };
    return [{ ...roh, id: `${task.id}|a`, objektGuids: guids }, { ...roh, id: `${task.id}|b`, objektGuids: task.objektGuids.filter(g => !drin.has(g)) }];
  });
  if (!paare.length) return erg;
  const { tasks } = await mitTimeout(berechneAlleMengen(api, { ...sim, tasks: paare }, sim.stammdaten ?? LEERE_STAMMDATEN), 30000, "Mengen der Bauteile");
  for (let i = 0; i < tasks.length; i += 2) {
    const [a, rest] = [tasks[i], tasks[i + 1]], je: Record<string, number> = {};
    for (const [k, m] of Object.entries(a.mengen ?? {})) {
      const summe = m + (rest.mengen?.[k] ?? 0);
      if (a.mengenQuelle?.[k] === "auto" && rest.mengenQuelle?.[k] === "auto" && m >= 0 && summe >= m && summe > 0) je[k] = m / summe;
    }
    erg.set(a.id.slice(0, -2), je);
  }
  return erg;
}

/** Task in Rest und markierten Teil trennen. Der Rest behält ID, Termine und alle, die auf ihn warten. */
function abtrennen(task: Task, guids: string[], anteile: Record<string, number>, name: string): { rest: Task; neu: Task } {
  const drin = new Set(guids), nachAnzahl = guids.length / task.objektGuids.length;
  const bekannt = Object.values(anteile), sonst = bekannt.length ? bekannt.reduce((s, x) => s + x, 0) / bekannt.length : nachAnzahl;
  const rund = (x: number) => Math.round(x * 1e6) / 1e6;
  const neuMengen = task.mengen && Object.fromEntries(Object.entries(task.mengen).map(([k, m]) => [k, rund(m * (anteile[k] ?? sonst))]));
  const teil = (neu: boolean): Task => {
    const gilt = (g: string) => drin.has(g) === neu;
    const objekte = task.mengenObjekte && Object.fromEntries(Object.entries(task.mengenObjekte)
      .map(([k, o]) => [k, Object.fromEntries(Object.entries(o).filter(([g]) => gilt(g)))] as const).filter(([, o]) => Object.keys(o).length));
    return { ...task, objektGuids: task.objektGuids.filter(gilt), mengenObjekte: objekte && Object.keys(objekte).length ? objekte : undefined, tagesArbeit: undefined,
      mengen: neuMengen && (neu ? neuMengen : Object.fromEntries(Object.entries(task.mengen!).map(([k, m]) => [k, rund(m - neuMengen[k])]))),
      ...(task.ist ? { ist: istJeBauteil(task.ist, w => Object.fromEntries(Object.entries(w).filter(([g]) => gilt(g)))) } : {}),
      ...(task.berechneteDauerManuell != null ? { berechneteDauerManuell: Math.max(Math.min(1, task.berechneteDauerManuell), Math.round(task.berechneteDauerManuell * (neu ? sonst : 1 - sonst))) } : {}) };
  };
  const opt = new Set(task.optimierung?.vorgaenger ?? []);
  const neu = mitVorgaengern({ ...teil(true), id: crypto.randomUUID(), name, optimierung: undefined }, vorgaengerListe(task).filter(v => !opt.has(v.id)));
  return { rest: teil(false), neu };
}

/** Markierte Bauteile erst nach ihren Zielen: abtrennen, wo nur ein Teil markiert ist, Vorgänger setzen und nach hinten schieben (nie nach
 *  vorne). Teile ohne Ziel und solche, auf die das Ziel von Hand wartet, bleiben unverändert. */
export function erstNach(sim: SimProjekt, teile: (AuswahlTeil & { ziele: string[] })[], anteile: Anteile = new Map(), b: AlleBegriffe = STANDARD_BEGRIFFE): SimProjekt {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kalender = sim.kalender ?? LEERER_KALENDER, gruppen = gruppenJeTask(sim.tasks);
  let tasks = sim.tasks;
  for (const teil of teile) {
    const ziele = teil.ziele.filter(id => id !== teil.task.id && tasks.some(t => t.id === id));
    const task = tasks.find(t => t.id === teil.task.id);
    if (!task || !ziele.length || wartetSelbst(tasks, teil, ziele)) continue;
    let id = task.id;
    if (!teil.ganz) {
      const art = tasks.find(t => t.id === ziele[0])!, zusatz = `nach ${bezeichnungFuerKuerzel(stammdaten, art.bauteilKuerzel ?? "") || art.name}`;
      const { rest, neu } = abtrennen(task, teil.guids, anteile.get(task.id) ?? {}, nameMitZusatz(task.name, gruppen.get(teil.task.id)?.values() ?? [], zusatz, b.trenner));
      id = neu.id;
      tasks = tasks.flatMap(t => t.id === task.id ? [rest, neu] : [t]);
    } else tasks = ohneAutomatischAuf(tasks, task);
    const zielSet = new Set(ziele), ohne = (l: string[] | undefined) => { const r = l?.filter(x => !zielSet.has(x)); return r?.length ? r : undefined; };
    tasks = tasks.map(t => {
      if (t.id !== id) return t;
      const bisher = vorgaengerListe(t), lag = new Map(bisher.map(v => [v.id, v.lagDays]));
      return { ...mitVorgaengern(t, [...ziele.map(z => ({ id: z, lagDays: Math.max(0, lag.get(z) ?? 0) })), ...bisher.filter(v => !zielSet.has(v.id))]),
        erstNach: [...new Set([...(t.erstNach ?? []), ...ziele])], autoVorgaenger: ohne(t.autoVorgaenger), regelVorgaenger: ohne(t.regelVorgaenger),
        ...(t.optimierung ? { optimierung: { ...t.optimierung, vorgaenger: ohne(t.optimierung.vorgaenger) ?? [] } } : {}) };
    });
    const neu = tasks.find(t => t.id === id)!, frueh = neu.meilenstein ? null : vorgaengerStart(tasks, neu, kalender);
    if (!frueh || !neu.start) continue;
    const start = vergleicheZeitpunkte(frueh, startZeitpunkt(neu)) > 0 ? frueh : startZeitpunkt(neu);
    let geschoben = taskAufStart(neu, start, kalender);
    // der abgetrennte Teil dauert so lange wie seine Mengen, nicht wie der ganze Task
    if (!teil.ganz && hatKalkulationsWerte(neu, stammdaten)) {
      const s = startZeitpunkt(geschoben), minuten = Math.max(dauerBerechnetTask(neu, stammdaten, sim.zeiteinheit) * MIN_PRO_ARBEITSTAG, schrittMinuten(sim.zeiteinheit));
      geschoben = { ...geschoben, ...zeitFelder(s, endeAusArbeitsMinuten(s, minuten, kalender)) };
    }
    tasks = kaskadiereNachfolger(tasks.map(t => t.id === id ? geschoben : t), id, kalender);
  }
  return tasks === sim.tasks ? sim : { ...sim, tasks };
}
