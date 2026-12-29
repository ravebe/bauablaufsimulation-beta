// auslastungOptimierenKran.ts — "Auslastung optimieren" (Tab Taskmanager → «Optimieren»): plant die Tasks so, dass das Personal möglichst
// voll arbeitet und das Bauprogramm dadurch möglichst kurz wird — mit und ohne Personal unter dem Kran.
//  - Wer in einem Zeitschritt (½ Stunde) welche Arbeit bekommt, entscheidet der gemeinsame Rechenkern (ablaufKern.ts): Pools je
//    Kran und Unternehmer (Tab Ressourcen → Kräne & Personal), Kolonnen je Gewerk + Unternehmer ohne Pool, Mindestbesetzung,
//    Verstärkung bis zum Doppelten, Kranzeit. Derselbe Kern rechnet den Tagesablauf in Tab AVOR (tagesplan.ts).
//  - Je Task gilt der Arbeitsablauf je Kürzel (schritteFuerTask): Schritte nacheinander, Phasen eines Schritts gleichzeitig.
//  - Vergabe je Zeitschritt: zuerst laufende Tasks, dann neue Tasks nach der gewählten Reihenfolge (kritischer Pfad = längste
//    Restkette über die Nachfolger zuerst), zuletzt Verstärkung; mit lueckenFuellen ziehen untätige Leute eines Kran-Pools Tasks
//    ohne Vorgänger vor.
//  - Ein angefangener Task wird in einem Zug fertig: laufende Tasks bekommen Personal in der Folge ihres Beginns, und ein neuer
//    beginnt erst, wenn die Leute seiner späteren Schritte (z.B. Bewehrung nach der Schalung) rechtzeitig frei werden (startbremse).
//    Sonst schalt der Baumeister überall an, und die Tasks bleiben wochenlang liegen, weil weniger Bewehrer als Schaler da sind.
//  - Arbeitstag = Std./Tag (Tab Ressourcen): ein Tag leistet je Person genau so viele Stunden; was keinen Platz mehr hat, geht am
//    nächsten Tag weiter (eine Arbeit darf sich über mehrere Tage ziehen). Bleibt einem Task am Ende eines Tages höchstens
//    UEBERSTUNDEN_ANTEIL seiner Arbeit, wird er am selben Tag in Überstunden fertig statt einen weiteren Tag zu belegen.
//  - Vorgänger und Wartetage bleiben massgebend, Tasks ohne Vorgänger beginnen frühestens an ihrem bisherigen Start. Start/Ende
//    werden auf die Zeiteinheit der Simulation gerastert.
//  - Musste ein Task auf freies Personal warten, bekommt er zusätzlich den Task als Vorgänger, nach dem diese Leute frei wurden
//    (bisherige Vorgänger bleiben) — so bleibt der neue Ablauf beim Ausrichten der Folge-Tasks erhalten.
//  - Den Ablauf jedes Tages (wer von wann bis wann an welcher Arbeit) merkt sich der Task (Task.tagesArbeit) — Tab AVOR zeigt und
//    rechnet genau diesen Ablauf, solange Termine, Mengen, Stammdaten und Kräne & Personal unverändert sind.
import type { Task, Kran, TagesLauf, GruppenReihenfolge, UnternehmerPersonal } from "../types";
import { rangJeTask, vergleicheRang, gruppenJeTask } from "./gruppenReihenfolge";
import { istGruppe, vorgaengerListe, mitVorgaengern, terminSchluessel } from "../types";
import { STANDARD_BEGRIFFE, enthaeltBegriff } from "./begriffe";
import { istErstNach } from "./ablaufRegeln";
import type { Stammdaten } from "./stammdatenHelpers";
import { dauerBerechnetTask, hatKalkulationsWerte, schritteFuerTask } from "./stammdatenHelpers";
import type { Kalender } from "./kalenderHelpers";
import type { Zeiteinheit, Zeitpunkt } from "./zeitHelpers";
import {
  startZeitpunkt, endZeitpunkt, naechsteArbeitszeit, endeAusArbeitsMinuten, folgeStartZeitpunkt, arbeitsMinutenZwischen,
  vergleicheZeitpunkte, zeitFelder, rasteUhrzeit, MIN_PRO_ARBEITSTAG, ARBEITSBEGINN_MIN, schrittMinuten,
} from "./zeitHelpers";
import { kraeneDesTasks } from "./kranHelpers";
import { tagesArbeitBasis, gueltigeTagesArbeit } from "./avorHelpers";
import { Zeitschritt, vergebeZeitschritt, slotsProTag, kranSchluessel, kolonnenSchluessel, UEBERSTUNDEN_ANTEIL } from "./ablaufKern";
import type { KernPhase, KernAufgabe } from "./ablaufKern";
export { MAX_VERSTAERKUNG, MAX_UEBERZUG, UEBERSTUNDEN_ANTEIL } from "./ablaufKern";
const EPS = 1e-6;
/** So viele Arbeitstage darf ein Task zwischen zwei Schritten voraussichtlich auf Personal warten, damit er trotzdem beginnt */
const WARTEN_ERLAUBT_TAGE = 0.5;

/** Welche Tasks zuerst Personal bekommen, wenn mehrere gleichzeitig möglich sind: "kritischerPfad" = längste Restkette zuerst
 *  (kürzestes Bauprogramm), "startdatum" = frühester aktueller Start zuerst (wenn das Gantt z.B. nach Etappen statt nach Datum
 *  sortiert ist), "gantt" = Reihenfolge im Gantt (geordnetes Arbeiten, z.B. Achse für Achse), "gruppen" = Stufe für Stufe nach
 *  Gruppen und Bauteilart (gruppenReihenfolge.ts, OptimierOptionen.gruppen), bei Gleichstand der kritische Pfad. */
export type OptimierReihenfolge = "kritischerPfad" | "startdatum" | "gantt" | "gruppen";

/** Kranfundament laut Task-Namen (Begriffe des Projekts). Was mit «Erst nach …» nach hinten geschoben wurde (z.B. die Bodenplatte einer Rampe
 *  in der Etappe «Kranfundament»), ist keines: Sonst käme alles, worauf es wartet, vor allen andern Arbeiten. */
export const istKranfundament = (t: Task, begriffe: string[] = STANDARD_BEGRIFFE.kranfundament): boolean => enthaeltBegriff(t.name, begriffe) && !istErstNach(t);

/** Kranfundamente und alles, worauf sie warten: ohne sie steht der Kran nicht — sie bekommen in jeder Reihenfolge zuerst Personal */
export function kranfundamentKette(tasks: Task[], begriffe?: string[]): Set<string> {
  const byId = new Map(tasks.map(t => [t.id, t])), erg = new Set<string>();
  const stapel = tasks.filter(t => !t.isGroup && istKranfundament(t, begriffe)).map(t => t.id);
  while (stapel.length) {
    const t = byId.get(stapel.pop()!);
    if (!t || erg.has(t.id)) continue;
    erg.add(t.id);
    for (const v of vorgaengerListe(t)) stapel.push(v.id);
  }
  return erg;
}

/** Restkette je Task in Tagen: eigene berechnete Dauer + längste Restkette seiner Nachfolger (nur unter den übergebenen Tasks). */
export function restkettenJeTask(zuPlanen: Task[], stammdaten: Stammdaten, einheit: Zeiteinheit): Map<string, number> {
  const ids = new Set(zuPlanen.map(t => t.id));
  const nachfolger = new Map<string, string[]>();
  for (const t of zuPlanen) for (const v of vorgaengerListe(t)) {
    if (ids.has(v.id)) nachfolger.set(v.id, [...(nachfolger.get(v.id) ?? []), t.id]);
  }
  const byId = new Map(zuPlanen.map(t => [t.id, t]));
  const ergebnis = new Map<string, number>();
  const kette = (id: string, besucht: Set<string>): number => {
    const bekannt = ergebnis.get(id);
    if (bekannt !== undefined) return bekannt;
    if (besucht.has(id)) return 0; // Zyklus-Schutz
    besucht.add(id);
    const wert = dauerBerechnetTask(byId.get(id)!, stammdaten, einheit) + Math.max(0, ...(nachfolger.get(id) ?? []).map(n => kette(n, besucht)));
    ergebnis.set(id, wert);
    return wert;
  };
  for (const t of zuPlanen) kette(t.id, new Set());
  return ergebnis;
}

interface PhaseZ extends KernPhase { gesamt: number; letzteLeute: number } // gesamt = Personenstunden der Phase
interface TaskZ {
  t: Task; i: number; gesamt: number; // Personenstunden aller Phasen
  schritte: PhaseZ[][]; schritt: number;
  frueheste: number | null; // Arbeitsminuten, null = Vorgänger noch nicht eingeplant
  erste: number | null; letzte: number; // tatsächliche Arbeit (Arbeitsminuten)
  fertig: boolean; restkette: number;
  fixDauer: number | null; // nur manuell übersteuerte Dauer ohne Leistungswerte: keine Ressourcen, nur Dauer
  ressourcen: Set<string>; ersteRessourcen: Set<string>; // genutzte Pools/Kolonnen (alle bzw. beim ersten Arbeitsschritt)
  laeufe: Map<number, TagesLauf[]>; // Arbeitstag (Index ab Anker) → Ablauf dieses Tages
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Ein Stück Arbeit an den Ablauf des Tages hängen — direkt anschliessende Stücke derselben Arbeit mit gleicher Besetzung zusammen */
function laufAnhaengen(z: TaskZ, tag: number, l: TagesLauf) {
  const liste = z.laeufe.get(tag) ?? [];
  const letzter = [...liste].reverse().find(x => x.pos === l.pos);
  if (letzter && Math.abs(letzter.bis - l.von) < 1e-9 && letzter.leute === l.leute && !!letzter.kran === !!l.kran && letzter.pool === l.pool) {
    letzter.bis = l.bis;
    letzter.ph += l.ph;
  } else liste.push({ ...l });
  z.laeufe.set(tag, liste);
}

/** Nachführen (nachfuehren.ts): nur = nur diese Tasks neu planen — alle übrigen behalten Termine und gespeicherten Ablauf
 *  (Task.tagesArbeit), der Personal, Kolonnen und Kranzeit belegt; untergrenze = diese Tasks beginnen frühestens an ihrem
 *  aktuellen Start, auch wenn ihre Vorgänger früher erlauben würden (von Hand verschoben). gruppen = Reihenfolge «Nach Gruppen». */
/** abBeginn: Tasks ohne Vorgänger beginnen frühestens am Projektbeginn (frühester Start aller Tasks) statt an ihrem bisherigen
 *  Start — wann sie drankommen, bestimmen dann Personal, Kran und Reihenfolge (z.B. «Nach Gruppen»), nicht die zufällige Lage im
 *  Gantt. Von Hand verschobene (untergrenze) beginnen weiterhin frühestens an ihrem Start. */
/*  baubeginn (YYYY-MM-DD, SimProjekt.baubeginn): Projektbeginn — kein geplanter Task beginnt davor; ohne gilt der früheste Start aller
 *  Tasks. Tasks ohne Termine im Gantt werden mitgeplant, wenn sie eine Dauer haben (Menge oder feste Dauer «Berechnet»), ab Baubeginn
 *  bzw. nach ihren Vorgängern; Meilensteine und Platzhalter (ohne Menge und ohne feste Dauer) bleiben, wo sie sind. */
/*  gruppen: Reihenfolge der Gruppen und Bauteilarten — Rang beim Personal nur mit Reihenfolge «Nach Gruppen», Stufen «fest» (streng)
 *  gelten immer. bericht (Ausgabe): Tasks, bei denen «fest» gelockert werden musste, weil Vorgänger/Regeln widersprechen. */
/*  unternehmer: Personal je Unternehmer (SimProjekt.unternehmerPersonal) — Grenze bzw. «wie Leistungsposition», siehe ablaufKern.ts */
export interface OptimierOptionen { nur?: Set<string>; untergrenze?: Set<string>; gruppen?: GruppenReihenfolge; abBeginn?: boolean; baubeginn?: string;
  unternehmer?: UnternehmerPersonal[];
  /** Begriffe.kranfundament des Projekts — fehlt = Standard */ kranfundament?: string[];
  bericht?: { gelockert: string[]; widersprueche?: FestWiderspruch[] };
  /** Höchstens so lange rechnen (ms, Standard ZEITLIMIT_MS) — sonst Abbruch: Tasks unverändert, status.abgebrochen = true. Schützt
   *  die Oberfläche vor dem Einfrieren (z.B. sehr grosses Projekt oder Daten, mit denen ein Task nie Personal bekommt). */
  zeitLimitMs?: number; status?: { abgebrochen?: boolean } }

/** Standard-Zeitlimit von «Auslastung optimieren» (ms) */
export const ZEITLIMIT_MS = 6000;

/** Warum «fest» für einen Task aufgehoben wurde: er wartete auf einen Vorgänger, der wegen «fest» erst nach ihm beginnen darf
 *  (Stufe = stufenTitel, z.B. «Gruppenebene 2»; Werte = Task UG, Vorgänger EG). Ohne Stufe: Vorgänger wartet auf andere Weise. */
export interface FestWiderspruch { taskId: string; vorgaengerId: string; stufe?: string; taskWert?: string; vorgaengerWert?: string }

const ohneTermin = (t: Task) => !t.start || !t.end;
const heuteIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** lueckenFuellen: wäre Personal unter einem Kran sonst untätig, dürfen Tasks ohne Vorgänger früher als an ihrem bisherigen Start
 *  beginnen (frühester bisheriger Start zuerst) — nur mit Leuten aus dem Kran-Pool, nie über dem Personal des Krans. */
export function optimiereMitKranpersonal(tasks: Task[], stammdaten: Stammdaten, kalender: Kalender, einheit: Zeiteinheit, kraene: Kran[],
  reihenfolge: OptimierReihenfolge = "kritischerPfad", lueckenFuellen = false, optionen: OptimierOptionen = {}): Task[] {
  // mit Terminen, oder ohne Termine aber mit Dauer (wird ab Baubeginn eingeplant) — Meilensteine ohne Termine bleiben ohne
  const echte = tasks.map((t, i) => ({ t, i })).filter(({ t, i }) => !t.isGroup && !istGruppe(tasks, i)
    && (!ohneTermin(t) || (!t.meilenstein && hatKalkulationsWerte(t, stammdaten))));
  if (echte.length === 0) return tasks;
  const byId = new Map(tasks.map(t => [t.id, t]));
  const std = stammdaten.arbeitszeitStdProTag;
  const unternehmer = optionen.unternehmer ?? [];
  const kraeneText = kranSchluessel(kraene, unternehmer);

  // Nachführen: der gespeicherte Ablauf der Tasks, die nicht neu geplant werden, belegt Personal, Kolonnen und Kranzeit
  const festJeTag = new Map<string, { phase: KernPhase; kranIds: string[]; lauf: TagesLauf }[]>();
  if (optionen.nur) for (const { t } of echte) {
    if (optionen.nur.has(t.id) || t.tagesArbeit?.kraene !== kraeneText) continue;
    const tage = gueltigeTagesArbeit(t, stammdaten, kalender);
    if (!tage) continue;
    const phasen = new Map(schritteFuerTask(t, stammdaten).flatMap(s => s.phasen).map(p => [p.position, p]));
    const kranIds = kraeneDesTasks(t, kraene);
    for (const [iso, laeufe] of Object.entries(tage)) for (const l of laeufe) {
      const p = phasen.get(l.pos);
      if (!p) continue;
      const phase: KernPhase = { position: p.position, gewerkKey: p.gewerkKey, unternehmer: p.unternehmer, kranpflichtig: p.kranpflichtig,
        kolonne: Math.max(1, p.kolonne), kranAnteil: p.kranAnteil, rest: 0 };
      festJeTag.set(iso, [...(festJeTag.get(iso) ?? []), { phase, kranIds, lauf: l }]);
    }
  }

  // Achse wie in auslastungOptimieren.ts: Arbeitsminuten ab Arbeitsbeginn des frühesten Starts
  // (frühester Start der Tasks mit Terminen bzw. Baubeginn; ganz ohne Termine heute)
  const datiert = echte.filter(({ t }) => !ohneTermin(t)).map(({ t }) => startZeitpunkt(t));
  if (optionen.baubeginn) datiert.push({ datum: optionen.baubeginn, min: ARBEITSBEGINN_MIN });
  const frueh = datiert.length > 0 ? datiert.reduce((a, b) => vergleicheZeitpunkte(a, b) <= 0 ? a : b) : { datum: heuteIso(), min: ARBEITSBEGINN_MIN };
  const anker = naechsteArbeitszeit({ datum: frueh.datum, min: ARBEITSBEGINN_MIN }, kalender);
  const raster = schrittMinuten(einheit);
  const aufRaster = (m: number) => Math.ceil(m / raster - 1e-9) * raster;
  const abRaster = (m: number) => Math.floor(m / raster + 1e-9) * raster;
  const minutenVon = (p: Zeitpunkt) => vergleicheZeitpunkte(p, anker) <= 0 ? 0 : arbeitsMinutenZwischen(anker, p, kalender);
  const startAus = (m: number): Zeitpunkt => {
    const p = m <= 0 ? anker : naechsteArbeitszeit(endeAusArbeitsMinuten(anker, m, kalender), kalender);
    if (einheit === "tage") return { datum: p.datum, min: ARBEITSBEGINN_MIN };
    // Stunden: genau der Zeitpunkt auf der Achse, wie beim Ende (endeAus). Auf volle Stunden gerundet begänne ein Task bei z.B. 8,5 h
    // je Tag bis zu einer halben Stunde vor dem Ende seines Vorgängers (Raster und volle Stunden verschieben sich je Tag um 30 min).
    return einheit === "stunden" ? p : { datum: p.datum, min: rasteUhrzeit(p.min, "start", einheit) };
  };
  const endeAus = (m: number): Zeitpunkt => endeAusArbeitsMinuten(anker, m, kalender);
  const beginnM = optionen.baubeginn ? aufRaster(minutenVon(naechsteArbeitszeit({ datum: optionen.baubeginn, min: ARBEITSBEGINN_MIN }, kalender))) : 0;
  // Zeitschritte wie im Tagesablauf: N je Arbeitstag, je Person Std./Tag ÷ N Stunden Arbeit (auch wenn die Kalender-Arbeitszeit abweicht)
  const N = slotsProTag();
  const SLOT = MIN_PRO_ARBEITSTAG / N;
  const slotStd = std / N;
  const tagCache = new Map<number, string>();
  const tagIso = (tag: number) => {
    let iso = tagCache.get(tag);
    if (!iso) { iso = endeAusArbeitsMinuten(anker, tag * MIN_PRO_ARBEITSTAG + 1, kalender).datum; tagCache.set(tag, iso); }
    return iso;
  };

  // Zustand je planbarem Task
  const zustand = new Map<string, TaskZ>();
  for (const { t, i } of echte) {
    if (t.meilenstein || !hatKalkulationsWerte(t, stammdaten) || (optionen.nur && !optionen.nur.has(t.id))) continue;
    const schritte: PhaseZ[][] = schritteFuerTask(t, stammdaten).map(s => s.phasen.map(p => ({
      position: p.position, gewerkKey: p.gewerkKey, unternehmer: p.unternehmer, kranpflichtig: p.kranpflichtig, kolonne: Math.max(1, p.kolonne),
      kranAnteil: p.kranAnteil, rest: p.personenstunden, gesamt: p.personenstunden, letzteLeute: 0,
    })));
    const fixDauer = schritte.length === 0 ? Math.max(dauerBerechnetTask(t, stammdaten, einheit) * MIN_PRO_ARBEITSTAG, raster) : null;
    const gesamt = schritte.flat().reduce((s, p) => s + p.gesamt, 0);
    zustand.set(t.id, { t, i, gesamt, schritte, schritt: 0, frueheste: null, erste: null, letzte: 0, fertig: false, restkette: 0, fixDauer,
      ressourcen: new Set(), ersteRessourcen: new Set(), laeufe: new Map() });
  }
  if (zustand.size === 0 || !std) return tasks;

  // Kritischer Pfad: Restkette = eigene berechnete Dauer + längste Restkette der Nachfolger
  const ketten = restkettenJeTask([...zustand.values()].map(z => z.t), stammdaten, einheit);
  for (const z of zustand.values()) z.restkette = ketten.get(z.t.id) ?? 0;

  const ergebnis = new Map<string, { start: Zeitpunkt; end: Zeitpunkt }>();
  const ablauf = new Map<string, Record<string, TagesLauf[]>>(); // Task → Datum → Ablauf (Task.tagesArbeit)
  const endeVon = (id: string): Zeitpunkt | null => {
    const r = ergebnis.get(id);
    if (r) return r.end;
    if (zustand.has(id)) return null; // noch nicht eingeplant
    const t = byId.get(id);
    return t?.end ? endZeitpunkt(t) : null;
  };
  // Stufen «fest»: je Stufe und Bereich (Gruppen darüber bzw. bei der Bauteilart alle Gruppen) ein Topf je Rang — ein Task wartet,
  // bis die Töpfe der vorderen Ränge leer (alle fertig) sind, und beginnt nach ihrem letzten Ende. Tasks ohne Wert auf der Stufe
  // (z.B. ausserhalb der Gruppen) sind nicht betroffen. Bereits feststehende Tasks (Nachführen) zählen mit ihrem Ende.
  type Topf = { offen: number; ende: Zeitpunkt | null };
  const toepfe = new Map<string, Map<number, Topf>>(); // Stufe|Bereich → Rang → Topf
  const plaetze = new Map<string, { bereich: string; rang: number }[]>(); // Task → seine Plätze in den festen Stufen
  const festeStufen = (optionen.gruppen?.stufen ?? []).filter(s => s.aktiv && s.streng);
  if (festeStufen.length > 0) {
    const gruppen = gruppenJeTask(tasks);
    const topf = (bereich: string, rang: number) => {
      let m = toepfe.get(bereich);
      if (!m) { m = new Map(); toepfe.set(bereich, m); }
      let t = m.get(rang);
      if (!t) { t = { offen: 0, ende: null }; m.set(rang, t); }
      return t;
    };
    for (const { t } of echte) {
      const g = gruppen.get(t.id);
      const liste: { bereich: string; rang: number }[] = [];
      festeStufen.forEach((s, si) => {
        const wert = s.quelle === "kuerzel" ? t.bauteilKuerzel : g?.get(s.ebene ?? 1);
        if (!wert) return;
        const darueber = [...(g ?? [])].filter(([e]) => s.quelle === "kuerzel" || e < (s.ebene ?? 1)).sort((a, b) => a[0] - b[0]).map(([, n]) => n);
        const i = s.werte.indexOf(wert);
        liste.push({ bereich: `${si}|${darueber.join("\u0001")}`, rang: i < 0 ? s.werte.length : i });
      });
      if (liste.length === 0) continue;
      if (zustand.has(t.id)) { plaetze.set(t.id, liste); for (const p of liste) topf(p.bereich, p.rang).offen++; }
      else if (hatKalkulationsWerte(t, stammdaten) && !t.meilenstein && t.end) for (const p of liste) {
        const tp = topf(p.bereich, p.rang), e = endZeitpunkt(t);
        if (!tp.ende || vergleicheZeitpunkte(e, tp.ende) > 0) tp.ende = e;
      }
    }
  }
  const gelockert = new Set<string>(); // «fest» aufgehoben (Widerspruch mit Vorgängern/Regeln), siehe unten
  /** Frühester Start, sobald alle Vorgänger eingeplant sind (sonst null). */
  const fruehesteVon = (z: TaskZ): number | null => {
    let f: Zeitpunkt | null = null;
    for (const v of vorgaengerListe(z.t)) {
      if (zustand.has(v.id) && !ergebnis.has(v.id)) return null;
      const e = endeVon(v.id);
      if (!e) continue;
      const fs = folgeStartZeitpunkt(e, v.lagDays, kalender);
      if (!f || vergleicheZeitpunkte(fs, f) > 0) f = fs;
    }
    // feste Stufen: alle vorderen Ränge im selben Bereich fertig?
    if (!gelockert.has(z.t.id)) for (const p of plaetze.get(z.t.id) ?? []) {
      for (const [rang, tp] of toepfe.get(p.bereich) ?? []) {
        if (rang >= p.rang) continue;
        if (tp.offen > 0) return null;
        if (!tp.ende) continue;
        const fs = folgeStartZeitpunkt(tp.ende, 0, kalender);
        if (!f || vergleicheZeitpunkte(fs, f) > 0) f = fs;
      }
    }
    const eigen = ohneTermin(z.t) ? null : naechsteArbeitszeit(startZeitpunkt(z.t), kalender);
    // von Hand verschoben (Nachführen): frühestens am eigenen Start, auch wenn die Vorgänger früher erlauben würden
    if (f && eigen && optionen.untergrenze?.has(z.t.id) && vergleicheZeitpunkte(eigen, f) > 0) f = eigen;
    // ohne Vorgänger: ab Projektbeginn (abBeginn, ohne Termine immer) oder frühestens am bisherigen Start; nie vor dem Baubeginn
    if (!f && (!eigen || (optionen.abBeginn && !optionen.untergrenze?.has(z.t.id)))) return beginnM;
    return Math.max(beginnM, aufRaster(minutenVon(f ?? eigen!)));
  };
  let vorgaengerGeaendert = true; // frühester Start nur neu prüfen, wenn seit dem letzten Mal ein Task eingeplant wurde
  const freigaben = new Map<string, { id: string; end: Zeitpunkt }[]>(); // Pool/Kolonne → Tasks, die damit fertig wurden
  const zusatzVorgaenger = new Map<string, string>();
  const abschliessen = (z: TaskZ, von: number, bis: number) => {
    z.fertig = true;
    vorgaengerGeaendert = true;
    const startM = abRaster(von);
    const r = { start: startAus(startM), end: endeAus(Math.max(aufRaster(bis), startM + raster)) };
    ergebnis.set(z.t.id, r);
    for (const p of plaetze.get(z.t.id) ?? []) {
      const tp = toepfe.get(p.bereich)!.get(p.rang)!;
      tp.offen--;
      if (!tp.ende || vergleicheZeitpunkte(r.end, tp.ende) > 0) tp.ende = r.end;
    }
    if (z.laeufe.size > 0) {
      const tage: Record<string, TagesLauf[]> = {};
      for (const [tag, liste] of [...z.laeufe].sort((a, b) => a[0] - b[0])) {
        tage[tagIso(tag)] = liste.map(l => ({ pos: l.pos, von: r4(l.von), bis: r4(l.bis), leute: l.leute, ph: r4(l.ph), ...(l.kran ? { kran: true } : {}), ...(l.pool && (z.t.kraene?.length ?? 0) > 1 ? { pool: l.pool } : {}) }));
      }
      ablauf.set(z.t.id, tage);
    }
    for (const key of z.ressourcen) freigaben.set(key, [...(freigaben.get(key) ?? []), { id: z.t.id, end: r.end }]);
    // auf Personal gewartet → Vorgänger = zuletzt mit denselben Leuten fertig gewordener Task, der vor diesem Start endet
    if (z.frueheste === null || z.erste === null || z.erste <= z.frueheste + EPS) return;
    // nur nötig, wenn der Task im Gantt (gerastert) wirklich später beginnt, als seine Vorgänger erlauben
    if (vergleicheZeitpunkte(r.start, startAus(z.frueheste)) <= 0) return;
    const bisher = new Set(vorgaengerListe(z.t).map(v => v.id));
    let bester: { id: string; end: Zeitpunkt } | null = null;
    for (const key of z.ersteRessourcen) for (const f of freigaben.get(key) ?? []) {
      if (f.id === z.t.id || bisher.has(f.id)) continue;
      if (vergleicheZeitpunkte(folgeStartZeitpunkt(f.end, 0, kalender), r.start) > 0) continue;
      if (!bester || vergleicheZeitpunkte(f.end, bester.end) > 0) bester = f;
    }
    if (bester) zusatzVorgaenger.set(z.t.id, bester.id);
  };

  const offen = [...zustand.values()];
  const rang = reihenfolge === "gruppen" && optionen.gruppen ? rangJeTask(tasks, optionen.gruppen) : null;
  const nachReihenfolge = reihenfolge === "gantt"
    ? (a: TaskZ, b: TaskZ) => a.i - b.i
    : rang
    ? (a: TaskZ, b: TaskZ) => vergleicheRang(rang.get(a.t.id), rang.get(b.t.id)) || b.restkette - a.restkette
      || vergleicheZeitpunkte(startZeitpunkt(a.t), startZeitpunkt(b.t)) || a.i - b.i
    : reihenfolge === "startdatum"
    ? (a: TaskZ, b: TaskZ) => vergleicheZeitpunkte(startZeitpunkt(a.t), startZeitpunkt(b.t)) || a.i - b.i
    : (a: TaskZ, b: TaskZ) => b.restkette - a.restkette || vergleicheZeitpunkte(startZeitpunkt(a.t), startZeitpunkt(b.t)) || a.i - b.i;
  const zuerst = kranfundamentKette([...zustand.values()].map(z => z.t), optionen.kranfundament);
  const prio = (a: TaskZ, b: TaskZ) => Number(zuerst.has(b.t.id)) - Number(zuerst.has(a.t.id)) || nachReihenfolge(a, b);
  const aufgabe = (z: TaskZ): KernAufgabe<TaskZ> => ({ ref: z, phasen: z.schritte[z.schritt], kranIds: kraeneDesTasks(z.t, kraene) });
  /** Wer eine Arbeit an diesem Tag leisten kann: Pools unter den Kränen des Tasks, sonst die Kolonne (leer = ohne Grenze oder heute
   *  niemand da). Gilt den ganzen Tag, darum je Tag gemerkt. */
  const leuteHeute = { iso: "", je: new Map<PhaseZ, { key: string; anzahl: number }[]>() };
  const leuteFuer = (zs: Zeitschritt<TaskZ>, iso: string, z: TaskZ, p: PhaseZ): { key: string; anzahl: number }[] => {
    if (leuteHeute.iso !== iso) { leuteHeute.iso = iso; leuteHeute.je.clear(); }
    let erg = leuteHeute.je.get(p);
    if (erg) return erg;
    const pools = zs.poolsDer(p, kraeneDesTasks(z.t, kraene)).map(x => ({ key: x.key, anzahl: zs.poolGroesseVon(x.key) }));
    erg = zs.istUnbegrenzt(p.unternehmer) ? [] : (pools.length ? pools : [{ key: kolonnenSchluessel(p.gewerkKey, p.unternehmer), anzahl: p.kolonne }])
      .map(x => ({ key: x.key, anzahl: Math.min(x.anzahl, zs.grenzeVon(p.unternehmer)) })).filter(x => x.anzahl > 0);
    leuteHeute.je.set(p, erg);
    return erg;
  };
  /** Prüfung, ob ein neuer Task jetzt beginnen darf: Die Arbeit, die bei den Leuten seiner späteren Schritte schon ansteht (Rückstau in
   *  Zeitschritten), muss erledigt sein, bis er so weit ist. Ohne Rückstau darf er immer beginnen, der Bau bleibt also nie stehen. */
  const startbremse = (zs: Zeitschritt<TaskZ>, iso: string, laufend: TaskZ[]) => {
    const rueckstau = new Map<string, number>();
    const einreihen = (z: TaskZ) => {
      for (const p of z.schritte.flat()) {
        if (p.rest <= EPS) continue;
        const wer = leuteFuer(zs, iso, z, p);
        for (const x of wer) rueckstau.set(x.key, (rueckstau.get(x.key) ?? 0) + p.rest / (x.anzahl * slotStd) / wer.length);
      }
    };
    laufend.forEach(einreihen);
    return (z: TaskZ): boolean => {
      const sofort = z.schritte[0].flatMap(p => leuteFuer(zs, iso, z, p).map(x => x.key));
      if (!zuerst.has(z.t.id)) {
        let bisDahin = WARTEN_ERLAUBT_TAGE * N;
        for (const [i, schritt] of z.schritte.entries()) {
          if (i > 0) for (const p of schritt) {
            const andere = leuteFuer(zs, iso, z, p).filter(x => !sofort.includes(x.key));
            if (andere.length && Math.min(...andere.map(x => rueckstau.get(x.key) ?? 0)) > bisDahin + EPS) return false;
          }
          bisDahin += Math.max(0, ...schritt.map(p => p.rest / (p.kolonne * slotStd)));
        }
      }
      if (sofort.length) einreihen(z); // kann heute beginnen → zählt für die nächsten mit
      return true;
    };
  };
  const maxSlots = 60 * 260 * N; // Schutz: 60 Jahre
  let slot = 0;

  let anzahlOffen = offen.length;
  const zeitBeginn = performance.now(), zeitLimit = optionen.zeitLimitMs ?? ZEITLIMIT_MS;
  let schleifen = 0;
  while (anzahlOffen > 0 && slot < maxSlots) {
    // Zeitlimit: lieber abbrechen und nichts ändern als die Oberfläche einfrieren
    if ((++schleifen & 255) === 0 && performance.now() - zeitBeginn > zeitLimit) {
      if (optionen.status) optionen.status.abgebrochen = true;
      return tasks;
    }
    anzahlOffen = offen.reduce((n, z) => n + (z.fertig ? 0 : 1), 0);
    if (anzahlOffen === 0) break;
    // Vorgänger erledigt → frühester Start bekannt; Tasks ohne Ressourcen (nur Dauer) gleich einplanen
    while (vorgaengerGeaendert) {
      vorgaengerGeaendert = false;
      for (const z of offen) {
        if (z.fertig || z.frueheste !== null) continue;
        const f = fruehesteVon(z);
        if (f === null) continue;
        z.frueheste = f;
        if (z.fixDauer !== null) abschliessen(z, f, f + z.fixDauer);
      }
    }
    // angefangene zuerst fertig machen: Kranfundamente, dann in der Folge ihres Beginns
    const laufend = offen.filter(z => !z.fertig && z.erste !== null)
      .sort((a, b) => Number(zuerst.has(b.t.id)) - Number(zuerst.has(a.t.id)) || a.erste! - b.erste! || prio(a, b));
    const t0 = slot * SLOT;
    const bereit = offen.filter(z => !z.fertig && z.erste === null && z.frueheste !== null && z.frueheste <= t0 + EPS).sort(prio);
    // Lückenfüller: Tasks ohne Vorgänger, deren bisheriger Start noch kommt (frühester zuerst)
    const fueller = lueckenFuellen && t0 + EPS >= beginnM // nie vor dem Baubeginn
      ? offen.filter(z => !z.fertig && z.erste === null && z.frueheste !== null && z.frueheste > t0 + EPS && vorgaengerListe(z.t).length === 0)
        .sort((a, b) => a.frueheste! - b.frueheste! || a.i - b.i)
      : [];
    if (laufend.length === 0 && bereit.length === 0 && fueller.length === 0) {
      // nichts zu tun: zum nächsten frühesten Start springen
      const naechster = Math.min(...offen.filter(z => !z.fertig && z.frueheste !== null).map(z => z.frueheste!));
      if (!isFinite(naechster)) {
        // alle warten aufeinander: widersprechen sich «fest» und Vorgänger/Regeln, für die Wartenden «fest» aufheben (und melden)
        const wartend = offen.filter(z => !z.fertig && z.frueheste === null && !gelockert.has(z.t.id) && plaetze.has(z.t.id));
        if (wartend.length > 0) {
          for (const z of wartend) {
            gelockert.add(z.t.id); optionen.bericht?.gelockert.push(z.t.name);
            if (optionen.bericht?.widersprueche) {
              // Ursache: ein noch nicht eingeplanter Vorgänger, der in einer festen Stufe hinter diesem Task steht
              const offeneV = vorgaengerListe(z.t).map(v => v.id).filter(id => zustand.has(id) && !ergebnis.has(id));
              let w: FestWiderspruch | null = null;
              for (const vid of offeneV) for (const pv of plaetze.get(vid) ?? []) for (const pz of plaetze.get(z.t.id) ?? []) {
                if (w || pv.bereich !== pz.bereich || pv.rang <= pz.rang) continue;
                const s = festeStufen[Number(pv.bereich.split("|")[0])];
                w = { taskId: z.t.id, vorgaengerId: vid, stufe: s.quelle === "kuerzel" ? "Bauteilart" : `Gruppenebene ${s.ebene ?? 1}`,
                  taskWert: s.werte[pz.rang], vorgaengerWert: s.werte[pv.rang] };
              }
              if (!w && offeneV.length > 0) w = { taskId: z.t.id, vorgaengerId: offeneV[0] };
              if (w) optionen.bericht.widersprueche.push(w);
            }
          }
          vorgaengerGeaendert = true;
          continue;
        }
        break; // nur noch Tasks mit uneingeplanten Vorgängern (Zyklus) — unverändert lassen
      }
      slot = Math.max(slot + 1, Math.floor(naechster / SLOT + EPS));
      continue;
    }

    const tag = Math.floor(slot / N);
    const s = slot - tag * N; // Zeitschritt im Tag
    const iso = tagIso(tag);
    const zs = new Zeitschritt<TaskZ>(iso, kraene, slotStd, true, unternehmer);
    for (const f of festJeTag.get(iso) ?? []) {
      const ueberlappung = Math.min((s + 1) * slotStd, f.lauf.bis) - Math.max(s * slotStd, f.lauf.von);
      if (ueberlappung > EPS) zs.vorbelegen(f.phase, f.kranIds, f.lauf.leute, ueberlappung / slotStd, f.lauf.pool);
    }
    const darfBeginnen = startbremse(zs, iso, laufend);
    const vergabe = vergebeZeitschritt(zs, [...laufend, ...bereit.filter(darfBeginnen)].map(aufgabe), fueller.filter(darfBeginnen).map(aufgabe));

    // Arbeit leisten
    for (const v of vergabe) {
      const p = v.p as PhaseZ, z = v.ref;
      const arbeit = Math.min(p.rest, v.leute * slotStd);
      p.rest -= arbeit;
      p.letzteLeute = v.leute;
      const anteil = arbeit / (v.leute * slotStd);
      laufAnhaengen(z, tag, { pos: p.position, von: s * slotStd, bis: (s + anteil) * slotStd, leute: v.leute, ph: arbeit, ...(v.kranBegrenzt ? { kran: true } : {}), ...(v.ausPool && v.kranId ? { pool: v.kranId } : {}) });
      if (z.erste === null) z.erste = t0;
      z.ressourcen.add(v.ressource);
      if (z.erste === t0) z.ersteRessourcen.add(v.ressource);
      z.letzte = Math.max(z.letzte, t0 + anteil * SLOT);
    }
    for (const z of new Set(vergabe.map(v => v.ref))) {
      while (z.schritt < z.schritte.length && z.schritte[z.schritt].every(p => p.rest <= EPS)) z.schritt++;
      if (z.schritt >= z.schritte.length) abschliessen(z, z.erste!, z.letzte);
    }
    // Tagesende: bleibt einem laufenden Task nur noch wenig Arbeit, wird er heute in Überstunden fertig (statt einen Tag mehr) —
    // seine restlichen Arbeiten nach Arbeitsende, mit der zuletzt eingesetzten Besetzung. Nur Arbeiten, die heute schon laufen:
    // eine neue Leistungsposition (z.B. Beton nach der Bewehrung) beginnt nie nach Arbeitsende, sondern am nächsten Tag.
    if (s === N - 1) {
      for (const z of offen) {
        if (z.fertig || z.erste === null || z.gesamt <= EPS) continue;
        const offenePhasen = z.schritte.flat().filter(p => p.rest > EPS);
        if (offenePhasen.some(p => p.letzteLeute === 0)) continue; // noch nicht begonnen → nächster Tag
        const rest = offenePhasen.reduce((sum, p) => sum + p.rest, 0);
        if (rest > UEBERSTUNDEN_ANTEIL * z.gesamt + EPS) continue;
        let ab = std;
        for (let i = z.schritt; i < z.schritte.length; i++) {
          let ende = ab;
          for (const p of z.schritte[i]) {
            if (p.rest <= EPS) continue;
            const leute = p.letzteLeute || p.kolonne;
            const bis = ab + p.rest / leute;
            laufAnhaengen(z, tag, { pos: p.position, von: ab, bis, leute, ph: p.rest, ...(p.kranPool ? { pool: p.kranPool } : {}) });
            p.rest = 0;
            ende = Math.max(ende, bis);
          }
          ab = ende;
        }
        z.schritt = z.schritte.length;
        z.letzte = Math.max(z.letzte, (tag + 1) * MIN_PRO_ARBEITSTAG);
        abschliessen(z, z.erste, z.letzte);
      }
    }
    slot++;
  }

  return tasks.map(t => {
    const r = ergebnis.get(t.id);
    if (!r) return t;
    const neu: Task = { ...t, ...zeitFelder(r.start, r.end) };
    const tage = ablauf.get(t.id);
    if (tage) neu.tagesArbeit = { termin: terminSchluessel(neu), basis: tagesArbeitBasis(neu, stammdaten), kraene: kraeneText, tage };
    else delete neu.tagesArbeit;
    const zusatz = zusatzVorgaenger.get(t.id);
    return zusatz ? mitVorgaengern(neu, [...vorgaengerListe(t), { id: zusatz, lagDays: 0 }]) : neu;
  });
}
