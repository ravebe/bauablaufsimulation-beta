// tragfolge.ts — «Auslastung optimieren»: was eine Decke trägt, kommt vor ihr. Aus der Lage der Bauteile im Modell (umschliessende Quader
// des Viewers) ergibt sich, welche Stützen und Wände unter welcher Decke enden. Fehlt die Verknüpfung (z.B. weil die Stütze in einer
// anderen Etappe steckt als die Decke über ihr), wird der Task der Stütze automatischer Vorgänger der Decke. Braucht keine bestimmte
// Gliederung und keine Attribute: Decken erkennt die App am Begriff «Platten», nicht tragende Bauteile am Begriff «Nicht tragend»
// (Tab Ressourcen → Bauablauf → 4., begriffe.ts).
import type { Task } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern, MAX_VORGAENGER } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import type { Grundriss } from "./sammelAufteilen";
import { bleibtStehen } from "./ablaufRegeln";
import { plattenKuerzel } from "./vorbereiten";
import { STANDARD_BEGRIFFE, enthaeltBegriff } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";

/** Tragende Bauteile sind mindestens so hoch (Meter) — Unterlagsplatten, Dorne, Brüstungen und Einlagen nicht */
const MIN_HOEHE = 1.5;
/** So weit darf ein tragendes Bauteil unter der Decke enden (Meter), z.B. Fuge oder Auflager */
const FUGE = 0.3;

export interface Tragfolge { tasks: Task[]; decken: number; verknuepfungen: number }

/** Bauteile, die eine Decke mitträgt, stehen in ihrem Grundriss und enden an ihr. Bei schräg liegenden Gebäuden überlappen sich die Quader
 *  der Decken; dann wartet jede davon, denn sicher ist nur: Die Stütze steht, bevor die Decke über ihr fertig ist. */
export function tragendeTasks(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE): Map<string, Set<string>> {
  const platten = new Set(plattenKuerzel(tasks, stammdaten, b)), erg = new Map<string, Set<string>>();
  if (!platten.size) return erg;
  const bezeichnung = new Map(stammdaten.gewerke.flatMap(g => g.raten.map(r => [r.kuerzel, r.bezeichnung] as const)));
  const echte = tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i) && !bleibtStehen(t) && t.objektGuids.length > 0);
  const istPlatte = (t: Task) => !!t.bauteilKuerzel && platten.has(t.bauteilKuerzel);
  const traeger: { id: string; x: number; y: number; unten: number; oben: number }[] = [];
  for (const t of echte) {
    if (istPlatte(t) || enthaeltBegriff(`${t.name} ${bezeichnung.get(t.bauteilKuerzel ?? "") ?? ""}`, b.nichtTragend)) continue;
    for (const g of t.objektGuids) {
      const r = boxen.get(g);
      if (r && r.z2 - r.z1 >= MIN_HOEHE) traeger.push({ id: t.id, x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2, unten: r.z1, oben: r.z2 });
    }
  }
  for (const t of echte) if (istPlatte(t)) for (const g of t.objektGuids) {
    const r = boxen.get(g);
    if (!r) continue;
    for (const s of traeger) {
      if (s.oben < r.z1 - FUGE || s.oben > r.z2 + 0.05 || s.unten > r.z1 - MIN_HOEHE / 2 || s.x < r.x1 || s.x > r.x2 || s.y < r.y1 || s.y > r.y2) continue;
      const m = erg.get(t.id);
      if (m) m.add(s.id); else erg.set(t.id, new Set([s.id]));
    }
  }
  return erg;
}

/** Fehlende Vorgänger «Stütze/Wand → Decke darüber» ergänzen (Task.autoVorgaenger). Schon über andere Vorgänger gesicherte und solche, die
 *  einen Zirkelbezug ergäben (z.B. Kranaussparung), fallen weg. Vorgänger des letzten Optimierens zählen nicht, sie werden neu bestimmt.
 *  Ändert sich nichts, kommt dasselbe tasks-Array zurück. */
export function tragfolgeErgaenzen(tasks: Task[], stammdaten: Stammdaten, boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE): Tragfolge {
  const traegt = tragendeTasks(tasks, stammdaten, boxen, b);
  const vorher = new Map(tasks.map(t => { const opt = new Set(t.optimierung?.vorgaenger ?? []); return [t.id, vorgaengerListe(t).filter(v => !opt.has(v.id)).map(v => v.id)]; }));
  /** alle Tasks, die vor id fertig sein müssen */
  const davor = (id: string): Set<string> => {
    const erg = new Set<string>(), stapel = [id];
    while (stapel.length) for (const v of vorher.get(stapel.pop()!) ?? []) if (!erg.has(v)) { erg.add(v); stapel.push(v); }
    return erg;
  };
  const neu = new Map<string, string[]>();
  for (const [decke, traeger] of traegt) {
    let gesichert = davor(decke);
    for (const s of traeger) {
      if (gesichert.has(s) || vorher.get(decke)!.length >= MAX_VORGAENGER || davor(s).has(decke)) continue;
      vorher.get(decke)!.push(s);
      neu.set(decke, [...(neu.get(decke) ?? []), s]);
      gesichert = davor(decke);
    }
  }
  if (!neu.size) return { tasks, decken: 0, verknuepfungen: 0 };
  return { decken: neu.size, verknuepfungen: [...neu.values()].reduce((n, l) => n + l.length, 0), tasks: tasks.map(t => {
    const dazu = neu.get(t.id);
    if (!dazu) return t;
    const optimierung = t.optimierung?.vorgaenger ? { ...t.optimierung, vorgaenger: t.optimierung.vorgaenger.filter(id => !dazu.includes(id)) } : t.optimierung;
    const da = vorgaengerListe(t).filter(v => !dazu.includes(v.id));
    return { ...mitVorgaengern(t, [...dazu.map(id => ({ id, lagDays: 0 })), ...da]), autoVorgaenger: [...(t.autoVorgaenger ?? []), ...dazu], ...(optimierung ? { optimierung } : {}) };
  }) };
}
