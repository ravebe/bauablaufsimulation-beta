// basisplan.ts — Basisplan (Soll, in der App «gemerkter Plan»): eingefrorene Kopie des Terminplans, z.B. beim Vertragsabschluss, und der Vergleich
// mit dem aktuellen Plan. Reine Logik; Oberfläche: TabSollIst.tsx, GemerkterPlan.tsx, GanttChart.tsx (graue Balken), TabKosten.tsx.
//  - Gespeichert werden nur Tasks (keine Gruppen) — das Soll einer Gruppe ergibt sich aus ihren Tasks.
//  - Der Ertragsverlauf wird mitgespeichert, weil spätere Preisänderungen das Soll nicht verändern dürfen.
//  - Abweichung = Verschiebung des Endes in ganzen Arbeitstagen, später = positiv.
import type { Basisplan, BasisplanTask, SimProjekt, Task } from "../types";
import { berechneNummern, getOutlineLevel, istGruppe, parseDateUniversal } from "../types";
import type { Kalender } from "./kalenderHelpers";
import { LEERER_KALENDER, arbeitstageVersatz } from "./kalenderHelpers";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { ertragsoptik } from "./avorHelpers";

export type Zeitraum = { start: string; end: string };
export type VerlaufTag = { tag: string; ertragKum: number; kostenKum: number };
/** "offen" = Task ohne gültige Termine (im Basisplan oder heute), nicht vergleichbar */
export type BasisplanArt = "gruppe" | "gleich" | "spaeter" | "frueher" | "neu" | "entfallen" | "offen";

/** Eine Zeile des Vergleichs, in der Reihenfolge des Gantts; entfallene Tasks stehen an ihrer früheren Stelle */
export interface BasisplanZeile {
  id: string;
  name: string;
  nr: string;
  art: BasisplanArt;
  ebene: number;
  soll?: Zeitraum & { startZeit?: string; endZeit?: string };
  ist?: Zeitraum;
  /** Arbeitstage, um die das Ende später (+) oder früher (−) liegt; null = nicht vergleichbar */
  abw: number | null;
  /** nur entfallene: Zeile, nach der sie stehen (null = ganz oben), und die Gruppen darüber (zum Einklappen) */
  nach?: string | null;
  gruppen?: string[];
}

const rappen = (v: number) => Math.round(v * 100) / 100;
const gueltig = (z: { start: string; end: string }) => !!parseDateUniversal(z.start) && !!parseDateUniversal(z.end);

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Je Task die IDs der Gruppen darüber, innerste zuerst */
function gruppenPfade(tasks: Task[]): string[][] {
  const offen: { id: string; ebene: number }[] = []; // äusserste zuerst
  return tasks.map((t, i) => {
    const ebene = getOutlineLevel(t);
    while (offen.length && offen[offen.length - 1].ebene >= ebene) offen.pop();
    const pfad = offen.map(g => g.id).reverse();
    if (istGruppe(tasks, i)) offen.push({ id: t.id, ebene });
    return pfad;
  });
}

/** Frühester Start und spätestes Ende (YYYY-MM-DD) über alle gültigen Zeiträume */
export function spanne(zeiten: Zeitraum[]): Zeitraum | undefined {
  let min = Infinity, max = -Infinity;
  for (const z of zeiten) {
    const s = parseDateUniversal(z.start), e = parseDateUniversal(z.end);
    if (!s || !e) continue;
    min = Math.min(min, s.getTime());
    max = Math.max(max, e.getTime());
  }
  return min === Infinity ? undefined : { start: iso(new Date(min)), end: iso(new Date(max)) };
}

/** Vorschlag für den Namen: Plan vom 29.12.2026 */
export const planName = (am = new Date()) => `Plan vom ${iso(am).split("-").reverse().join(".")}`;

export function basisplanErstellen(sim: SimProjekt, name: string, benutzer?: string, am = new Date()): Basisplan {
  const pfade = gruppenPfade(sim.tasks);
  const tasks: Record<string, BasisplanTask> = {};
  sim.tasks.forEach((t, i) => {
    if (istGruppe(sim.tasks, i)) return;
    tasks[t.id] = {
      name: t.name, pos: i, start: t.start, end: t.end,
      ...(pfade[i].length ? { gruppe: pfade[i][0] } : {}),
      ...(t.startZeit ? { startZeit: t.startZeit } : {}),
      ...(t.endZeit ? { endZeit: t.endZeit } : {}),
      ...(t.mengen && Object.keys(t.mengen).length ? { mengen: { ...t.mengen } } : {}),
    };
  });
  const verlauf = ertragsoptik(sim.tasks, sim.stammdaten ?? LEERE_STAMMDATEN, sim.kalender ?? LEERER_KALENDER)
    .map(v => ({ tag: v.tag, ertragKum: rappen(v.ertragKum), kostenKum: rappen(v.kostenKum) }));
  return { name: name.trim() || "Basisplan", am: am.toISOString(), ...(benutzer ? { von: benutzer } : {}), tasks, verlauf };
}

/** Verschiebung des Endes in Arbeitstagen (später = positiv); null, wenn der Task im Basisplan fehlt oder Termine fehlen */
export function abweichung(task: Task, basisplan: Basisplan, kalender: Kalender): number | null {
  const soll = basisplan.tasks[task.id];
  if (!soll || !gueltig(soll) || !gueltig(task)) return null;
  return arbeitstageVersatz(soll.end, task.end, kalender) || 0; // || 0: aus −0 wird 0
}

/** Aktueller Plan gegen Basisplan, Zeile für Zeile in der Reihenfolge des Gantts */
export function basisplanVergleich(tasks: Task[], basisplan: Basisplan, kalender: Kalender = LEERER_KALENDER): BasisplanZeile[] {
  const pfade = gruppenPfade(tasks);
  const nummern = berechneNummern(tasks);
  const index = new Map(tasks.map((t, i) => [t.id, i]));

  // Entfallene Tasks: im Basisplan, heute nicht mehr (oder heute eine Gruppe)
  const entfallen = Object.entries(basisplan.tasks)
    .filter(([id]) => { const i = index.get(id); return i === undefined || istGruppe(tasks, i); })
    .sort((a, b) => a[1].pos - b[1].pos);

  // Gruppen: Soll und Ist aus den Tasks darin (Soll inklusive der entfallenen)
  const sollJeGruppe = new Map<string, Zeitraum[]>(), istJeGruppe = new Map<string, Zeitraum[]>();
  const dazu = (m: Map<string, Zeitraum[]>, id: string, z: Zeitraum) => { const l = m.get(id); if (l) l.push(z); else m.set(id, [z]); };
  tasks.forEach((t, i) => {
    if (istGruppe(tasks, i)) return;
    const soll = basisplan.tasks[t.id];
    for (const g of pfade[i]) { dazu(istJeGruppe, g, t); if (soll) dazu(sollJeGruppe, g, soll); }
  });
  /** Gruppen über einem entfallenen Task, soweit es sie noch gibt */
  const gruppenVon = (b: BasisplanTask): string[] => {
    const g = b.gruppe !== undefined ? index.get(b.gruppe) : undefined;
    return g !== undefined && istGruppe(tasks, g) ? [tasks[g].id, ...pfade[g]] : [];
  };
  for (const [, b] of entfallen) for (const g of gruppenVon(b)) dazu(sollJeGruppe, g, b);

  const zeilen: BasisplanZeile[] = tasks.map((t, i) => {
    const kopf = { id: t.id, name: t.name, nr: nummern.get(t.id) ?? "", ebene: getOutlineLevel(t) };
    if (istGruppe(tasks, i)) {
      const soll = spanne(sollJeGruppe.get(t.id) ?? []), ist = spanne(istJeGruppe.get(t.id) ?? []);
      return { ...kopf, art: "gruppe", soll, ist, abw: soll && ist ? arbeitstageVersatz(soll.end, ist.end, kalender) || 0 : null };
    }
    const b = basisplan.tasks[t.id];
    const ist = gueltig(t) ? { start: t.start, end: t.end } : undefined;
    if (!b) return { ...kopf, art: "neu", ist, abw: null };
    const soll = gueltig(b) ? { start: b.start, end: b.end, startZeit: b.startZeit, endZeit: b.endZeit } : undefined;
    const abw = abweichung(t, basisplan, kalender);
    return { ...kopf, art: abw === null ? "offen" : abw > 0 ? "spaeter" : abw < 0 ? "frueher" : "gleich", soll, ist, abw };
  });
  if (entfallen.length === 0) return zeilen;

  // Entfallene einsortieren: nach dem Task, der im Basisplan davor stand und noch in derselben Gruppe liegt, sonst direkt
  // unter die Gruppe; gibt es die Gruppe nicht mehr, ans Ende
  const vorhanden = new Map<string, { id: string; pos: number }[]>(); // Gruppe → verbliebene Tasks
  tasks.forEach((t, i) => {
    const b = basisplan.tasks[t.id];
    if (!b || istGruppe(tasks, i)) return;
    const g = pfade[i][0] ?? "";
    const l = vorhanden.get(g);
    if (l) l.push({ id: t.id, pos: b.pos }); else vorhanden.set(g, [{ id: t.id, pos: b.pos }]);
  });
  const nachId = new Map<string | null, BasisplanZeile[]>();
  for (const [id, b] of entfallen) {
    const gruppen = gruppenVon(b);
    let davor: { id: string; pos: number } | undefined;
    for (const k of vorhanden.get(gruppen[0] ?? "") ?? []) if (k.pos < b.pos && (!davor || k.pos > davor.pos)) davor = k;
    const letzte = tasks.length ? tasks[tasks.length - 1].id : null;
    const nach = gruppen.length ? davor?.id ?? gruppen[0] : b.gruppe !== undefined ? letzte : davor?.id ?? null;
    const zeile: BasisplanZeile = {
      id, name: b.name, nr: "–", art: "entfallen", ebene: gruppen.length ? getOutlineLevel(tasks[index.get(gruppen[0])!]) + 1 : 1,
      soll: gueltig(b) ? { start: b.start, end: b.end, startZeit: b.startZeit, endZeit: b.endZeit } : undefined, abw: null, nach, gruppen,
    };
    const l = nachId.get(nach);
    if (l) l.push(zeile); else nachId.set(nach, [zeile]);
  }
  return [...(nachId.get(null) ?? []), ...zeilen.flatMap(z => [z, ...(nachId.get(z.id) ?? [])])];
}

/** Kennzahlen für den Tab Soll-Ist */
export function basisplanUebersicht(zeilen: BasisplanZeile[], kalender: Kalender = LEERER_KALENDER) {
  const zaehle = (a: BasisplanArt) => zeilen.filter(z => z.art === a).length;
  const blatt = zeilen.filter(z => z.art !== "gruppe");
  const sollEnde = spanne(blatt.flatMap(z => z.soll ? [z.soll] : []))?.end;
  const istEnde = spanne(blatt.flatMap(z => z.ist ? [z.ist] : []))?.end;
  return {
    sollEnde, istEnde,
    abwEnde: sollEnde && istEnde ? arbeitstageVersatz(sollEnde, istEnde, kalender) || 0 : null,
    alle: blatt.length, spaeter: zaehle("spaeter"), frueher: zaehle("frueher"), neu: zaehle("neu"), entfallen: zaehle("entfallen"),
    imBasisplan: blatt.filter(z => z.art !== "neu").length,
  };
}

/** Aktuellen und gespeicherten Verlauf auf eine gemeinsame Tagesachse legen: vor dem Beginn 0, nach dem Ende der letzte Wert */
export function verlaufAufGemeinsamerAchse(aktuell: VerlaufTag[], basis: VerlaufTag[]): { aktuell: VerlaufTag[]; basis: VerlaufTag[] } {
  if (!aktuell.length || !basis.length) return { aktuell, basis: [] };
  const von = aktuell[0].tag < basis[0].tag ? aktuell[0].tag : basis[0].tag;
  const letzterA = aktuell[aktuell.length - 1].tag, letzterB = basis[basis.length - 1].tag;
  const bis = letzterA > letzterB ? letzterA : letzterB;
  const start = parseDateUniversal(von);
  if (!start) return { aktuell, basis: [] };
  const tage: string[] = [];
  for (let i = 0; i < 40000; i++) {
    const tag = iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    if (tag > bis) break;
    tage.push(tag);
  }
  const auffuellen = (v: VerlaufTag[]) => {
    const nachTag = new Map(v.map(e => [e.tag, e]));
    let ertragKum = 0, kostenKum = 0;
    return tage.map(tag => {
      const e = nachTag.get(tag);
      if (e) { ertragKum = e.ertragKum; kostenKum = e.kostenKum; }
      return { tag, ertragKum, kostenKum };
    });
  };
  return { aktuell: auffuellen(aktuell), basis: auffuellen(basis) };
}

export function abwText(z: BasisplanZeile): string {
  if (z.art === "neu") return "neu";
  if (z.art === "entfallen") return "entfallen";
  return z.abw === null ? "–" : z.abw > 0 ? `+${z.abw}` : z.abw < 0 ? `−${-z.abw}` : "0";
}

export function abwFarbe(z: BasisplanZeile): string {
  if (z.art === "neu") return "#1f5f94";
  if (z.art === "entfallen" || z.abw === null) return "#5b6b79";
  return z.abw > 0 ? "#8f1d2f" : z.abw < 0 ? "#1c6b36" : "#4b5a67";
}

/** Farbe der Basisplan-Balken im Gantt und der gestrichelten Linie im Tab Kosten */
export const BASISPLAN_FARBE = "#7d8a96";
