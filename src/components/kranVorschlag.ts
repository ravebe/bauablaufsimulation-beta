// kranVorschlag.ts — «Kräne vorschlagen» im Dialog Auslastung optimieren: rechnet das Optimieren mit verschiedenen Krandaten durch
// und schlägt zwei Varianten vor. «Ausgewogen» = höchste Auslastung, ohne später fertig zu werden als mit den heutigen Kränen;
// «Schnellstes Bauende» = frühestes Ende. Beide meiden Wochen über der Kran-Kapazität.
//  - Personal: je Unternehmer unter allen Kränen gleich viele Personen mehr oder weniger. Nie weniger als die grösste Kolonne
//    (Min. Personen) seiner kranpflichtigen Arbeiten, je Kran höchstens der Richtwert bzw. das heutige Personal, wenn es grösser ist.
//  - Verfügbarkeit ab: ein Kran darf früher kommen, sobald alle Kranfundamente (Begriffe des Projekts, z.B. «Kranfund» im Task-Namen) gebaut und ausgehärtet
//    sind. Ohne solche Tasks bleibt der Beginn, wie er ist.
//  - Verfügbarkeit bis: Kräne mit einem Enddatum bleiben genau bis zum Bauende.
import type { SimProjekt, Task, Kran, UnternehmerPersonal, GruppenReihenfolge } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, istMengeKranpflichtig } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { optimiereImHintergrund } from "./optimierLauf";
import type { OptimierReihenfolge } from "./auslastungOptimieren";
import { STANDARD_BEGRIFFE, begriffeVon } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";
import { istKranfundament } from "./auslastungOptimierenKran";
import { durchschnittlicheAuslastung, isoPlus, kranstundenProKranUndBucket, personalJeUnternehmerAusKraenen, zeitraeumeUeberKapazitaet, RICHTWERT_PERSONEN_PRO_KRAN } from "./kranHelpers";

/** Höchstens so viele Varianten rechnen (jede ist ein ganzes Optimieren) */
const MAX_LAEUFE = 24;

export interface KranVariante {
  art: "heute" | "ausgewogen" | "schnell" | /** Vorschläge: eine Kolonne mehr (vorschlaege.ts) */ "kolonne";
  kraene: Kran[]; unternehmer: UnternehmerPersonal[] | undefined;
  tasks: Task[]; ende: string; auslastung: number; wochenUeber: number;
}
export interface KranVorschlagOptionen { reihenfolge: OptimierReihenfolge; luecken: boolean; gruppen: GruppenReihenfolge; abBeginn: boolean }

const echte = (ts: Task[]) => ts.filter(t => !t.isGroup && t.end);
const bauende = (ts: Task[]) => echte(ts).reduce((m, t) => t.end > m ? t.end : m, "");

/** Frühester Tag, an dem ein Kran auf seinem Fundament stehen kann (Tage zum Aushärten und Montieren aus den Begriffen) — null ohne Kranfundament im Gantt */
export function kranFruehestens(tasks: Task[], b: AlleBegriffe = STANDARD_BEGRIFFE): string | null {
  const ende = bauende(tasks.filter(t => istKranfundament(t, b.kranfundament)));
  return ende ? isoPlus(ende, b.kranfundamentTage) : null;
}

/** Der zuletzt aufgestellte Kran, wenn er schon arbeitet, bevor das letzte Kranfundament fertig ist — sonst null. Welcher Kran auf
 *  welchem Fundament steht, sagt das Gantt nicht; frühere Kräne können darum nicht geprüft werden. */
export function kranVorFundament(tasks: Task[], kraene: Kran[], b: AlleBegriffe = STANDARD_BEGRIFFE): { kran: string; ab: string; fundament: string } | null {
  const fundament = bauende(tasks.filter(t => istKranfundament(t, b.kranfundament)));
  const letzter = kraene.filter(k => k.verfuegbarVon).sort((a, b) => b.verfuegbarVon!.localeCompare(a.verfuegbarVon!))[0];
  return fundament && letzter && letzter.verfuegbarVon! <= fundament ? { kran: letzter.name, ab: letzter.verfuegbarVon!, fundament } : null;
}

/** Grösste Min. Personen je Unternehmer unter den kranpflichtigen Arbeiten, die im Gantt vorkommen */
export function groessteKolonnen(tasks: Task[], stammdaten: Stammdaten): Map<string, number> {
  const erg = new Map<string, number>();
  for (const g of stammdaten.gewerke) for (const r of g.raten) {
    const u = r.unternehmer?.trim();
    if (!u || !istMengeKranpflichtig(stammdaten, g.key, r.kuerzel)) continue;
    if (tasks.some(t => !t.isGroup && t.bauteilKuerzel === r.kuerzel && (t.mengen?.[g.key] ?? 0) > 0)) erg.set(u, Math.max(erg.get(u) ?? 1, r.anzahlPersonen || 1));
  }
  return erg;
}

/** Verfügbarkeit eines Krans ändern — Personal-Zeilen, die genau an seinem bisherigen Anfang/Ende anfangen/aufhören, ziehen mit */
const mitZeitraum = (k: Kran, von: string | undefined, bis: string | undefined): Kran => ({ ...k, verfuegbarVon: von, verfuegbarBis: bis,
  personal: k.personal?.map(p => ({ ...p, von: p.von === k.verfuegbarVon ? von : p.von, bis: p.bis === k.verfuegbarBis ? bis : p.bis })) });

/** «höchstens»-Zeilen je Unternehmer mit den neuen Kränen — nur, wenn sie bisher aus den Kränen übernommen waren, sonst unverändert */
export function unternehmerNachziehen(liste: UnternehmerPersonal[] | undefined, vorher: Kran[], nachher: Kran[]): UnternehmerPersonal[] | undefined {
  if (!liste?.length) return liste;
  const text = (l: Omit<UnternehmerPersonal, "id">[]) => l.map(z => [z.unternehmer.trim(), z.personen, z.von ?? "", z.bis ?? ""].join("|")).sort().join(";");
  const alt = personalJeUnternehmerAusKraenen(vorher);
  const neu = personalJeUnternehmerAusKraenen(nachher);
  return [...new Set(liste.map(z => z.unternehmer.trim()))].flatMap(u => {
    const seine = liste.filter(z => z.unternehmer.trim() === u);
    if (seine.some(z => z.unbegrenzt) || text(seine) !== text(alt.filter(z => z.unternehmer === u))) return seine;
    return neu.filter(z => z.unternehmer === u).map(z => ({ id: crypto.randomUUID(), ...z }));
  });
}

/** Varianten rechnen: «heute» zuerst, dann «ausgewogen» und «schnell», wo sie etwas verbessern. fortschritt meldet die Zahl der
 *  gerechneten Varianten; gibt er false zurück, bricht die Suche ab (null); signal bricht auch den laufenden Lauf ab. Gerechnet wird im Hintergrund
 *  (optimierLauf.ts). */
export async function kraeneVorschlagen(sim: SimProjekt, o: KranVorschlagOptionen, fortschritt: (n: number) => boolean = () => true,
  signal?: AbortSignal): Promise<KranVariante[] | null> {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kalender = sim.kalender ?? LEERER_KALENDER, heute = sim.kraene ?? [], begriffe = begriffeVon(sim);
  let gerechnet = 0, abgebrochen = false;
  const rechnen = async (art: KranVariante["art"], kraene: Kran[]): Promise<KranVariante | null> => {
    if (!abgebrochen && !fortschritt(gerechnet++)) abgebrochen = true;
    if (abgebrochen) return null;
    const unternehmer = kraene === heute ? sim.unternehmerPersonal : unternehmerNachziehen(sim.unternehmerPersonal, heute, kraene);
    const e = await optimiereImHintergrund({ tasks: sim.tasks, stammdaten, kalender, einheit: sim.zeiteinheit ?? "tage", simEinheit: sim.zeiteinheit, kraene,
      reihenfolge: o.reihenfolge, luecken: o.luecken, optionen: { gruppen: o.gruppen, abBeginn: o.abBeginn, baubeginn: sim.baubeginn, maxUeberstundenMin: sim.maxUeberstundenMin, unternehmer, kranfundament: begriffe.kranfundament } }, signal);
    if (!e) abgebrochen = true;
    if (!e || e.abgebrochen) return null;
    const tasks = e.tasks;
    const { serien } = kranstundenProKranUndBucket(tasks, kraene, stammdaten, kalender, "woche");
    return { art, kraene, unternehmer, tasks, ende: bauende(tasks), auslastung: durchschnittlicheAuslastung(tasks, kraene, stammdaten, kalender, unternehmer) ?? 0,
      wochenUeber: zeitraeumeUeberKapazitaet(serien).length };
  };

  const basis = await rechnen("heute", heute);
  if (!basis) return abgebrochen ? null : [];

  const kolonnen = groessteKolonnen(sim.tasks, stammdaten);
  const namen = [...new Set(heute.flatMap(k => (k.personal ?? []).map(p => p.unternehmer.trim())))].filter(u => kolonnen.has(u));
  const frueh = kranFruehestens(basis.tasks, begriffe);
  const kannFrueher = !!frueh && heute.some(k => k.verfuegbarVon && k.verfuegbarVon > frueh);
  type Punkt = { delta: number[]; frueher: boolean };
  /** Kräne zu einem Punkt der Suche — null, wenn eine Kolonne nicht mehr besetzt werden kann oder zu viele Leute unter einem Kran sind */
  const kraeneFuer = (p: Punkt, ab = frueh): Kran[] | null => {
    const erg = heute.map(k => mitZeitraum(k, p.frueher && ab && k.verfuegbarVon && k.verfuegbarVon > ab ? ab : k.verfuegbarVon, undefined));
    for (const k of erg) {
      const summe = (k.personal ?? []).reduce((s, z) => s + z.personen, 0);
      for (const z of k.personal ?? []) {
        const i = namen.indexOf(z.unternehmer.trim());
        if (i < 0 || !p.delta[i]) continue;
        const n = z.personen + p.delta[i];
        if (n < Math.min(z.personen, kolonnen.get(namen[i])!)) return null;
        z.personen = n;
      }
      const neu = (k.personal ?? []).reduce((s, z) => s + z.personen, 0);
      if (neu > summe && neu > RICHTWERT_PERSONEN_PRO_KRAN) return null;
    }
    return erg;
  };
  const tage = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 864e5;
  // kleiner = besser: eine Woche über der Kapazität wiegt so viel wie 2 Prozentpunkte Auslastung bzw. 7 Tage Bauzeit
  const kosten = {
    ausgewogen: (v: KranVariante) => -100 * v.auslastung + 2 * v.wochenUeber + 5 * Math.max(0, tage(v.ende, basis.ende)),
    schnell: (v: KranVariante) => tage(v.ende, basis.ende) + 7 * v.wochenUeber - v.auslastung,
  };
  const merk = new Map<string, KranVariante | null>();
  const bewerten = async (p: Punkt) => {
    const key = JSON.stringify(p);
    if (!merk.has(key)) {
      const kraene = kraeneFuer(p);
      if (kraene && merk.size >= MAX_LAEUFE) return null;
      merk.set(key, kraene && await rechnen("heute", kraene));
    }
    return merk.get(key)!;
  };

  const ergebnis: KranVariante[] = [basis];
  for (const art of ["ausgewogen", "schnell"] as const) {
    let best: { p: Punkt; v: KranVariante } | null = null;
    // Von beiden Ausgangslagen aus suchen (Kräne wie heute bzw. früher) — sonst bleibt die Suche in der näheren hängen
    for (const frueher of kannFrueher ? [false, true] : [false]) {
      let hier: { p: Punkt; v: KranVariante } | null = null;
      const pruefen = async (p: Punkt) => {
        const v = await bewerten(p);
        if (!v || (hier && kosten[art](v) >= kosten[art](hier.v) - 1e-6)) return false;
        hier = { p, v };
        return true;
      };
      for (let weiter = await pruefen({ delta: namen.map(() => 0), frueher }); weiter && !abgebrochen;) {
        weiter = false;
        const von: number[] = hier!.p.delta;
        for (let i = 0; i < namen.length; i++) for (const d of [-1, 1]) {
          if (await pruefen({ frueher, delta: von.map((x, j) => j === i ? x + d : x) })) weiter = true;
        }
      }
      const h = hier as { p: Punkt; v: KranVariante } | null;
      if (h && (!best || kosten[art](h.v) < kosten[art](best.v))) best = h;
    }
    if (abgebrochen) return null;
    if (!best) continue;
    // Enddatum der Kräne auf das Bauende setzen und damit endgültig rechnen — dabei darf kein Kran vor seinem Fundament stehen
    const { p } = best;
    let v = best.v, ab = frueh;
    for (let runde = 0; runde < 3; runde++) {
      const kraene = kraeneFuer(p, ab)!.map((k, i) => heute[i].verfuegbarBis ? mitZeitraum(k, k.verfuegbarVon, v.ende) : k);
      const w = await rechnen(art, kraene);
      if (!w) break;
      const spaeter = p.frueher ? kranFruehestens(w.tasks, begriffe) : null;
      v = w;
      if (spaeter && ab && spaeter > ab) { ab = spaeter; continue; }
      if (w.kraene.every(k => !k.verfuegbarBis || k.verfuegbarBis >= w.ende)) break;
    }
    if (abgebrochen) return null;
    if (v.art === art && kosten[art](v) < kosten[art](basis) - 1e-6 && !ergebnis.some(x => kranText(heute, x.kraene) === kranText(heute, v.kraene))) ergebnis.push(v);
  }
  return ergebnis;
}

/** Was sich an den Kränen ändert, in Worten — "" ohne Änderung */
export function kranText(vorher: Kran[], nachher: Kran[]): string {
  const datum = (iso?: string) => iso ? iso.split("-").reverse().join(".") : "offen";
  const jeText = new Map<string, string[]>(); // gleiche Änderung bei mehreren Kränen zusammenfassen
  nachher.forEach((k, i) => {
    const a = vorher[i], teile: string[] = [];
    if (a.verfuegbarVon !== k.verfuegbarVon) teile.push(`ab ${datum(k.verfuegbarVon)}`);
    if (a.verfuegbarBis !== k.verfuegbarBis) teile.push(`bis ${datum(k.verfuegbarBis)}`);
    (k.personal ?? []).forEach((p, j) => { const n = a.personal![j].personen; if (n !== p.personen) teile.push(`${p.unternehmer} ${n} → ${p.personen}`); });
    for (const t of teile) jeText.set(t, [...(jeText.get(t) ?? []), k.name]);
  });
  const jeKran = new Map<string, string[]>();
  for (const [t, kr] of jeText) { const s = kr.length === nachher.length && kr.length > 1 ? "Alle Kräne" : kr.join(", "); jeKran.set(s, [...(jeKran.get(s) ?? []), t]); }
  return [...jeKran].map(([k, t]) => `${k}: ${t.join(", ")}`).join(" · ");
}
