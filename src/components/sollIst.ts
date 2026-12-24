// sollIst.ts — Auswertung Soll gegen Ist am Stichtag: Prognose Bauende, Bauteile und Ertrag, und wo die Zeit verloren ging.
// Reine Logik, ändert keine Termine; Oberfläche: TabSollIst.tsx. Meldungen und Soll-Termine: istStand.ts.
//  - Prognose: Fertige Tasks enden am letzten Fertig-Datum. Offene beginnen frühestens am nächsten Arbeitstag nach dem Stichtag,
//    nach ihren Vorgängern und nicht vor dem geplanten Start; die Dauer bleibt. Bei begonnenen zählt nur der offene Anteil der
//    Bauteile (ist noch keines fertig: die Dauer ohne die Tage seit «In Arbeit»), auf ganze Tage aufgerundet, und die Vorgänger bremsen sie nicht mehr.
//  - Hat eine Gruppe Vorgänger, verschiebt sich ihr Inhalt wie im Gantt um dieselbe Anzahl Arbeitstage.
//  - Ertrag Ist = Ertrag des Tasks × Anteil fertiger Bauteile (Anzahl, nicht Menge: gespeichert sind nur Summen je Task).
import type { Basisplan, SimProjekt, Task } from "../types";
import { getKinder, gruppenDaten, istGruppe, parseDateUniversal, taskAufStart, uebergruppenJeTask, vorgaengerListe, vorgaengerStart } from "../types";
import { arbeitstagPlus, arbeitstageVersatz, arbeitstageZwischen, istArbeitstag, LEERER_KALENDER } from "./kalenderHelpers";
import type { Kalender } from "./kalenderHelpers";
import type { Zeitpunkt } from "./zeitHelpers";
import { ARBEITSENDE_MIN, MIN_PRO_ARBEITSTAG, arbeitsMinutenZwischen, endeAusArbeitsMinuten, endZeitpunkt, meilensteinFelder, naechsteArbeitszeit, startZeitpunkt, vergleicheZeitpunkte, zeitFelder } from "./zeitHelpers";
import type { VerlaufTag } from "./basisplan";
import { spanne } from "./basisplan";
import { ertragsoptik } from "./avorHelpers";
import { ertragUndLohnJeGewerk, LEERE_STAMMDATEN } from "./stammdatenHelpers";
import type { Fortschritt } from "./istStand";
import { fortschritt, istBeginn, istEnde, istUebersicht, sollTermine } from "./istStand";

/** Warum ein Task später endet: hier verloren, wegen eines Vorgängers, oder schon im aktuellen Plan später als im Basisplan */
export type Grund = { art: "verloren"; ueberfaellig: boolean } | { art: "geerbt"; wegen: string } | { art: "plan" };

export interface SollIstZeile {
  task: Task;
  sollEnde: string;
  /** Ist-Ende, sonst das erwartete */
  ende: string;
  fertig: boolean;
  fortschritt: Fortschritt;
  /** Arbeitstage, um die das Ende später (+) oder früher (−) liegt */
  abw: number;
  /** davon in diesem Task entstanden (nicht von Vorgängern geerbt) */
  verloren: number;
  grund?: Grund;
}
export interface ErtragsLinien { tage: string[]; soll?: number[]; ist: number[]; stichtagIdx: number }
export interface SollIst {
  zeilen: SollIstZeile[];
  sollEnde: string;
  ende: string;
  abwEnde: number;
  allesFertig: boolean;
  einheit: "bauteile" | "tasks";
  ist: Fortschritt;
  sollFertig: number;
  /** undefined ohne Einheitspreise; soll undefined, wenn der Basisplan ohne Preise festgelegt wurde */
  ertrag?: { ist: number; soll?: number; linien: ErtragsLinien };
}

const MAX_TAGE = 366 * 20; // Schutz gegen Tippfehler im Datum
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const gueltig = (t: Task) => !!parseDateUniversal(t.start) && !!parseDateUniversal(t.end);

function tageVonBis(von: string, bis: string): string[] {
  const d = parseDateUniversal(von), tage: string[] = [];
  if (d) for (let t = iso(d); t <= bis && tage.length <= MAX_TAGE; t = iso(d)) { tage.push(t); d.setDate(d.getDate() + 1); }
  return tage;
}

/** Plan mit Ist- und erwarteten Terminen, gleiche Reihenfolge wie tasks; Gruppen, Bestand und Tasks ohne Termine bleiben unverändert */
export function prognose(tasks: Task[], stichtag: string, kalender: Kalender = LEERER_KALENDER): Task[] {
  const erg = [...tasks], index = new Map(tasks.map((t, i) => [t.id, i])), ueber = uebergruppenJeTask(tasks);
  const danach: Zeitpunkt = { datum: stichtag, min: ARBEITSENDE_MIN };
  const besucht = new Set<number>();
  const rechne = (i: number) => {
    if (besucht.has(i)) return; // auch Schutz gegen Zirkelbezüge
    besucht.add(i);
    const t = tasks[i];
    if (istGruppe(tasks, i)) { getKinder(tasks, i).forEach(rechne); return; }
    if (t.typ === "bestand" || !gueltig(t)) return;

    const ende = istEnde(t, stichtag);
    if (ende) {
      erg[i] = t.meilenstein ? { ...t, ...meilensteinFelder({ datum: ende, min: ARBEITSENDE_MIN }) }
        : { ...t, start: t.start < ende ? t.start : ende, end: ende, startZeit: undefined, endZeit: undefined };
      return;
    }
    const f = fortschritt(t, stichtag);
    const beginn = istBeginn(t, stichtag);
    if (f.fertig > 0 || beginn) {
      const start = naechsteArbeitszeit(danach, kalender);
      const ganz = arbeitsMinutenZwischen(startZeitpunkt(t), endZeitpunkt(t), kalender);
      // noch kein Bauteil fertig: die Zeit seit dem gemeldeten Beginn abziehen, mindestens ein Tag bleibt
      const offen = f.fertig > 0 || !beginn ? ganz * (1 - f.fertig / f.alle) : ganz - arbeitsMinutenZwischen(naechsteArbeitszeit({ datum: beginn, min: 0 }, kalender), danach, kalender);
      const rest = Math.min(ganz, Math.max(1, Math.ceil(offen / MIN_PRO_ARBEITSTAG)) * MIN_PRO_ARBEITSTAG);
      erg[i] = { ...t, ...zeitFelder(start, endeAusArbeitsMinuten(start, rest, kalender)) };
      return;
    }
    let start = t.meilenstein ? danach : naechsteArbeitszeit(danach, kalender);
    const spaeter = (z: Zeitpunkt | null) => { if (z && vergleicheZeitpunkte(z, start) > 0) start = z; };
    spaeter(startZeitpunkt(t));
    const vorher = (x: Task) => vorgaengerListe(x).forEach(v => { const j = index.get(v.id); if (j !== undefined) rechne(j); });
    vorher(t);
    const muss = vorgaengerStart(erg, t, kalender, index), imPlan = muss && vorgaengerStart(tasks, t, kalender, index);
    if (imPlan && vergleicheZeitpunkte(startZeitpunkt(t), imPlan) < 0) { // überlappt schon im Plan: gleich viel Überlappung lassen
      const tage = arbeitstageVersatz(imPlan.datum, muss.datum, kalender);
      if (tage > 0) spaeter({ datum: arbeitstagPlus(t.start, tage, kalender), min: startZeitpunkt(t).min });
    } else spaeter(muss);
    for (const id of ueber.get(t.id) ?? []) {
      const g = tasks[index.get(id)!];
      if (vorgaengerListe(g).length === 0) continue;
      vorher(g);
      const muss = vorgaengerStart(erg, g, kalender, index), plan = gruppenDaten(tasks, index.get(id)!).start;
      const tage = muss && plan ? arbeitstageVersatz(plan, muss.datum, kalender) : 0;
      if (tage > 0) spaeter({ datum: arbeitstagPlus(t.start, tage, kalender), min: startZeitpunkt(t).min });
    }
    // am geplanten Start bleibt der Task genau wie im Plan
    if (vergleicheZeitpunkte(start, startZeitpunkt(t)) > 0) erg[i] = taskAufStart(t, start, kalender);
  };
  tasks.forEach((_, i) => rechne(i));
  return erg;
}

/** Soll und Ist am Stichtag (YYYY-MM-DD); undefined, wenn es keine Tasks mit Terminen gibt */
export function sollIst(sim: SimProjekt, stichtag: string): SollIst | undefined {
  const { tasks, basisplan } = sim, kalender = sim.kalender ?? LEERER_KALENDER;
  const erg = prognose(tasks, stichtag, kalender), index = new Map(tasks.map((t, i) => [t.id, i])), ueber = uebergruppenJeTask(tasks);
  const blatt = tasks.flatMap((t, i) => (!istGruppe(tasks, i) && gueltig(t) ? [i] : []));
  if (blatt.length === 0) return undefined;

  const abwJe = new Map<number, number>();
  for (const i of blatt) { const s = sollTermine(tasks[i], basisplan).end; if (s) abwJe.set(i, arbeitstageVersatz(s, erg[i].end, kalender) || 0); }
  /** Vorgänger mit der grössten Verspätung; bei einer Gruppe zählt ihr zuletzt endender Task */
  const bremse = (t: Task): { abw: number; name: string } | undefined => {
    let max: { abw: number; name: string } | undefined;
    for (const x of [t, ...[...ueber.get(t.id) ?? []].map(id => tasks[index.get(id)!])]) for (const v of vorgaengerListe(x)) {
      let j = index.get(v.id);
      if (j === undefined) continue;
      if (istGruppe(tasks, j)) j = getKinder(tasks, j).filter(k => abwJe.has(k)).reduce<number | undefined>((a, k) => (a === undefined || erg[k].end > erg[a].end ? k : a), undefined);
      const abw = j === undefined ? undefined : abwJe.get(j);
      if (abw !== undefined && abw > (max?.abw ?? 0)) max = { abw, name: tasks[j!].name };
    }
    return max;
  };

  const zeilen = blatt.filter(i => tasks[i].typ !== "bestand" && abwJe.has(i)).map((i): SollIstZeile => {
    const task = tasks[i], e = erg[i], abw = abwJe.get(i)!, sollEnde = sollTermine(task, basisplan).end!;
    const f = fortschritt(task, stichtag), fertig = f.fertig === f.alle;
    const vor = abw > 0 ? bremse(task) : undefined, verloren = Math.max(0, abw - (vor?.abw ?? 0));
    const grund: Grund | undefined = abw <= 0 ? undefined
      : verloren === 0 ? { art: "geerbt", wegen: vor!.name }
      : e === task ? { art: "plan" } : { art: "verloren", ueberfaellig: f.fertig === 0 && !istBeginn(task, stichtag) };
    return { task, sollEnde, ende: e.end, fertig, fortschritt: f, abw, verloren, grund };
  });

  const sollEnde = spanne(basisplan && Object.keys(basisplan.tasks).length ? Object.values(basisplan.tasks) : blatt.map(i => tasks[i]))!.end;
  const ende = spanne(blatt.map(i => erg[i]))!.end;
  const u = istUebersicht(tasks, stichtag, basisplan);
  return {
    zeilen, sollEnde, ende, abwEnde: arbeitstageVersatz(sollEnde, ende, kalender) || 0, allesFertig: zeilen.length > 0 && zeilen.every(z => z.fertig),
    einheit: u.einheit, ist: u.gesamt, sollFertig: sollFertig(zeilen.map(z => z.task), u.einheit, stichtag, basisplan, kalender),
    ertrag: ertrag(sim, zeilen, erg, index, stichtag, kalender),
  };
}

/** Wie viele Bauteile (bzw. Tasks) laut Soll fertig wären; laufende Tasks anteilig nach Arbeitstagen */
function sollFertig(tasks: Task[], einheit: SollIst["einheit"], stichtag: string, basisplan: Basisplan | undefined, kalender: Kalender): number {
  const je = new Map<string, number>(); // ein Bauteil in mehreren Tasks: erst fertig, wenn alle fertig sind
  for (const t of tasks) {
    const { start, end } = sollTermine(t, basisplan);
    if (!start || !end) continue;
    const anteil = end <= stichtag ? 1 : start > stichtag ? 0 : arbeitstageZwischen(start, stichtag, kalender) / arbeitstageZwischen(start, end, kalender);
    for (const g of einheit === "bauteile" ? t.objektGuids : [t.id]) je.set(g, Math.min(je.get(g) ?? 1, anteil));
  }
  return Math.round([...je.values()].reduce((a, b) => a + b, 0));
}

function ertrag(sim: SimProjekt, zeilen: SollIstZeile[], erg: Task[], index: Map<string, number>, stichtag: string, kalender: Kalender): SollIst["ertrag"] {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const jeTag = new Map<string, number>();
  const dazu = (tag: string, v: number) => jeTag.set(tag, (jeTag.get(tag) ?? 0) + v);
  let gesamt = 0;
  for (const { task: t, fortschritt: f, fertig } of zeilen) {
    if (!t.bauteilKuerzel) continue;
    let chf = 0;
    for (const w of ertragUndLohnJeGewerk(t, stammdaten).values()) chf += w.ertrag;
    if (!chf) continue;
    gesamt += chf;
    const daten = t.objektGuids.length ? [...new Set(t.objektGuids)].map(g => t.ist?.fertig?.[g]) : [t.ist?.fertigOhneBauteile];
    for (const d of daten) if (d && d <= stichtag) dazu(d, chf / f.alle);
    if (fertig) continue;
    const e = erg[index.get(t.id)!], alle = tageVonBis(e.start, e.end), tage = alle.filter(d => istArbeitstag(d, kalender)), ziel = tage.length ? tage : alle;
    for (const d of ziel) dazu(d, chf * (1 - f.fertig / f.alle) / ziel.length);
  }
  if (!gesamt) return undefined;

  const roh: VerlaufTag[] = sim.basisplan ? sim.basisplan.verlauf : ertragsoptik(sim.tasks, stammdaten, kalender);
  const verlauf = roh.length && roh[roh.length - 1].ertragKum > 0 ? roh : [];
  const enden = [...jeTag.keys(), stichtag, ...(verlauf.length ? [verlauf[0].tag, verlauf[verlauf.length - 1].tag] : [])].sort();
  const tage = tageVonBis(enden[0], enden[enden.length - 1]);
  if (tage.length > MAX_TAGE) return undefined;
  const sollJe = new Map(verlauf.map(v => [v.tag, v.ertragKum]));
  let i = 0, s = 0;
  const ist = tage.map(d => (i += jeTag.get(d) ?? 0)), soll = verlauf.length ? tage.map(d => (s = sollJe.get(d) ?? s)) : undefined;
  const stichtagIdx = tage.indexOf(stichtag);
  return { ist: ist[stichtagIdx], soll: soll?.[stichtagIdx], linien: { tage, soll, ist, stichtagIdx } };
}
