// kranHelpers.ts — Kran-Stammdaten (SimProjekt.kraene) und Zeitraster-Buckets (Monat/Woche) für die
// Kranoptik (Tab AVOR), dazu Kranpersonal je Tag (Tab Ressourcen → Kräne & Personal) für Perfekte Auslastung und Optimierung.
// Reine Funktionen, kein UI. Verfügbarkeit ist bewusst grob: ein zusammenhängender von/bis-Zeitraum je
// Kran, keine Perioden-Liste (siehe Kran in types.ts).
import type { Task, Kran, Zeitraster, UnternehmerPersonal } from "../types";
import { parseDateUniversal } from "../types";
import type { Kalender } from "./kalenderHelpers";
import { istArbeitstag, getKW } from "./kalenderHelpers";
import { projektzeitraum, kranstundenJeTagFuerTask, aufwandJeTagUndPhaseFuerTask, personalauslastung } from "./avorHelpers";
import type { Stammdaten } from "./stammdatenHelpers";
import { istMengeKranpflichtig } from "./stammdatenHelpers";

/** Kolonne ohne Kran-Pool: je Gewerk + Unternehmer eine (Rechenkern ablaufKern.ts und Eingeplant) */
export const kolonnenSchluessel = (gewerkKey: string, unternehmer: string) => `kolonne|${gewerkKey}|${unternehmer}`;

function toIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface ZeitrasterBucket { key: string; label: string; start: string; end: string }

/** Teilt den Projektzeitraum (min/max Task-Termine) in Monats- oder Wochen-Buckets — Spalten der
 *  Kran-Verfügbarkeitsmatrix und, ab Etappe 3, der Kranoptik-Zeitreihe. Leer, wenn keine Tasks mit
 *  Terminen vorhanden sind. */
export function zeitrasterBuckets(tasks: Task[], raster: Zeitraster): ZeitrasterBucket[] {
  const zeitraum = projektzeitraum(tasks);
  if (!zeitraum) return [];
  const buckets: ZeitrasterBucket[] = [];

  if (raster === "woche") {
    const montagVon = (d: Date) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); const dow = (x.getDay() + 6) % 7; x.setDate(x.getDate() - dow); return x; };
    const cur = montagVon(zeitraum.start);
    const endWoche = montagVon(zeitraum.end);
    while (cur.getTime() <= endWoche.getTime()) {
      const start = new Date(cur);
      const end = new Date(cur); end.setDate(end.getDate() + 6);
      buckets.push({ key: toIso(start), label: `KW${getKW(start)}`, start: toIso(start), end: toIso(end) });
      cur.setDate(cur.getDate() + 7);
    }
    return buckets;
  }

  const cur = new Date(zeitraum.start.getFullYear(), zeitraum.start.getMonth(), 1);
  const endMonat = new Date(zeitraum.end.getFullYear(), zeitraum.end.getMonth(), 1);
  while (cur.getTime() <= endMonat.getTime()) {
    const start = new Date(cur.getFullYear(), cur.getMonth(), 1);
    const end = new Date(cur.getFullYear(), cur.getMonth() + 1, 0);
    buckets.push({
      key: `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}`,
      label: start.toLocaleDateString("de-CH", { month: "short", year: "2-digit" }),
      start: toIso(start), end: toIso(end),
    });
    cur.setMonth(cur.getMonth() + 1);
  }
  return buckets;
}

/** Überlappt der Verfügbarkeitszeitraum des Krans mit diesem Bucket? (grob, für die Matrix-Anzeige —
 *  ohne Rücksicht auf Wochenenden/Feiertage innerhalb des Buckets, siehe kranVerfuegbareArbeitstage). */
export function kranAktivInBucket(kran: Kran, bucket: { start: string; end: string }): boolean {
  const von = kran.verfuegbarVon ?? "0000-01-01";
  const bis = kran.verfuegbarBis ?? "9999-12-31";
  return von <= bucket.end && bis >= bucket.start;
}

/** Ist der Kran an diesem einzelnen Kalendertag verfügbar? */
export function istKranVerfuegbarAn(kran: Kran, iso: string): boolean {
  if (kran.verfuegbarVon && iso < kran.verfuegbarVon) return false;
  if (kran.verfuegbarBis && iso > kran.verfuegbarBis) return false;
  return true;
}

/** Arbeitstage eines Zeitraums, ohne Mindestwert 1 (anders als arbeitstageZwischen() in
 *  kalenderHelpers.ts, die für Task-Dauern nie 0 liefern darf) — hier ist 0 ein gültiges, wichtiges
 *  Ergebnis (Kran in diesem Bucket nicht verfügbar → keine Kapazität). */
export function arbeitstageInBereich(start: string, end: string, kalender: Kalender): number {
  if (start > end) return 0;
  const s = parseDateUniversal(start), e = parseDateUniversal(end);
  if (!s || !e) return 0;
  let count = 0;
  const cur = new Date(s.getTime());
  while (cur.getTime() <= e.getTime()) {
    if (istArbeitstag(toIso(cur), kalender)) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

/** Verfügbare Arbeitstage eines Krans innerhalb eines Buckets (Verfügbarkeitszeitraum auf den Bucket
 *  geclippt) — Grundlage für die Kran-Kapazität in der Kranoptik. */
export function kranVerfuegbareArbeitstage(kran: Kran, bucket: { start: string; end: string }, kalender: Kalender): number {
  const start = kran.verfuegbarVon && kran.verfuegbarVon > bucket.start ? kran.verfuegbarVon : bucket.start;
  const end = kran.verfuegbarBis && kran.verfuegbarBis < bucket.end ? kran.verfuegbarBis : bucket.end;
  return arbeitstageInBereich(start, end, kalender);
}

/** Personal je Unternehmer an diesem Tag (SimProjekt.unternehmerPersonal): grenze = höchstens so viele gleichzeitig (über alle
 *  Kräne und Arbeiten), unbegrenzt = wie Leistungsposition. Zeilen ohne Unternehmer oder ohne Personen (≥ 1) zählen nicht; mehrere
 *  Zeilen am selben Tag: unbegrenzt gewinnt, sonst die kleinste Grenze. */
export function unternehmerAmTag(liste: UnternehmerPersonal[] | undefined, iso: string): { grenze: Map<string, number>; unbegrenzt: Set<string> } {
  const grenze = new Map<string, number>();
  const unbegrenzt = new Set<string>();
  for (const z of liste ?? []) {
    const name = z.unternehmer.trim();
    if (!name || (z.von && iso < z.von) || (z.bis && iso > z.bis)) continue;
    if (z.unbegrenzt) { unbegrenzt.add(name); continue; }
    if (!(z.personen != null && z.personen >= 1)) continue;
    grenze.set(name, Math.min(grenze.get(name) ?? Infinity, Math.floor(z.personen)));
  }
  for (const u of unbegrenzt) grenze.delete(u);
  return { grenze, unbegrenzt };
}

/** Richtwert: so viele Personen kann ein Kran etwa versorgen — nur als Hinweis in Tab Ressourcen, keine Grenze in der Rechnung
 *  (die Grenze ist das erfasste Personal unter dem Kran, siehe kranPersonalTotalAmTag). */
export const RICHTWERT_PERSONEN_PRO_KRAN = 13;

/** Personal je Unternehmer unter dem Kran an diesem Tag (Tab Ressourcen → Kräne & Personal) — leer, wenn der Kran nicht
 *  verfügbar ist. Mehrere Zeilen desselben Unternehmers, die sich überschneiden, addieren sich. */
export function kranPersonalAmTag(kran: Kran, iso: string): Map<string, number> {
  const jeUnternehmer = new Map<string, number>();
  if (!istKranVerfuegbarAn(kran, iso)) return jeUnternehmer;
  for (const p of kran.personal ?? []) {
    const name = p.unternehmer.trim();
    if (!name || !(p.personen > 0)) continue;
    if ((p.von && iso < p.von) || (p.bis && iso > p.bis)) continue;
    jeUnternehmer.set(name, (jeUnternehmer.get(name) ?? 0) + p.personen);
  }
  return jeUnternehmer;
}

/** Kalendertag + n (YYYY-MM-DD) */
export function isoPlus(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return toIso(d);
}

/** «↓ von Kränen übernehmen» (Personal je Unternehmer): je Unternehmer und Zeitraum die Summe seines Personals unter allen Kränen
 *  als «höchstens». Zeiträume ergeben sich aus von/bis der Kräne und ihrer Personal-Zeilen; aufeinanderfolgende mit derselben Zahl
 *  werden zusammengefasst, Zeiträume ohne Personal unter einem Kran weggelassen (dort keine Grenze). von/bis leer = offen. */
export function personalJeUnternehmerAusKraenen(kraene: Kran[]): Omit<UnternehmerPersonal, "id">[] {
  const punkte = new Set<string>();
  for (const k of kraene) {
    if (k.verfuegbarVon) punkte.add(k.verfuegbarVon);
    if (k.verfuegbarBis) punkte.add(isoPlus(k.verfuegbarBis, 1));
    for (const p of k.personal ?? []) {
      if (p.von) punkte.add(p.von);
      if (p.bis) punkte.add(isoPlus(p.bis, 1));
    }
  }
  const starts = [...punkte].sort();
  // Abschnitte: vor dem ersten Punkt (offen), dann je Punkt bis zum Tag vor dem nächsten (der letzte offen)
  const abschnitte: { von?: string; bis?: string; tag: string }[] = [
    { bis: starts.length ? isoPlus(starts[0], -1) : undefined, tag: starts.length ? isoPlus(starts[0], -1) : "2000-01-01" },
    ...starts.map((s, i) => ({ von: s, bis: i + 1 < starts.length ? isoPlus(starts[i + 1], -1) : undefined, tag: s })),
  ];
  const unternehmer = [...new Set(kraene.flatMap(k => (k.personal ?? []).map(p => p.unternehmer.trim()).filter(Boolean)))];
  const ergebnis: Omit<UnternehmerPersonal, "id">[] = [];
  for (const u of unternehmer) {
    let offen: { von?: string; bis?: string; personen: number } | null = null;
    for (const a of abschnitte) {
      const n = kraene.reduce((s, k) => s + (kranPersonalAmTag(k, a.tag).get(u) ?? 0), 0);
      if (offen && n === offen.personen) { offen.bis = a.bis; continue; }
      if (offen) ergebnis.push({ unternehmer: u, ...offen });
      offen = n > 0 ? { von: a.von, bis: a.bis, personen: n } : null;
    }
    if (offen) ergebnis.push({ unternehmer: u, ...offen });
  }
  return ergebnis.map(z => ({ unternehmer: z.unternehmer, personen: z.personen, ...(z.von ? { von: z.von } : {}), ...(z.bis ? { bis: z.bis } : {}) }));
}

/** Personal unter dem Kran an diesem Tag = Summe seiner Unternehmer (0, wenn nicht verfügbar) — zugleich die Höchstzahl der
 *  Leute an kranpflichtigen Arbeiten dieses Krans. */
export function kranPersonalTotalAmTag(kran: Kran, iso: string): number {
  let summe = 0;
  for (const v of kranPersonalAmTag(kran, iso).values()) summe += v;
  return summe;
}

/** Grösstes Tagespersonal unter dem Kran in einem Zeitraum (Kalendertage, z.B. Monat/Woche der Kranoptik). */
export function kranPersonalMaxImBereich(kran: Kran, start: string, end: string): number {
  let max = 0;
  const s = parseDateUniversal(start), e = parseDateUniversal(end);
  if (!s || !e) return 0;
  for (const cur = new Date(s.getTime()); cur.getTime() <= e.getTime(); cur.setDate(cur.getDate() + 1)) max = Math.max(max, kranPersonalTotalAmTag(kran, toIso(cur)));
  return max;
}

/** Neuen Kran mit fortlaufendem Namen ("Kran 1", "Kran 2", …) anlegen. */
export function neuerKran(bestehende: Kran[]): Kran {
  let n = bestehende.length + 1;
  const namen = new Set(bestehende.map(k => k.name));
  while (namen.has(`Kran ${n}`)) n++;
  return { id: crypto.randomUUID(), name: `Kran ${n}` };
}

/** Anteilsfaktor eines Tasks an EINEM seiner zugeordneten Kräne — bei mehreren Kränen (Schnittstellen-
 *  Task zwischen zwei Kränen) IMMER automatisch gleichmässig verteilt (2→0.5, 3→0.33…), siehe
 *  Task.kraene in types.ts. Nie manuell einstellbar (Scheingenauigkeit vermeiden). */
export function kranAnteil(anzahlKraeneAmTask: number): number {
  return anzahlKraeneAmTask > 0 ? 1 / anzahlKraeneAmTask : 0;
}

/** Entfernt einen gelöschten Kran aus allen Task-Zuordnungen (Datenintegrität, siehe kranEntfernen()
 *  in KranVerfuegbarkeitManager.tsx) — leert Task.kraene vollständig, wenn dies der letzte zugeordnete
 *  Kran war, damit keine toten IDs zurückbleiben. */
export function kranAusTasksEntfernen(tasks: Task[], kranId: string): Task[] {
  return tasks.map(t => {
    if (!t.kraene?.includes(kranId)) return t;
    const neu = t.kraene.filter(id => id !== kranId);
    return { ...t, kraene: neu.length > 0 ? neu : undefined };
  });
}

export interface KranstundenSerie { kranId: string; kranName: string; bedarf: number[]; kapazitaet: number[] }

/** Geplante Kranstunden je Kran und Zeitraster-Bucket (Monat/Woche) gegen die aus der Verfügbarkeit
 *  abgeleitete Kapazität — Grundlage der Kranoptik (Tab AVOR). Bedarf je Task: Aufwand der kranpflichtigen
 *  Gewerke ÷ Kolonne (Einsatzzeit der Kolonne laut Leistungswert, siehe kranstundenJeTagFuerTask in
 *  avorHelpers.ts), bei mehreren zugeordneten Kränen anteilig gleichmässig verteilt (kranAnteil — 0.5/0.33…). */
export function kranstundenProKranUndBucket(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten, kalender: Kalender, raster: Zeitraster): { buckets: ZeitrasterBucket[]; serien: KranstundenSerie[]; ohneKran: number[] } {
  const buckets = zeitrasterBuckets(tasks, raster);
  const ohneKran: number[] = new Array(buckets.length).fill(0);
  if (buckets.length === 0) return { buckets, serien: [], ohneKran };

  const serien: KranstundenSerie[] = kraene.map(k => ({
    kranId: k.id, kranName: k.name,
    bedarf: new Array(buckets.length).fill(0),
    kapazitaet: buckets.map(b => kranVerfuegbareArbeitstage(k, b, kalender) * stammdaten.arbeitszeitStdProTag),
  }));
  const serieByKranId = new Map(serien.map(s => [s.kranId, s]));
  const kranById = new Map(kraene.map(k => [k.id, k]));
  const bucketIndexFuer = (iso: string) => buckets.findIndex(b => iso >= b.start && iso <= b.end);

  for (const t of tasks) {
    const kranIds = kraeneDesTasks(t, kraene);
    if (t.isGroup || !t.mengen) continue;
    const hatKranGewerk = Object.keys(t.mengen).some(k => (t.mengen![k] ?? 0) > 0 && istMengeKranpflichtig(stammdaten, k, t.bauteilKuerzel));
    if (!hatKranGewerk) continue;

    // je Tag auf die an diesem Tag verfügbaren Kräne des Tasks gleichmässig verteilt; keiner verfügbar (oder Task ohne Kran)
    // → ohneKran: Kranarbeit, für die kein Kran da ist
    for (const [iso, stunden] of kranstundenJeTagFuerTask(t, stammdaten, kalender)) {
      const bi = bucketIndexFuer(iso);
      if (bi === -1) continue;
      const verfuegbar = kranIds.filter(id => istKranVerfuegbarAn(kranById.get(id)!, iso)).map(id => serieByKranId.get(id)!);
      if (verfuegbar.length === 0) { ohneKran[bi] += stunden; continue; }
      const anteil = kranAnteil(verfuegbar.length);
      for (const s of verfuegbar) s.bedarf[bi] += stunden * anteil;
    }
  }
  return { buckets, serien, ohneKran };
}

/** Zeiträume (Index), in denen mindestens ein Kran mehr Kranstunden braucht, als er hat (Rundungsreste zählen nicht) */
export function zeitraeumeUeberKapazitaet(serien: KranstundenSerie[]): number[] {
  return (serien[0]?.bedarf ?? []).map((_, i) => i).filter(i => serien.some(s => s.bedarf[i] > s.kapazitaet[i] + 0.05));
}

/** Kräne eines Tasks: die in Tab Kalkulation (Spalte Kräne) zugewiesenen — gibt es nur einen Kran, gelten Tasks ohne Zuweisung
 *  automatisch als Tasks dieses Krans. */
export function kraeneDesTasks(t: Task, kraene: Kran[]): string[] {
  const zugewiesen = (t.kraene ?? []).filter(id => kraene.some(k => k.id === id));
  if (zugewiesen.length > 0) return zugewiesen;
  return kraene.length === 1 ? [kraene[0].id] : [];
}

/** Leistungsposition eines Tages, die nicht aus einem Kran-Pool besetzt wird, mit Grund (Anzeige in Tab AVOR). */
export interface OhnePool { position: string; label: string; kolonne: number; grund: string; unterKran: boolean }
/** jeGewerk: ob das Gewerk an diesem Tag unter einem Kran arbeitet (aus dessen Personal) und wie viele Personen ohne Kran es
 *  einplant (Min. Personen seiner Positionen ohne Kran) — die Zeilen der Tagesangaben in Tab AVOR ergeben so das Total. */
export interface EingeplantTag { kranPersonal: number; kolonnen: number; total: number; ohnePool: OhnePool[]; jeGewerk: Record<string, { unterKran: boolean; ohneKran: number }> }

/** Eingeplantes Personal je Tag (Linie "Perfekte Auslastung" und Total "Eingeplant" in Tab AVOR) — dieselben Leute wie im
 *  Rechenkern (ablaufKern.ts):
 *  - Kranpersonal: je an diesem Tag verfügbaren Kran das Personal seiner Unternehmer (Tab Ressourcen → Kräne & Personal); ohne
 *    Personal die Kolonnen kranpflichtiger Arbeiten an Tasks dieses Krans, die nicht aus einem Pool kommen. Auch an Tagen ohne
 *    Arbeit, damit nicht ausgelastetes Personal sichtbar wird.
 *  - Kolonnen ohne Kran: nicht kranpflichtige Positionen und Tasks ohne Kran (bei nur einem Kran gelten alle Tasks als seine) —
 *    je Gewerk + Unternehmer eine Kolonne, je Tag einmal mit den grössten Min. Personen ihrer Positionen an diesem Tag. Arbeitet
 *    dieselbe Kolonne am Tag auch unter einem Kran, zählt sie dort.
 *  - Personal je Unternehmer (unternehmer, unternehmerAmTag): «wie Leistungsposition» zählt mit der Arbeit des Tages ÷ Std./Tag (die
 *    Leute kommen, wenn Arbeit da ist), «höchstens n» kappt alle Leute des Unternehmers (Pools und Kolonnen) auf n.
 *  ohnePool nennt je Tag die Positionen, die nicht aus einem Kran-Pool besetzt werden, mit Grund. */
export function eingeplantesPersonalJeTag(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten, kalender: Kalender, tage: string[],
  unternehmer: UnternehmerPersonal[] = []): Map<string, EingeplantTag> {
  const kranById = new Map(kraene.map(k => [k.id, k]));
  const gewerkLabel = new Map(stammdaten.gewerke.map(g => [g.key, g.label]));
  const std = stammdaten.arbeitszeitStdProTag || 8;
  const unternehmerCache = new Map<string, ReturnType<typeof unternehmerAmTag>>();
  const amTag = (iso: string) => { let u = unternehmerCache.get(iso); if (!u) { u = unternehmerAmTag(unternehmer, iso); unternehmerCache.set(iso, u); } return u; };
  // Tag → Kolonne (Gewerk + Unternehmer) → grösste Min. Personen und Kran, unter dem sie arbeitet (null = ohne Kran)
  type Kol = { gewerkKey: string; unternehmer: string; personen: number; kranId: string | null };
  const kolonnenJeTag = new Map<string, Map<string, Kol>>();
  const ohnePoolJeTag = new Map<string, Map<string, OhnePool>>();
  const unterKranGewerkeJeTag = new Map<string, Set<string>>(); // Tag → Gewerke, die unter einem Kran arbeiten
  for (const t of tasks) {
    const kranIds = kraeneDesTasks(t, kraene);
    for (const [iso, liste] of aufwandJeTagUndPhaseFuerTask(t, stammdaten, kalender)) {
      for (const a of liste) {
        if (!(a.personenstunden > 1e-9)) continue;
        const kraeneHeute = a.phase.kranpflichtig ? kranIds.filter(id => istKranVerfuegbarAn(kranById.get(id)!, iso)) : [];
        if (a.phase.unternehmer && amTag(iso).unbegrenzt.has(a.phase.unternehmer)) {
          // wie Leistungsposition: so viele Leute, wie die Arbeit des Tages braucht
          const jeKolonne = kolonnenJeTag.get(iso) ?? new Map<string, Kol>();
          const key = `unbegrenzt|${a.phase.gewerkKey}|${a.phase.unternehmer}`;
          const bisher = jeKolonne.get(key);
          jeKolonne.set(key, { gewerkKey: a.phase.gewerkKey, unternehmer: a.phase.unternehmer, personen: (bisher?.personen ?? 0) + a.personenstunden / std, kranId: null });
          kolonnenJeTag.set(iso, jeKolonne);
          continue;
        }
        const unterKranMerken = () => { const g = unterKranGewerkeJeTag.get(iso) ?? new Set<string>(); g.add(a.phase.gewerkKey); unterKranGewerkeJeTag.set(iso, g); };
        if (a.phase.unternehmer && kraeneHeute.some(id => (kranPersonalAmTag(kranById.get(id)!, iso).get(a.phase.unternehmer) ?? 0) > 0)) { unterKranMerken(); continue; } // aus dem Pool
        const grund = !a.phase.kranpflichtig ? "nicht kranpflichtig"
          : kranIds.length === 0 ? "Task ohne Kran (Tab Kalkulation → Kräne)"
          : kraeneHeute.length === 0 ? "Kran an diesem Tag nicht verfügbar"
          : !a.phase.unternehmer ? "kein Unternehmer bei der Leistungsposition (Tab Ressourcen)"
          : `${a.phase.unternehmer} hat kein Personal unter dem Kran (nur Kranzeit)`;
        const kuerzel = a.phase.position.split("::")[1] ?? "";
        const ohne = ohnePoolJeTag.get(iso) ?? new Map<string, OhnePool>();
        ohne.set(a.phase.position, { position: a.phase.position, label: `${gewerkLabel.get(a.phase.gewerkKey) ?? a.phase.gewerkKey} · ${kuerzel}`,
          kolonne: a.phase.kolonne, grund, unterKran: kraeneHeute.length > 0 });
        ohnePoolJeTag.set(iso, ohne);
        // Kolonne zählt nur dann zum Kranpersonal, wenn unter dem Kran gar kein Personal eingetragen ist — sonst gilt das Personal
        // unter dem Kran nur für die eingetragenen Unternehmer und die Kolonne kommt dazu (sie braucht nur Kranzeit, siehe ablaufKern)
        const kranOhnePersonal = kraeneHeute.find(id => kranPersonalTotalAmTag(kranById.get(id)!, iso) === 0) ?? null;
        if (kranOhnePersonal) unterKranMerken();
        const jeKolonne = kolonnenJeTag.get(iso) ?? new Map<string, Kol>();
        const key = kolonnenSchluessel(a.phase.gewerkKey, a.phase.unternehmer);
        const bisher = jeKolonne.get(key);
        jeKolonne.set(key, { gewerkKey: a.phase.gewerkKey, unternehmer: a.phase.unternehmer, personen: Math.max(bisher?.personen ?? 0, a.phase.kolonne), kranId: bisher?.kranId ?? kranOhnePersonal });
        kolonnenJeTag.set(iso, jeKolonne);
      }
    }
  }
  const ergebnis = new Map<string, EingeplantTag>();
  for (const iso of tage) {
    const jeKolonne = [...(kolonnenJeTag.get(iso)?.values() ?? [])].map(c => ({ ...c })); // Kopie: die Grenze kappt unten
    const { grenze, unbegrenzt } = amTag(iso);
    let kranPersonal = 0;
    const unterKranJeU = new Map<string, number>(); // Leute je Unternehmer, die im Kranpersonal zählen (für die Grenze)
    const plus = (u: string, n: number) => unterKranJeU.set(u, (unterKranJeU.get(u) ?? 0) + n);
    if (istArbeitstag(iso, kalender)) for (const k of kraene) {
      if (!istKranVerfuegbarAn(k, iso)) continue;
      // Personal unter dem Kran ist die Grenze; Kolonnen ohne Pool an seinen Tasks zählen darin (ohne Personal: keine Grenze).
      // «So viele wie nötig» hat keinen Pool (zählt bei den Kolonnen)
      const jeU = [...kranPersonalAmTag(k, iso)].filter(([u]) => !unbegrenzt.has(u));
      const pool = jeU.reduce((s, [, n]) => s + n, 0);
      if (pool > 0) { kranPersonal += pool; for (const [u, n] of jeU) plus(u, n); }
      else for (const c of jeKolonne.filter(c => c.kranId === k.id)) { kranPersonal += c.personen; plus(c.unternehmer, c.personen); }
    }
    const ausserhalb = jeKolonne.filter(c => c.kranId === null);
    // Grenze je Unternehmer: zuerst das Kranpersonal kappen, den Rest bei seinen Kolonnen ohne Kran
    for (const [u, g] of grenze) {
      let zuViel = (unterKranJeU.get(u) ?? 0) + ausserhalb.filter(c => c.unternehmer === u).reduce((s, c) => s + c.personen, 0) - g;
      if (zuViel <= 0) continue;
      const vomKran = Math.min(zuViel, unterKranJeU.get(u) ?? 0);
      kranPersonal -= vomKran; zuViel -= vomKran;
      for (const c of ausserhalb) if (zuViel > 0 && c.unternehmer === u) { const weg = Math.min(zuViel, c.personen); c.personen -= weg; zuViel -= weg; }
    }
    const kolonnen = ausserhalb.reduce((s, c) => s + c.personen, 0);
    const jeGewerk: EingeplantTag["jeGewerk"] = {};
    for (const g of unterKranGewerkeJeTag.get(iso) ?? []) jeGewerk[g] = { unterKran: true, ohneKran: 0 };
    for (const c of ausserhalb) {
      if (c.personen <= 1e-9) continue;
      const g = c.gewerkKey;
      jeGewerk[g] = { unterKran: jeGewerk[g]?.unterKran ?? false, ohneKran: (jeGewerk[g]?.ohneKran ?? 0) + c.personen };
    }
    ergebnis.set(iso, { kranPersonal, kolonnen, total: kranPersonal + kolonnen, ohnePool: [...(ohnePoolJeTag.get(iso)?.values() ?? [])], jeGewerk });
  }
  return ergebnis;
}

/** Kranarbeit ohne Kran oder ohne Personal (Warnung in Tab Ressourcen → Kräne & Personal und Tab AVOR → Kranoptik):
 *  - ohneKran: Tage mit Arbeit an kranpflichtigen Leistungspositionen, an denen keiner der Kräne des Tasks verfügbar ist (auch Task
 *    ohne Kran bzw. noch kein Kran angelegt) — mit den betroffenen Tasks.
 *  - ohnePersonal je Kran: Tage, an denen der Kran verfügbar ist und Arbeit an seinen Tasks hat, aber kein Personal unter ihm
 *    erfasst ist (nur bei Kränen mit Personal-Zeilen) — dort plant "Auslastung optimieren" ohne Personalgrenze. */
export interface KranLuecke { tage: string[]; taskIds: string[] }
export function kranLuecken(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten, kalender: Kalender): { ohneKran: KranLuecke; ohnePersonal: Map<string, KranLuecke> } {
  const kranById = new Map(kraene.map(k => [k.id, k]));
  const ohneKranTage = new Set<string>(), ohneKranTasks = new Set<string>();
  const ohnePers = new Map<string, { tage: Set<string>; tasks: Set<string> }>();
  for (const t of tasks) {
    if (t.isGroup) continue;
    const kranIds = kraeneDesTasks(t, kraene);
    for (const [iso, liste] of aufwandJeTagUndPhaseFuerTask(t, stammdaten, kalender)) {
      if (!liste.some(a => a.phase.kranpflichtig && a.personenstunden > 1e-9)) continue;
      const verfuegbar = kranIds.filter(id => istKranVerfuegbarAn(kranById.get(id)!, iso));
      if (verfuegbar.length === 0) { ohneKranTage.add(iso); ohneKranTasks.add(t.id); continue; }
      for (const id of verfuegbar) {
        const k = kranById.get(id)!;
        if (!(k.personal ?? []).some(p => p.unternehmer.trim() && p.personen > 0) || kranPersonalTotalAmTag(k, iso) > 0) continue;
        const e = ohnePers.get(id) ?? { tage: new Set<string>(), tasks: new Set<string>() };
        e.tage.add(iso); e.tasks.add(t.id);
        ohnePers.set(id, e);
      }
    }
  }
  return {
    ohneKran: { tage: [...ohneKranTage].sort(), taskIds: [...ohneKranTasks] },
    ohnePersonal: new Map([...ohnePers].map(([id, e]) => [id, { tage: [...e.tage].sort(), taskIds: [...e.tasks] }])),
  };
}

/** «Kran fehlt» direkt beheben (Knopf in Tab Ressourcen → Kräne & Personal): der Kran, dem die betroffenen Tasks am häufigsten
 *  zugewiesen sind (kraeneDesTasks), wird bis zum letzten fehlenden Tag verlängert bzw. ab dem ersten verfügbar gemacht. null, wenn
 *  das nicht hilft (z.B. mehrere Kräne und den Tasks keiner zugewiesen, oder die Lücke liegt nicht vor/nach seiner Verfügbarkeit). */
export interface KranVerlaengerung { kranId: string; von?: string; bis?: string }
export function kranVerlaengernVorschlag(tasks: Task[], kraene: Kran[], luecke: KranLuecke): KranVerlaengerung | null {
  if (luecke.tage.length === 0) return null;
  const byId = new Map(tasks.map(t => [t.id, t]));
  const zaehler = new Map<string, number>();
  for (const id of luecke.taskIds) {
    const t = byId.get(id);
    if (t) for (const k of kraeneDesTasks(t, kraene)) zaehler.set(k, (zaehler.get(k) ?? 0) + 1);
  }
  const kranId = [...zaehler].sort((a, b) => b[1] - a[1])[0]?.[0];
  const kran = kraene.find(k => k.id === kranId);
  if (!kran) return null;
  const erster = luecke.tage[0], letzter = luecke.tage[luecke.tage.length - 1];
  const von = kran.verfuegbarVon && erster < kran.verfuegbarVon ? erster : undefined;
  const bis = kran.verfuegbarBis && letzter > kran.verfuegbarBis ? letzter : undefined;
  return von || bis ? { kranId: kran.id, von, bis } : null;
}

/** Verlängerung anwenden: Verfügbarkeit des Krans und Personal-Zeilen, die genau an seinem bisherigen Anfang/Ende anfangen/aufhören */
export function kranVerlaengern(kraene: Kran[], v: KranVerlaengerung): Kran[] {
  return kraene.map(k => {
    if (k.id !== v.kranId) return k;
    return {
      ...k, verfuegbarVon: v.von ?? k.verfuegbarVon, verfuegbarBis: v.bis ?? k.verfuegbarBis,
      personal: k.personal?.map(p => ({ ...p,
        von: v.von && p.von && p.von === k.verfuegbarVon ? v.von : p.von,
        bis: v.bis && p.bis && p.bis === k.verfuegbarBis ? v.bis : p.bis })),
    };
  });
}

/** Zusammenhängende Zeiträume aus sortierten Tagen (Lücken bis 7 Kalendertage, z.B. Wochenenden/Feiertage, überbrückt) —
 *  für kurze Meldungen wie "13.05.–30.06.2027". */
export function tageAlsZeitraeume(tage: string[]): { von: string; bis: string }[] {
  const ergebnis: { von: string; bis: string }[] = [];
  for (const iso of tage) {
    const letzter = ergebnis[ergebnis.length - 1];
    if (letzter && (new Date(iso).getTime() - new Date(letzter.bis).getTime()) / 86400000 <= 7) letzter.bis = iso;
    else ergebnis.push({ von: iso, bis: iso });
  }
  return ergebnis;
}

/** true, sobald bei irgendeinem Kran Personal erfasst ist. */
export function hatKranPersonal(kraene: Kran[]): boolean {
  return kraene.some(k => (k.personal ?? []).some(p => p.unternehmer.trim() && p.personen > 0));
}

/** Ø Auslastung des eingeplanten Personals über das ganze Bauprogramm (Vorschau "Auslastung optimieren"): Arbeit aller Tage
 *  (Personenstunden) ÷ (eingeplantes Personal × Std./Tag), nur Arbeitstage mit eingeplantem Personal. null ohne Personal. */
export function durchschnittlicheAuslastung(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten, kalender: Kalender, unternehmer: UnternehmerPersonal[] = []): number | null {
  const personal = personalauslastung(tasks, stammdaten, kalender);
  const eingeplant = eingeplantesPersonalJeTag(tasks, kraene, stammdaten, kalender, personal.map(p => p.tag), unternehmer);
  let arbeit = 0, kapazitaet = 0;
  for (const tw of personal) {
    const e = eingeplant.get(tw.tag)?.total ?? 0;
    if (!(e > 0)) continue;
    arbeit += Object.values(tw.werte).reduce((s, v) => s + v, 0);
    kapazitaet += e;
  }
  return kapazitaet > 0 ? arbeit / kapazitaet : null;
}
