// erstNach.ts — «Erst nach …» (ErstNachDialog.tsx): im Modell markierte Bauteile sollen erst gebaut werden, wenn z.B. die Decke ihrer Etappe
// fertig ist. Vorgänger gelten je Task; ist nur ein Teil eines Tasks markiert, wird dieser Teil deshalb als eigener Task abgetrennt (gleiche
// Gruppe und Leistungsposition, Mengen anteilig, Summe gleich). Der Vorgänger gilt als von Hand gesetzt und bleibt beim Optimieren bestehen.
// Task.erstNach merkt sich ihn: Ablaufregeln und Tragfolge lassen die übrigen Tasks nicht auf die herausgelösten Bauteile warten, sonst
// ergäbe z.B. «Wände nach Bodenplatte» einen Zirkelbezug (ablaufRegeln.ts, nachzuegler).
// «Aber vor …» ist freiwillig: Der spätere Task bekommt die Auswahl als Vorgänger von Hand. Sonst behält er seine Rolle, andere warten
// weiterhin auf ihn. Sind nur einzelne seiner Bauteile gemeint, werden auch sie abgetrennt (spaetereTrennen).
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
import { nameTeile } from "./gruppieren";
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

/** Spalte mit der Betonageeinheit, wenn der Bauablauf je Einheit einen Task hat («Wand W01_EG») */
export const SPALTE_EINHEIT = "Betonageeinheit";

/** Wie die Bauteilart im Modell heisst: der häufigste Namensteil ihrer Tasks, der keine Gruppe nennt («Bodenplatte» statt der Bezeichnung
 *  der ersten Leistungsposition «Bodenplattenschalung») */
export function artNamen(tasks: Task[], stammdaten: Stammdaten, b: AlleBegriffe = STANDARD_BEGRIFFE): Map<string, string> {
  const gruppen = gruppenJeTask(tasks), je = new Map<string, Map<string, number>>();
  for (const t of blaetter(tasks)) {
    if (!t.bauteilKuerzel || t.erstNach?.length) continue;
    const eigene = new Set(gruppen.get(t.id)?.values());
    const einheit = t.extraSpalten?.[SPALTE_EINHEIT];
    let teil = nameTeile(einheit ? t.name.replace(einheit, "") : t.name, b.trenner).map(x => x.trim()).find(x => x && !eigene.has(x));
    if (!teil) continue;
    // Gruppen ohne Trennzeichen im Namen («Decke UG Etappe A») gehören nicht zur Art
    for (const g of [...eigene].sort((x, y) => y.length - x.length)) teil = ` ${teil} `.replace(` ${g} `, " ").trim() || teil;
    const m = je.get(t.bauteilKuerzel) ?? new Map<string, number>();
    je.set(t.bauteilKuerzel, m.set(teil, (m.get(teil) ?? 0) + 1));
  }
  return new Map([...new Set(tasks.flatMap(t => t.bauteilKuerzel ?? []))].map(k => [k, [...(je.get(k) ?? [])].sort((x, y) => y[1] - x[1])[0]?.[0] || bezeichnungFuerKuerzel(stammdaten, k) || k]));
}

/** Bauteilarten der Simulation und ein Vorschlag, worauf die Auswahl warten soll: Decken und Bodenplatten zuerst, unter ihnen die mit den
 *  meisten Treffern in denselben Gruppen, bei Gleichstand die späteste — die Decke kommt nach der Bodenplatte. */
export function zielArten(tasks: Task[], teile: AuswahlTeil[], stammdaten: Stammdaten, b: AlleBegriffe = STANDARD_BEGRIFFE): { arten: { kuerzel: string; label: string }[]; vorschlag: string } {
  const eigene = new Set(teile.map(t => t.task.bauteilKuerzel)), ausser = new Set(teile.map(t => t.task.id)), alle = blaetter(tasks);
  const kuerzel = [...new Set(alle.filter(t => !ausser.has(t.id) && !t.erstNach?.length).flatMap(t => t.bauteilKuerzel ?? []))];
  const namen = artNamen(tasks, stammdaten, b);
  const wert = (k: string) => {
    const ziele = teile.map(t => zielFinden(tasks, t, k, new Map(), ausser)).filter(z => !!z), ids = new Set(ziele.flatMap(z => z.ids));
    return { k, treffer: ziele.length, ende: alle.reduce((m, t) => ids.has(t.id) && t.end > m ? t.end : m, "") };
  };
  const platten = plattenKuerzel(tasks, stammdaten, b).filter(k => kuerzel.includes(k) && !eigene.has(k));
  const vorschlag = platten.map(wert).sort((x, y) => y.treffer - x.treffer || y.ende.localeCompare(x.ende))[0]?.k ?? "";
  return { vorschlag, arten: kuerzel.map(k => { const text = namen.get(k); return { kuerzel: k, label: text && text !== k ? `${text} (${k})` : k }; })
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

/** Wer auf den Task wartet, wartet auch auf den von ihm abgetrennten Teil */
const auchAuf = (tasks: Task[], id: string, neu: string): Task[] => tasks.map(t => {
  const v = vorgaengerListe(t).find(x => x.id === id);
  if (!v || t.id === neu) return t;
  const mit = (l: string[] | undefined) => l?.includes(id) ? [...l, neu] : l;
  return { ...mitVorgaengern(t, [...vorgaengerListe(t), { id: neu, lagDays: v.lagDays }]), autoVorgaenger: mit(t.autoVorgaenger), regelVorgaenger: mit(t.regelVorgaenger), erstNach: mit(t.erstNach),
    ...(t.optimierung ? { optimierung: { ...t.optimierung, vorgaenger: mit(t.optimierung.vorgaenger) ?? [] } } : {}) };
});

const optVon = (t: Task | undefined) => new Set(t?.optimierung?.vorgaenger ?? []);
const ohneOpt = (tasks: Task[]) => tasks.map(t => { const o = optVon(t); return o.size ? mitVorgaengern(t, vorgaengerListe(t).filter(v => !o.has(v.id))) : t; });

/** frueher wird Vorgänger von spaeter. Vom Optimieren ergänzte Vorgänger, die einen Zirkelbezug ergäben, fallen weg (sie werden dort neu
 *  bestimmt). null, wenn frueher auch ohne sie schon auf spaeter wartet. */
function vorgaengerDazu(tasks: Task[], spaeter: string, frueher: string): Task[] | null {
  if (spaeter === frueher || zirkelPfad(ohneOpt(tasks), spaeter, frueher)) return null;
  for (let pfad = zirkelPfad(tasks, spaeter, frueher); pfad; pfad = zirkelPfad(tasks, spaeter, frueher)) {
    const i = pfad.findIndex((id, k) => k + 1 < pfad!.length && optVon(tasks.find(t => t.id === id)).has(pfad![k + 1]));
    if (i < 0) return null;
    const [von, auf] = [pfad[i], pfad[i + 1]];
    tasks = tasks.map(t => t.id === von ? { ...mitVorgaengern(t, vorgaengerListe(t).filter(v => v.id !== auf)), optimierung: { ...t.optimierung!, vorgaenger: t.optimierung!.vorgaenger.filter(x => x !== auf) } } : t);
  }
  const ohne = (l: string[] | undefined) => { const r = l?.filter(x => x !== frueher); return r?.length ? r : undefined; };
  return tasks.map(t => t.id !== spaeter ? t : { ...mitVorgaengern(t, [{ id: frueher, lagDays: Math.max(0, vorgaengerListe(t).find(v => v.id === frueher)?.lagDays ?? 0) }, ...vorgaengerListe(t).filter(v => v.id !== frueher)]),
    autoVorgaenger: ohne(t.autoVorgaenger), regelVorgaenger: ohne(t.regelVorgaenger), ...(t.optimierung ? { optimierung: { ...t.optimierung, vorgaenger: ohne(t.optimierung.vorgaenger) ?? [] } } : {}) });
}

/** Zusatz im Namensteil, der keine Gruppe nennt («Frostriegel (nach Decke) _ UG_Et. 3») — so erkennt die Gliederung nach Namen weiterhin
 *  Etappe und Geschoss */
function nameMitZusatz(name: string, gruppen: Iterable<string>, zusatz: string, trenner: string): string {
  const teile = trenner ? name.split(trenner) : [name], namen = new Set(gruppen);
  const i = Math.max(0, teile.findIndex(s => s.trim() && !namen.has(s.trim())));
  return teile.map((s, j) => j === i ? s.replace(/(\s*)$/, (_, leer: string) => ` (${zusatz})${leer}`) : s).join(trenner);
}

/** Vorgeschlagener Name für den abgetrennten Teil: der bisherige mit «(nach Decke)» bzw. «(vor Wand)» */
export function neuerName(tasks: Task[], task: Task, ziele: string[], vor: string[], stammdaten: Stammdaten, b: AlleBegriffe = STANDARD_BEGRIFFE): string {
  const art = tasks.find(t => t.id === (ziele[0] ?? vor[0]));
  if (!art) return task.name;
  return nameMitZusatz(task.name, gruppenJeTask(tasks).get(task.id)?.values() ?? [], `${ziele.length ? "nach" : "vor"} ${artNamen(tasks, stammdaten, b).get(art.bauteilKuerzel ?? "") ?? art.name}`, b.trenner);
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
  const neu = mitVorgaengern({ ...teil(true), id: crypto.randomUUID(), name, abgetrennt: true, optimierung: undefined }, vorgaengerListe(task).filter(v => !opt.has(v.id)));
  return { rest: teil(false), neu };
}

/** Im Modell gewählte spätere Bauteile («aber vor …»): Tasks, von denen nur ein Teil gewählt ist, aufteilen. ids = Tasks der gewählten */
export function spaetereTrennen(sim: SimProjekt, guids: ReadonlySet<string>, anteile: Anteile = new Map(), b: AlleBegriffe = STANDARD_BEGRIFFE): { sim: SimProjekt; ids: string[] } {
  const gruppen = gruppenJeTask(sim.tasks), ids: string[] = [];
  let tasks = sim.tasks;
  for (const { task, guids: g, ganz } of auswahlTeile(sim.tasks, guids)) {
    if (ganz) { ids.push(task.id); continue; }
    const { rest, neu } = abtrennen(tasks.find(t => t.id === task.id)!, g, anteile.get(task.id) ?? {}, nameMitZusatz(task.name, gruppen.get(task.id)?.values() ?? [], "später", b.trenner));
    ids.push(neu.id);
    tasks = auchAuf(tasks.flatMap(t => t.id === task.id ? [rest, mitDauer(neu, sim)] : [t]), task.id, neu.id);
  }
  return { sim: tasks === sim.tasks ? sim : { ...sim, tasks }, ids };
}

/** Ein abgetrennter Teil dauert so lange wie seine Mengen, nicht wie der ganze Task */
function mitDauer(t: Task, sim: SimProjekt): Task {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  if (t.meilenstein || !t.start || !hatKalkulationsWerte(t, stammdaten)) return t;
  const s = startZeitpunkt(t), minuten = Math.max(dauerBerechnetTask(t, stammdaten, sim.zeiteinheit) * MIN_PRO_ARBEITSTAG, schrittMinuten(sim.zeiteinheit));
  return { ...t, ...zeitFelder(s, endeAusArbeitsMinuten(s, minuten, sim.kalender ?? LEERER_KALENDER)) };
}

/** Auswahl eines Tasks: erst nach ziele, aber vor den Tasks in vor (beides darf leer sein) */
export interface Auftrag extends AuswahlTeil { ziele: string[]; vor?: string[];
  /** Name des neuen Tasks, wenn nur ein Teil markiert ist (leer: Vorschlag aus neuerName) */ name?: string }
/** Geht nicht: frueher müsste vor spaeter kommen, wartet aber selbst darauf. task = Task der Auswahl */
export interface Konflikt { task: string; frueher: string; spaeter: string }

/** Markierte Bauteile einordnen: abtrennen, wo nur ein Teil markiert ist (ganz = false), Vorgänger setzen und nach hinten schieben (nie nach vorne).
 *  Teile ohne Ziel und ohne vor bleiben unverändert. Bei einem Konflikt ist das Ergebnis unvollständig und nicht zu übernehmen. */
export function erstNach(sim: SimProjekt, teile: Auftrag[], anteile: Anteile = new Map(), b: AlleBegriffe = STANDARD_BEGRIFFE): { sim: SimProjekt; konflikte: Konflikt[] } {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kalender = sim.kalender ?? LEERER_KALENDER;
  const konflikte: Konflikt[] = [];
  let tasks = sim.tasks;
  /** nach hinten schieben, bis alle Vorgänger fertig sind, samt Nachfolgern */
  const einreihen = (id: string) => {
    const t = tasks.find(x => x.id === id)!, frueh = t.start && !t.meilenstein ? vorgaengerStart(tasks, t, kalender) : null;
    if (!frueh) return;
    const neu = vergleicheZeitpunkte(frueh, startZeitpunkt(t)) > 0 ? taskAufStart(t, frueh, kalender) : t;
    tasks = kaskadiereNachfolger(tasks.map(x => x.id === id ? neu : x), id, kalender);
  };
  for (const teil of teile) {
    const da = (id: string) => tasks.some(t => t.id === id), task = tasks.find(t => t.id === teil.task.id);
    // der eigene Task als Ziel: der Rest, von dem die Auswahl abgetrennt wird
    const ziele = teil.ziele.filter(id => da(id) && !(teil.ganz && id === teil.task.id)), vor = (teil.vor ?? []).filter(id => da(id) && !(teil.ganz && id === teil.task.id));
    if (!task || !(ziele.length || vor.length)) continue;
    let id = task.id;
    if (!teil.ganz) {
      const { rest, neu } = abtrennen(task, teil.guids, anteile.get(task.id) ?? {}, teil.name?.trim() || neuerName(sim.tasks, teil.task, ziele, vor, stammdaten, b));
      id = neu.id;
      tasks = tasks.flatMap(t => t.id === task.id ? [rest, mitDauer(neu, sim)] : [t]);
      if (!ziele.length) tasks = auchAuf(tasks, task.id, id);
    } else if (ziele.length) tasks = ohneAutomatischAuf(tasks, task);
    // rückwärts, damit das erste Ziel zuvorderst steht
    for (const ziel of [...ziele].reverse()) {
      const neu = vorgaengerDazu(tasks, id, ziel);
      if (neu) tasks = neu; else konflikte.push({ task: task.id, frueher: ziel, spaeter: task.id });
    }
    tasks = tasks.map(t => t.id === id ? { ...t, erstNachAm: new Date().toISOString(), ...(ziele.length ? { erstNach: [...new Set([...(t.erstNach ?? []), ...ziele])] } : {}) } : t);
    einreihen(id);
    for (const spaeter of vor) {
      const neu = vorgaengerDazu(tasks, spaeter, id);
      if (!neu) { konflikte.push({ task: task.id, frueher: ziele.find(z => z === spaeter || zirkelPfad(ohneOpt(tasks), spaeter, z)) ?? task.id, spaeter }); continue; }
      tasks = neu.map(t => t.id === id ? { ...t, aberVor: [...new Set([...(t.aberVor ?? []), spaeter])] } : t);
      einreihen(spaeter);
    }
  }
  return { sim: tasks === sim.tasks ? sim : { ...sim, tasks }, konflikte };
}

/** Eine mit «Erst nach …» gesetzte Reihenfolge, wie sie noch gilt: task kommt nach «nach» und vor «vor» */
export interface EinzelRegel { task: Task; nach: Task[]; vor: Task[] }

/** Alle Reihenfolgen aus «Erst nach …» für den Tab Bauablauf. Wurde der Vorgänger inzwischen im Gantt entfernt, gilt sie nicht mehr. */
export function einzelRegeln(tasks: Task[]): EinzelRegel[] {
  const je = new Map(tasks.map(t => [t.id, t]));
  return tasks.flatMap(task => {
    if (!task.erstNach?.length && !task.aberVor?.length) return [];
    const da = new Set(vorgaengerListe(task).map(v => v.id));
    const nach = (task.erstNach ?? []).filter(id => da.has(id)).flatMap(id => je.get(id) ?? []);
    const vor = (task.aberVor ?? []).flatMap(id => je.get(id) ?? []).filter(t => vorgaengerListe(t).some(v => v.id === task.id));
    return nach.length || vor.length ? [{ task, nach, vor }] : [];
  });
}

/** «Erst nach …» eines Tasks aufheben: seine Vorgänger daraus und ihn als Vorgänger der späteren entfernen. Der Task mit seinen Bauteilen
 *  bleibt, die Termine auch, bis neu optimiert wird. Regeln und Tragfolge dürfen danach wieder verknüpfen. */
export function erstNachLoesen(sim: SimProjekt, id: string): SimProjekt {
  const task = sim.tasks.find(t => t.id === id);
  if (!task) return sim;
  const nach = new Set(task.erstNach ?? []), vor = new Set(task.aberVor ?? []);
  const vonHand = (t: Task, v: string) => !t.regelVorgaenger?.includes(v) && !t.autoVorgaenger?.includes(v) && !t.optimierung?.vorgaenger?.includes(v);
  return { ...sim, tasks: sim.tasks.map(t => {
    if (t.id === id) return { ...mitVorgaengern(t, vorgaengerListe(t).filter(v => !nach.has(v.id) || !vonHand(t, v.id))), erstNach: undefined, aberVor: undefined, erstNachAm: undefined };
    return vor.has(t.id) && vonHand(t, id) ? mitVorgaengern(t, vorgaengerListe(t).filter(v => v.id !== id)) : t;
  }) };
}
