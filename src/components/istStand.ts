// istStand.ts — Baufortschritt (Ist): welche Bauteile wann fertig wurden, Fortschritt und Status je Task und Bauteil.
// Reine Logik; Oberfläche: TabBaufortschritt.tsx, GanttChart.tsx (dunkles Band, Spalte «Fertig»).
//  - Gespeichert wird nur Task.ist (je Task und Bauteil: in Arbeit seit, fertig am, Kommentar); Prozent, Ist-Ende und Status
//    werden berechnet.
//  - Es zählen nur Einträge, deren Bauteil noch in objektGuids steht: ein entferntes und wieder aufgenommenes Bauteil
//    behält so seinen Stand.
//  - Soll = Basisplan, falls der Task darin vorkommt, sonst der aktuelle Terminplan.
//  - Tasks vom Typ «bestand» stehen schon und haben keinen Fortschritt.
import type { Basisplan, IstKommentar, SimProjekt, Task } from "../types";
import { getOutlineLevel, istGruppe, normalizeDatum, parseDateUniversal } from "../types";

export type IstStatus = "fertig" | "voraus" | "arbeit" | "spaet" | "offen";
export const IST_STATUS: Record<IstStatus, { label: string; symbol: string; farbe: string; text: string }> = {
  fertig: { label: "Fertig", symbol: "✓", farbe: "#6cc07a", text: "#12351b" },
  voraus: { label: "Voraus", symbol: "»", farbe: "#7a4fc4", text: "#ffffff" },
  arbeit: { label: "In Arbeit", symbol: "▸", farbe: "#2d7dbd", text: "#ffffff" },
  spaet: { label: "Verspätet", symbol: "!", farbe: "#b0243a", text: "#ffffff" },
  offen: { label: "Offen", symbol: "○", farbe: "#cfd6dd", text: "#333333" },
};
/** Reihenfolge in Balken und Filter */
export const IST_REIHENFOLGE: IstStatus[] = ["fertig", "voraus", "arbeit", "spaet", "offen"];

/** Farbe des Fortschritts-Bands im Gantt */
export const FORTSCHRITT_FARBE = "#1f4d2b";

export interface Fortschritt { fertig: number; alle: number }

const zaehltMit = (t: Task) => t.typ !== "bestand";

/** Fertig-Datum eines Bauteils bzw. (ohne guid) eines Tasks ohne Bauteile; mit stichtag nur, wenn es bis dahin fertig war */
function fertigAm(t: Task, guid?: string, stichtag?: string): string | undefined {
  const d = guid === undefined ? t.ist?.fertigOhneBauteile : t.ist?.fertig?.[guid];
  return d && (!stichtag || d <= stichtag) ? d : undefined;
}

/** Seit wann ein Bauteil bzw. (ohne guid) ein Task ohne Bauteile in Arbeit ist */
export function arbeitSeit(t: Task, guid?: string, stichtag?: string): string | undefined {
  const d = guid === undefined ? t.ist?.start : t.ist?.arbeit?.[guid];
  return d && (!stichtag || d <= stichtag) ? d : undefined;
}

const fruehestes = (daten: (string | undefined)[]) => daten.reduce((a, b) => (b && (!a || b < a) ? b : a), undefined);
/** Gemeldeter Beginn eines Tasks: die früheste Meldung «In Arbeit» */
export function istBeginn(t: Task, stichtag?: string): string | undefined {
  return fruehestes([arbeitSeit(t, undefined, stichtag), ...(t.ist?.arbeit ? t.objektGuids.map(g => arbeitSeit(t, g, stichtag)) : [])]);
}
/** Tatsächlicher Start, sonst der geplante; ist nur «Fertig» gemeldet, spätestens am ersten Fertig-Datum */
export function effektiverStart(t: Task, stichtag?: string): string | undefined {
  const plan = parseDateUniversal(t.start) ? normalizeDatum(t.start) : undefined;
  const fertig = fruehestes(t.objektGuids.length ? t.objektGuids.map(g => fertigAm(t, g, stichtag)) : [fertigAm(t, undefined, stichtag)]);
  return fruehestes([istBeginn(t, stichtag) ?? plan, fertig]);
}

/** Fertige Bauteile eines Tasks; ein Task ohne Bauteile (auch ein Meilenstein) zählt als eines */
export function fortschritt(t: Task, stichtag?: string): Fortschritt {
  if (t.objektGuids.length === 0) return { fertig: fertigAm(t, undefined, stichtag) ? 1 : 0, alle: 1 };
  const guids = new Set(t.objektGuids);
  let fertig = 0;
  for (const g of guids) if (fertigAm(t, g, stichtag)) fertig++;
  return { fertig, alle: guids.size };
}

/** Ganze Prozent; 0 und 100 nur, wenn wirklich nichts bzw. alles fertig ist */
export function prozent({ fertig, alle }: Fortschritt): number {
  if (fertig === 0 || alle === 0) return 0;
  return fertig === alle ? 100 : Math.min(99, Math.max(1, Math.round((fertig / alle) * 100)));
}

/** Letztes Fertig-Datum, sobald alles fertig ist */
export function istEnde(t: Task, stichtag?: string): string | undefined {
  const daten = t.objektGuids.length ? t.objektGuids.map(g => fertigAm(t, g, stichtag)) : [fertigAm(t, undefined, stichtag)];
  return daten.every(d => d) ? daten.reduce((a, b) => (b! > a! ? b : a)) : undefined;
}

/** Hat der Task Ist-Werte, die zählen? */
export const hatIst = (t: Task) => !!t.ist && fortschritt(t).fertig > 0;

/** Soll-Termine: aus dem Basisplan, sonst aus dem aktuellen Plan (neu = Basisplan vorhanden, aber ohne diesen Task) */
export function sollTermine(t: Task, basisplan?: Basisplan): { start?: string; end?: string; neu: boolean } {
  const b = basisplan?.tasks[t.id], quelle = b ?? t;
  const iso = (s: string) => (parseDateUniversal(s) ? normalizeDatum(s) : undefined);
  return { start: iso(quelle.start), end: iso(quelle.end), neu: !!basisplan && !b };
}

/** gemeldet = ausdrücklich «In Arbeit»: das geht vor «Verspätet», sonst sähe man die Meldung bei einem Task im Verzug nicht */
function statusAus(fertig: string | undefined, gemeldet: boolean, begonnen: boolean, soll: { start?: string; end?: string }, stichtag: string): IstStatus {
  if (fertig) return soll.start && fertig < soll.start ? "voraus" : "fertig";
  if (gemeldet) return "arbeit";
  if (soll.end && soll.end < stichtag) return "spaet";
  return begonnen ? "arbeit" : "offen";
}

/** Soll-Ende vorbei und nicht fertig, auch wenn der Task oder das Bauteil in Arbeit ist */
export function imVerzug(t: Task, stichtag: string, basisplan?: Basisplan, guid?: string): boolean {
  const ende = sollTermine(t, basisplan).end;
  return !!ende && ende < stichtag && !(guid === undefined ? istEnde(t, stichtag) : fertigAm(t, guid, stichtag));
}

/** Status des ganzen Tasks am Stichtag (YYYY-MM-DD) */
export function status(t: Task, stichtag: string, basisplan?: Basisplan): IstStatus {
  return statusAus(istEnde(t, stichtag), !!istBeginn(t, stichtag), fortschritt(t, stichtag).fertig > 0, sollTermine(t, basisplan), stichtag);
}

/** Status jedes Bauteils in diesem Task am Stichtag */
export function bauteilStatus(t: Task, stichtag: string, basisplan?: Basisplan): Map<string, IstStatus> {
  const soll = sollTermine(t, basisplan);
  return new Map(t.objektGuids.map(g => [g, statusAus(fertigAm(t, g, stichtag), !!arbeitSeit(t, g, stichtag), false, soll, stichtag)]));
}

/** Ein Bauteil in mehreren Tasks: fertig erst, wenn es überall fertig ist; sonst zählt «In Arbeit» vor «Verspätet» vor «Offen» */
function zusammen(liste: IstStatus[]): IstStatus {
  const offen = liste.filter(s => s !== "fertig" && s !== "voraus");
  if (offen.length === 0) return liste.includes("fertig") ? "fertig" : "voraus";
  if (offen.includes("arbeit")) return "arbeit"; // gemeldet, siehe statusAus
  if (offen.includes("spaet")) return "spaet";
  return offen.length < liste.length ? "arbeit" : "offen";
}

export interface IstZeile {
  task: Task;
  gruppe: boolean;
  ebene: number;
  /** IDs der Gruppen darüber (zum Einklappen) */
  pfad: string[];
  fortschritt: Fortschritt;
  /** nur Tasks */
  status?: IstStatus;
}
export interface IstUebersicht {
  zeilen: IstZeile[];
  /** Status je Bauteil über alle Tasks — für die Farben im 3D */
  bauteile: Map<string, IstStatus>;
  zaehler: Record<IstStatus, number>;
  gesamt: Fortschritt;
  /** gezählt werden Bauteile; hat der Plan keine, die Tasks */
  einheit: "bauteile" | "tasks";
}

/** Fortschritt je Gruppe: Bauteile der Tasks darin; Tasks ohne Bauteile zählen nur, wenn es in der Gruppe sonst nichts gibt */
function summe(tasks: Task[], stichtag?: string): Fortschritt {
  const mit = tasks.filter(t => t.objektGuids.length > 0);
  return (mit.length ? mit : tasks).map(t => fortschritt(t, stichtag))
    .reduce((a, b) => ({ fertig: a.fertig + b.fertig, alle: a.alle + b.alle }), { fertig: 0, alle: 0 });
}

/** Wo steht das erste dieser Bauteile in der Liste? Liegt es in mehreren Tasks, gilt der erste, in dem es noch nicht fertig ist */
export function findeInListe(zeilen: IstZeile[], guids: string[]): { zeile: IstZeile; guid: string } | null {
  for (const guid of guids) {
    const mit = zeilen.filter(z => !z.gruppe && z.task.objektGuids.includes(guid));
    if (mit.length) return { zeile: mit.find(z => !z.task.ist?.fertig?.[guid]) ?? mit[0], guid };
  }
  return null;
}

/** Tasks nach tatsächlichem, sonst geplantem Start, je Tag zusammengefasst; ohne Termin zuletzt. Gleicher Tag: Reihenfolge des Gantts */
export function nachStart(zeilen: IstZeile[], stichtag: string): { tag?: string; zeilen: IstZeile[] }[] {
  const je = new Map<string | undefined, IstZeile[]>();
  for (const z of zeilen) {
    if (z.gruppe) continue;
    const tag = effektiverStart(z.task, stichtag), l = je.get(tag);
    if (l) l.push(z); else je.set(tag, [z]);
  }
  return [...je].map(([tag, zeilen]) => ({ tag, zeilen })).sort((a, b) => (a.tag ?? "9999").localeCompare(b.tag ?? "9999"));
}

/** Gruppen im Tab Baufortschritt: was jetzt zu melden ist, zuerst */
export type Dran = "ueberfaellig" | "heute" | "bald" | "fertig" | "spaeter";
export const BALD_TAGE = 7;

/** Wann ist ein Task dran? Es gilt der heutige Plan, nicht der gemerkte: Umgeplantes ist erst am neuen Termin dran.
 *  Begonnene Tasks sind immer heute dran, auch wenn ihr Start erst später geplant war. */
export function wannDran(t: Task, stichtag: string): Dran {
  if (istEnde(t, stichtag)) return "fertig";
  const { start, end } = sollTermine(t);
  if (end && end < stichtag) return "ueberfaellig";
  if (istBeginn(t, stichtag) || fortschritt(t, stichtag).fertig > 0 || (start && start <= stichtag)) return "heute";
  const bis = parseDateUniversal(stichtag);
  if (!start || !bis) return "spaeter";
  bis.setDate(bis.getDate() + BALD_TAGE);
  return parseDateUniversal(start)! <= bis ? "bald" : "spaeter";
}

/** Tasks nach Dringlichkeit; Überfälliges nach Ende, der Rest nach Start (gleicher Tag: Reihenfolge des Gantts).
 *  fest = eben gemeldete Tasks: sie bleiben, wo sie waren, damit die Liste unter dem Finger nicht wegspringt */
export function wasStehtAn(zeilen: IstZeile[], stichtag: string, fest: ReadonlyMap<string, Dran> = new Map()): Record<Dran, IstZeile[]> {
  const je: Record<Dran, IstZeile[]> = { ueberfaellig: [], heute: [], bald: [], fertig: [], spaeter: [] };
  for (const z of zeilen) if (!z.gruppe) je[fest.get(z.task.id) ?? wannDran(z.task, stichtag)].push(z);
  const nach = (feld: "start" | "end") => (a: IstZeile, b: IstZeile) => (sollTermine(a.task)[feld] ?? "9999").localeCompare(sollTermine(b.task)[feld] ?? "9999");
  je.ueberfaellig.sort(nach("end"));
  for (const d of ["heute", "bald", "spaeter"] as const) je[d].sort(nach("start"));
  je.fertig.sort((a, b) => (istEnde(b.task, stichtag) ?? "").localeCompare(istEnde(a.task, stichtag) ?? "")); // neuste zuerst
  return je;
}

/** Verschiedene Kommentare eines Tasks (gleicher Text an vielen Bauteilen zählt einmal), neuste zuerst */
export function kommentare(t: Task): IstKommentar[] {
  const alle = t.objektGuids.length ? t.objektGuids.flatMap(g => t.ist?.kommentar?.[g] ?? []) : t.ist?.kommentarOhneBauteile ? [t.ist.kommentarOhneBauteile] : [];
  const je = new Map<string, IstKommentar>();
  for (const k of alle) if (k.am > (je.get(k.text)?.am ?? "")) je.set(k.text, k);
  return [...je.values()].sort((a, b) => b.am.localeCompare(a.am));
}

/** Alle Zeilen mit Fortschritt in der Reihenfolge des Gantts; Bestand und Gruppen nur mit Bestand fehlen */
export function istUebersicht(tasks: Task[], stichtag: string, basisplan?: Basisplan): IstUebersicht {
  const offen: { id: string; ebene: number }[] = [], darin = new Map<string, Task[]>();
  const roh: Omit<IstZeile, "fortschritt">[] = tasks.flatMap((task, i) => {
    const ebene = getOutlineLevel(task), gruppe = !!task.isGroup || istGruppe(tasks, i);
    while (offen.length && offen[offen.length - 1].ebene >= ebene) offen.pop();
    const pfad = offen.map(g => g.id);
    if (gruppe) { offen.push({ id: task.id, ebene }); darin.set(task.id, []); }
    else {
      if (!zaehltMit(task)) return [];
      for (const g of pfad) darin.get(g)!.push(task);
    }
    return [{ task, gruppe, ebene, pfad }];
  });
  const zeilen = roh.filter(z => !z.gruppe || darin.get(z.task.id)!.length > 0).map((z): IstZeile => z.gruppe
    ? { ...z, fortschritt: summe(darin.get(z.task.id)!, stichtag) }
    : { ...z, fortschritt: fortschritt(z.task, stichtag), status: status(z.task, stichtag, basisplan) });

  const je = new Map<string, IstStatus[]>();
  for (const z of zeilen) if (!z.gruppe) for (const [g, s] of bauteilStatus(z.task, stichtag, basisplan)) { const l = je.get(g); if (l) l.push(s); else je.set(g, [s]); }
  const bauteile = new Map([...je].map(([g, l]) => [g, zusammen(l)]));
  const einheit = bauteile.size ? "bauteile" as const : "tasks" as const;
  const zaehler: Record<IstStatus, number> = { fertig: 0, voraus: 0, arbeit: 0, spaet: 0, offen: 0 };
  for (const s of einheit === "bauteile" ? bauteile.values() : zeilen.flatMap(z => z.status ? [z.status] : [])) zaehler[s]++;
  return { zeilen, bauteile, zaehler, einheit, gesamt: { fertig: zaehler.fertig + zaehler.voraus, alle: Object.values(zaehler).reduce((a, b) => a + b, 0) } };
}

/** Fortschritt je Task und Gruppe fürs Gantt (Stand heute, alle Meldungen) — undefined, solange nichts gemeldet ist */
export function ganttFortschritt(tasks: Task[]): Map<string, Fortschritt> | undefined {
  if (!tasks.some(t => zaehltMit(t) && hatIst(t))) return undefined;
  return new Map(istUebersicht(tasks, "9999-12-31").zeilen.map(z => [z.task.id, z.fortschritt]));
}

/** Anzahl Bauteile mit einer Fertigmeldung in mindestens einem Task (Hinweis vor dem Optimieren) */
export function anzahlGemeldet(tasks: Task[]): { bauteile: number; tasks: number } {
  const guids = new Set<string>();
  let ohne = 0;
  for (const t of tasks) {
    if (t.objektGuids.length === 0) { if (t.ist?.fertigOhneBauteile) ohne++; }
    else for (const g of t.objektGuids) if (t.ist?.fertig?.[g]) guids.add(g);
  }
  return { bauteile: guids.size, tasks: ohne };
}

// --- Ändern: immer eine neue Simulation, unveränderte Tasks bleiben dieselben Objekte ---

type Ist = NonNullable<Task["ist"]>;
/** Ist-Stand setzen, ohne leere Reste zu speichern */
function mitIst(t: Task, ist: Ist): Task {
  const neu = { ...t }, werte = Object.entries(ist).filter(([, w]) => w && (typeof w === "string" || Object.keys(w).length > 0));
  delete neu.ist;
  if (werte.length) neu.ist = Object.fromEntries(werte) as Ist;
  return neu;
}

function tasksAendern(sim: SimProjekt, ids: string[], fn: (t: Task) => Task): SimProjekt {
  const wahl = new Set(ids);
  return { ...sim, tasks: sim.tasks.map(t => wahl.has(t.id) ? fn(t) : t) };
}

export type MeldeArt = "fertig" | "arbeit" | "offen";

/** Jene dieser Bauteile, an denen die Meldung in diesem Task etwas Neues ist */
export function nochZuMelden(t: Task, guids: ReadonlySet<string>, art: MeldeArt, stichtag?: string): string[] {
  return [...new Set(t.objektGuids)].filter(g => guids.has(g) && (art === "offen" ? !!(t.ist?.fertig?.[g] || t.ist?.arbeit?.[g])
    : !fertigAm(t, g, stichtag) && (art === "fertig" || !arbeitSeit(t, g, stichtag))));
}

/** Bauteile in diesen Tasks melden; Bauteile, die nicht im Task liegen, werden übergangen. Frühere Meldungen behalten ihr Datum —
 *  erst wenn es im Task nichts Neues zu melden gibt, gilt das neue Datum (Korrektur). */
export function bauteileMelden(sim: SimProjekt, taskIds: string[], guids: string[], art: MeldeArt, datum: string, stichtag?: string): SimProjekt {
  const wahl = new Set(guids);
  return tasksAendern(sim, taskIds, t => {
    const im = t.objektGuids.filter(g => wahl.has(g)), offen = im.filter(g => !fertigAm(t, g, stichtag));
    const ziel = [nochZuMelden(t, wahl, art, stichtag), art === "arbeit" ? offen : [], art === "offen" ? [] : im].find(l => l.length);
    if (!ziel) return t;
    const fertig = { ...t.ist?.fertig }, arbeit = { ...t.ist?.arbeit };
    for (const g of ziel) {
      if (art === "fertig") { fertig[g] = datum; if (arbeit[g] > datum) delete arbeit[g]; }
      else { delete fertig[g]; if (art === "arbeit") arbeit[g] = datum; else delete arbeit[g]; }
    }
    return mitIst(t, { ...t.ist, fertig, arbeit });
  });
}

/** Ganzen Task melden, auch einen ohne Bauteile */
export function taskMelden(sim: SimProjekt, taskId: string, art: MeldeArt, datum: string, stichtag?: string): SimProjekt {
  const t = sim.tasks.find(x => x.id === taskId);
  if (!t) return sim;
  if (t.objektGuids.length) return bauteileMelden(sim, [taskId], t.objektGuids, art, datum, stichtag);
  const start = art === "arbeit" ? datum : art === "fertig" && (t.ist?.start ?? "9999") <= datum ? t.ist?.start : undefined;
  return tasksAendern(sim, [taskId], x => mitIst(x, { ...x.ist, start, fertigOhneBauteile: art === "fertig" ? datum : undefined }));
}

/** Kommentar an diese Bauteile (bzw. an Tasks ohne Bauteile) schreiben; leerer Text löscht ihn */
export function kommentieren(sim: SimProjekt, taskIds: string[], guids: string[], kommentar: IstKommentar): SimProjekt {
  const wahl = new Set(guids), text = kommentar.text.trim(), neu = text ? { ...kommentar, text } : undefined;
  return tasksAendern(sim, taskIds, t => {
    if (t.objektGuids.length === 0) return mitIst(t, { ...t.ist, kommentarOhneBauteile: neu });
    const alle = { ...t.ist?.kommentar };
    for (const g of t.objektGuids) if (wahl.has(g)) { if (neu) alle[g] = neu; else delete alle[g]; }
    return mitIst(t, { ...t.ist, kommentar: alle });
  });
}

/** Angaben je Bauteil in Task.ist */
const JE_BAUTEIL = ["fertig", "arbeit", "kommentar"] as const;
/** Alle Angaben je Bauteil umbauen (Modellwechsel, Task aufteilen) */
export function istJeBauteil(ist: Ist, fn: <W>(werte: Record<string, W>) => Record<string, W>): Ist {
  return { ...ist, ...(ist.fertig && { fertig: fn(ist.fertig) }), ...(ist.arbeit && { arbeit: fn(ist.arbeit) }), ...(ist.kommentar && { kommentar: fn(ist.kommentar) }) };
}
/** Alle Bauteile, zu denen etwas gespeichert ist */
export const istBauteile = (ist: Ist | undefined) => JE_BAUTEIL.flatMap(f => Object.keys(ist?.[f] ?? {}));

/** Wandern Bauteile in einen anderen Task (umhängen, Task aufteilen, zusammenlegen, löschen), gehen ihre Meldungen und Kommentare mit.
 *  Läuft in useUndo.ts nach jeder Änderung. Bei einem Modellwechsel, der die IDs umschreibt, ist nichts gewandert: Bauteile und
 *  Meldungen wurden dort gemeinsam umgeschrieben (wendeUmstellungAn). */
export function istMitnehmen(vorher: Task[], sim: SimProjekt): SimProjekt {
  if (vorher === sim.tasks) return sim;
  return JE_BAUTEIL.reduce((s, feld) => feldMitnehmen(vorher, s, feld), sim);
}
function feldMitnehmen(vorher: Task[], sim: SimProjekt, feld: typeof JE_BAUTEIL[number]): SimProjekt {
  type Wert = string | IstKommentar;
  const werte = (t?: Task): Record<string, Wert> | undefined => t?.ist?.[feld];
  const am = (w?: Wert) => (typeof w === "string" ? w : w?.am ?? "");
  if (!vorher.some(werte)) return sim;
  const neuById = new Map(sim.tasks.map(t => [t.id, t]));
  const gewandert = new Map<string, Wert>();
  for (const t of vorher) {
    const alt = werte(t);
    if (!alt) continue;
    const n = neuById.get(t.id);
    if (n?.objektGuids === t.objektGuids) continue;
    const noch = new Set(n?.objektGuids);
    for (const g of t.objektGuids) {
      const d = alt[g];
      if (!d || noch.has(g) || (n && !werte(n)?.[g])) continue;
      if (am(d) > am(gewandert.get(g))) gewandert.set(g, d);
    }
  }
  if (gewandert.size === 0) return sim;
  const altById = new Map(vorher.map(t => [t.id, t])), vergeben = new Set<string>();
  const verteilt = sim.tasks.map(t => {
    const alt = altById.get(t.id);
    if (alt?.objektGuids === t.objektGuids) return t;
    const davor = new Set(alt?.objektGuids);
    const dazu = t.objektGuids.filter(g => gewandert.has(g) && !davor.has(g));
    dazu.forEach(g => vergeben.add(g));
    return dazu.length ? mitIst(t, { ...t.ist, [feld]: { ...Object.fromEntries(dazu.map(g => [g, gewandert.get(g)!])), ...werte(t) } }) : t;
  });
  if (vergeben.size === 0) return sim;
  // am alten Ort löschen — sonst gälte die alte Meldung wieder, wenn das Bauteil später zurückkommt
  return { ...sim, tasks: verteilt.map(t => {
    const alt = altById.get(t.id), f = werte(t);
    if (!alt || !werte(alt) || !f || alt.objektGuids === t.objektGuids) return t;
    const da = new Set(t.objektGuids), weg = alt.objektGuids.filter(g => vergeben.has(g) && !da.has(g) && f[g]);
    return weg.length ? mitIst(t, { ...t.ist, [feld]: Object.fromEntries(Object.entries(f).filter(([g]) => !weg.includes(g))) }) : t;
  }) };
}
