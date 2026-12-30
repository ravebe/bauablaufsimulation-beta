// bauablaufAktualisieren.ts — «Aktualisieren» im Tab Bauablauf: Reihenfolge mit dem Gantt abgleichen, Ablaufregeln anwenden, Decken, Stützen und
// Wände nach ihrer Lage im Modell ordnen und neu optimieren. Das Ergebnis ist eine Vorschau; übernommen wird es erst auf Klick (TabBauablauf.tsx).
// Gerechnet wird mit den Einstellungen des letzten Optimierens. Früher galt ohne «Automatisch nachführen» immer «Nach Gruppen» — ein mit
// «Kritischer Pfad» optimierter Ablauf rückte dadurch beim Aktualisieren nach hinten.
// Hier auch die Wirkung einer einzelnen Ablaufregel auf das Bauende: derselbe Lauf mit und ohne die Regel.
import type { AblaufRegel, SimProjekt, Task } from "../types";
import { vorgaengerListe } from "../types";
import type { MitTragfolge } from "../hooks/useTragfolge";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { begriffeVon } from "./begriffe";
import { ohneVerbindungDarunter, regelnAnwenden, simRegelnAnwenden } from "./ablaufRegeln";
import type { OhneDarunter } from "./ablaufRegeln";
import { optimierungUebernehmen, terminSignatur } from "./auslastungOptimieren";
import type { FestWiderspruch } from "./auslastungOptimierenKran";
import { optimiereImHintergrund } from "./optimierLauf";
import { pruefeZeitplanBereitschaft } from "./zeitplanUebernahmeHelpers";
import { besteReihenfolge, standHeute } from "./vorschlaege";

export type OptimierEinstellungen = NonNullable<SimProjekt["optimiertMit"]>;

/** Einstellungen des automatischen Nachführens, sonst die des letzten Optimierens — undefined, wenn nie gemerkt */
export const letzteEinstellungen = (sim: SimProjekt): OptimierEinstellungen | undefined => sim.autoNachfuehren ?? sim.optimiertMit;

const lauf = (sim: SimProjekt, tasks: Task[], e: OptimierEinstellungen, signal: AbortSignal) => optimiereImHintergrund({ tasks, stammdaten: sim.stammdaten ?? LEERE_STAMMDATEN,
  kalender: sim.kalender ?? LEERER_KALENDER, einheit: sim.zeiteinheit ?? "tage", simEinheit: sim.zeiteinheit, kraene: sim.kraene ?? [], reihenfolge: e.reihenfolge, luecken: e.luecken,
  optionen: { gruppen: bauablaufReihenfolge(sim), abBeginn: e.abBeginn !== false, baubeginn: sim.baubeginn, maxUeberstundenMin: sim.maxUeberstundenMin, unternehmer: sim.unternehmerPersonal, kranfundament: begriffeVon(sim).kranfundament } }, signal);

export interface AktualisierVorschau {
  /** Stand, aus dem gerechnet wurde — ändert sich die Simulation, gilt die Vorschau nicht mehr */ von: SimProjekt;
  /** so sähe die Simulation danach aus */ neu: SimProjekt;
  einstellungen: OptimierEinstellungen;
  /** Reihenfolge war nicht gemerkt: die mit dem frühesten Bauende */ vorgeschlagen: boolean;
  vorher: string; nachher: string; verschoben: number;
  /** was sich ausser den Terminen ändert, zum Anzeigen; leer und verschoben 0 = es gibt nichts zu übernehmen */ sonst: string[];
  /** nicht optimiert, nur Reihenfolge und Regeln */ ohne?: "zeit" | "keineTasks" | "mengen"; fehlerTasks?: string[];
  gelockert: string[]; widersprueche: (FestWiderspruch & { regelId?: string })[];
  ohneDarunter: OhneDarunter[];
}

/** Unterschiede ausser den Terminen: Vorgänger, Tagesablauf (Tab AVOR) und die gemerkte Reihenfolge */
function sonstigeAenderungen(alt: SimProjekt, neu: SimProjekt): string[] {
  const vorgaenger = (t?: Task) => t ? vorgaengerListe(t).map(v => `${v.id}:${v.lagDays}`).sort().join() : "";
  const anders = (wert: (t?: Task) => string) => neu.tasks.some((t, i) => wert(t) !== wert(alt.tasks[i]));
  const vorher = letzteEinstellungen(alt)?.reihenfolge;
  return [...(anders(vorgaenger) ? ["Vorgänger"] : []), ...(anders(t => JSON.stringify(t?.tagesArbeit) ?? "") ? ["der Tagesablauf im Tab AVOR"] : []),
    ...(vorher && vorher !== letzteEinstellungen(neu)?.reihenfolge ? ["die gemerkte Reihenfolge"] : [])];
}
export const nichtsZuUebernehmen = (v: AktualisierVorschau) => v.verschoben === 0 && v.sonst.length === 0;

/** null bei Abbruch. wahl: von Hand gewählte Reihenfolge */
export async function aktualisierenRechnen(sim: SimProjekt, mitTragfolge: MitTragfolge, signal: AbortSignal, wahl?: OptimierEinstellungen["reihenfolge"]): Promise<AktualisierVorschau | null> {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, gruppenReihenfolge = bauablaufReihenfolge(sim);
  const mitRegeln = simRegelnAnwenden({ ...sim, gruppenReihenfolge });
  const gemerkt = letzteEinstellungen(sim);
  let e: OptimierEinstellungen = { reihenfolge: "gruppen", luecken: true, ...gemerkt, ...(wahl ? { reihenfolge: wahl } : {}) };
  const ergebnis = (neu: SimProjekt, mehr: Partial<AktualisierVorschau> = {}): AktualisierVorschau => ({ von: sim, neu, einstellungen: e, vorgeschlagen: !gemerkt && !wahl, vorher: standHeute(sim).ende, nachher: standHeute(neu).ende,
    verschoben: neu.tasks.filter((t, i) => (["start", "end", "startZeit", "endZeit"] as const).some(f => t[f] !== sim.tasks[i]?.[f])).length, sonst: sonstigeAenderungen(sim, neu), gelockert: [], widersprueche: [], ohneDarunter: [], ...mehr });
  const status = pruefeZeitplanBereitschaft(mitRegeln.tasks, stammdaten);
  if (!status.bereit) return ergebnis(mitRegeln, status.keineTasks ? { ohne: "keineTasks" } : { ohne: "mengen", fehlerTasks: status.fehlerTasks.map(t => t.name) });
  const { basis } = await mitTragfolge(mitRegeln);
  if (signal.aborted) return null;
  if (!gemerkt && !wahl) e = { ...e, reihenfolge: (await besteReihenfolge(mitRegeln, basis, signal))?.reihenfolge ?? "gruppen" };
  if (signal.aborted) return null;
  const l = await lauf(mitRegeln, basis.tasks, e, signal);
  if (!l || signal.aborted) return null;
  if (l.abgebrochen) return ergebnis(mitRegeln, { ohne: "zeit" });
  const tasks = optimierungUebernehmen(mitRegeln.tasks, l.tasks);
  // welche Ablaufregel hat den Vorgänger gesetzt, der «fest» widerspricht?
  const byId = new Map(tasks.map(t => [t.id, t]));
  const herkunft = l.widersprueche.some(w => byId.get(w.taskId)?.regelVorgaenger?.includes(w.vorgaengerId))
    ? regelnAnwenden(basis.tasks, sim.ablaufRegeln ?? [], stammdaten, gruppenReihenfolge, sim.kalender ?? LEERER_KALENDER).herkunft : new Map<string, string>();
  return ergebnis({ ...mitRegeln, tasks, optimiertStand: terminSignatur(tasks), optimiertMit: e, ...(sim.autoNachfuehren ? { autoNachfuehren: e } : {}) }, { gelockert: l.gelockert, ohneDarunter: ohneVerbindungDarunter(tasks, gruppenReihenfolge),
    // Widersprüche mit Stufe (direkte Ursache) zuerst
    widersprueche: l.widersprueche.map(w => ({ ...w, regelId: herkunft.get(`${w.taskId}|${w.vorgaengerId}`) })).sort((a, b) => Number(!a.stufe) - Number(!b.stufe)) });
}

/** Bauende mit und ohne eine Ablaufregel, beide Male neu optimiert — null bei Abbruch, "zeit"/"mengen", wenn nicht berechenbar */
export async function regelWirkung(sim: SimProjekt, regel: AblaufRegel, signal: AbortSignal): Promise<{ mit: string; ohne: string; tage: number } | "zeit" | "mengen" | null> {
  if (!pruefeZeitplanBereitschaft(sim.tasks, sim.stammdaten ?? LEERE_STAMMDATEN).bereit) return "mengen";
  const e: OptimierEinstellungen = letzteEinstellungen(sim) ?? { reihenfolge: "kritischerPfad", luecken: true };
  const ende = async (aktiv: boolean) => {
    const s = simRegelnAnwenden({ ...sim, ablaufRegeln: (sim.ablaufRegeln ?? []).map(r => r.id === regel.id ? { ...r, aktiv } : r) });
    const l = await lauf(s, s.tasks, e, signal);
    return l && (l.abgebrochen ? "" : standHeute({ ...s, tasks: l.tasks }).ende);
  };
  const [mit, ohne] = await Promise.all([ende(true), ende(false)]);
  if (mit === null || ohne === null || signal.aborted) return null;
  if (!mit || !ohne) return "zeit";
  return { mit, ohne, tage: Math.round((Date.parse(mit.slice(0, 10)) - Date.parse(ohne.slice(0, 10))) / 864e5) };
}
