// vorbereiten.ts — «Optimieren» → «Bauablauf ganz neu erstellen»: prüft, was einem sauberen Bauablauf im Weg steht (keine Gruppen, unmögliche oder
// fehlende Mengen, Tasks ohne Kran, leere Tasks, fehlende Regel zum Geschoss darunter), und behebt die gewählten Punkte in einem Schritt.
// Reine Funktionen — Dialog in VorbereitenDialog.tsx. Danach «Auslastung optimieren».
import type { Task, SimProjekt, Kran, AblaufRegel } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern } from "../types";
import type { Stammdaten, Rate } from "./stammdatenHelpers";
import { LEERE_STAMMDATEN, alleKuerzel, istMengeKranpflichtig, rateFuerKuerzel } from "./stammdatenHelpers";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { dauerTage } from "./zeitHelpers";
import { formelAlsAttributMalFaktor, einheitFaktor } from "./formelHelpers";
import { gruppiere, simGruppieren, nameTeile } from "./gruppieren";
import { regelnAnwenden, bleibtStehen } from "./ablaufRegeln";
import { bauablaufReihenfolge, gruppenJeTask } from "./gruppenReihenfolge";
import { STANDARD_BEGRIFFE, begriffeVon, enthaeltBegriff } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";
import type { Grundriss } from "./sammelAufteilen";
import { etappeNachLage, sammelAufteilen } from "./sammelAufteilen";

export const echteTasks = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));

// === Mengen ===

/** Auffällige Menge einer Leistungsposition mit Korrektur je Task */
export interface MengenBefund {
  id: string; // gewerkKey|kuerzel|art
  art: "einheit" | "formel";
  gewerkKey: string; kuerzel: string; bezeichnung: string; einheit: string;
  alt: number; neu: number; // Summe über alle Tasks der Position
  grund: string;
  korrektur: Map<string, number>; // Task-ID → neue Menge
  /** so viele der korrigierten Mengen sind von Hand gesetzt oder importiert */
  manuell: number;
}

/** Findet (1) Mengen in der falschen Einheit (mm² statt m² …) und (2) Mengen, die kleiner sind, als ihre eigene Formel ergibt: rechnen
 *  zwei Positionen eines Bauteils mit demselben Attribut (z.B. Beton = Volumen, Bewehrung = Volumen × 158), folgt die eine aus der andern.
 *  Ist die Menge einer Position nur die Anzahl Bauteile × Faktor (43 Bauteile → 6'794 kg), taugt sie nicht als Grundlage und wird in
 *  beide Richtungen korrigiert. */
export function mengenBefunde(tasks: Task[], stammdaten: Stammdaten): MengenBefund[] {
  const jeKuerzel = new Map<string, Task[]>();
  for (const t of echteTasks(tasks)) if (t.bauteilKuerzel) jeKuerzel.set(t.bauteilKuerzel, [...(jeKuerzel.get(t.bauteilKuerzel) ?? []), t]);
  const befunde: MengenBefund[] = [];
  for (const [kuerzel, liste] of jeKuerzel) {
    const raten = stammdaten.gewerke.map(g => ({ g, rate: rateFuerKuerzel(g, kuerzel) })).filter((x): x is { g: typeof x.g; rate: Rate } => !!x.rate);
    const menge = new Map<string, number>(); // `${gewerk}|${task}` → Menge nach Korrektur der Einheit
    const befund = (g: { key: string; einheit: string }, rate: Rate, art: MengenBefund["art"], grund: string, korrektur: Map<string, number>) => {
      const summe = (k: (t: Task) => number) => liste.reduce((s, t) => s + k(t), 0);
      befunde.push({ id: `${g.key}|${kuerzel}|${art}`, art, gewerkKey: g.key, kuerzel, bezeichnung: rate.bezeichnung || kuerzel, einheit: g.einheit, grund, korrektur,
        alt: summe(t => t.mengen?.[g.key] ?? 0), neu: summe(t => korrektur.get(t.id) ?? menge.get(`${g.key}|${t.id}`) ?? 0),
        manuell: liste.filter(t => korrektur.has(t.id) && t.mengenQuelle?.[g.key] === "manuell").length });
    };
    for (const { g, rate } of raten) {
      const korrektur = new Map<string, number>();
      let quelle = "";
      for (const t of liste) {
        const m = t.mengen?.[g.key] ?? 0;
        const e = einheitFaktor(g.einheit, [m / Math.max(1, t.objektGuids.length)]);
        menge.set(`${g.key}|${t.id}`, m * e.faktor);
        if (e.faktor !== 1) { korrektur.set(t.id, m * e.faktor); quelle = e.von; }
      }
      if (korrektur.size) befund(g, rate, "einheit", `Werte stehen in ${quelle} statt ${g.einheit}`, korrektur);
    }
    const formeln = raten.map(x => ({ ...x, f: x.rate.formel ? formelAlsAttributMalFaktor(x.rate.formel) : null }));
    // Menge = ganze Zahl × Faktor, höchstens Anzahl Bauteile: je Bauteil wurde 1 statt des Attributs gerechnet. Bei mindestens drei Tasks
    // und vier Fünfteln davon kein Zufall
    const nachStueck = (x: typeof formeln[number]) => {
      const mit = liste.filter(t => menge.get(`${x.g.key}|${t.id}`)! > 0);
      const stueck = mit.filter(t => { const n = menge.get(`${x.g.key}|${t.id}`)! / x.f!.faktor; return Math.abs(n - Math.round(n)) < 1e-6 && n <= t.objektGuids.length; });
      return mit.length >= 3 && stueck.length >= mit.length * 0.8;
    };
    const mitFormel = formeln.filter((x): x is typeof x & { f: NonNullable<typeof x.f> } => !!x.f).map(x => ({ ...x, stueck: nachStueck(x) }));
    for (const x of mitFormel) {
      // Grundlage: andere Position mit demselben Attribut, die (umgerechnet) die grössere Menge hat — fehlende Werte machen nur kleiner
      const total = (y: typeof x) => liste.reduce((s, t) => s + menge.get(`${y.g.key}|${t.id}`)!, 0) / y.f.faktor;
      const basis = mitFormel.filter(y => y !== x && !y.stueck && y.f.attribut === x.f.attribut).sort((a, b) => total(b) - total(a))[0];
      if (!basis || !total(basis) || (!x.stueck && !(total(basis) > total(x) * 1.1))) continue;
      const korrektur = new Map<string, number>();
      for (const t of liste) {
        const ist = menge.get(`${x.g.key}|${t.id}`)!, soll = menge.get(`${basis.g.key}|${t.id}`)! / basis.f.faktor * x.f.faktor;
        if (soll > ist * 1.01 || (x.stueck && soll > 0 && soll < ist * 0.99)) korrektur.set(t.id, Math.round(soll * 1000) / 1000);
      }
      if (korrektur.size) befund(x.g, x.rate, "formel", x.stueck ? `Bisher Anzahl Bauteile × ${x.f.faktor}, richtig ist ${basis.g.label} × ${Math.round(x.f.faktor / basis.f.faktor * 1000) / 1000}`
        : `Bauteile ohne Wert: aus ${basis.g.label} und der Formel (× ${x.f.faktor}) ergibt sich mehr`, korrektur);
    }
  }
  return befunde;
}

/** Korrekturen übernehmen. Aus der Formel ergänzte Mengen gelten als von Hand gesetzt — die Bauteile haben ja keinen Wert, ein neuer
 *  Lauf «Mengen aus Bauteilen berechnen» würde sie sonst wieder verkleinern. */
export function mengenKorrigieren(tasks: Task[], befunde: MengenBefund[]): Task[] {
  return tasks.map(t => {
    let neu = t;
    for (const b of befunde) {
      const wert = b.korrektur.get(t.id);
      if (wert === undefined) continue;
      const mengenObjekte = { ...(neu.mengenObjekte ?? {}) }, mengenInfo = { ...(neu.mengenInfo ?? {}) }, mengenQuelle = { ...(neu.mengenQuelle ?? {}) };
      if (b.art === "formel") { delete mengenObjekte[b.gewerkKey]; delete mengenInfo[b.gewerkKey]; mengenQuelle[b.gewerkKey] = "manuell"; }
      neu = { ...neu, mengen: { ...neu.mengen, [b.gewerkKey]: wert }, mengenQuelle, mengenInfo, mengenObjekte };
    }
    return neu;
  });
}

// === Kräne ===

export const brauchtKran = (t: Task, s: Stammdaten) => Object.entries(t.mengen ?? {}).some(([k, m]) => m > 0 && istMengeKranpflichtig(s, k, t.bauteilKuerzel));

/** Tasks mit kranpflichtiger Arbeit ohne Kran und Kräne, denen kein Task zugewiesen ist (bei nur einem Kran gelten alle als seine) */
export function kranBefund(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten): { ohne: Task[]; unbenutzt: Kran[] } {
  if (kraene.length < 2) return { ohne: [], unbenutzt: [] };
  const ids = new Set(kraene.map(k => k.id));
  const pflichtig = echteTasks(tasks).filter(t => brauchtKran(t, stammdaten));
  return { ohne: pflichtig.filter(t => !t.kraene?.some(id => ids.has(id))),
    unbenutzt: pflichtig.length ? kraene.filter(k => !tasks.some(t => t.kraene?.includes(k.id))) : [] };
}

/** Kräne zuteilen: Tasks ohne Kran erhalten die häufigste Zuteilung ihrer Gruppe (Ebene 1, z.B. Etappe), sonst des ganzen Projekts, sonst
 *  alle Kräne. unbenutzte: bisher nicht zugewiesene Kräne zusätzlich allen kranpflichtigen Tasks — das Optimieren nimmt je Tag die
 *  verfügbaren. */
export function kraeneZuteilen(tasks: Task[], kraene: Kran[], stammdaten: Stammdaten, unbenutzte: boolean): Task[] {
  const { ohne, unbenutzt } = kranBefund(tasks, kraene, stammdaten);
  if (!ohne.length && !(unbenutzte && unbenutzt.length)) return tasks;
  const gruppen = gruppenJeTask(tasks), gueltig = new Set(kraene.map(k => k.id));
  const zaehler = new Map<string, Map<string, number>>();
  for (const t of echteTasks(tasks)) {
    const satz = kraene.map(k => k.id).filter(id => t.kraene?.includes(id));
    if (!satz.length) continue;
    for (const g of [gruppen.get(t.id)?.get(1), ""]) {
      if (g === undefined) continue;
      const m = zaehler.get(g) ?? new Map<string, number>();
      m.set(satz.join("|"), (m.get(satz.join("|")) ?? 0) + 1);
      zaehler.set(g, m);
    }
  }
  const haeufigste = (g: string | undefined) => { const m = g === undefined ? undefined : zaehler.get(g); return m && [...m].sort((a, b) => b[1] - a[1])[0][0].split("|"); };
  const fehlt = new Set(ohne.map(t => t.id)), echte = new Set(echteTasks(tasks).map(t => t.id));
  return tasks.map(t => {
    if (!echte.has(t.id) || !brauchtKran(t, stammdaten)) return t;
    let k = (t.kraene ?? []).filter(id => gueltig.has(id));
    if (fehlt.has(t.id)) k = haeufigste(gruppen.get(t.id)?.get(1)) ?? haeufigste("") ?? kraene.map(x => x.id);
    if (unbenutzte) k = [...k, ...unbenutzt.map(x => x.id)];
    return { ...t, kraene: [...new Set(k)] };
  });
}

// === Bereinigen ===

/** Tasks ohne jeden Inhalt: keine Bauteile, Leistungsposition, Mengen, Dauer oder Verknüpfung — z.B. Reste aus Versuchen */
export function leereTasks(tasks: Task[]): Task[] {
  const vorgaenger = new Set(tasks.flatMap(t => vorgaengerListe(t).map(v => v.id)));
  return echteTasks(tasks).filter(t => !t.objektGuids.length && !t.bauteilKuerzel && !t.meilenstein && t.berechneteDauerManuell == null
    && !Object.values(t.mengen ?? {}).some(m => m > 0) && !vorgaengerListe(t).length && !vorgaenger.has(t.id));
}

/** Leere Tasks, die bedenkenlos weg können: ohne gegliederten Namen (Versuche wie «ASD»), oder ein Task gleichen Bauteils und Geschosses mit
 *  anderer Etappe hat die Bauteile (nach einer Modelländerung neu erzeugt, z.B. «Dorn_02 _ 2. OG_Et. X» → «Dorn_02 _ 2. OG_X») */
export function ueberholteTasks(tasks: Task[], trenner = STANDARD_BEGRIFFE.trenner): Set<string> {
  const teile = (t: Task) => nameTeile(t.name, trenner), stamm = (t: Task) => teile(t).slice(0, -1).join("_").toLowerCase();
  const mitBauteilen = new Set(echteTasks(tasks).filter(t => t.objektGuids.length && teile(t).length > 2).map(stamm));
  return new Set(leereTasks(tasks).filter(t => teile(t).length < 2 || (teile(t).length > 2 && mitBauteilen.has(stamm(t)))).map(t => t.id));
}

/** Tasks mit Bauteilen, aber ohne Leistungsposition und feste Dauer (z.B. Dorne, Stützenplatten): Ablaufregeln und Optimieren lassen sie
 *  stehen, im Modell erscheinen sie dadurch vor dem Geschoss darunter */
export function tasksOhneAufwand(tasks: Task[]): Task[] {
  return echteTasks(tasks).filter(t => t.objektGuids.length > 0 && !t.bauteilKuerzel && !t.meilenstein && t.berechneteDauerManuell == null);
}

/** Vorschlag für eine fehlende Leistungsposition: die häufigste der Tasks mit demselben Bauteil im Namen («Wand Beton tragend») */
export function ersatzVorschlag(tasks: Task[], stammdaten: Stammdaten, kuerzel: string, trenner = STANDARD_BEGRIFFE.trenner): string {
  const vorhanden = new Set(alleKuerzel(stammdaten)), bauteil = (t: Task) => nameTeile(t.name, trenner)[0]?.toLowerCase() ?? "";
  const namen = new Set(echteTasks(tasks).filter(t => t.bauteilKuerzel === kuerzel && nameTeile(t.name, trenner).length > 1).map(bauteil)), n = new Map<string, number>();
  for (const t of echteTasks(tasks)) if (t.bauteilKuerzel && vorhanden.has(t.bauteilKuerzel) && namen.has(bauteil(t))) n.set(t.bauteilKuerzel, (n.get(t.bauteilKuerzel) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Leistungspositionen, die Tasks verwenden, die es in Tab Ressourcen aber nicht gibt → Anzahl Tasks */
export function fehlendeKuerzel(tasks: Task[], stammdaten: Stammdaten): Map<string, number> {
  const vorhanden = new Set(alleKuerzel(stammdaten)), erg = new Map<string, number>();
  for (const t of echteTasks(tasks)) if (t.bauteilKuerzel && !vorhanden.has(t.bauteilKuerzel)) erg.set(t.bauteilKuerzel, (erg.get(t.bauteilKuerzel) ?? 0) + 1);
  return erg;
}

/** Leer oder Platzhalter (bis 2 CHF, je Projekt einstellbar); Bewehrung in kg kostet wirklich so wenig */
export const preisFraglich = (g: { einheit: string }, r: Rate, bis = STANDARD_BEGRIFFE.preisFraglich): boolean => !/^kg$/i.test(g.einheit.trim()) && (r.chfProEinheit ?? 0) <= bis;

/** Verwendete Positionen ohne brauchbaren Einheitspreis (leer oder Platzhalter, ausser Bewehrung in kg) — nur Hinweis */
export function fragwuerdigePreise(tasks: Task[], stammdaten: Stammdaten, bis?: number): { kuerzel: string; bezeichnung: string; preis: number | null }[] {
  const erg: { kuerzel: string; bezeichnung: string; preis: number | null }[] = [];
  for (const g of stammdaten.gewerke) for (const r of g.raten) {
    if (!preisFraglich(g, r, bis)) continue;
    if (tasks.some(t => t.bauteilKuerzel === r.kuerzel && (t.mengen?.[g.key] ?? 0) > 0)) erg.push({ kuerzel: r.kuerzel, bezeichnung: r.bezeichnung, preis: r.chfProEinheit });
  }
  return erg;
}

/** Verwendete Bauteilarten, in deren Bezeichnung (Tab Ressourcen) einer der Begriffe vorkommt */
const kuerzelMit = (tasks: Task[], stammdaten: Stammdaten, begriffe: string[]): string[] => {
  const verwendet = new Set(tasks.map(t => t.bauteilKuerzel));
  return [...new Set(stammdaten.gewerke.flatMap(g => g.raten).filter(r => enthaeltBegriff(r.bezeichnung, begriffe) && verwendet.has(r.kuerzel)).map(r => r.kuerzel))];
};

/** Bauteilarten, die das Geschoss darüber tragen (Decken, Bodenplatten) */
export function plattenKuerzel(tasks: Task[], stammdaten: Stammdaten, b: AlleBegriffe = STANDARD_BEGRIFFE): string[] {
  return kuerzelMit(tasks, stammdaten, b.platten);
}

/** Regel «alles im Geschoss erst nach Decke/Bodenplatte darunter» — null, wenn eine Regel das schon für alle Tasks sichert */
export function geschossRegel(sim: SimProjekt, tasks: Task[], ebene: number): AblaufRegel | null {
  const platten = plattenKuerzel(tasks, sim.stammdaten ?? LEERE_STAMMDATEN, begriffeVon(sim));
  if (!platten.length || ebene < 1) return null;
  const vorhanden = (sim.ablaufRegeln ?? []).some(r => r.aktiv && r.bezug === "darunter" && r.ebene === ebene && r.nach.every(b => b.nicht)
    && r.vor.length === 1 && r.vor[0].feld === "kuerzel" && !r.vor[0].nicht && platten.every(p => r.vor[0].werte.includes(p)));
  return vorhanden ? null : { id: `regel-${crypto.randomUUID()}`, name: "Geschoss nach Platte darunter", aktiv: true,
    vor: [{ feld: "kuerzel", werte: platten }], nach: [], bezug: "darunter", ebene, wartetage: 0, ...(ebene > 1 ? { sonstAlle: true } : {}) };
}

/** Regel «Fundamente im Geschoss darüber erst nach den Fundamenten darunter» (z.B. Frostriegel im UG nach den Einzelfundamenten
 *  derselben Etappe) — null, wenn es sie schon gibt oder nur ein Geschoss Fundamente hat. Die Bodenplatte wartet laut eigenen Regeln
 *  auf alle Fundamente der Etappe; «Geschoss nach Platte darunter» darf für sie darum nicht gelten (sonst Zirkelbezug). */
export function fundamentRegel(sim: SimProjekt, tasks: Task[], ebene: number): AblaufRegel | null {
  if (ebene < 2) return null;
  const fund = kuerzelMit(tasks, sim.stammdaten ?? LEERE_STAMMDATEN, begriffeVon(sim).fundamente);
  if (!fund.length) return null;
  const lage = gruppenJeTask(tasks), jeEtappe = new Map<string, Set<string>>();
  for (const t of echteTasks(tasks)) {
    const g = lage.get(t.id);
    if (!t.bauteilKuerzel || !fund.includes(t.bauteilKuerzel) || !g?.get(ebene)) continue;
    const etappe = g.get(1) ?? "";
    jeEtappe.set(etappe, (jeEtappe.get(etappe) ?? new Set()).add(g.get(ebene)!));
  }
  if (![...jeEtappe.values()].some(s => s.size > 1)) return null;
  const nurFund = (b: AblaufRegel["vor"]) => b.length === 1 && b[0].feld === "kuerzel" && !b[0].nicht && fund.every(f => b[0].werte.includes(f));
  if ((sim.ablaufRegeln ?? []).some(r => r.aktiv && r.bezug === "darunter" && r.ebene === ebene && nurFund(r.vor) && nurFund(r.nach))) return null;
  return { id: `regel-${crypto.randomUUID()}`, name: "Fundamente nach Fundamenten darunter", aktiv: true,
    vor: [{ feld: "kuerzel", werte: fund }], nach: [{ feld: "kuerzel", werte: fund }], bezug: "darunter", ebene, wartetage: 0 };
}

/** Wartet nach schon in der gleichen Gruppe auf vor? (eine oder mehrere eigene Regeln, auch auf einer gröberen Ebene) */
const schonGeregelt = (sim: SimProjekt, vor: string[], nach: string[], ebene: number): boolean => {
  const werte = (b: AblaufRegel["vor"]) => b.length === 1 && b[0].feld === "kuerzel" && !b[0].nicht ? b[0].werte : [];
  const regeln = (sim.ablaufRegeln ?? []).filter(r => r.aktiv && (r.bezug === "ueberall" || (r.bezug === "gleich" && (r.ebene ?? 1) <= ebene)));
  return vor.every(v => nach.every(n => regeln.some(r => werte(r.vor).includes(v) && werte(r.nach).includes(n))));
};
export const gleicheGruppe = (name: string, vor: string[], nach: string[], ebene: number): AblaufRegel => ({ id: `regel-${crypto.randomUUID()}`, name, aktiv: true,
  vor: [{ feld: "kuerzel", werte: vor }], nach: [{ feld: "kuerzel", werte: nach }], bezug: "gleich", ebene, wartetage: 0 });

/** Regel «Bodenplatte nach den Fundamenten» derselben Gruppe auf Ebene 1 (z.B. Etappe) — null ohne beides oder wenn schon geregelt */
export function bodenplatteRegel(sim: SimProjekt, tasks: Task[], ebene: number): AblaufRegel | null {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, b = begriffeVon(sim);
  const platten = kuerzelMit(tasks, stammdaten, b.bodenplatten), fund = kuerzelMit(tasks, stammdaten, b.fundamente).filter(k => !platten.includes(k));
  if (ebene < 1 || !platten.length || !fund.length || schonGeregelt(sim, fund, platten, 1)) return null;
  return gleicheGruppe("Bodenplatte nach Fundamenten", fund, platten, 1);
}

/** Regel «Wände und Stützen nach der Bodenplatte» derselben Gruppe — für Modelle, in denen die Bodenplatte im selben Geschoss steht wie die
 *  Wände darauf (z.B. beide im UG) statt in einem eigenen darunter. null, wenn das nirgends vorkommt oder schon geregelt ist */
export function wandNachBodenplatteRegel(sim: SimProjekt, tasks: Task[], ebene: number): AblaufRegel | null {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, b = begriffeVon(sim);
  const boden = kuerzelMit(tasks, stammdaten, b.bodenplatten), weg = new Set([...plattenKuerzel(tasks, stammdaten, b), ...kuerzelMit(tasks, stammdaten, b.fundamente), ...kuerzelMit(tasks, stammdaten, b.nichtTragend)]);
  const waende = kuerzelMit(tasks, stammdaten, b.waende).filter(k => !weg.has(k));
  if (ebene < 1 || !boden.length || !waende.length || schonGeregelt(sim, boden, waende, ebene)) return null;
  const lage = gruppenJeTask(tasks), je = (kuerzel: string[]) => new Set(echteTasks(tasks).filter(t => kuerzel.includes(t.bauteilKuerzel ?? "") && lage.get(t.id)?.get(ebene))
    .map(t => JSON.stringify([...lage.get(t.id)!].filter(([e]) => e <= ebene).sort((x, y) => x[0] - y[0]))));
  const mitWand = je(waende);
  return [...je(boden)].some(g => mitWand.has(g)) ? gleicheGruppe("Wände und Stützen nach Bodenplatte", boden, waende, ebene) : null;
}

/** Regel «Decke nach Wänden und Stützen» desselben Geschosses (tiefste Ebene) — null ohne beides oder wenn schon geregelt. Setzt wie
 *  «Geschoss nach Platte darunter» voraus, dass die Decke zum Geschoss unter ihr gehört; das prüft deckeUeberWaenden im Modell. */
export function deckeRegel(sim: SimProjekt, tasks: Task[], ebene: number): AblaufRegel | null {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, b = begriffeVon(sim);
  const boden = kuerzelMit(tasks, stammdaten, b.bodenplatten), platten = plattenKuerzel(tasks, stammdaten, b), decken = platten.filter(k => !boden.includes(k));
  const weg = new Set([...platten, ...kuerzelMit(tasks, stammdaten, b.fundamente), ...kuerzelMit(tasks, stammdaten, b.nichtTragend)]);
  const waende = kuerzelMit(tasks, stammdaten, b.waende).filter(k => !weg.has(k));
  if (ebene < 1 || !decken.length || !waende.length || schonGeregelt(sim, waende, decken, ebene)) return null;
  return gleicheGruppe("Decke nach Wänden und Stützen", waende, decken, ebene);
}

/** Liegt die Decke im Modell über den Wänden und Stützen ihrer Gruppe? Jede Gruppe mit beidem stimmt ab; undefined = Lage nicht bekannt */
export function deckeUeberWaenden(regel: AblaufRegel, tasks: Task[], boxen: Map<string, Grundriss>): boolean | undefined {
  const lage = gruppenJeTask(tasks), je = new Map<string, { wand: number[]; decke: number[] }>();
  for (const t of echteTasks(tasks)) {
    const art = regel.vor[0].werte.includes(t.bauteilKuerzel ?? "") ? "wand" : regel.nach[0].werte.includes(t.bauteilKuerzel ?? "") ? "decke" : null;
    const g = lage.get(t.id);
    if (!art || !g?.get(regel.ebene!)) continue;
    const key = [...g].filter(([e]) => e <= regel.ebene!).sort((x, y) => x[0] - y[0]).map(([, w]) => w).join("|");
    const m = je.get(key) ?? { wand: [], decke: [] };
    for (const guid of t.objektGuids) { const r = boxen.get(guid); if (r) m[art].push((r.z1 + r.z2) / 2); }
    je.set(key, m);
  }
  const mitte = (w: number[]) => [...w].sort((a, b) => a - b)[Math.floor(w.length / 2)];
  const stimmen = [...je.values()].filter(m => m.wand.length && m.decke.length).map(m => mitte(m.decke) > mitte(m.wand));
  return stimmen.length ? stimmen.filter(Boolean).length * 2 >= stimmen.length : undefined;
}

/** Fundamente von «Geschoss nach Platte darunter» ausnehmen (siehe fundamentRegel) */
const ohneFundamente = (r: AblaufRegel, fund: string[], ebene: number, platten: string[]): AblaufRegel =>
  r.bezug === "darunter" && r.ebene === ebene && r.nach.length === 0 && r.vor.length === 1 && r.vor[0].feld === "kuerzel" && !r.vor[0].nicht && platten.every(p => r.vor[0].werte.includes(p))
    ? { ...r, nach: [{ feld: "kuerzel", werte: fund, nicht: true }] } : r;

/** Regel «Kranaussparung nach dem Kranabbau»: die Decken in den Aussparungen der Kräne erst schliessen, wenn keine Arbeit mehr einen Kran
 *  braucht — null, wenn es sie schon gibt oder keine Aussparungen vorkommen. Die Tage für den Abbau (Standard 2) sind eine Annahme. */
export function kranaussparungRegel(sim: SimProjekt, tasks: Task[]): AblaufRegel | null {
  if ((sim.ablaufRegeln ?? []).some(r => r.aktiv && r.nachKran)) return null;
  const echte = echteTasks(tasks).filter(t => !bleibtStehen(t));
  const b = begriffeVon(sim), werte = b.kranaussparung.filter(w => echte.some(t => enthaeltBegriff(t.name, [w])));
  return werte.length ? { id: `regel-${crypto.randomUUID()}`, name: "Kranaussparung nach dem Kranabbau", aktiv: true,
    vor: [], nach: [{ feld: "name", werte }], bezug: "ueberall", wartetage: b.kranabbauTage, nachKran: true } : null;
}

// === Alles zusammen ===

export interface VorbereitenOptionen {
  /** Quellen der Gruppenebenen (gruppieren.ts), [] = Gliederung lassen */
  gruppen: string[];
  /** Gruppen der Ebene 1, die zu allen Etappen gehören (PrioStufe.sammel) */
  sammel?: string[];
  /** Sammelgruppen, deren Bauteile nach ihrer Lage im Modell auf die Etappen verteilt werden (sammelAufteilen.ts) */
  aufteilen?: { gruppen: string[]; boxen: Map<string, Grundriss> };
  /** Tasks ohne Leistungsposition: bisherige Dauer fest eintragen, damit die Ablaufregeln auch für sie gelten */
  festeDauer?: boolean;
  mengen: string[];            // IDs der Befunde
  kraene: boolean;
  unbenutzteKraene: boolean;
  loeschen: string[];          // Task-IDs
  kuerzelErsatz: Record<string, string>; // fehlendes Kürzel → vorhandenes
  baubeginn?: string;
  geschossRegel: boolean;
  fundamentRegel?: boolean;
  bodenplatteRegel?: boolean;
  wandRegel?: boolean;
  deckeRegel?: boolean;
  kranaussparungRegel?: boolean;
  /** automatische Vorgänger (Auto-Vorgänger, Optimieren) verwerfen und Vorgänger von Hand entfernen, die einer Regel widersprechen */
  altVorgaenger: boolean;
}
export interface VorbereitenErgebnis { sim: SimProjekt; widersprueche: { task: string; vorgaenger: string }[]; zirkel: number; vorgaenger: number;
  /** Tasks über dem untersten Geschoss, die auf nichts warten — sie beginnen am ersten Tag */
  ohneHalt: string[] }

const ohneAutomatische = (t: Task): Task => {
  const auto = new Set([...(t.autoVorgaenger ?? []), ...(t.optimierung?.vorgaenger ?? [])]);
  if (!auto.size && !t.autoVorgaenger) return t;
  return { ...mitVorgaengern(t, vorgaengerListe(t).filter(v => !auto.has(v.id))), autoVorgaenger: undefined,
    optimierung: t.optimierung ? { ...t.optimierung, vorgaenger: [] } : undefined };
};

export function vorbereiten(sim: SimProjekt, o: VorbereitenOptionen): VorbereitenErgebnis {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, kraene = sim.kraene ?? [], begriffe = begriffeVon(sim);
  const weg = new Set(o.loeschen);
  let tasks = sim.tasks.filter(t => !weg.has(t.id));
  if (weg.size) tasks = tasks.map(t => vorgaengerListe(t).some(v => weg.has(v.id)) ? mitVorgaengern(t, vorgaengerListe(t).filter(v => !weg.has(v.id))) : t);
  tasks = tasks.map(t => t.bauteilKuerzel && o.kuerzelErsatz[t.bauteilKuerzel] ? { ...t, bauteilKuerzel: o.kuerzelErsatz[t.bauteilKuerzel] } : t);
  if (o.festeDauer) {
    const ids = new Set(tasksOhneAufwand(tasks).map(t => t.id));
    tasks = tasks.map(t => ids.has(t.id) ? { ...t, berechneteDauerManuell: Math.max(1, Math.round(dauerTage(t, sim.kalender ?? LEERER_KALENDER))) } : t);
  }
  tasks = mengenKorrigieren(tasks, mengenBefunde(tasks, stammdaten).filter(b => o.mengen.includes(b.id)));
  let neu: SimProjekt = { ...sim, tasks, ...(o.baubeginn ? { baubeginn: o.baubeginn } : {}) };
  let ebenen = bauablaufReihenfolge(neu).stufen.filter(s => s.quelle === "gruppe").length;
  if (o.gruppen.some(Boolean)) { const g = gruppiere(tasks, o.gruppen, begriffe); neu = simGruppieren(neu, g, o.sammel); ebenen = g.ebenen.filter(e => e.length).length; }
  if (o.aufteilen?.gruppen.length && ebenen > 1) {
    const { gruppen, boxen } = o.aufteilen;
    neu = { ...neu, tasks: sammelAufteilen(neu.tasks, gruppen, etappeNachLage(neu.tasks, gruppen, plattenKuerzel(neu.tasks, stammdaten, begriffe), boxen, begriffe), begriffe) };
  }
  if (o.kraene) neu = { ...neu, tasks: kraeneZuteilen(neu.tasks, kraene, stammdaten, o.unbenutzteKraene) };
  if (o.geschossRegel) { const r = geschossRegel(neu, neu.tasks, ebenen); if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []), r] }; }
  if (o.fundamentRegel) {
    const r = fundamentRegel(neu, neu.tasks, ebenen);
    if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []).map(x => ohneFundamente(x, r.vor[0].werte, ebenen, plattenKuerzel(neu.tasks, stammdaten, begriffe))), r] };
  }
  if (o.bodenplatteRegel) { const r = bodenplatteRegel(neu, neu.tasks, ebenen); if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []), r] }; }
  if (o.wandRegel) { const r = wandNachBodenplatteRegel(neu, neu.tasks, ebenen); if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []), r] }; }
  if (o.deckeRegel) { const r = deckeRegel(neu, neu.tasks, ebenen); if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []), r] }; }
  if (o.kranaussparungRegel) { const r = kranaussparungRegel(neu, neu.tasks); if (r) neu = { ...neu, ablaufRegeln: [...(neu.ablaufRegeln ?? []), r] }; }
  if (o.altVorgaenger) neu = { ...neu, tasks: neu.tasks.map(ohneAutomatische) };
  const rechnen = () => regelnAnwenden(neu.tasks, neu.ablaufRegeln ?? [], stammdaten, bauablaufReihenfolge(neu), neu.kalender ?? LEERER_KALENDER);
  let r = rechnen();
  const widersprueche: VorbereitenErgebnis["widersprueche"] = [];
  const name = new Map(neu.tasks.map(t => [t.id, t.name]));
  // Regel will A vor B, von Hand steht aber B als Vorgänger von A: Vorgänger entfernen und neu rechnen (weitere können dadurch sichtbar werden)
  for (let runde = 0; o.altVorgaenger && r.zirkelStellen.length && runde < 5; runde++) {
    const byId = new Map(neu.tasks.map(t => [t.id, t]));
    const loesen = new Map<string, Set<string>>();
    for (const z of r.zirkelStellen) {
      const a = byId.get(z.a)!;
      if (!vorgaengerListe(a).some(v => v.id === z.b) || a.regelVorgaenger?.includes(z.b)) continue;
      loesen.set(a.id, (loesen.get(a.id) ?? new Set()).add(z.b));
    }
    if (!loesen.size) break;
    for (const [a, bs] of loesen) for (const b of bs) widersprueche.push({ task: name.get(a)!, vorgaenger: name.get(b)! });
    neu = { ...neu, tasks: neu.tasks.map(t => loesen.has(t.id) ? mitVorgaengern(t, vorgaengerListe(t).filter(v => !loesen.get(t.id)!.has(v.id))) : t) };
    r = rechnen();
  }
  const tiefste = bauablaufReihenfolge(neu).stufen.filter(s => s.quelle === "gruppe").sort((a, b) => (b.ebene ?? 1) - (a.ebene ?? 1))[0];
  const lage = gruppenJeTask(r.tasks);
  const ohneHalt = tiefste && (tiefste.ebene ?? 1) > 1 ? echteTasks(r.tasks).filter(t => {
    const g = lage.get(t.id)?.get(tiefste.ebene!);
    return g && g !== tiefste.werte[0] && !bleibtStehen(t) && !vorgaengerListe(t).length;
  }).map(t => t.name) : [];
  return { sim: { ...neu, tasks: r.tasks }, ohneHalt, widersprueche, zirkel: r.zirkel, vorgaenger: [...r.anzahl.values()].reduce((s, n) => s + n, 0) };
}
