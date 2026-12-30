// vorschlaege.ts — «Vorschläge» über der Task-Liste (VorschlagLeiste.tsx): zeigt von sich aus, was den Bauablauf bremst, statt dass man die
// Funktionen kennen und durchprobieren muss.
//  - sofortVorschlaege: Grundlagen, die nicht stimmen (Mengen, Kräne, Leistungspositionen) — ohne Rechnen
//  - zeitVorschlaege: rechnet das Optimieren mit jeder Reihenfolge und mit einer Kolonne mehr je Unternehmer unter dem Kran durch und
//    nennt, was das Bauende vorzieht. Es ändert nichts; übernommen wird in der Vorschau von «Auslastung optimieren».
// Keine Annahmen über Namen oder Gliederung des Modells: es zählen nur Termine, Ressourcen und Einstellungen der Simulation.
import type { SimProjekt, Task, Kran, UnternehmerPersonal } from "../types";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { regelWirkt } from "./ablaufRegeln";
import { mengenBefunde, plattenKuerzel, kranBefund, fehlendeKuerzel, tasksOhneAufwand } from "./vorbereiten";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { begriffeVon } from "./begriffe";
import { optimiereImHintergrund } from "./optimierLauf";
import type { OptimierReihenfolge } from "./auslastungOptimieren";
import { durchschnittlicheAuslastung, kranPersonalTotalAmTag, kranstundenProKranUndBucket, zeitraeumeUeberKapazitaet, RICHTWERT_PERSONEN_PRO_KRAN } from "./kranHelpers";
import { groessteKolonnen, unternehmerNachziehen } from "./kranVorschlag";
import type { KranVariante } from "./kranVorschlag";

/** Erst ab so vielen Kalendertagen früher lohnt sich ein Vorschlag */
export const MIN_TAGE = 3;
/** Dauert der erste Lauf länger, wird nicht von selbst weitergerechnet, sondern erst auf Klick */
export const LANGSAM_MS = 4000;
/** Bei gleichem Bauende gewinnt die frühere in dieser Liste: geordnetes Arbeiten vor reinem Tempo */
const REIHENFOLGEN: OptimierReihenfolge[] = ["gruppen", "gantt", "startdatum", "kritischerPfad"];
export const REIHENFOLGE_LABEL: Record<OptimierReihenfolge, string> = {
  gruppen: "Nach Gruppen", kritischerPfad: "Kritischer Pfad", startdatum: "Startdatum", gantt: "Gantt-Reihenfolge",
};

export interface Grundlage { id: "regeln" | "mengen" | "kran" | "position" | "aufwand"; text: string }

/** Was vor dem Optimieren stimmen sollte — alles davon behebt «Bauablauf erstellen» */
export function sofortVorschlaege(sim: SimProjekt): Grundlage[] {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, erg: Grundlage[] = [];
  const tasks = (n: number) => `${n} Task${n === 1 ? "" : "s"}`;
  if (!sim.ablaufRegeln?.some(regelWirkt) && plattenKuerzel(sim.tasks, stammdaten, begriffeVon(sim)).length) erg.push({ id: "regeln", text: "Keine Ablaufregeln: Decken warten nicht auf Wände, Geschosse nicht auf die Decke darunter" });
  const mengen = mengenBefunde(sim.tasks, stammdaten);
  if (mengen.length) erg.push({ id: "mengen", text: `Mengen, die nicht stimmen können: ${[...new Set(mengen.map(b => b.bezeichnung))].join(", ")}` });
  const { ohne, unbenutzt } = kranBefund(sim.tasks, sim.kraene ?? [], stammdaten);
  if (ohne.length) erg.push({ id: "kran", text: `${tasks(ohne.length)} ohne Kran, obwohl die Arbeit einen braucht` });
  else if (unbenutzt.length) erg.push({ id: "kran", text: `Kein Task zugewiesen: ${unbenutzt.map(k => k.name).join(", ")}` });
  const fehlend = fehlendeKuerzel(sim.tasks, stammdaten);
  if (fehlend.size) erg.push({ id: "position", text: `Leistungsposition fehlt in Tab Ressourcen: ${[...fehlend.keys()].join(", ")}` });
  const aufwand = tasksOhneAufwand(sim.tasks).length;
  if (aufwand) erg.push({ id: "aufwand", text: `${tasks(aufwand)} mit Bauteilen, aber ohne Leistungsposition und Dauer` });
  return erg;
}

export interface ReihenfolgeVorschlag { art: "reihenfolge"; reihenfolge: OptimierReihenfolge; ende: string; tage: number; auslastung: number | null }
export interface PersonalVorschlag {
  art: "personal"; reihenfolge: OptimierReihenfolge; ende: string;
  /** Kalendertage früher als heute bzw. als mit dem Vorschlag zur Reihenfolge allein */ tage: number;
  unternehmer: string; mehr: number;
  /** meiste Personen unter einem Kran — über dem Richtwert warnt die Anzeige */ proKran: number;
  heute: KranVariante; variante: KranVariante;
}
export interface ZeitVorschlaege {
  /** Bauende im Gantt */ heute: string;
  reihenfolge?: ReihenfolgeVorschlag; personal?: PersonalVorschlag;
  /** nach dem ersten Lauf angehalten, weil das Rechnen lange dauert */ angehalten?: true;
}

const bauende = (ts: Task[]) => ts.reduce((m, t) => !t.isGroup && t.end > m ? t.end : m, "");
const tageFrueher = (von: string, nach: string) => Math.round((Date.parse(von.slice(0, 10)) - Date.parse(nach.slice(0, 10))) / 864e5);

/** Unter jedem Kran, an dem der Unternehmer arbeitet, so viele Personen mehr */
export function mitMehrPersonal(kraene: Kran[], unternehmer: string, mehr: number): Kran[] {
  return kraene.map(k => k.personal?.some(p => p.unternehmer.trim() === unternehmer)
    ? { ...k, personal: k.personal.map(p => p.unternehmer.trim() === unternehmer ? { ...p, personen: p.personen + mehr } : p) } : k);
}

/** Meiste Personen, die an einem Tag unter einem Kran stehen (geprüft an den Tagen, an denen sich etwas ändert) */
const meistePersonen = (kraene: Kran[]) => Math.max(0, ...kraene.flatMap(k =>
  [k.verfuegbarVon, ...(k.personal ?? []).map(p => p.von), "2000-01-01"].filter((d): d is string => !!d).map(d => kranPersonalTotalAmTag(k, d))));

/** Ein Lauf mit den Einstellungen der Simulation: Tasks nach dem Optimieren — null bei Abbruch oder überschrittenem Zeitlimit */
function rechner(sim: SimProjekt, basis: SimProjekt, signal: AbortSignal) {
  const gruppen = bauablaufReihenfolge(sim), luecken = sim.autoNachfuehren?.luecken ?? true, abBeginn = sim.autoNachfuehren?.abBeginn !== false;
  return async (reihenfolge: OptimierReihenfolge, kraene: Kran[], unternehmer: UnternehmerPersonal[] | undefined): Promise<Task[] | null> => {
    const e = await optimiereImHintergrund({ tasks: basis.tasks, stammdaten: sim.stammdaten ?? LEERE_STAMMDATEN, kalender: sim.kalender ?? LEERER_KALENDER, einheit: sim.zeiteinheit ?? "tage",
      simEinheit: sim.zeiteinheit, kraene, reihenfolge, luecken, optionen: { gruppen, abBeginn, baubeginn: sim.baubeginn, maxUeberstundenMin: sim.maxUeberstundenMin, unternehmer, kranfundament: begriffeVon(sim).kranfundament } }, signal);
    return e && !e.abgebrochen ? e.tasks : null;
  };
}
const frueheste = (laeufe: Map<OptimierReihenfolge, Task[]>) => REIHENFOLGEN.filter(r => laeufe.has(r))
  .reduce<OptimierReihenfolge | null>((b, r) => !b || bauende(laeufe.get(r)!) < bauende(laeufe.get(b)!) ? r : b, null);

export interface Wirkung { reihenfolge: OptimierReihenfolge; ende: string; auslastung: number | null;
  /** Reihenfolgen, die auch beim zweiten Versuch das Zeitlimit überschritten — eine davon könnte schneller sein */ offen?: OptimierReihenfolge[] }
/** Bauende und Auslastung, wie sie im Gantt stehen */
export const standHeute = (sim: SimProjekt): Pick<Wirkung, "ende" | "auslastung"> => ({ ende: bauende(sim.tasks),
  auslastung: durchschnittlicheAuslastung(sim.tasks, sim.kraene ?? [], sim.stammdaten ?? LEERE_STAMMDATEN, sim.kalender ?? LEERER_KALENDER, sim.unternehmerPersonal) });

/** Reihenfolge mit dem frühesten Bauende und was sie bringt (für «Bauablauf erstellen») — null bei Abbruch oder wenn keine fertig wurde */
export async function besteReihenfolge(sim: SimProjekt, basis: SimProjekt, signal: AbortSignal): Promise<Wirkung | null> {
  const rechnen = rechner(sim, basis, signal), laeufe = new Map<OptimierReihenfolge, Task[]>();
  await Promise.all(REIHENFOLGEN.map(async r => { const t = await rechnen(r, sim.kraene ?? [], sim.unternehmerPersonal); if (t) laeufe.set(r, t); }));
  // Ist der Rechner ausgelastet, überschreiten gleichzeitige Läufe das Zeitlimit: die fehlenden nochmals, einer nach dem andern
  const offen: OptimierReihenfolge[] = [];
  for (const r of REIHENFOLGEN) if (!laeufe.has(r) && !signal.aborted) { const t = await rechnen(r, sim.kraene ?? [], sim.unternehmerPersonal); if (t) laeufe.set(r, t); else offen.push(r); }
  const beste = signal.aborted ? null : frueheste(laeufe);
  return beste && { reihenfolge: beste, ...standHeute({ ...sim, tasks: laeufe.get(beste)! }), ...(offen.length ? { offen } : {}) };
}

/** basis = Simulation, mit der die Vorschau rechnet (samt Vorgängern aus der Tragfolge). null, wenn abgebrochen. ungeduldig: nach einem
 *  langsamen ersten Lauf anhalten. */
export async function zeitVorschlaege(sim: SimProjekt, basis: SimProjekt, signal: AbortSignal, ungeduldig = true): Promise<ZeitVorschlaege | null> {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kalender = sim.kalender ?? LEERER_KALENDER, kraene = sim.kraene ?? [];
  const heute = bauende(sim.tasks);
  if (!heute) return { heute };
  const rechnen = rechner(sim, basis, signal);
  const laeufe = new Map<OptimierReihenfolge, Task[]>();
  const beginn = performance.now();
  const erster = await rechnen(REIHENFOLGEN[0], kraene, sim.unternehmerPersonal);
  if (signal.aborted) return null;
  if (ungeduldig && (!erster || performance.now() - beginn > LANGSAM_MS)) return { heute, angehalten: true };
  if (erster) laeufe.set(REIHENFOLGEN[0], erster);
  await Promise.all(REIHENFOLGEN.slice(1).map(async r => { const t = await rechnen(r, kraene, sim.unternehmerPersonal); if (t) laeufe.set(r, t); }));
  if (signal.aborted) return null;

  const beste = frueheste(laeufe);
  if (!beste) return { heute };
  const erg: ZeitVorschlaege = { heute }, besteTasks = laeufe.get(beste)!, besteEnde = bauende(besteTasks);
  if (tageFrueher(heute, besteEnde) >= MIN_TAGE) erg.reihenfolge = { art: "reihenfolge", reihenfolge: beste, ende: besteEnde, tage: tageFrueher(heute, besteEnde),
    auslastung: durchschnittlicheAuslastung(besteTasks, kraene, stammdaten, kalender, sim.unternehmerPersonal) };

  // Engpass beim Personal: je Unternehmer eine Kolonne mehr. Am meisten bringt es dort, wo die andern heute auf ihn warten
  const vergleich = erg.reihenfolge ? besteEnde : heute;
  const variante = (art: KranVariante["art"], k: Kran[], unternehmer: UnternehmerPersonal[] | undefined, tasks: Task[]): KranVariante => ({ art, kraene: k, unternehmer, tasks, ende: bauende(tasks),
    auslastung: durchschnittlicheAuslastung(tasks, k, stammdaten, kalender, unternehmer) ?? 0, wochenUeber: zeitraeumeUeberKapazitaet(kranstundenProKranUndBucket(tasks, k, stammdaten, kalender, "woche").serien).length });
  const kolonnen = groessteKolonnen(sim.tasks, stammdaten);
  // Schon heute mehr Leute, als ein Kran versorgt: keine weiteren vorschlagen, sonst käme nach jedem Übernehmen wieder «noch mehr»
  if (meistePersonen(kraene) > RICHTWERT_PERSONEN_PRO_KRAN) return erg;
  const namen = [...new Set(kraene.flatMap(k => (k.personal ?? []).map(p => p.unternehmer.trim())))].filter(u => kolonnen.has(u));
  const versuche = await Promise.all(namen.map(async u => {
    const mehr = kolonnen.get(u)!, k = mitMehrPersonal(kraene, u, mehr), unternehmer = unternehmerNachziehen(sim.unternehmerPersonal, kraene, k);
    const tasks = await rechnen(beste, k, unternehmer);
    return tasks && { u, mehr, k, unternehmer, tasks, ende: bauende(tasks) };
  }));
  if (signal.aborted) return null;
  const v = versuche.filter(x => !!x).sort((a, b) => a.ende.localeCompare(b.ende) || a.mehr - b.mehr)[0];
  if (v && tageFrueher(vergleich, v.ende) >= MIN_TAGE) erg.personal = { art: "personal", reihenfolge: beste, ende: v.ende, tage: tageFrueher(vergleich, v.ende), unternehmer: v.u, mehr: v.mehr,
    proKran: meistePersonen(v.k), heute: variante("heute", kraene, sim.unternehmerPersonal, besteTasks), variante: variante("kolonne", v.k, v.unternehmer, v.tasks) };
  return erg;
}

export const ueberRichtwert = (p: PersonalVorschlag) => p.proKran > RICHTWERT_PERSONEN_PRO_KRAN;

/** Haken unter «Was soll die App ändern?» (VorschlagLeiste.tsx) */
export interface OptimierWahl { reihenfolge: boolean; personal: boolean; grundlagen: boolean }
/** Der Gewinn mit mehr Personal ist mit der schnelleren Reihenfolge gerechnet: Gibt es beide, gehört zum Personal immer auch die Reihenfolge */
export function wahlUmschalten(wahl: OptimierWahl, art: keyof OptimierWahl, beide: boolean): OptimierWahl {
  const neu = { ...wahl, [art]: !wahl[art] };
  if (beide && art === "personal" && neu.personal) neu.reihenfolge = true;
  if (beide && art === "reihenfolge" && !neu.reihenfolge) neu.personal = false;
  return neu;
}
