// tragfolge.ts — «Auslastung optimieren»: was eine Decke trägt, kommt vor ihr. Aus der Lage der Bauteile im Modell (umschliessende Quader
// des Viewers) ergibt sich, welche Stützen und Wände unter welcher Decke enden. Fehlt die Verknüpfung (z.B. weil die Stütze in einer
// anderen Etappe steckt als die Decke über ihr), wird der Task der Stütze automatischer Vorgänger der Decke. Braucht keine bestimmte
// Gliederung und keine Attribute: Decken erkennt die App am Begriff «Platten», nicht tragende Bauteile am Begriff «Nicht tragend»
// (Tab Bauablauf → Begriffe im Modell, begriffe.ts).
// Umgekehrt beginnt alles, was auf einer Decke oder Bodenplatte steht, erst nach ihr (deckenDarunter): Wände und Stützen, aber auch Brüstungen,
// Dachaufbauten und andere niedrige oder nicht tragende Bauteile. Die Ablaufregeln vergleichen dafür nur die Gruppen: sie übersehen die Decke
// der Nachbaretappe und stellen, was auf der Decke steht, vor sie, wenn beides im selben Geschoss geführt wird (regelAusnahmenSetzen).
import type { Task } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern, MAX_VORGAENGER } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { Grundriss } from "./sammelAufteilen";
import { stehtDarauf } from "./sammelAufteilen";
import { startZeitpunkt, endZeitpunkt, vergleicheZeitpunkte } from "./zeitHelpers";
import { bleibtStehen } from "./ablaufRegeln";
import { plattenKuerzel } from "./vorbereiten";
import { STANDARD_BEGRIFFE, enthaeltBegriff } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";

/** Tragende Bauteile sind mindestens so hoch (Meter) — Unterlagsplatten, Dorne, Brüstungen und Einlagen nicht */
const MIN_HOEHE = 1.5;
/** So weit darf ein tragendes Bauteil unter der Decke enden (Meter), z.B. Fuge oder Auflager */
const FUGE = 0.3;

/** Liegt ein Bauteil im Grundriss mehrerer Decken, gilt die nächste nur, wenn es deutlich näher bei ihrer Mitte liegt als bei der zweiten */
const DEUTLICH = 0.75;
/** Teile eines Tasks gehören zum selben Geschoss, wenn ihre Höhenlage höchstens so weit vom Mittelwert des Tasks abweicht (Meter) */
const GLEICHES_GESCHOSS = 1.5;

/** Ein Bauteil und die Decke oder Bodenplatte, auf der es steht (Task-IDs) */
export interface StehtAuf { task: string; decke: string; /** Bauteile des Tasks, die auf ihr stehen (nur bei zuFrueh) */ guids?: string[] }
export interface Tragfolge { tasks: Task[]; decken: number; /** neue Verknüpfungen, paare und stehtAuf zusammen */ verknuepfungen: number; paare: { decke: string; traeger: string }[];
  /** Tasks, die neu auf die Decke unter ihnen warten */ stehtAuf: StehtAuf[];
  /** Tasks, die nach den heutigen Terminen beginnen, bevor die Decke unter ihnen fertig ist */ zuFrueh: StehtAuf[];
  /** Tasks, deren tragende Bauteile über mehrere Geschosse verteilt sind (z.B. falsches Geschoss im Modell) — auf sie wartet keine Decke */ gemischt: string[];
  /** Bauteile, deren Lage der Viewer nicht liefert (Modell nicht oder nicht fertig geladen) — sie wurden nicht geprüft */ ohneLage?: { fehlt: number; von: number };
  /** Tasks mit Bauteilen, die in einem anderen Geschoss liegen als die übrigen des Tasks (verstreuteTasks) — nur ein Hinweis */ verstreut?: Verstreut[] }
export interface Verstreut { id: string; /** so viele Bauteile liegen in einem anderen Geschoss */ ausserhalb: number }

/** Einzelne Bauteile ohne Lage sind normal; fehlen mehr als 5 %, ist die Prüfung lückenhaft */
export const lageLueckenhaft = (t: Tragfolge | null | undefined): boolean => !!t?.ohneLage && t.ohneLage.fehlt > t.ohneLage.von * 0.05;

const median = (w: number[]) => [...w].sort((a, b) => a - b)[Math.floor(w.length / 2)];

/** Bauteile, die eine Decke mitträgt, stehen in ihrem Grundriss und enden an ihr. Bei schräg liegenden Gebäuden überlappen sich die Quader
 *  der Decken; dann zählt die, bei deren Mitte das Bauteil deutlich am nächsten liegt. Ist es nicht deutlich, reicht es, wenn eine der
 *  möglichen Decken schon wartet (gesichert) — sonst wird die nächste genommen. So wartet keine Decke auf die Stützen der Nachbaretappe.
 *  Nur Bauteile auf der Höhe, auf der die meisten des Tasks enden, zählen; liegt nicht die Mehrheit auf einer Höhe, ist der Task gemischt. */
export function tragendeTasks(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE,
  gesichert: (decke: string, traeger: string) => boolean = () => false, ohne: Set<string> = new Set(), gemischt: string[] = []): Map<string, Set<string>> {
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b)), erg = new Map<string, Set<string>>();
  if (!platten.size) return erg;
  const bezeichnung = new Map(stammdaten.gewerke.flatMap(g => g.raten.map(r => [r.kuerzel, r.bezeichnung] as const)));
  const echte = tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i) && !bleibtStehen(t) && t.objektGuids.length > 0);
  const istPlatte = (t: Task) => !!t.bauteilKuerzel && platten.has(t.bauteilKuerzel);
  const decken = echte.filter(istPlatte).flatMap(t => t.objektGuids.flatMap(g => { const r = boxen.get(g); return r ? [{ id: t.id, r }] : []; }));
  for (const t of echte) {
    if (istPlatte(t) || ohne.has(t.id) || enthaeltBegriff(`${t.name} ${bezeichnung.get(t.bauteilKuerzel ?? "") ?? ""}`, b.nichtTragend)) continue;
    const teile = t.objektGuids.flatMap(g => { const s = boxen.get(g); return s && s.z2 - s.z1 >= MIN_HOEHE ? [s] : []; });
    if (!teile.length) continue;
    const hoehe = median(teile.map(s => s.z2)), imGeschoss = teile.filter(s => Math.abs(s.z2 - hoehe) <= GLEICHES_GESCHOSS);
    if (imGeschoss.length <= teile.length / 2) { gemischt.push(t.id); continue; }
    for (const s of imGeschoss) {
      const x = (s.x1 + s.x2) / 2, y = (s.y1 + s.y2) / 2;
      const nah = new Map<string, number>(); // Decke → Abstand von ihrer Mitte (0) bis zum Rand ihres Grundrisses (1)
      for (const { id, r } of decken) {
        if (s.z2 < r.z1 - FUGE || s.z2 > r.z2 + 0.05 || s.z1 > r.z1 - MIN_HOEHE / 2 || x < r.x1 || x > r.x2 || y < r.y1 || y > r.y2) continue;
        const d = Math.hypot((2 * x - r.x1 - r.x2) / (r.x2 - r.x1 || 1), (2 * y - r.y1 - r.y2) / (r.y2 - r.y1 || 1));
        nah.set(id, Math.min(d, nah.get(id) ?? Infinity));
      }
      const [erste, zweite] = [...nah].sort((a, b) => a[1] - b[1]);
      if (!erste || (zweite && erste[1] > DEUTLICH * zweite[1] && [...nah.keys()].some(id => gesichert(id, t.id)))) continue;
      const m = erg.get(erste[0]);
      if (m) m.add(t.id); else erg.set(erste[0], new Set([t.id]));
    }
  }
  return erg;
}

/** Task → Decken und Bodenplatten, auf denen seine Bauteile stehen: Das Bauteil beginnt an ihrer Oberkante und seine Mitte liegt in
 *  ihrem Grundriss. Für niedrige und nicht tragende gilt stehtDarauf; bei Tasks mit hohen tragenden Bauteilen zählen nur diese. Fundamente nie. Bei überlappenden Quadern gilt dasselbe wie oben: die deutlich nächste, sonst reicht eine schon gesicherte.
 *  ohne: Nachzügler, auf sie wartet niemand (z.B. die Decke der Kranaussparung). */
export function deckenDarunter(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE,
  gesichert: (task: string, decke: string) => boolean = () => false, ohne: Set<string> = new Set(), bauteile?: Map<string, string[]>): Map<string, Set<string>> {
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b)), erg = new Map<string, Set<string>>();
  if (!platten.size) return erg;
  const bezeichnung = new Map(stammdaten.gewerke.flatMap(g => g.raten.map(r => [r.kuerzel, r.bezeichnung] as const)));
  const echte = tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i) && !bleibtStehen(t) && t.objektGuids.length > 0);
  const istPlatte = (t: Task) => !!t.bauteilKuerzel && platten.has(t.bauteilKuerzel);
  const decken = echte.filter(t => istPlatte(t) && !ohne.has(t.id)).flatMap(t => t.objektGuids.flatMap(g => { const r = boxen.get(g); return r ? [{ id: t.id, r }] : []; }));
  for (const t of echte) {
    const text = `${t.name} ${bezeichnung.get(t.bauteilKuerzel ?? "") ?? ""}`;
    if (istPlatte(t) || enthaeltBegriff(text, b.fundamente)) continue;
    const alle = t.objektGuids.flatMap(guid => { const s = boxen.get(guid); return s ? [{ ...s, guid }] : []; });
    const hohe = enthaeltBegriff(text, b.nichtTragend) ? [] : alle.filter(s => s.z2 - s.z1 >= MIN_HOEHE), teile = hohe.length ? hohe : alle;
    if (!teile.length) continue;
    const hoehe = median(teile.map(s => s.z1)), imGeschoss = teile.filter(s => Math.abs(s.z1 - hoehe) <= GLEICHES_GESCHOSS);
    if (imGeschoss.length <= teile.length / 2) continue; // über mehrere Geschosse verteilt
    for (const s of imGeschoss) {
      const x = (s.x1 + s.x2) / 2, y = (s.y1 + s.y2) / 2;
      const nah = new Map<string, number>();
      for (const { id, r } of decken) {
        if (hohe.length ? s.z1 < r.z1 - 0.05 || Math.abs(s.z1 - r.z2) > FUGE || x < r.x1 || x > r.x2 || y < r.y1 || y > r.y2 : !stehtDarauf(s, r)) continue;
        const d = Math.hypot((2 * x - r.x1 - r.x2) / (r.x2 - r.x1 || 1), (2 * y - r.y1 - r.y2) / (r.y2 - r.y1 || 1));
        nah.set(id, Math.min(d, nah.get(id) ?? Infinity));
      }
      const [erste, zweite] = [...nah].sort((a, b) => a[1] - b[1]);
      if (!erste || (zweite && erste[1] > DEUTLICH * zweite[1] && [...nah.keys()].some(id => gesichert(t.id, id)))) continue;
      if (bauteile) { const k = `${t.id}|${erste[0]}`; bauteile.set(k, [...(bauteile.get(k) ?? []), s.guid]); }
      const m = erg.get(t.id);
      if (m) m.add(erste[0]); else erg.set(t.id, new Set([erste[0]]));
    }
  }
  return erg;
}

/** Je Decke merken, welche Tasks auf ihr oder höher stehen (Task.regelAusnahmen): Eine Regel wie «Decke nach Wänden und Stützen» in derselben
 *  Gruppe gilt für sie nicht. Ein Task, von dem auch nur ein Teil unter der Decke beginnt, bleibt bei der Regel. Bauteile ohne bekannte Lage
 *  ändern nichts. Ändert sich nichts, kommt dasselbe tasks-Array zurück. */
export function regelAusnahmenSetzen(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE): Task[] {
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b)), darunter = deckenDarunter(tasks, stammdaten, boxen, b);
  const unten = new Map(tasks.filter(t => darunter.has(t.id)).flatMap(t => {
    const l = t.objektGuids.map(g => boxen.get(g)?.z1);
    return l.every(z => z !== undefined) ? [[t.id, l.reduce((m, z) => Math.min(m, z!), Infinity)!] as const] : [];
  }));
  let geaendert = false;
  const erg = tasks.map(t => {
    if (!t.bauteilKuerzel || !platten.has(t.bauteilKuerzel)) return t;
    const r = t.objektGuids.map(g => boxen.get(g));
    if (!r.length || r.some(x => !x)) return t;
    const z1 = Math.max(...r.map(x => x!.z1)), z2 = Math.max(...r.map(x => x!.z2));
    const neu = [...unten].filter(([id, z]) => z >= z2 - FUGE || (darunter.get(id)!.has(t.id) && z >= z1 - 0.05)).map(([id]) => id).sort();
    if (neu.join() === (t.regelAusnahmen ?? []).join()) return t;
    geaendert = true;
    return { ...t, regelAusnahmen: neu.length ? neu : undefined };
  });
  return geaendert ? erg : tasks;
}

/** Erst ab diesem Anteil gilt ein Task als verstreut: ein einzelnes verirrtes unter vielen Bauteilen ändert am Ablauf nichts */
const MIN_ANTEIL = 0.05;
/** Ist mehr als dieser Anteil der Tasks verstreut, sind die Tasks nicht nach Geschossen gegliedert — dann ist es Absicht und kein Fehler */
const ABSICHT = 0.25;

/** Tasks, bei denen ein Teil der Bauteile in einem anderen Geschoss liegt als der Rest, meiste zuerst. Ein anderes Geschoss heisst: Zwischen
 *  dem Bauteil und dem mittleren Bauteil des Tasks liegt eine Decke. So zählen hohe Räume, Terrain und versetzte Bauteile im selben Geschoss
 *  nicht, und es braucht weder Geschossnamen noch eine übliche Geschosshöhe. ohne: Nachzügler, sie gehen oft absichtlich durch alle Geschosse. */
export function verstreuteTasks(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE, ohne: Set<string> = new Set()): Verstreut[] {
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b));
  const bezeichnung = new Map(stammdaten.gewerke.flatMap(g => g.raten.map(r => [r.kuerzel, r.bezeichnung] as const)));
  const echte = tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i) && !bleibtStehen(t) && t.objektGuids.length > 0);
  const lage = (t: Task) => t.objektGuids.flatMap(g => boxen.get(g) ?? []);
  const decken = echte.filter(t => !!t.bauteilKuerzel && platten.has(t.bauteilKuerzel)).flatMap(lage);
  if (!decken.length) return [];
  const mitte = (r: Grundriss) => (r.z1 + r.z2) / 2;
  const deckeDazwischen = (s: Grundriss, bezug: Grundriss) => {
    if (Math.abs(mitte(s) - mitte(bezug)) < MIN_HOEHE) return false;
    const [unten, oben] = mitte(s) < mitte(bezug) ? [s, bezug] : [bezug, s], x = (s.x1 + s.x2) / 2, y = (s.y1 + s.y2) / 2;
    return decken.some(d => x >= d.x1 && x <= d.x2 && y >= d.y1 && y <= d.y2
      && mitte(unten) < d.z1 && unten.z2 <= d.z2 + 0.05 && mitte(oben) > d.z2 && oben.z1 >= d.z1 - 0.05);
  };
  const erg: Verstreut[] = [];
  let geprueft = 0;
  for (const t of echte) {
    if (ohne.has(t.id) || enthaeltBegriff(`${t.name} ${bezeichnung.get(t.bauteilKuerzel ?? "") ?? ""}`, b.nichtTragend)) continue;
    const teile = lage(t).sort((p, q) => mitte(p) - mitte(q));
    if (teile.length < 2) continue;
    geprueft++;
    const bezug = teile[Math.floor(teile.length / 2)], ausserhalb = teile.filter(s => deckeDazwischen(s, bezug)).length;
    if (ausserhalb > 0 && ausserhalb >= teile.length * MIN_ANTEIL) erg.push({ id: t.id, ausserhalb });
  }
  return erg.length > 2 && erg.length > geprueft * ABSICHT ? [] : erg.sort((p, q) => q.ausserhalb - p.ausserhalb);
}

/** Fehlende Vorgänger «Stütze/Wand → Decke darüber» und «Decke darunter → Stütze/Wand» ergänzen (Task.autoVorgaenger). Schon über andere Vorgänger gesicherte und solche, die
 *  einen Zirkelbezug ergäben (z.B. Kranaussparung), fallen weg, ebenso solche, bei denen das tragende Bauteil selbst auf eine Decke auf
 *  gleicher Höhe oder darüber wartet: Was unter einer Decke steht, kann nur von tieferen abhängen, sonst zöge eine Etappe die andere nach. Vorgänger des letzten Optimierens zählen nicht, sie werden neu bestimmt.
 *  ohne: Tasks, auf die keine Decke warten soll (Nachzügler, siehe ablaufRegeln.ts). Ändert sich nichts, kommt dasselbe tasks-Array zurück. */
export function tragfolgeErgaenzen(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE, ohne: Set<string> = new Set()): Tragfolge {
  const vorher = new Map(tasks.map(t => { const opt = new Set(t.optimierung?.vorgaenger ?? []); return [t.id, vorgaengerListe(t).filter(v => !opt.has(v.id)).map(v => v.id)]; }));
  /** alle Tasks, die vor id fertig sein müssen */
  const davor = (id: string): Set<string> => {
    const erg = new Set<string>(), stapel = [id];
    while (stapel.length) for (const v of vorher.get(stapel.pop()!) ?? []) if (!erg.has(v)) { erg.add(v); stapel.push(v); }
    return erg;
  };
  const merk = new Map<string, Set<string>>(), gemischt: string[] = [];
  const traegt = tragendeTasks(tasks, stammdaten, boxen, b, (decke, s) => {
    let m = merk.get(decke);
    if (!m) merk.set(decke, m = davor(decke));
    return m.has(s);
  }, ohne, gemischt);
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b));
  const hoehe = new Map(tasks.flatMap(t => {
    if (!t.bauteilKuerzel || !platten.has(t.bauteilKuerzel)) return [];
    const z = t.objektGuids.flatMap(g => boxen.get(g)?.z1 ?? []);
    return z.length ? [[t.id, median(z)] as const] : [];
  }));
  const neu = new Map<string, string[]>();
  // von unten nach oben: Was für eine tiefere Decke ergänzt wurde, zählt bei den höheren schon mit
  for (const [decke, traeger] of [...traegt].sort((x, y) => hoehe.get(x[0])! - hoehe.get(y[0])!)) {
    const zuHoch = (id: string) => (hoehe.get(id) ?? -Infinity) > hoehe.get(decke)! - MIN_HOEHE;
    let gesichert = davor(decke);
    for (const s of traeger) {
      if (gesichert.has(s) || vorher.get(decke)!.length >= MAX_VORGAENGER || [...davor(s)].some(id => id === decke || zuHoch(id))) continue;
      vorher.get(decke)!.push(s);
      neu.set(decke, [...(neu.get(decke) ?? []), s]);
      gesichert = davor(decke);
    }
  }
  const paare = [...neu].flatMap(([decke, l]) => l.map(traeger => ({ decke, traeger })));

  // Danach umgekehrt: Wände und Stützen warten auf die Decke unter ihnen
  const merkTask = new Map<string, Set<string>>(), je = new Map(tasks.map(t => [t.id, t])), stehtAuf: StehtAuf[] = [], zuFrueh: StehtAuf[] = [];
  const bauteile = new Map<string, string[]>();
  const darunter = deckenDarunter(tasks, stammdaten, boxen, b, (task, decke) => {
    let m = merkTask.get(task);
    if (!m) merkTask.set(task, m = davor(task));
    return m.has(decke);
  }, ohne, bauteile);
  for (const [task, decken] of darunter) for (const decke of [...decken].sort((x, y) => hoehe.get(y)! - hoehe.get(x)!)) {
    const [w, d] = [je.get(task)!, je.get(decke)!];
    if (w.start && d.end && vergleicheZeitpunkte(startZeitpunkt(w), endZeitpunkt(d)) < 0) zuFrueh.push({ task, decke, guids: bauteile.get(`${task}|${decke}`) });
    if (vorher.get(task)!.length >= MAX_VORGAENGER || davor(task).has(decke) || davor(decke).has(task)) continue;
    vorher.get(task)!.push(decke);
    neu.set(task, [...(neu.get(task) ?? []), decke]);
    stehtAuf.push({ task, decke });
  }
  if (!neu.size) return { tasks, decken: 0, verknuepfungen: 0, paare, stehtAuf, zuFrueh, gemischt };
  return { decken: new Set(paare.map(p => p.decke)).size, verknuepfungen: paare.length + stehtAuf.length, paare, stehtAuf, zuFrueh, gemischt, tasks: tasks.map(t => {
    const dazu = neu.get(t.id);
    if (!dazu) return t;
    const optimierung = t.optimierung?.vorgaenger ? { ...t.optimierung, vorgaenger: t.optimierung.vorgaenger.filter(id => !dazu.includes(id)) } : t.optimierung;
    const da = vorgaengerListe(t).filter(v => !dazu.includes(v.id));
    return { ...mitVorgaengern(t, [...dazu.map(id => ({ id, lagDays: 0 })), ...da]), autoVorgaenger: [...(t.autoVorgaenger ?? []), ...dazu], ...(optimierung ? { optimierung } : {}) };
  }) };
}

/** Welche neuen Verknüpfungen am meisten bremsen: so viele Kalendertage endet das tragende Bauteil später als alle anderen Vorgänger der
 *  Decke. Grösste zuerst, höchstens eine je Decke; tasks = Termine nach dem Optimieren. */
export function tragfolgeBremsen(paare: Tragfolge["paare"], tasks: Task[]): { decke: Task; traeger: Task; tage: number }[] {
  const je = new Map(tasks.map(t => [t.id, t])), neu = new Set(paare.map(p => `${p.decke} ${p.traeger}`)), erg = new Map<string, { decke: Task; traeger: Task; tage: number }>();
  for (const p of paare) {
    const decke = je.get(p.decke), traeger = je.get(p.traeger);
    if (!decke || !traeger) continue;
    // Vorgänger, die das Optimieren wegen freier Leute gesetzt hat, sind Folge des Wartens, nicht seine Ursache
    const opt = new Set(decke.optimierung?.vorgaenger ?? []);
    const sonst = vorgaengerListe(decke).filter(v => !opt.has(v.id) && !neu.has(`${p.decke} ${v.id}`)).map(v => je.get(v.id)?.end.slice(0, 10) ?? "").sort().at(-1);
    if (!sonst) continue;
    const tage = Math.round((Date.parse(traeger.end.slice(0, 10)) - Date.parse(sonst)) / 86_400_000);
    if (tage > 0 && tage > (erg.get(p.decke)?.tage ?? 0)) erg.set(p.decke, { decke, traeger, tage });
  }
  return [...erg.values()].sort((a, b) => b.tage - a.tage);
}
