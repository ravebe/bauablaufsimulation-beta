// ablaufRegeln.ts — Ablaufregeln (Tab Bauablauf → Regeln, SimProjekt.ablaufRegeln): «erst A fertig, dann B», z.B. Elemente erst
// versetzen, wenn die Platte darunter fertig ist, oder die Kanalisation einer Etappe vor ihrem Magerbeton. Jede Regel wählt zwei
// Mengen von Tasks (Gruppe, Bauteilart, Kategorie, Unternehmer, Name) und einen Bezug (überall / in derselben Gruppe / Gruppe
// darunter). Daraus entstehen automatische Vorgänger (Task.regelVorgaenger, blau) — so gelten die Regeln überall, wo Vorgänger
// gelten: Optimieren (jede Reihenfolge), Automatisch nachführen, Nur Dauern übernehmen, Folge-Tasks ausrichten, Gantt, Export.
// Läuft nach jeder Änderung einer Simulation (useUndo.ts, vor dem Nachführen) und bestimmt die Regel-Vorgänger neu: nur nötige
// Verknüpfungen (ist A über einen anderen Vorgänger schon gesichert, entfällt die direkte), keine Zirkelbezüge. Von Hand gesetzte
// Vorgänger bleiben; ein gleicher automatischer (Auto-Vorgänger/Optimieren) wird zum Regel-Vorgänger. Neue Regel-Vorgänger schieben
// Tasks, die zu früh beginnen, samt Nachfolgern nach hinten (nie nach vorne).
import type { Task, AblaufRegel, RegelBedingung, RegelFeld, SimProjekt, GruppenReihenfolge } from "../types";
import { istGruppe, getOutlineLevel, vorgaengerListe, mitVorgaengern, vorgaengerStart, verschiebeAufStart, taskAufStart, MAX_VORGAENGER } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, alleKuerzel, istMengeKranpflichtig } from "./stammdatenHelpers";
import type { Kalender } from "./kalenderHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { startZeitpunkt, endZeitpunkt, vergleicheZeitpunkte } from "./zeitHelpers";
import { gruppenJeTask, gruppenStruktur, gruppenReihenfolgeAbgleichen, bauablaufReihenfolge } from "./gruppenReihenfolge";

export const REGEL_FELD_LABEL: Record<RegelFeld, string> = {
  gruppe: "Gruppe", kuerzel: "Bauteilart", kategorie: "Kategorie", unternehmer: "Unternehmer", name: "Task-Name enthält",
};

/** Kategorien (Gewerk-keys) und Unternehmer eines Tasks: Raten seines Bauteil-Kürzels — hat er Mengen, nur die mit Menge. */
function merkmale(t: Task, stammdaten: Stammdaten): { kategorien: Set<string>; unternehmer: Set<string> } {
  const kategorien = new Set<string>(), unternehmer = new Set<string>();
  if (!t.bauteilKuerzel) return { kategorien, unternehmer };
  const mitMenge = !!t.mengen && Object.values(t.mengen).some(m => !!m);
  for (const g of stammdaten.gewerke) {
    const rate = g.raten.find(r => r.kuerzel === t.bauteilKuerzel);
    if (!rate || (mitMenge && !t.mengen![g.key])) continue;
    kategorien.add(g.key);
    if (rate.unternehmer?.trim()) unternehmer.add(rate.unternehmer.trim());
  }
  return { kategorien, unternehmer };
}

type Merkmale = ReturnType<typeof merkmale>;

/** Wirkt die Regel? Eingeschaltet und jede Bedingung mit mindestens einem Wert — eine noch nicht ausgefüllte Bedingung würde
 *  sonst alle Tasks treffen (z.B. Vorlage «Platte darunter», bevor die Bauteilart gewählt ist). */
export function regelWirkt(r: AblaufRegel): boolean {
  return r.aktiv && [...r.vor, ...r.nach].every(b => b.werte.some(w => w.trim()));
}

/** Trifft die Bedingung zu? (einer der Werte) */
function bedingungTrifft(b: RegelBedingung, t: Task, m: Merkmale, gruppen: Map<number, string> | undefined): boolean {
  const werte = b.werte.map(w => w.trim()).filter(Boolean);
  switch (b.feld) {
    case "gruppe": { const g = gruppen?.get(b.ebene ?? 1); return !!g && werte.includes(g); }
    case "kuerzel": return !!t.bauteilKuerzel && werte.includes(t.bauteilKuerzel);
    case "kategorie": return werte.some(w => m.kategorien.has(w));
    case "unternehmer": return werte.some(w => m.unternehmer.has(w));
    case "name": { const n = t.name.toLowerCase(); return werte.some(w => n.includes(w.toLowerCase())); }
  }
}

/** Meilensteine und Platzhalter (keine Leistungsposition und keine feste Dauer) bleiben im Ablauf, wo sie sind: Regeln setzen sie
 *  nicht als «dann beginnt» und schieben sie nicht — als «Erst fertig» (z.B. Baubewilligung vor dem Aushub) gelten sie. */
export const bleibtStehen = (t: Task) => !!t.meilenstein || (!t.bauteilKuerzel && t.berechneteDauerManuell == null);

/** Mit «Erst nach …» herausgelöst (erstNach.ts) und der Vorgänger besteht noch */
export const istErstNach = (t: Task) => !!t.erstNach?.length && vorgaengerListe(t).some(v => t.erstNach!.includes(v.id));

/** Nachzügler: Tasks aus Regeln «erst nach dem Kranabbau» (z.B. Decke der Kranaussparung) und mit «Erst nach …» herausgelöste Bauteile —
 *  andere warten nie auf sie */
export function nachzuegler(tasks: Task[], regeln: AblaufRegel[], stammdaten: Stammdaten = LEERE_STAMMDATEN): Set<string> {
  const aktive = regeln.filter(r => r.nachKran && regelWirkt(r));
  const erst = tasks.filter(istErstNach).map(t => t.id);
  if (!aktive.length) return new Set(erst);
  const gruppen = gruppenJeTask(tasks);
  return new Set(erst.concat(tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i)
    && aktive.some(r => r.nach.every(b => bedingungTrifft(b, t, merkmale(t, stammdaten), gruppen.get(t.id)) !== !!b.nicht))).map(t => t.id)));
}

/** Tasks, die eine Regel betrifft: vor = «Erst fertig», nach = «dann beginnt» — zum Markieren im Modell. Leer, solange eine Bedingung
 *  keinen Wert hat (wie regelWirkt); ob die Regel eingeschaltet ist, spielt keine Rolle. */
export function regelTasks(r: AblaufRegel, tasks: Task[], stammdaten: Stammdaten = LEERE_STAMMDATEN): { vor: Task[]; nach: Task[] } {
  if (!regelWirkt({ ...r, aktiv: true })) return { vor: [], nach: [] };
  const gruppen = gruppenJeTask(tasks), echte = tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));
  const passt = (bed: RegelBedingung[], t: Task) => { const m = merkmale(t, stammdaten); return bed.every(b => bedingungTrifft(b, t, m, gruppen.get(t.id)) !== !!b.nicht); };
  const nach = echte.filter(t => !bleibtStehen(t) && passt(r.nach, t)), ids = new Set(nach.map(t => t.id));
  return { nach, vor: r.nachKran ? echte.filter(t => !ids.has(t.id) && Object.entries(t.mengen ?? {}).some(([k, m]) => m > 0 && istMengeKranpflichtig(stammdaten, k, t.bauteilKuerzel)))
    : echte.filter(t => passt(r.vor, t)) };
}

export interface RegelErgebnis {
  tasks: Task[];
  /** je Regel-ID: so viele Vorgänger hat sie gesetzt (nach dem Weglassen unnötiger) */
  anzahl: Map<string, number>;
  /** übersprungene Verknüpfungen, die einen Zirkelbezug ergeben hätten */
  zirkel: number;
  /** dieselben einzeln: Regel und die Verknüpfung A → B, die nicht gesetzt wurde (B ist schon vor A) — für «Zeigen» im Editor */
  zirkelStellen: { regel: string; a: string; b: string }[];
  /** gesetzte Regel-Vorgänger: «B|A» → Regel-ID (welche Regel A zum Vorgänger von B gemacht hat) */
  herkunft: Map<string, string>;
  /** Tasks mit mehr als MAX_VORGAENGER Vorgängern — die überzähligen Regel-Vorgänger fehlen */
  zuViele: string[];
  /** je Regel-ID mit Gruppenbezug: so viele «dann beginnt»-Tasks stecken auf dieser Ebene in keiner Gruppe — für sie gilt die Regel nicht */
  ohneGruppe: Map<string, number>;
  /** Regeln, die nichts bewirken können, weil auf eine oder beide Seiten kein Task passt */
  ohneTreffer: Map<string, "vor" | "nach" | "beide">;
}

/** Tasks (ids), die vor dem Ende ihrer Vorgänger (+ Wartetage) beginnen, auf den frühestmöglichen Start schieben — samt allen
 *  Nachfolgern, die dadurch zu früh beginnen; nie nach vorne. Über eine Nachfolger-Liste statt das ganze Gantt je Schritt (wie
 *  kaskadiereNachfolger), damit es auch bei sehr vielen Tasks schnell bleibt. Gruppen: verschiebt sich ein Task, kann sich das
 *  Ende seiner Übergruppen ändern — deren Nachfolger werden mitgeprüft; eine verschobene Gruppe nimmt ihre Kinder mit. */
function nachHintenSchieben(tasks: Task[], ids: string[], kalender: Kalender): Task[] {
  // Meilensteine und Platzhalter bleiben, wo sie sind (auch nicht über eine Kette von Vorgängern)
  let erg = [...tasks]; // eigene Kopie — Tasks werden unten direkt an ihrer Stelle ersetzt
  const nachfolger = new Map<string, string[]>();
  for (const t of tasks) for (const v of vorgaengerListe(t)) nachfolger.set(v.id, [...(nachfolger.get(v.id) ?? []), t.id]);
  // Übergruppen je Task (Gliederung), Kinder je Gruppe
  const uebergruppen = new Map<string, string[]>(), kinder = new Map<string, string[]>();
  const stapel: { id: string; level: number }[] = [];
  tasks.forEach((t, i) => {
    const level = getOutlineLevel(t);
    while (stapel.length && stapel[stapel.length - 1].level >= level) stapel.pop();
    uebergruppen.set(t.id, stapel.map(s => s.id));
    for (const s of stapel) kinder.set(s.id, [...(kinder.get(s.id) ?? []), t.id]);
    if (istGruppe(tasks, i)) stapel.push({ id: t.id, level });
  });
  const index = new Map(tasks.map((t, i) => [t.id, i])); // verschiebeAufStart behält die Reihenfolge
  // Warteschlange mit Lesezeiger statt shift() und Tasks direkt an ihrer Stelle ersetzen (eigene Kopie) statt je Verschiebung das
  // ganze Gantt zu durchsuchen und zu kopieren — sonst wächst die Rechenzeit quadratisch (5'000 Tasks: mehrere Sekunden)
  // jeder Task höchstens einmal gleichzeitig in der Warteschlange (sonst prüft ein Task mit vielen Vorgängern, z.B. eine Stütze nach
  // allen Wänden des Geschosses, seine Vorgänger einmal je verschobenem Vorgänger)
  const queue = [...new Set(ids)];
  const wartet = new Set(queue);
  let kopf = 0;
  const maxSchritte = (tasks.length + 1) * (MAX_VORGAENGER + 1) * 4; // Schutz gegen Zyklen in alten Daten
  while (kopf < queue.length && kopf < maxSchritte) {
    const id = queue[kopf++];
    wartet.delete(id);
    const i = index.get(id) ?? -1;
    const t = erg[i];
    if (!t || !t.start || bleibtStehen(t)) continue;
    const frueh = vorgaengerStart(erg, t, kalender, index);
    if (!frueh || vergleicheZeitpunkte(frueh, startZeitpunkt(t)) <= 0) continue;
    if (t.isGroup || istGruppe(erg, i)) erg = verschiebeAufStart(erg, id, frueh, kalender); // Gruppe nimmt ihre Kinder mit (selten)
    else erg[i] = taskAufStart(t, frueh, kalender);
    // geändert: der Task selbst, seine Übergruppen (Ende) und bei einer Gruppe ihre Kinder → deren Nachfolger prüfen
    for (const x of [id, ...(uebergruppen.get(id) ?? []), ...(kinder.get(id) ?? [])]) for (const n of nachfolger.get(x) ?? []) if (!wartet.has(n)) { wartet.add(n); queue.push(n); }
  }
  return erg;
}

/** Regel-Vorgänger aller Tasks neu bestimmen (siehe Kopf). Ändert sich nichts, kommt dasselbe tasks-Array zurück. */
export function regelnAnwenden(tasks: Task[], regeln: AblaufRegel[], stammdaten: Stammdaten = LEERE_STAMMDATEN,
  reihenfolge?: GruppenReihenfolge, kalender: Kalender = LEERER_KALENDER): RegelErgebnis {
  const anzahl = new Map<string, number>();
  let zirkel = 0;
  const zirkelStellen: RegelErgebnis["zirkelStellen"] = [];
  const herkunft = new Map<string, string>();
  const zuViele: string[] = [];
  const ohneGruppe = new Map<string, number>();
  const ohneTreffer: RegelErgebnis["ohneTreffer"] = new Map();

  // 1. bisherige Regel-Vorgänger entfernen — sie werden neu bestimmt
  let erg = tasks.map(t => {
    if (!t.regelVorgaenger?.length) return t;
    const weg = new Set(t.regelVorgaenger);
    return { ...mitVorgaengern(t, vorgaengerListe(t).filter(v => !weg.has(v.id))), regelVorgaenger: undefined };
  });

  const aktive = regeln.filter(regelWirkt);
  if (aktive.length > 0) {
    const echte = erg.filter((t, i) => !t.isGroup && !istGruppe(erg, i));
    const gruppen = gruppenJeTask(erg);
    const merk = new Map(echte.map(t => [t.id, merkmale(t, stammdaten)]));
    const passt = (bed: RegelBedingung[], t: Task) => bed.every(b => bedingungTrifft(b, t, merk.get(t.id)!, gruppen.get(t.id)) !== !!b.nicht);
    // Nachzügler (nachKran, z.B. Decke der Kranaussparung): andere warten nie auf sie — sonst hielte die Lücke im UG das ganze EG auf.
    // Automatische Vorgänger aus einem früheren Ablauf, in dem sie noch zwischendurch kamen, fallen weg (sonst Zirkelbezug)
    const spaet = nachzuegler(erg, aktive, stammdaten);
    if (spaet.size) erg = erg.map(t => {
      if (spaet.has(t.id)) return t;
      const weg = new Set([...(t.autoVorgaenger ?? []), ...(t.optimierung?.vorgaenger ?? [])].filter(id => spaet.has(id)));
      if (!weg.size) return t;
      const auto = t.autoVorgaenger?.filter(id => !weg.has(id));
      return { ...mitVorgaengern(t, vorgaengerListe(t).filter(v => !weg.has(v.id))), autoVorgaenger: auto?.length ? auto : undefined,
        optimierung: t.optimierung ? { ...t.optimierung, vorgaenger: t.optimierung.vorgaenger?.filter(id => !weg.has(id)) } : undefined } as Task;
    });
    const ordnung = reihenfolge ?? gruppenReihenfolgeAbgleichen(undefined, erg);
    const raenge = new Map<number, Map<string, number>>(); // Ebene → Gruppe → Position in der Reihenfolge
    const rangAufEbene = (ebene: number, t: Task) => {
      let r = raenge.get(ebene);
      if (!r) {
        r = new Map((ordnung.stufen.find(s => s.quelle === "gruppe" && s.ebene === ebene)?.werte ?? []).map((w, i) => [w, i]));
        raenge.set(ebene, r);
      }
      const g = gruppen.get(t.id)?.get(ebene);
      return g ? r.get(g) ?? -1 : -1;
    };
    // Gruppen eines Tasks auf den Ebenen 1 … bis als Schlüssel (gleicher Schlüssel = dieselben Gruppen, wie gleicheGruppen)
    const pfad = (t: Task, bis: number) => { const g = gruppen.get(t.id); let k = ""; for (let e = 1; e <= bis; e++) k += (g?.get(e) ?? "") + "\u0001"; return k; };

    // dasselbe ohne Ebene 1 — für Sammelgruppen und sonstAlle, die über alle Gruppen der Ebene 1 schauen
    const pfadAlle = (t: Task, bis: number) => { const g = gruppen.get(t.id); let k = ""; for (let e = 2; e <= bis; e++) k += (g?.get(e) ?? "") + "\u0001"; return k; };
    const sammel = new Set(ordnung.stufen.find(s => s.quelle === "gruppe" && (s.ebene ?? 1) === 1)?.sammel ?? []);
    const inSammel = (t: Task) => sammel.size > 0 && sammel.has(gruppen.get(t.id)?.get(1) ?? "");

    // Graph: Task → Vorgänger und Task → Nachfolger (bestehende + neue aus Regeln)
    const vorg = new Map<string, Map<string, number>>(erg.map(t => [t.id, new Map(vorgaengerListe(t).map(v => [v.id, v.lagDays]))]));
    const nachf = new Map<string, Set<string>>();
    const nachfolgerDazu = (a: string, b: string) => { let s = nachf.get(a); if (!s) { s = new Set(); nachf.set(a, s); } s.add(b); };
    for (const [b, m] of vorg) for (const a of m.keys()) nachfolgerDazu(a, b);
    const neu = new Map<string, Map<string, { lag: number; regel: string }>>(); // B → A → Regel
    /** Vorgänger ausser den vom Optimieren ergänzten — sonst fiele die Verknüpfung aus sonstAlle nach dem Optimieren weg */
    const hatEigene = (t: Task) => { const opt = new Set(t.optimierung?.vorgaenger ?? []); return [...vorg.get(t.id)!.keys()].some(v => !opt.has(v)); };
    /** alle Nachfolger von id über alle Stufen — A → B ergäbe einen Zirkel, wenn A darunter ist */
    const nachkommen = (id: string): Set<string> => {
      const besucht = new Set<string>(), stapel = [id];
      while (stapel.length) for (const n of nachf.get(stapel.pop()!) ?? []) if (!besucht.has(n)) { besucht.add(n); stapel.push(n); }
      return besucht;
    };

    const mitKran = (t: Task) => Object.entries(t.mengen ?? {}).some(([k, m]) => m > 0 && istMengeKranpflichtig(stammdaten, k, t.bauteilKuerzel));

    for (const regel of aktive) {
      const as = regel.nachKran ? echte.filter(t => (!spaet.has(t.id) || (istErstNach(t) && !vorgaengerListe(t).some(v => spaet.has(v.id)))) && mitKran(t)) : echte.filter(t => passt(regel.vor, t));
      const bs = echte.some(t => !bleibtStehen(t) && passt(regel.nach, t));
      if (!as.length || !bs) ohneTreffer.set(regel.id, as.length ? "nach" : bs ? "vor" : "beide");
      if (as.length === 0) continue;
      const ebene = regel.ebene ?? 1;
      // A nach Gruppen vorsortiert: «gleich» = dieselben Gruppen bis zur Ebene, «quer» = nur diese Ebene, «darunter» = dieselben Gruppen darüber
      const index = new Map<string, Task[]>();
      if (regel.bezug !== "ueberall") for (const a of as) {
        const k = regel.bezug === "quer" ? gruppen.get(a.id)?.get(ebene) ?? "" : pfad(a, regel.bezug === "gleich" ? ebene : ebene - 1);
        index.set(k, [...(index.get(k) ?? []), a]);
      }
      const indexAlle = new Map<string, Task[]>(); // dieselben ohne Ebene 1
      const mitGegenstueck = new Set<string>();    // «gleich»: Gruppen, in denen es B gibt
      if ((regel.bezug === "gleich" || regel.bezug === "darunter") && (sammel.size > 0 || regel.sonstAlle)) {
        for (const a of as) { const k = pfadAlle(a, regel.bezug === "gleich" ? ebene : ebene - 1); indexAlle.set(k, [...(indexAlle.get(k) ?? []), a]); }
        if (regel.bezug === "gleich") for (const b of echte) if (!bleibtStehen(b) && passt(regel.nach, b)) mitGegenstueck.add(pfad(b, ebene));
      }
      for (const b of echte) {
        if (bleibtStehen(b) || !passt(regel.nach, b)) continue;
        // ohne Gruppe auf dieser Ebene gibt es kein «dieselbe Gruppe» — sonst gälten alle Tasks ohne Gruppen als eine einzige, und die
        // Regel verknüpfte quer durch das ganze Gebäude
        if (regel.bezug !== "ueberall" && !gruppen.get(b.id)?.get(ebene)) { ohneGruppe.set(regel.id, (ohneGruppe.get(regel.id) ?? 0) + 1); continue; }
        const darf = (a: Task) => !spaet.has(a.id) || spaet.has(b.id);
        let liste: Task[];
        if (regel.bezug === "ueberall") liste = as;
        else if (regel.bezug === "quer") liste = index.get(gruppen.get(b.id)!.get(ebene)!) ?? [];
        else if (regel.bezug === "gleich") {
          liste = index.get(pfad(b, ebene)) ?? [];
          if (sammel.size > 0) {
            const alle = indexAlle.get(pfadAlle(b, ebene)) ?? [];
            if (inSammel(b)) { if (!liste.some(darf)) liste = alle; }
            else liste = [...liste, ...alle.filter(a => inSammel(a) && !mitGegenstueck.has(pfad(a, ebene)))];
          }
        }
        else {
          // nächste Gruppe davor auf dieser Ebene (fehlt eine, z.B. kein 1.OG, die nächstuntere), gleiche Gruppen darüber
          const rb = rangAufEbene(ebene, b);
          if (rb < 0) continue;
          const tiefer = (l: Task[] | undefined) => (l ?? []).filter(a => { if (!darf(a)) return false; const r = rangAufEbene(ebene, a); return r >= 0 && r < rb; });
          let kandidaten = tiefer(index.get(pfad(b, ebene - 1)));
          if (ebene > 1 && (inSammel(b) || (regel.sonstAlle && !kandidaten.length && !neu.get(b.id)?.size && !hatEigene(b))))
            kandidaten = tiefer(indexAlle.get(pfadAlle(b, ebene - 1)));
          const naechste = kandidaten.reduce((m, a) => Math.max(m, rangAufEbene(ebene, a)), -1);
          liste = kandidaten.filter(a => rangAufEbene(ebene, a) === naechste);
        }
        let unten: Set<string> | null = null; // Nachkommen von B — ändern sich durch neue Verknüpfungen A → B nicht
        for (const a of liste) {
          if (a.id === b.id || !darf(a) || (regel.bezug === "gleich" && b.regelAusnahmen?.includes(a.id))) continue;
          const bisher = neu.get(b.id)?.get(a.id);
          if (bisher) { if (regel.wartetage > bisher.lag) neu.get(b.id)!.set(a.id, { lag: regel.wartetage, regel: regel.id }); continue; }
          if (!vorg.get(b.id)!.has(a.id)) {
            unten ??= nachkommen(b.id);
            if (unten.has(a.id)) { zirkel++; zirkelStellen.push({ regel: regel.id, a: a.id, b: b.id }); continue; }
          }
          if (!neu.has(b.id)) neu.set(b.id, new Map());
          neu.get(b.id)!.set(a.id, { lag: regel.wartetage, regel: regel.id });
          nachfolgerDazu(a.id, b.id);
        }
      }
    }

    // 2. unnötige weglassen: A ist über einen anderen Vorgänger P von B schon gesichert (A → … → P → B), ohne eigene Wartetage oder
    //    mit gleich vielen Wartetagen bei P (sonst hätte z.B. «nach allen Kranarbeiten + 2 Tage» Hunderte von Vorgängern).
    //    Nur über Verknüpfungen, die stehen bleiben: nicht die vom Optimieren ergänzten (das Optimieren entfernt sie zuerst und
    //    bestimmt sie neu — die Regel gälte dann nicht) und keine mit negativen Wartetagen (sichern die Reihenfolge nicht).
    const byId = new Map(erg.map(t => [t.id, t]));
    const stabil = (id: string): string[] => {
      const t = byId.get(id);
      const opt = new Set(t?.optimierung?.vorgaenger ?? []);
      return [...(vorg.get(id) ?? [])].filter(([v, lag]) => lag >= 0 && !opt.has(v)).map(([v]) => v);
    };
    // Vorfahren je Task als Bit-Menge (1 Bit je Task) — so bleibt das auch bei breiten Regeln (z.B. «Etappe A vor Etappe B» mit
    // Hunderten von Verknüpfungen je Task) schnell
    const nr = new Map(erg.map((t, i) => [t.id, i]));
    const W = Math.ceil(erg.length / 32);
    const bit = (m: Uint32Array, j: number) => (m[j >> 5] & (1 << (j & 31))) !== 0;
    const vorfahren: (Uint32Array | undefined)[] = [];
    const inArbeit = new Uint8Array(erg.length);
    const alleVorfahren = (i: number): Uint32Array => {
      const fertig = vorfahren[i];
      if (fertig) return fertig;
      const s = new Uint32Array(W);
      if (inArbeit[i]) return s; // Zyklus in alten Daten
      inArbeit[i] = 1;
      for (const v of [...stabil(erg[i].id), ...(neu.get(erg[i].id)?.keys() ?? [])]) {
        const j = nr.get(v);
        if (j === undefined) continue;
        s[j >> 5] |= 1 << (j & 31);
        const x = alleVorfahren(j);
        for (let w = 0; w < W; w++) s[w] |= x[w];
      }
      vorfahren[i] = s;
      return s;
    };
    for (const [b, links] of neu) {
      const kandidaten = [...links].filter(([a, l]) => l.lag <= 0 && !vorg.get(b)!.has(a)).map(([a]) => a);
      if (kandidaten.length === 0) continue;
      const gesichert = new Uint32Array(W); // alles, was über einen Vorgänger von B schon vorher fertig ist
      for (const p of [...stabil(b), ...links.keys()]) {
        const j = nr.get(p);
        if (j === undefined) continue;
        const x = alleVorfahren(j);
        for (let w = 0; w < W; w++) gesichert[w] |= x[w];
      }
      for (const a of kandidaten) {
        const j = nr.get(a)!;
        if (bit(gesichert, j) && !bit(alleVorfahren(j), j)) links.delete(a); // (nicht bei einem Zyklus über A selbst)
      }
    }
    for (const [b, links] of neu) for (const lag of new Set([...links.values()].map(l => l.lag).filter(l => l > 0))) {
      const gleiche = [...links].filter(([, l]) => l.lag === lag).map(([a]) => a);
      if (gleiche.length < 2) continue;
      const gesichert = new Uint32Array(W);
      for (const p of gleiche) { const x = alleVorfahren(nr.get(p)!); for (let w = 0; w < W; w++) gesichert[w] |= x[w]; }
      for (const a of gleiche) {
        const j = nr.get(a)!;
        if (!vorg.get(b)!.has(a) && bit(gesichert, j) && !bit(alleVorfahren(j), j)) links.delete(a);
      }
    }

    // 3. eintragen: von Hand gesetzte gleiche bleiben von Hand, gleiche automatische werden zu Regel-Vorgängern
    erg = erg.map(t => {
      const links = neu.get(t.id);
      if (!links || links.size === 0) return t;
      const bestehend = vorgaengerListe(t);
      const auto = new Set(t.autoVorgaenger ?? []), opt = new Set(t.optimierung?.vorgaenger ?? []);
      const regelIds: string[] = [];
      let liste = bestehend.map(v => {
        const l = links.get(v.id);
        if (!l || (!auto.has(v.id) && !opt.has(v.id))) return v;
        regelIds.push(v.id); auto.delete(v.id); opt.delete(v.id);
        return { id: v.id, lagDays: Math.max(v.lagDays, l.lag) };
      });
      for (const [a, l] of links) if (!bestehend.some(v => v.id === a)) { liste.push({ id: a, lagDays: l.lag }); regelIds.push(a); }
      if (liste.length > MAX_VORGAENGER) { zuViele.push(t.name); liste = liste.slice(0, MAX_VORGAENGER); }
      const behalten = regelIds.filter(id => liste.some(v => v.id === id));
      for (const id of behalten) { const r = links.get(id)!.regel; anzahl.set(r, (anzahl.get(r) ?? 0) + 1); herkunft.set(`${t.id}|${id}`, r); }
      if (behalten.length === 0) return t;
      return { ...mitVorgaengern(t, liste), regelVorgaenger: behalten, autoVorgaenger: auto.size ? [...auto] : undefined,
        optimierung: t.optimierung ? { ...t.optimierung, vorgaenger: [...opt] } : undefined };
    });
  }

  // 4. Tasks mit neuen Regel-Vorgängern, die zu früh beginnen, nach hinten schieben (samt Nachfolgern)
  const linkText = (t: Task) => { const r = new Set(t.regelVorgaenger ?? []); return vorgaengerListe(t).filter(v => r.has(v.id)).map(v => `${v.id}:${v.lagDays}`); };
  const alt = new Map(tasks.map(t => [t.id, new Set(linkText(t))]));
  const pruefen = erg.filter(t => linkText(t).some(l => !alt.get(t.id)?.has(l))).map(t => t.id);
  if (pruefen.length > 0) erg = nachHintenSchieben(erg, pruefen, kalender);

  // unveränderte Tasks als dieselben Objekte zurückgeben, ganz unverändert = dasselbe Array. Die Reihenfolge der Vorgänger zählt
  // nicht (Regel-Vorgänger werden oben entfernt und hinten wieder angehängt) — sonst änderte sich die Termin-Signatur
  // (terminSignatur) bei jedem Anwenden, und «aus der Optimierung» ginge verloren.
  const sortiert = (l: string[] | undefined) => [...(l ?? [])].sort();
  const schluessel = (t: Task) => JSON.stringify([t.start, t.end, t.startZeit, t.endZeit, sortiert(vorgaengerListe(t).map(v => `${v.id}:${v.lagDays}`)),
    sortiert(t.regelVorgaenger), sortiert(t.autoVorgaenger), sortiert(t.optimierung?.vorgaenger)]);
  let geaendert = false;
  erg = erg.map((t, i) => { if (schluessel(t) === schluessel(tasks[i])) return tasks[i]; geaendert = true; return t; });
  return { tasks: geaendert ? erg : tasks, anzahl, zirkel, zirkelStellen, herkunft, zuViele, ohneGruppe, ohneTreffer };
}

/** Prüfung nach dem Optimieren: Tasks der untersten Gruppenebene (z.B. EG), die vor dem Ende der Gruppe darunter (UG, gleiche
 *  Gruppen darüber, Reihenfolge wie in den Einstellungen) beginnen und mit ihr über keine Kette von Vorgängern verbunden sind — so füllt das
 *  Personal Lücken mit Arbeit im Geschoss darüber (z.B. EG-Wände am ersten Tag), weil keine Regel «Gruppe darunter» sie hält.
 *  Vom Optimieren ergänzte Vorgänger (auf Personal gewartet) zählen nicht als Verbindung. */
export interface OhneDarunter { taskId: string; ebene: number; wert: string; darunter: string; endeDarunter: string }
export function ohneVerbindungDarunter(tasks: Task[], reihenfolge?: GruppenReihenfolge): OhneDarunter[] {
  const ordnung = reihenfolge ?? gruppenReihenfolgeAbgleichen(undefined, tasks);
  const gruppenStufen = ordnung.stufen.filter(s => s.quelle === "gruppe");
  if (!gruppenStufen.length) return [];
  const ebene = Math.max(...gruppenStufen.map(s => s.ebene ?? 1));
  const werte = gruppenStufen.find(s => (s.ebene ?? 1) === ebene)!.werte;
  const rang = new Map(werte.map((w, i) => [w, i]));
  const gruppen = gruppenJeTask(tasks);
  const pfad = (t: Task) => { const g = gruppen.get(t.id); let k = ""; for (let e = 1; e < ebene; e++) k += (g?.get(e) ?? "") + "\u0001"; return k; };
  // je Pfad (Gruppen darüber) und Rang die Tasks
  const jePfad = new Map<string, Map<number, Task[]>>();
  tasks.forEach((t, i) => {
    if (t.isGroup || istGruppe(tasks, i) || !t.start || !t.end || bleibtStehen(t)) return;
    const r = rang.get(gruppen.get(t.id)?.get(ebene) ?? "");
    if (r === undefined) return;
    const k = pfad(t);
    let m = jePfad.get(k);
    if (!m) { m = new Map(); jePfad.set(k, m); }
    m.set(r, [...(m.get(r) ?? []), t]);
  });
  // Nachfolger ohne die vom Optimieren ergänzten Vorgänger
  const nachf = new Map<string, string[]>();
  for (const t of tasks) {
    const opt = new Set(t.optimierung?.vorgaenger ?? []);
    for (const v of vorgaengerListe(t)) if (!opt.has(v.id)) nachf.set(v.id, [...(nachf.get(v.id) ?? []), t.id]);
  }
  const erg: OhneDarunter[] = [];
  for (const m of jePfad.values()) {
    const raenge = [...m.keys()].sort((a, b) => a - b);
    for (let i = 1; i < raenge.length; i++) {
      const unten = m.get(raenge[i - 1])!;
      const ende = unten.map(endZeitpunkt).reduce((a, b) => vergleicheZeitpunkte(a, b) >= 0 ? a : b);
      // alles, was über Vorgänger nach einem Task der Gruppe darunter kommt
      const erreicht = new Set<string>(), stapel = unten.map(t => t.id);
      while (stapel.length) for (const n of nachf.get(stapel.pop()!) ?? []) if (!erreicht.has(n)) { erreicht.add(n); stapel.push(n); }
      for (const t of m.get(raenge[i])!) {
        if (erreicht.has(t.id) || vergleicheZeitpunkte(startZeitpunkt(t), ende) >= 0) continue;
        erg.push({ taskId: t.id, ebene, wert: werte[raenge[i]], darunter: werte[raenge[i - 1]], endeDarunter: ende.datum });
      }
    }
  }
  return erg;
}

/** Simulation mit ihren Ablaufregeln abgleichen — ohne Regeln und ohne Regel-Vorgänger unverändert (dasselbe Objekt). */
export function simRegelnAnwenden(sim: SimProjekt): SimProjekt {
  if (!sim.ablaufRegeln?.some(regelWirkt) &&!sim.tasks.some(t => t.regelVorgaenger?.length)) return sim;
  const { tasks } = regelnAnwenden(sim.tasks, sim.ablaufRegeln ?? [], sim.stammdaten ?? LEERE_STAMMDATEN,
    bauablaufReihenfolge(sim), sim.kalender ?? LEERER_KALENDER);
  return tasks === sim.tasks ? sim : { ...sim, tasks };
}

/** Auswahlmöglichkeiten für den Editor: Gruppenebenen mit ihren Gruppen (Reihenfolge wie «Nach Gruppen»), Bauteilarten,
 *  Kategorien und Unternehmer aus Tab Ressourcen. */
export interface RegelOptionen {
  ebenen: { ebene: number; werte: string[] }[];
  kuerzel: { wert: string; label: string }[];
  kategorien: { wert: string; label: string }[];
  unternehmer: string[];
}
export function regelOptionen(tasks: Task[], stammdaten: Stammdaten, reihenfolge?: GruppenReihenfolge): RegelOptionen {
  const ordnung = reihenfolge ?? { stufen: gruppenStruktur(tasks) };
  const bezeichnung = (k: string) => stammdaten.gewerke.flatMap(g => g.raten).find(r => r.kuerzel === k)?.bezeichnung;
  const kuerzel = [...new Set([...alleKuerzel(stammdaten), ...tasks.map(t => t.bauteilKuerzel).filter((k): k is string => !!k)])].sort();
  return {
    ebenen: ordnung.stufen.filter(s => s.quelle === "gruppe").map(s => ({ ebene: s.ebene ?? 1, werte: s.werte })).sort((a, b) => a.ebene - b.ebene),
    kuerzel: kuerzel.map(k => ({ wert: k, label: bezeichnung(k) ? `${k} · ${bezeichnung(k)}` : k })),
    kategorien: stammdaten.gewerke.map(g => ({ wert: g.key, label: g.label })),
    unternehmer: [...new Set(stammdaten.gewerke.flatMap(g => g.raten).map(r => r.unternehmer?.trim()).filter((u): u is string => !!u))].sort(),
  };
}

const und = (l: string[], wort = "und") => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} ${wort} ${l[l.length - 1]}`;

/** Regel als Satz, z.B. «Geschossdecke erst, wenn Wand und Stütze in derselben Gruppe (z.B. UG) fertig sind». namen = wie die
 *  Bauteilarten im Modell heissen (artNamen in erstNach.ts) */
export function regelSatz(r: AblaufRegel, optionen: RegelOptionen, namen: ReadonlyMap<string, string> = new Map()): string {
  const seite = (bed: RegelBedingung[]): { text: string; mehrere: boolean } => {
    const gefuellt = bed.map(b => ({ ...b, werte: b.werte.filter(w => w.trim()) }));
    const art = (b: RegelBedingung) => [...new Set(b.werte.map(w => namen.get(w) ?? w))];
    const teil = (b: RegelBedingung, wort: string): string => !b.werte.length ? "…" : b.feld === "kuerzel" ? und(art(b), wort) : b.feld === "gruppe" ? und(b.werte, wort)
      : b.feld === "kategorie" ? und(b.werte.map(w => optionen.kategorien.find(k => k.wert === w)?.label ?? w), wort) : b.feld === "unternehmer" ? und(b.werte, wort) : und(b.werte.map(w => `«${w}»`), wort);
    const ja = gefuellt.filter(b => !b.nicht), nein = gefuellt.filter(b => b.nicht), arten = ja.filter(b => b.feld === "kuerzel");
    const kopf = arten.length ? arten.map(b => teil(b, "und")).join(" / ") : ja.length ? "Tasks" : "alles";
    const dazu = ja.filter(b => b.feld !== "kuerzel").map(b => `${{ gruppe: "in", kuerzel: "", kategorie: "mit", unternehmer: "von", name: "mit" }[b.feld]} ${teil(b, "oder")}${b.feld === "name" ? " im Namen" : ""}`);
    return { text: [kopf, ...dazu].join(" ") + (nein.length ? ` (ausser ${nein.map(b => teil(b, "und")).join(", ")})` : ""),
      mehrere: arten.length ? arten.some(b => art(b).length > 1) : ja.length > 0 };
  };
  const vor = r.nachKran ? { text: "alle Arbeiten mit Kran", mehrere: true } : seite(r.vor), nach = seite(r.nach).text;
  const werte = optionen.ebenen.find(e => e.ebene === (r.ebene ?? 1))?.werte ?? [];
  const wo = r.nachKran || r.bezug === "ueberall" ? "" : r.bezug === "quer" ? ` je ${werte[0] ? `Gruppe gleichen Namens (z.B. ${werte[0]})` : "Gruppe gleichen Namens"}` : r.bezug === "gleich" ? ` in derselben Gruppe${werte[0] ? ` (z.B. ${werte[0]})` : ""}`
    : ` in der Gruppe darunter${werte.length > 1 ? ` (z.B. ${werte[0]} vor ${werte[1]})` : ""}`;
  return `${nach.charAt(0).toUpperCase()}${nach.slice(1)} erst, wenn ${vor.text}${wo} fertig ${vor.mehrere ? "sind" : "ist"}${r.wartetage ? `, plus ${r.wartetage} Tag${r.wartetage === 1 ? "" : "e"}` : ""}`;
}

/** Neue und inhaltlich geänderte Regeln bekommen den Zeitpunkt; verschobene und unveränderte behalten ihren */
export function regelnStempeln(alt: AblaufRegel[], neu: AblaufRegel[], jetzt = new Date().toISOString()): AblaufRegel[] {
  const inhalt = (r: AblaufRegel) => JSON.stringify(Object.entries(r).filter(([k, v]) => k !== "geaendert" && v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  const vorher = new Map(alt.map(r => [r.id, inhalt(r)]));
  return neu.map(r => vorher.get(r.id) === inhalt(r) ? r : { ...r, geaendert: jetzt });
}

/** Letzte Änderung in Ortszeit, z.B. «29.12.2026, 08:30» — leer, wenn unbekannt */
export function geaendertText(iso: string | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return "";
  const z = (n: number) => String(n).padStart(2, "0");
  return `${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()}, ${z(d.getHours())}:${z(d.getMinutes())}`;
}

// === Export/Import «Bauablauf» (Tab Bauablauf: Reihenfolge der Gruppen und Bauteilarten + Ablaufregeln) — Datei zum
// Übertragen in andere Simulationen/Projekte, wie die Ressourcen. Version 1 enthielt nur die Regeln und bleibt lesbar.
const FORMAT = "bauablauf-ablaufregeln";

export function regelnAlsJson(regeln: AblaufRegel[], gruppenReihenfolge?: GruppenReihenfolge): string {
  return JSON.stringify({ format: FORMAT, version: 2, regeln, ...(gruppenReihenfolge ? { gruppenReihenfolge } : {}) }, null, 2);
}

const FELDER: RegelFeld[] = ["gruppe", "kuerzel", "kategorie", "unternehmer", "name"];

/** Parst eine exportierte Bauablauf-Datei: Regeln und (ab Version 2) die Reihenfolge der Gruppen und Bauteilarten. */
export function parseBauablaufJson(text: string): { regeln: AblaufRegel[]; gruppenReihenfolge?: GruppenReihenfolge } {
  const raw = JSON.parse(text);
  const stufen = Array.isArray(raw?.gruppenReihenfolge?.stufen) ? raw.gruppenReihenfolge.stufen as unknown[] : null;
  const gruppenReihenfolge: GruppenReihenfolge | undefined = stufen ? { stufen: stufen
    .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && (s as { quelle?: unknown }).quelle !== undefined)
    .filter(s => (s.quelle === "gruppe" || s.quelle === "kuerzel") && Array.isArray(s.werte))
    .map(s => ({ quelle: s.quelle as "gruppe" | "kuerzel", ...(s.quelle === "gruppe" ? { ebene: Number(s.ebene) || 1 } : {}),
      werte: (s.werte as unknown[]).map(String), aktiv: s.aktiv !== false, ...(Array.isArray(s.sammel) ? { sammel: s.sammel.map(String) } : {}) })) } : undefined;
  return { regeln: parseRegelnJson(text), ...(gruppenReihenfolge ? { gruppenReihenfolge } : {}) };
}

/** Parst die Regeln einer exportierten Bauablauf-/Ablaufregeln-Datei und prüft die Struktur — ungültige Bedingungen werden weggelassen. */
export function parseRegelnJson(text: string): AblaufRegel[] {
  const raw = JSON.parse(text);
  const liste = Array.isArray(raw) ? raw : raw?.regeln;
  if (!Array.isArray(liste) || (!Array.isArray(raw) && raw.format !== FORMAT)) throw new Error("Ungültiges Format — keine Bauablauf-Datei");
  const bedingungen = (x: unknown): RegelBedingung[] => (Array.isArray(x) ? x : [])
    .filter(b => b && FELDER.includes(b.feld) && Array.isArray(b.werte))
    .map(b => ({ feld: b.feld, ...(b.feld === "gruppe" ? { ebene: Number(b.ebene) || 1 } : {}), werte: b.werte.map(String), ...(b.nicht ? { nicht: true } : {}) }));
  return liste.filter(r => r && typeof r === "object").map((r, i): AblaufRegel => ({
    id: typeof r.id === "string" && r.id ? r.id : `regel-${Date.now()}-${i}`,
    name: typeof r.name === "string" ? r.name : `Regel ${i + 1}`,
    aktiv: r.aktiv !== false,
    vor: bedingungen(r.vor),
    nach: bedingungen(r.nach),
    bezug: r.bezug === "gleich" || r.bezug === "darunter" || r.bezug === "quer" ? r.bezug : "ueberall",
    ebene: r.bezug === "gleich" || r.bezug === "darunter" || r.bezug === "quer" ? Number(r.ebene) || 1 : undefined,
    wartetage: Number.isFinite(Number(r.wartetage)) ? Math.max(0, Math.round(Number(r.wartetage))) : 0,
    ...(r.bezug === "darunter" && r.sonstAlle ? { sonstAlle: true } : {}),
    ...(r.nachKran ? { nachKran: true, vor: [], bezug: "ueberall" as const, ebene: undefined } : {}),
    ...(typeof r.geaendert === "string" ? { geaendert: r.geaendert } : {}),
  }));
}
