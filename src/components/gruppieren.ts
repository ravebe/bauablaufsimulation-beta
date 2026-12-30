// gruppieren.ts — «Tasks gruppieren»: gliedert ein Gantt nach Werten, die schon an den Tasks stehen (Teile des Task-Namens
// wie «Bodenplatte_97 _ FU_Et. 1», Gantt-Spalten, Attribute der Task-Erzeugung) — z.B. Etappe → Geschoss. Ohne Gruppen können
// Ablaufregeln («in derselben Gruppe», «Gruppe darunter») und die Reihenfolge «Nach Gruppen» nicht wirken.
import type { Task, SimProjekt, GruppenReihenfolge, PrioStufe } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern } from "../types";
import { gruppenReihenfolgeAbgleichen, werteAbgleichen } from "./gruppenReihenfolge";
import { STANDARD_BEGRIFFE, alsMuster, enthaeltBegriff } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";

/** Woher der Gruppenname kommt; id: "name:3" (3. Teil des Namens), "spalte:Etappe", "attr:Pset||Etappe" */
export interface GruppenQuelle { id: string; label: string; beispiele: string[]; anzahl: number }

/** Teile des Task-Namens, getrennt mit dem Trenner des Projekts, z.B. «_» (Leerzeichen am Rand zählen nicht) */
export const nameTeile = (name: string, trenner = STANDARD_BEGRIFFE.trenner): string[] => (trenner ? name.split(trenner) : [name]).map(s => s.trim()).filter(Boolean);

const blaetter = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));

/** Wert eines Tasks für eine Quelle ("" = keiner) */
export function quellenWert(t: Task, quelle: string, trenner = STANDARD_BEGRIFFE.trenner): string {
  const i = quelle.indexOf(":"), art = quelle.slice(0, i), rest = quelle.slice(i + 1);
  if (art === "name") { const teile = nameTeile(t.name, trenner); return teile.length > 1 ? teile[Number(rest)] ?? "" : ""; }
  if (art === "spalte") return (t.extraSpalten?.[rest] ?? "").trim();
  if (art === "attr") return (t.attrGruppe?.[rest] ?? "").trim();
  return "";
}

/** Alle Quellen, die mindestens zwei Tasks einen Wert geben */
export function gruppenQuellen(tasks: Task[], trenner = STANDARD_BEGRIFFE.trenner): GruppenQuelle[] {
  const liste = blaetter(tasks);
  const labels = new Map<string, string>();
  const maxTeile = liste.reduce((m, t) => Math.max(m, nameTeile(t.name, trenner).length), 0);
  if (maxTeile > 1) for (let i = 0; i < maxTeile; i++) labels.set(`name:${i}`, `Task-Name, Teil ${i + 1}`);
  for (const t of liste) {
    for (const k of Object.keys(t.extraSpalten ?? {})) labels.set(`spalte:${k}`, `Gantt-Spalte ${k}`);
    for (const k of Object.keys(t.attrGruppe ?? {})) labels.set(`attr:${k}`, `Attribut ${k.split("||").pop()}`);
  }
  return [...labels].map(([id, label]) => {
    const werte = liste.map(t => quellenWert(t, id, trenner)).filter(Boolean);
    return { id, label, beispiele: [...new Set(werte)].slice(0, 3), anzahl: werte.length };
  }).filter(q => q.anzahl > 1);
}

/** Zusatz für den Teil eines Geschosses, der auf dessen eigener Decke steht (ablaufAusModell.ts), z.B. «UG oben» zwischen UG und EG; liegt
 *  darauf nochmals eine Decke mit Bauteilen, «UG oben 2» */
const OBEN = " oben";
export const obenName = (geschoss: string, stufe: number) => stufe < 1 ? geschoss : `${geschoss}${OBEN}${stufe > 1 ? ` ${stufe}` : ""}`;
/** «DA oben 2» → DA, 2; sonst null */
const obenTeile = (w: string) => { const m = w.trim().match(/^(.+) oben(?: (\d+))?$/i); return m && { geschoss: m[1], stufe: Number(m[2] ?? 1) }; };

/** Lage eines Geschosses von unten nach oben — null = kein Geschossname. Die üblichen Kürzel (UG, EG, OG …) gelten immer, Wörter mit
 *  Nummer («Level 2», «3. Stock», «Ebene -1») aus den Begriffen des Projekts */
export function geschossRang(wert: string, b: AlleBegriffe = STANDARD_BEGRIFFE): number | null {
  const w = wert.toLowerCase().replace(/\s+/g, " ").trim();
  let m: RegExpMatchArray | null;
  const oben = obenTeile(w);
  if (oben) { const r = geschossRang(oben.geschoss, b); return r === null ? null : r + 1 - 1 / (oben.stufe + 1); }
  if (/^(fu|fundament\w*|fundation|bodenplatte)$/.test(w)) return -100;
  if ((m = w.match(/^(\d+)?\.? ?(ug|untergeschoss)$/))) return -Number(m[1] ?? 1);
  if (/^(eg|erdgeschoss)$/.test(w)) return 0;
  if ((m = w.match(/^(\d+)?\.? ?(og|obergeschoss)$/))) return Number(m[1] ?? 1);
  if (/^(dg|dachgeschoss|attika\w*)$/.test(w)) return 100;
  if (/^(technik\w*|dach|dachaufbau\w*)$/.test(w)) return 101;
  const muster = alsMuster(b.geschosse);
  if (muster && (m = w.match(new RegExp(`^(?:${muster})[. ]*(-?\\d+)$`, "i")) ?? w.match(new RegExp(`^(-?\\d+)[. ]*(?:${muster})$`, "i")))) return Number(m[1]);
  return null;
}

/** Etappe 1, 2, … 10 oder A, B, … — null = keine geordnete Etappe. blank: auch «A» oder «3» ohne das Wort davor (das Attribut heisst dann Etappe) */
export const etappenNr = (w: string, b: AlleBegriffe = STANDARD_BEGRIFFE, blank = false): number | null => {
  if (enthaeltBegriff(w, b.kranfundament)) return 0; // der Kran steht vor allem andern
  if (etappeUnbekannt(w, b)) return null;
  const muster = alsMuster(b.etappen), m = (muster ? w.match(new RegExp(`^(?:${muster})(?:[. ]*(\\d+)|[. ]+([A-Z])(?![\\p{L}\\d]))`, "iu")) : null) ?? (blank ? w.trim().match(/^(?:(\d{1,3})|([A-Z]))(?![\p{L}\d])/iu) : null);
  return !m ? null : m[1] ? Number(m[1]) : m[2].toUpperCase().charCodeAt(0) - 64;
};

/** Etappenname ohne das Wort davor: «Et. X» → «X» */
const ohneEtappenwort = (w: string, b: AlleBegriffe): string => {
  const muster = alsMuster(b.etappen);
  return (muster ? w.trim().replace(new RegExp(`^(?:${muster})(?:\\. ?| )(?=\\S)`, "i"), "") : w).trim().toLowerCase();
};

/** Platzhalter wie «X» oder «Et. X»: im Modell fehlt die Etappe */
export const etappeUnbekannt = (w: string, b: AlleBegriffe = STANDARD_BEGRIFFE): boolean => {
  const rest = ohneEtappenwort(w, b), muster = alsMuster(b.ohneEtappe);
  return !!muster && new RegExp(`^(?:${muster})+$`, "i").test(rest);
};

/** Etappe, die für alle steht: «X», «Et. X», «alle», «diverse» oder ein Bereich wie «Et. 1- 14» */
export const istSammelgruppe = (w: string, b: AlleBegriffe = STANDARD_BEGRIFFE): boolean => {
  if (etappeUnbekannt(w, b)) return true;
  const rest = ohneEtappenwort(w, b);
  return /^\d+ ?[-–] ?\d+$/.test(rest) || b.alleEtappen.some(a => !!a.trim() && new RegExp(`^${alsMuster([a])}[\\p{L}]*$`, "iu").test(rest));
};

// Gruppen, die nur «A» oder «3» heissen, stehen in ihrer natürlichen Folge
const gruppenRang = (w: string, b: AlleBegriffe) => geschossRang(w, b) ?? etappenNr(w, b, /^(\d{1,3}|[A-Z])$/i.test(w.trim()));

/** Reihenfolge der Gruppen einer Ebene: Geschosse von unten nach oben, Etappen nach Nummer, übrige danach wie im Gantt. Eine von Hand
 *  festgelegte Reihenfolge (Begriffe → reihenfolge) geht vor; Werte, die darin fehlen, kommen an ihre übliche Stelle */
export function werteSortieren(werte: string[], b: AlleBegriffe = STANDARD_BEGRIFFE): string[] {
  // «DA oben» gleich nach «DA», auch wenn die App den Namen nicht als Geschoss kennt
  const platz = (w: string, i: number) => { const o = obenTeile(w), j = o ? werte.indexOf(o.geschoss) : -1; return j < 0 ? i : j + 1 - 1 / (o!.stufe + 1); };
  const ueblich = werte.map((w, i) => ({ w, i: platz(w, i), r: gruppenRang(w, b) })).sort((x, y) =>
    x.r !== null && y.r !== null ? x.r - y.r || x.i - y.i : x.r !== null ? -1 : y.r !== null ? 1 : x.i - y.i).map(x => x.w);
  return b.reihenfolge.some(w => werte.includes(w)) ? werteAbgleichen(b.reihenfolge, ueblich) : ueblich;
}

/** Gruppen einer Ebene, deren Platz in der Reihenfolge die App nicht kennt — sie stehen nur so, wie sie im Gantt vorkommen.
 *  Kranaussparungen kommen ohnehin zuletzt (Regel «nach dem Kranabbau») */
export const unbekannteWerte = (werte: string[], b: AlleBegriffe = STANDARD_BEGRIFFE): string[] =>
  werte.length < 2 ? [] : werte.filter(w => gruppenRang(w, b) === null && !werte.includes(obenTeile(w)?.geschoss ?? "") && !istSammelgruppe(w, b) && !enthaeltBegriff(w, b.kranaussparung) && !b.reihenfolge.includes(w));

/** Vorschlag [Ebene 1, Ebene 2]: Quelle, deren Werte mehrheitlich Etappen bzw. Geschosse sind ("" = nicht gefunden) */
export function quellenVorschlag(tasks: Task[], b: AlleBegriffe = STANDARD_BEGRIFFE): [string, string] {
  const liste = blaetter(tasks);
  const beste = (passt: (w: string, quelle: string) => boolean) => {
    let id = "", max = 0;
    for (const q of gruppenQuellen(tasks, b.trenner)) {
      const treffer = liste.filter(t => passt(quellenWert(t, q.id, b.trenner), q.id)).length;
      if (treffer > max && treffer * 2 > q.anzahl) { id = q.id; max = treffer; }
    }
    return id;
  };
  // Heisst die Spalte oder das Attribut nach einer Etappe, genügt «A» oder «3» als Wert
  const etappe = beste((w, q) => etappenNr(w, b, !q.startsWith("name:") && enthaeltBegriff(q, b.etappen.filter(x => x.length > 3))) !== null), geschoss = beste(w => geschossRang(w, b) !== null);
  return etappe ? [etappe, geschoss] : [geschoss, ""];
}

export interface GruppierErgebnis {
  tasks: Task[];
  /** Gruppennamen je Ebene in ihrer Reihenfolge */
  ebenen: string[][];
  /** Tasks ohne Wert auf Ebene 1 — bleiben ausserhalb der Gruppen, zuoberst */
  ohne: Task[];
  /** Gruppenzeilen, die es vorher gab und nicht mehr gibt, und Vorgänger von/zu ihnen, die dadurch entfallen */
  aufgeloest: number;
  vorgaengerWeg: number;
}

/** Gliedert die Tasks neu nach den Quellen (1–2 Ebenen). Bisherige Gruppen werden ersetzt; hat eine neue Gruppe denselben Namen und
 *  dieselben Gruppen darüber, bleibt ihre Zeile (samt Vorgängern) erhalten. Tasks behalten Termine, Vorgänger, Bauteile und Mengen. */
export function gruppiere(tasks: Task[], quellen: string[], b: AlleBegriffe = STANDARD_BEGRIFFE): GruppierErgebnis {
  const aktive = quellen.filter(Boolean);
  const liste = blaetter(tasks);
  if (!aktive.length) return { tasks, ebenen: [], ohne: liste, aufgeloest: 0, vorgaengerWeg: 0 };
  const pfadJe = new Map(liste.map(t => {
    const p: string[] = [];
    for (const q of aktive) { const w = quellenWert(t, q, b.trenner); if (!w) break; p.push(w); }
    return [t.id, p];
  }));
  const ebenen = aktive.map((_, e) => werteSortieren([...new Set(liste.map(t => pfadJe.get(t.id)![e]).filter((w): w is string => !!w))], b));

  // bisherige Gruppenzeilen nach ihrem Pfad — zum Wiederverwenden
  const schluessel = (p: string[]) => JSON.stringify(p);
  const alteGruppen = new Map<string, Task>();
  const stapel: { name: string; level: number }[] = [];
  let anzahlAlt = 0;
  tasks.forEach((t, i) => {
    const level = t.outlineLevel ?? 1;
    while (stapel.length && stapel[stapel.length - 1].level >= level) stapel.pop();
    if (!t.isGroup && !istGruppe(tasks, i)) return;
    anzahlAlt++;
    stapel.push({ name: t.name.trim(), level });
    const k = schluessel(stapel.map(s => s.name));
    if (!alteGruppen.has(k)) alteGruppen.set(k, t);
  });

  const erg: Task[] = [];
  let wiederverwendet = 0;
  const auf = (kinder: Task[], pfad: string[]) => {
    const e = pfad.length;
    // ohne (weiteren) Wert: direkt unter der Gruppe darüber, vor den Untergruppen
    for (const t of kinder) if (pfadJe.get(t.id)!.length === e) erg.push((t.outlineLevel ?? 1) === e + 1 ? t : { ...t, outlineLevel: e + 1 });
    for (const w of ebenen[e] ?? []) {
      const drin = kinder.filter(t => pfadJe.get(t.id)![e] === w);
      if (!drin.length) continue;
      const alt = alteGruppen.get(schluessel([...pfad, w]));
      if (alt) wiederverwendet++;
      const starts = drin.map(t => t.start).filter(Boolean).sort(), enden = drin.map(t => t.end).filter(Boolean).sort();
      erg.push({ ...(alt ?? { id: crypto.randomUUID(), typ: "neubau" as const, objektGuids: [] }), name: w, isGroup: true, outlineLevel: e + 1,
        start: starts[0] ?? "", end: enden[enden.length - 1] ?? "" });
      auf(drin, [...pfad, w]);
    }
  };
  auf(liste, []);

  // Vorgänger auf aufgelöste Gruppen entfernen
  const ids = new Set(erg.map(t => t.id));
  let vorgaengerWeg = tasks.filter(t => !ids.has(t.id)).reduce((n, t) => n + vorgaengerListe(t).length, 0);
  const sauber = erg.map(t => {
    const v = vorgaengerListe(t), gueltig = v.filter(x => ids.has(x.id));
    if (v.length === gueltig.length) return t;
    vorgaengerWeg += v.length - gueltig.length;
    return mitVorgaengern(t, gueltig);
  });
  return { tasks: sauber, ebenen, ohne: liste.filter(t => pfadJe.get(t.id)!.length === 0), aufgeloest: anzahlAlt - wiederverwendet, vorgaengerWeg };
}

/** Gruppierung in die Simulation übernehmen: Tasks und die Reihenfolge der Gruppen (Tab Bauablauf → Einstellungen). Die
 *  Einstellungen der Bauteilart bleiben, die Gruppenebenen beginnen neu — ihre bisherigen Werte passen nicht mehr. */
export function simGruppieren(sim: SimProjekt, e: GruppierErgebnis, sammel: string[] = []): SimProjekt {
  const alt = gruppenReihenfolgeAbgleichen(sim.gruppenReihenfolge, e.tasks);
  const kuerzel = sim.gruppenReihenfolge?.stufen.filter(s => s.quelle === "kuerzel") ?? alt.stufen.filter(s => s.quelle === "kuerzel");
  const gruppen: PrioStufe[] = e.ebenen.flatMap((werte, i) => werte.length ? [{ quelle: "gruppe" as const, ebene: i + 1, werte, aktiv: true,
    ...(i === 0 && sammel.length ? { sammel: werte.filter(w => sammel.includes(w)) } : {}) }] : []);
  const gruppenReihenfolge: GruppenReihenfolge = { stufen: [...gruppen, ...kuerzel] };
  return { ...sim, tasks: e.tasks, gruppenReihenfolge };
}
