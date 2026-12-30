// ablaufAusModell.ts — «Bauablauf aus Modell erstellen» (AblaufAusModellDialog.tsx): aus den Bauteilen der gewählten Modelle entstehen ohne
// Gantt die Tasks (Etappe → Geschoss → Bauteilart), Leistungspositionen samt Mengenformeln, Kräne mit Personal, Ablaufregeln, Feiertage und
// Baubeginn. Welche Attribute das sind, erkennt modellErkennung.ts; alles Weitere rechnet die App wie bei einem importierten Gantt.
// Was im Modell fehlt (z.B. Bewehrung), wird aus dem Volumen geschätzt und im Ergebnis genannt.
import type { AblaufRegel, Kran, SimProjekt, Task } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import type { Gewerk, Rate, Stammdaten } from "./stammdatenHelpers";
import { mengenRelevanteSignatur, rateFuerKuerzel, standardStammdaten } from "./stammdatenHelpers";
import type { AttributWahl, Bauteil } from "./modellErkennung";
import { artAusText, artVonBauteil } from "./modellErkennung";
import { getEchteBauteile, ladeObjektAttribute, bekannteKlasse } from "./modelHelpers";
import { ladeBoxen, stehtDarauf } from "./sammelAufteilen";
import type { Grundriss } from "./sammelAufteilen";
import { ausgeschlosseneGuids } from "./ausschlussHelpers";
import { berechneMenge, mengeStatus } from "./formelHelpers";
import { begriffeVon, reihenfolgeFestlegen } from "./begriffe";
import { etappeUnbekannt, gruppiere, obenName, simGruppieren, werteSortieren } from "./gruppieren";
import { SPALTE_EINHEIT } from "./erstNach";
import { gleicheGruppe, vorbereiten } from "./vorbereiten";
import { mengenStandJetzt } from "./mengenBerechnung";
import { ersterArbeitstagAb, schweizerFeiertage } from "./kalenderHelpers";
import type { Kalender } from "./kalenderHelpers";
import { isoPlus } from "./kranHelpers";

// === Laden ===

/** Alle Bauteile der Modelle mit Attributen, IFC-Klasse und Lage; aus der Simulation entfernte fehlen */
export async function ladeBauteile(api: ApiInstance, sim: SimProjekt, fortschritt: (anteil: number) => void = () => {}, leere?: Set<string>): Promise<Bauteil[]> {
  const weg = new Set(ausgeschlosseneGuids(sim)), guids: string[] = [];
  for (const m of sim.modelle) if (m.id) for (const id of await getEchteBauteile(api, sim.id, m.id)) if (!weg.has(`${m.id}:::${id}`)) guids.push(`${m.id}:::${id}`);
  const pakete: string[][] = [];
  for (let i = 0; i < guids.length; i += 200) pakete.push(guids.slice(i, i + 200));
  const werte = new Map<string, Record<string, string>>();
  let fertig = 0;
  const arbeiter = async () => { for (let p = pakete.shift(); p; p = pakete.shift()) { for (const [g, w] of await ladeObjektAttribute(api, p, leere)) werte.set(g, w); fortschritt((fertig += p.length) / guids.length); } };
  await Promise.all([1, 2, 3, 4].map(arbeiter));
  let boxen = new Map<string, Grundriss>();
  try { boxen = await ladeBoxen(api, guids); } catch (e) { console.warn("[Bauablauf aus Modell] Lage der Bauteile nicht lesbar", e); }
  return guids.map(guid => { const [m, id] = guid.split(":::"); return { guid, werte: werte.get(guid) ?? {}, klasse: bekannteKlasse(m, Number(id)), box: boxen.get(guid) }; });
}

// === Einordnen ===

/** ohne: Bauteile ohne eigenen Wert, die über ihre Lage zugeteilt wurden */
export interface Eingeordnet { teile: { t: Bauteil; etappe: string; geschoss: string; art: string; /** Betonageeinheit, "" = keine */ einheit: string }[]; etappen: string[]; geschosse: string[]; nachLage: number }

const mitte = (r: Grundriss) => [(r.x1 + r.x2) / 2, (r.y1 + r.y2) / 2, (r.z1 + r.z2) / 2];
/** Nur «A» oder «3» wäre als Gruppenname unverständlich */
const etappenTitel = (w: string) => /^[\p{L}\d]{1,3}$/u.test(w) ? `Etappe ${w}` : w;

/** Geschosse aus der Höhe der Decken, wenn kein Attribut sie nennt: ein Bauteil gehört zur nächsten Decke über seiner Mitte */
function geschosseAusHoehe(teile: { t: Bauteil; art: string }[]): Map<string, string> {
  const oben = teile.filter(x => x.t.box && x.art === "DB").map(x => x.t.box!.z2).sort((a, b) => a - b), stufen: number[] = [];
  for (const z of oben) if (!stufen.length || z - stufen[stufen.length - 1] > 1.8) stufen.push(z); else stufen[stufen.length - 1] = z;
  if (!stufen.length) return new Map();
  return new Map(teile.filter(x => x.t.box).map(x => { const i = stufen.findIndex(s => mitte(x.t.box!)[2] <= s + 0.05); return [x.t.guid, `Ebene ${(i < 0 ? stufen.length : i) + 1}`]; }));
}

/** Nur was auf der Baustelle betoniert wird, hat eine Betonageeinheit; Dämmung und Fertigteile tragen im Modell oft trotzdem eine Nummer */
const ORTBETON = ["MB", "FU", "BPL", "WB", "SB", "BR", "UZ", "DB"];
const TRAGEND = ["WB", "SB", "ES", "EM", "MW"];
/** Arten, die nie auf einer Decke stehen; Decken selbst steigen nur mit den Wänden, die sie tragen */
const BODEN = ["DB", "BPL", "FU", "MB", "ERD", "KANAL"];
/** Was auf einer Decke desselben Geschosses steht (Brüstung, Dachaufbau, Wand), kommt als «DA oben» nach ihr: Der Geschossname sagt nicht, was
 *  zuerst kommt, und die Regel «Decke nach Wänden» stellte es sonst davor. Trägt es wieder eine Decke (versetztes Geschoss), kommt auch sie dort,
 *  und was auf dieser steht, noch eine Stufe höher */
function nachDecken(teile: { t: Bauteil; etappe: string; geschoss: string; art: string }[]) {
  const je = new Map<string, typeof teile>();
  for (const x of teile) if (x.t.box && x.geschoss) { const k = JSON.stringify([x.etappe, x.geschoss]), l = je.get(k); if (l) l.push(x); else je.set(k, [x]); }
  for (const l of je.values()) {
    const boxen = l.map(x => x.t.box!), decken = l.flatMap((x, i) => x.art === "DB" ? [i] : []), traeger = l.flatMap((x, i) => TRAGEND.includes(x.art) ? [i] : []);
    if (!decken.length) continue;
    /** [unten, oben, Stufen dazwischen] */
    const kanten: [number, number, number][] = [];
    l.forEach((x, i) => {
      const s = boxen[i];
      if (x.art === "DB") for (const w of traeger) { // Wände und Stützen, die unter der Decke enden
        const r = boxen[w], mx = (r.x1 + r.x2) / 2, my = (r.y1 + r.y2) / 2;
        if (r.z2 >= s.z1 - 0.3 && r.z2 <= s.z2 + 0.05 && r.z1 < s.z1 - 0.75 && mx >= s.x1 && mx <= s.x2 && my >= s.y1 && my <= s.y2) kanten.push([w, i, 0]);
      }
      if (BODEN.includes(x.art)) return;
      for (const d of decken) if (stehtDarauf(s, boxen[d])) kanten.push([d, i, 1]);
      for (const w of traeger) { // liegt auf einer Wand oder Stütze, z.B. Unterzug
        const r = boxen[w];
        if (w !== i && s.z1 > r.z1 + 0.75 && s.z1 <= r.z2 + 0.3 && s.z2 >= r.z2 - 0.05 && s.x1 <= r.x2 && s.x2 >= r.x1 && s.y1 <= r.y2 && s.y2 >= r.y1) kanten.push([w, i, 0]);
      }
    });
    const stufe = l.map(() => 0);
    for (let runde = 0, neu = true; neu && runde < 20; runde++) {
      neu = false;
      for (const [u, o, n] of kanten) { const s = Math.min(5, stufe[u] + n); if (s > stufe[o]) { stufe[o] = s; neu = true; } }
    }
    l.forEach((x, i) => { x.geschoss = obenName(x.geschoss, stufe[i]); });
  }
}

export function einordnen(bauteile: Bauteil[], wahl: AttributWahl, sim: Pick<SimProjekt, "begriffe">): Eingeordnet {
  const b = begriffeVon(sim), wert = (t: Bauteil, key: string) => (key && t.werte[key]?.trim()) || "";
  const arten = bauteile.map(t => ({ t, art: artVonBauteil(t, b, wahl.art || undefined) ?? "" }));
  const einzeln = new Set(bauteile.map(t => wert(t, wahl.etappe)).filter(w => w && !etappeUnbekannt(w, b)));
  // «A/B» gehört zu mehreren Etappen, wenn es A und B auch einzeln gibt: die erste beginnt damit. Dämmung liegt auf allen, also mit der letzten
  const teileVon = (w: string) => { const t = w.split(/[/+,;&]/).map(x => x.trim()).filter(Boolean); return t.length > 1 && t.every(x => einzeln.has(x)) ? werteSortieren(t, b) : null; };
  const hoehe = wahl.geschoss ? new Map<string, string>() : geschosseAusHoehe(arten);
  const teile = arten.map(({ t, art }) => {
    const e = wert(t, wahl.etappe), mehrere = teileVon(e);
    return { t, art, einheit: ORTBETON.includes(art) ? wert(t, wahl.einheit) : "", etappe: !e || etappeUnbekannt(e, b) ? "" : etappenTitel(mehrere ? art.startsWith("DÄM") ? mehrere[mehrere.length - 1] : mehrere[0] : e), geschoss: wert(t, wahl.geschoss) || hoehe.get(t.guid) || "" };
  });
  // Bauteile ohne Etappe oder Geschoss: wie das nächste Bauteil mit Wert
  let nachLage = 0;
  for (const feld of ["etappe", "geschoss"] as const) {
    const mit = teile.filter(x => x[feld] && x.t.box).map(x => ({ w: x[feld], m: mitte(x.t.box!) }));
    if (!mit.length) continue;
    for (const x of teile) {
      if (x[feld] || !x.t.box) continue;
      const m = mitte(x.t.box), abstand = (o: number[]) => feld === "geschoss" ? Math.abs(o[2] - m[2]) * 10 + Math.hypot(o[0] - m[0], o[1] - m[1]) : Math.hypot(o[0] - m[0], o[1] - m[1]);
      let best = mit[0], min = Infinity;
      for (const o of mit) { const d = abstand(o.m); if (d < min) { min = d; best = o; } }
      x[feld] = best.w; nachLage++;
    }
  }
  nachDecken(teile);
  const werte = (feld: "etappe" | "geschoss") => werteSortieren([...new Set(teile.map(x => x[feld]).filter(Boolean))], b);
  return { teile, etappen: werte("etappe"), geschosse: werte("geschoss"), nachLage };
}

// === Leistungspositionen und Mengen ===

type Zweck = "schalung" | "bewehrung" | "beton" | "stueck" | "flaeche";
/** Wozu eine Kategorie dient, am Schlüssel oder Namen: eigene Kategorien des Projekts zählen mit */
function zweck(g: Gewerk): Zweck | null {
  const t = `${g.key} ${g.label}`.toLowerCase();
  return /schal/.test(t) ? "schalung" : /bewehr|armier/.test(t) ? "bewehrung" : /element|versetz|montage/.test(t) ? "stueck" : /dämm|daemm|folie|mauerwerk/.test(t) ? "flaeche" : /beton/.test(t) ? "beton" : null;
}
/** Richtwerte, wo das Modell nichts nennt: Bewehrung kg je m³ Beton, Schalung bzw. Fläche m² je m³ */
export const KG_JE_M3: Record<string, number> = { WB: 100, DB: 90, BPL: 80, FU: 60, SB: 150, UZ: 150, BR: 100 };
const M2_JE_M3: Record<string, number> = { WB: 8, DB: 4, BPL: 0.3, FU: 1.5, SB: 12, UZ: 9, BR: 10, "DÄMH": 8, "DÄMV": 8, MW: 6, FOL: 1000 };

const zahl = (v: string | undefined) => { const n = Number((v ?? "").trim().replace(",", ".")); return v && Number.isFinite(n) ? n : NaN; };
const name = (k: string) => (k.split("||").pop() ?? k).toLowerCase();
/** Von «brutto» und «netto» desselben Masses zählt nur eines, netto vor brutto */
const stamm = (k: string) => k.toLowerCase().replace(/\|\|(net|gross)(?=[a-z])/, "||").replace(/[ _-]*(brutto|netto|gross|net)\b/g, "").trim();

/** Formel aus den Attributen der Bauteile dieser Art; geschaetzt = aus dem Volumen abgeleitet, null = nichts Brauchbares im Modell */
export function formelFuer(z: Zweck, kuerzel: string, liste: Bauteil[]): { formel: string; geschaetzt: boolean } | null {
  if (z === "stueck") return { formel: "1", geschaetzt: false };
  const anzahl = new Map<string, number>();
  for (const t of liste) for (const [k, v] of Object.entries(t.werte)) if (zahl(v) > 0) anzahl.set(k, (anzahl.get(k) ?? 0) + 1);
  const punkte = (k: string) => anzahl.get(k)! / liste.length + (/netto|\bnet/i.test(name(k)) ? 0.1 : 0) - (/brutto|gross/i.test(name(k)) ? 0.1 : 0) + (/meng|quant|qto/i.test(k.split("||")[0]) ? 0.05 : 0);
  const finden = (passt: (n: string) => boolean) => [...anzahl.keys()].filter(k => passt(name(k)) && !/[{}]/.test(k)).sort((a, b) => punkte(b) - punkte(a) || a.localeCompare(b));
  const volumen = finden(n => /volum|kubatur/.test(n))[0];
  if (z === "beton") return volumen ? { formel: `{${volumen}}`, geschaetzt: false } : null;
  if (z === "bewehrung") {
    const gewicht = finden(n => /(bewehrung|armierung|rebar|reinforcement).*(gewicht|masse|weight|kg|berechnet)/.test(n)).find(k => anzahl.get(k)! >= liste.length * 0.5);
    return gewicht ? { formel: `{${gewicht}}`, geschaetzt: false } : volumen ? { formel: `{${volumen}}*${KG_JE_M3[kuerzel] ?? 100}`, geschaetzt: true } : null;
  }
  const flaechen = z === "schalung" ? finden(n => /schal(ung|fl)|formwork/.test(n) && !/taloschier|typ|anzahl|höhe|länge|dicke|zeit/.test(n)) : finden(n => /fläche|flaeche|area/.test(n) && !/schal|quer|cross|leibung/.test(n));
  if (flaechen.length) {
    if (z === "flaeche") return { formel: `{${flaechen[0]}}`, geschaetzt: false };
    const total = flaechen.find(k => /total|gesamt|summe/.test(name(k)) && anzahl.get(k)! >= liste.length * 0.5);
    if (total) return { formel: `{${total}}`, geschaetzt: false };
    // nur Flächen aus demselben Pset addieren, sonst zählte dieselbe Schalung aus zwei Quellen doppelt
    const pset = flaechen[0].split("||")[0], je = new Map<string, string>();
    for (const k of flaechen) if (k.split("||")[0] === pset && !je.has(stamm(k))) je.set(stamm(k), k);
    const teile = [...je.values()].sort((a, b) => a.localeCompare(b));
    return { formel: teile.length === 1 ? `{${teile[0]}}` : `SUM(${teile.map(k => `{${k}}`).join(", ")})`, geschaetzt: false };
  }
  const faktor = M2_JE_M3[kuerzel];
  return volumen && faktor ? { formel: `{${volumen}}*${faktor}`, geschaetzt: true } : null;
}

const BAUMEISTER = "Baumeister", EISENLEGER = "Eisenleger";
/** Kranzeit je Zweck in % der Arbeitszeit; Beton teils mit der Pumpe */
const KRANZEIT: Partial<Record<Zweck, number>> = { schalung: 30, bewehrung: 15, beton: 30, stueck: 100 };
/** Zweiseitige Schalung: 1. Seite, Bewehrung, 2. Seite, Beton */
const SCHRITTE: Record<string, Partial<Record<Zweck, string>>> = { WB: { schalung: "1:60/3:40", bewehrung: "2", beton: "4" }, BR: { schalung: "1:60/3:40", bewehrung: "2", beton: "4" }, SB: { bewehrung: "1", schalung: "2", beton: "3" } };

/** Leistungspositionen für die vorkommenden Bauteilarten: eigene Angaben des Projekts bleiben, Fehlendes kommt aus dem Standard */
function stammdatenFuer(sim: SimProjekt, jeArt: Map<string, Bauteil[]>, mitKran: boolean): { stammdaten: Stammdaten; geschaetzt: { zweck: Zweck; kuerzel: string }[] } {
  const standard = standardStammdaten(), eigene = sim.stammdaten?.gewerke.length ? sim.stammdaten : null;
  const gewerke = (eigene ?? standard).gewerke.map(g => ({ ...g, raten: [...g.raten] }));
  if (eigene) for (const k of jeArt.keys()) {
    if (gewerke.some(g => g.raten.some(r => r.kuerzel === k))) continue; // Position gibt es schon, samt den gewählten Kategorien
    for (const s of standard.gewerke) {
      const r = rateFuerKuerzel(s, k);
      if (!r) continue;
      const ziel = gewerke.find(g => g.key === s.key && g.einheit === s.einheit);
      if (ziel) ziel.raten.push(r); else if (!gewerke.some(g => g.key === s.key)) gewerke.push({ ...s, raten: [r] });
    }
  }
  const geschaetzt: { zweck: Zweck; kuerzel: string }[] = [];
  for (const g of gewerke) {
    const z = zweck(g);
    if (z) g.raten = g.raten.map((r): Rate => {
      const liste = jeArt.get(r.kuerzel);
      if (!liste) return r;
      const neu: Rate = { ...r };
      if (!neu.formel?.trim()) {
        const f = formelFuer(z, r.kuerzel, liste);
        if (f) { neu.formel = z === "bewehrung" && /^t$/i.test(g.einheit.trim()) ? `${f.formel}/1000` : f.formel; if (f.geschaetzt) geschaetzt.push({ zweck: z, kuerzel: r.kuerzel }); }
      }
      if (!eigene) {
        neu.unternehmer = z === "bewehrung" ? EISENLEGER : BAUMEISTER;
        neu.schritt = SCHRITTE[r.kuerzel]?.[z];
        if (KRANZEIT[z]) { neu.kranpflichtig = mitKran; neu.kranzeitProzent = KRANZEIT[z]; }
      }
      return neu;
    });
  }
  return { stammdaten: { ...(eigene ?? standard), gewerke }, geschaetzt };
}

// === Kräne ===

export interface KranWahl { /** Wochen nach dem ersten Arbeitstag */ wochen: number; etappen: string[] }

/** Etappen in Baurichtung auf die Kräne verteilen: liegt eine Etappe auf der Grenze zweier Kräne, bauen beide daran (3 Etappen, 2 Kräne:
 *  die mittlere) */
export function etappenJeKran(etappen: string[], anzahl: number): string[][] {
  const n = etappen.length;
  return Array.from({ length: anzahl }, (_, k) => etappen.filter((_, i) => Math.min((i + 1) / n * anzahl, k + 1) - Math.max(i / n * anzahl, k) > 1e-9));
}

// === Erstellen ===

export interface AblaufWahl { baubeginn: string; kraene: KranWahl[]; /** Baureihenfolge */ etappen: string[]; /** Etappen beginnen versetzt, siehe taktRegeln */ nacheinander: boolean;
  /** Decken gemeinsamer Etappen zuletzt, siehe schlussRegeln */ mitteZuletzt?: boolean;
  /** ein Task je Betonageeinheit statt je Bauteilart */ jeEinheit?: boolean }
export interface AblaufBericht { tasks: number; bauteile: number; ohneArt: number; nachLage: number; geschaetzt: { zweck: Zweck; kuerzel: string }[];
  /** Bauteile, denen eine Menge fehlt (zählen als 0) */ ohneMenge: number; /** erster Arbeitstag */ start: string }

/** Tasks in der Folge, in der sie auf der Baustelle kommen */
const ARTFOLGE = ["ERD", "KANAL", "MB", "FU", "FOL", "BPL", "WB", "SB", "ES", "EM", "MW", "BR", "UZ", "LS", "DÄMV", "DÄMH", "DB"];
const ART_TITEL: Record<string, string> = { ERD: "Aushub", KANAL: "Kanalisation", MB: "Magerbeton", FU: "Fundamente", FOL: "Folien", BPL: "Bodenplatte", WB: "Wände", SB: "Stützen", ES: "Elementstützen", EM: "Elemente", MW: "Mauerwerk", BR: "Brüstungen", UZ: "Unterzüge",
  LS: "Lichtschächte", "DÄMV": "Dämmung Wände", "DÄMH": "Dämmung", DB: "Decke", "": "Übrige Bauteile" };
const EINZAHL: Record<string, string> = { FU: "Fundament", WB: "Wand", SB: "Stütze", BR: "Brüstung", UZ: "Unterzug" };
const rang = (k: string) => { const i = ARTFOLGE.indexOf(k); return i < 0 ? ARTFOLGE.length : i; };

/** Bauteile, die zusammen einen Task bilden */
const korbKey = (x: Eingeordnet["teile"][number], jeEinheit?: boolean) => JSON.stringify([x.etappe, x.geschoss, x.art, jeEinheit ? x.einheit : ""]);
export const anzahlTasks = (e: Eingeordnet, jeEinheit: boolean) => new Set(e.teile.map(x => korbKey(x, jeEinheit))).size;

/** Neue Simulation mit Tasks, Mengen, Kränen und Regeln — noch ohne Termine: danach optimieren. Bisherige Tasks werden ersetzt */
export function ablaufErstellen(sim: SimProjekt, e: Eingeordnet, wahl: AblaufWahl): { sim: SimProjekt; bericht: AblaufBericht } {
  const jahr = Number(wahl.baubeginn.slice(0, 4));
  const kalender: Kalender = sim.kalender?.feiertage.length ? sim.kalender : { ...sim.kalender, feiertage: [0, 1, 2, 3].flatMap(i => schweizerFeiertage(jahr + i)) };
  const start = ersterArbeitstagAb(wahl.baubeginn, kalender);
  const jeArt = new Map<string, Bauteil[]>();
  for (const x of e.teile) if (x.art) jeArt.set(x.art, [...(jeArt.get(x.art) ?? []), x.t]);
  const { stammdaten, geschaetzt } = stammdatenFuer(sim, jeArt, wahl.kraene.length > 0);

  const kraene: Kran[] = wahl.kraene.map((k, i) => ({ id: crypto.randomUUID(), name: `Kran ${i + 1}`, ...(k.wochen > 0 ? { verfuegbarVon: isoPlus(start, k.wochen * 7) } : {}),
    personal: personalJeKran(stammdaten, new Set(jeArt.keys())).map(p => ({ id: crypto.randomUUID(), ...p })) }));
  const kraeneFuer = (etappe: string) => { const ids = kraene.filter((_, i) => wahl.kraene[i].etappen.includes(etappe)).map(k => k.id); return ids.length ? ids : kraene.map(k => k.id); };

  const koerbe = new Map<string, { etappe: string; geschoss: string; art: string; einheit: string; teile: Bauteil[] }>();
  for (const x of e.teile) {
    const { t, etappe, geschoss, art } = x, einheit = wahl.jeEinheit ? x.einheit : "", key = korbKey(x, wahl.jeEinheit), k = koerbe.get(key);
    if (k) k.teile.push(t); else koerbe.set(key, { etappe, geschoss, art, einheit, teile: [t] });
  }
  let ohneMenge = 0;
  const b = begriffeVon(sim);
  const tasks = [...koerbe.values()].sort((a, b) => rang(a.art) - rang(b.art) || a.einheit.localeCompare(b.einheit, "de", { numeric: true })).map(({ etappe, geschoss, art, einheit, teile }): Task => {
    const t: Task = { id: crypto.randomUUID(), name: (einheit ? [artAusText(einheit, b) === art ? "" : EINZAHL[art] ?? ART_TITEL[art], einheit] : // «Decke Küche» sagt die Art schon
        [ART_TITEL[art] ?? art, geschoss, etappe]).filter(Boolean).join(" "), start, end: start, typ: "neubau", objektGuids: teile.map(x => x.guid),
      extraSpalten: { ...(etappe ? { Etappe: etappe } : {}), ...(geschoss ? { Geschoss: geschoss } : {}), ...(einheit ? { [SPALTE_EINHEIT]: einheit } : {}) }, ...(kraene.length ? { kraene: kraeneFuer(etappe) } : {}) };
    if (art) t.bauteilKuerzel = art;
    for (const g of stammdaten.gewerke) {
      const formel = art && rateFuerKuerzel(g, art)?.formel;
      if (!formel) continue;
      const eintraege = teile.map(x => ({ guid: x.guid, werte: x.werte })), roh = berechneMenge(formel, eintraege, undefined, g.einheit);
      // Bauteile ohne diese Menge (z.B. Fundament ohne Abschalung) zählen 0, statt das Optimieren zu sperren
      const null0 = Object.fromEntries(roh.objekte.filter(o => o.quelle === "fehler").map(o => [o.guid, 0])), erg = Object.keys(null0).length ? berechneMenge(formel, eintraege, null0, g.einheit) : roh;
      if (zweck(g) === "beton") ohneMenge += Object.keys(null0).length;
      if (Object.keys(null0).length) t.mengenObjekte = { ...t.mengenObjekte, [g.key]: null0 };
      t.mengen = { ...t.mengen, [g.key]: erg.wert ?? 0 };
      t.mengenQuelle = { ...t.mengenQuelle, [g.key]: mengeStatus(erg, Object.keys(null0).length > 0).quelle };
    }
    // Ohne Leistungsposition oder ohne jede Menge: ein Tag je angefangene 20 Bauteile, sonst bliebe der Task beim Optimieren stehen
    if (!Object.values(t.mengen ?? {}).some(m => m > 0)) t.berechneteDauerManuell = Math.max(1, Math.ceil(teile.length / 20));
    return t;
  });

  const begriffe = e.etappen.join("|") !== wahl.etappen.join("|") ? reihenfolgeFestlegen(sim.begriffe, wahl.etappen) : sim.begriffe;
  let neu: SimProjekt = { ...sim, begriffe, tasks, stammdaten, kalender, kraene, unternehmerPersonal: undefined, baubeginn: wahl.baubeginn, ablaufRegeln: [], gruppenReihenfolge: undefined,
    autoNachfuehren: undefined, optimiertMit: undefined, optimiertStand: undefined, mengenBerechnetSignatur: mengenRelevanteSignatur(stammdaten), mengenModellStand: mengenStandJetzt(sim) };
  const quellen = [e.etappen.length ? "spalte:Etappe" : "", e.geschosse.length ? "spalte:Geschoss" : ""].filter(Boolean);
  if (quellen.length) neu = simGruppieren(neu, gruppiere(tasks, quellen, begriffeVon(neu)));
  neu = { ...neu, ablaufRegeln: [...zusatzRegeln(e, quellen.length), ...(wahl.nacheinander ? taktRegeln(e, wahl) : []), ...(wahl.mitteZuletzt && e.geschosse.length ? schlussRegeln(e, wahl, quellen.length) : [])] };
  neu = vorbereiten(neu, { gruppen: [], mengen: [], kraene: false, unbenutzteKraene: false, loeschen: [], kuerzelErsatz: {}, geschossRegel: true, fundamentRegel: true, bodenplatteRegel: true, wandRegel: true, deckeRegel: true, kranaussparungRegel: true, altVorgaenger: false }).sim;
  return { sim: neu, bericht: { tasks: tasks.length, bauteile: e.teile.length, ohneArt: e.teile.filter(x => !x.art).length, nachLage: e.nachLage, geschaetzt, ohneMenge, start } };
}

/** Personal unter einem Kran: zusammen höchstens der Richtwert der App, aber nie weniger als die grösste Kolonne eines Unternehmers */
function personalJeKran(s: Stammdaten, arten: Set<string>): { unternehmer: string; personen: number }[] {
  const kolonne = new Map<string, number>();
  for (const g of s.gewerke) for (const r of g.raten) if (arten.has(r.kuerzel) && r.unternehmer?.trim() && (r.kranpflichtig ?? g.kranpflichtig)) kolonne.set(r.unternehmer.trim(), Math.max(kolonne.get(r.unternehmer.trim()) ?? 0, r.anzahlPersonen));
  return [...kolonne].map(([unternehmer, n]) => ({ unternehmer, personen: Math.max(n, unternehmer === BAUMEISTER ? 9 : n) }));
}

/** Etappen unter demselben Kran beginnen nacheinander: die nächste, sobald die Bodenplatte (sonst die Fundamente) der vorherigen fertig ist */
function taktRegeln(e: Eingeordnet, wahl: AblaufWahl): AblaufRegel[] {
  const erg: AblaufRegel[] = [];
  for (let i = 1; i < wahl.etappen.length; i++) {
    const [vor, nach] = [wahl.etappen[i - 1], wahl.etappen[i]];
    if (wahl.kraene.length && !wahl.kraene.some(k => k.etappen.includes(vor) && k.etappen.includes(nach))) continue;
    const art = ["BPL", "FU", "MB"].find(a => e.teile.some(x => x.etappe === vor && x.art === a));
    if (art) erg.push({ id: `regel-${crypto.randomUUID()}`, name: `${nach} nach ${ART_TITEL[art]} ${vor}`, aktiv: true, bezug: "ueberall", wartetage: 0,
      vor: [{ feld: "gruppe", ebene: 1, werte: [vor] }, { feld: "kuerzel", werte: [art] }], nach: [{ feld: "gruppe", ebene: 1, werte: [nach] }] });
  }
  return erg;
}

/** Etappen, an denen mehrere Kräne bauen und die zwischen zwei anderen liegen, mit diesen Nachbarn */
export function gemeinsameEtappen(etappen: string[], kraene: KranWahl[]): { etappe: string; nachbarn: string[] }[] {
  return etappen.flatMap((etappe, i) => i > 0 && i < etappen.length - 1 && kraene.filter(k => k.etappen.includes(etappe)).length > 1 ? [{ etappe, nachbarn: [etappen[i - 1], etappen[i + 1]] }] : []);
}

/** Gemeinsame Etappen schliessen die Lücke: ihre Decke kommt je Geschoss erst, wenn die Decken beider Nachbarn fertig sind. Liegen zwei solche
 *  nebeneinander, wartet nur die spätere, sonst warteten sie aufeinander */
function schlussRegeln(e: Eingeordnet, wahl: AblaufWahl, ebene: number): AblaufRegel[] {
  const alle = gemeinsameEtappen(wahl.etappen, wahl.kraene), hatDecke = (x: string) => e.teile.some(t => t.etappe === x && t.art === "DB");
  return alle.flatMap(({ etappe, nachbarn }): AblaufRegel[] => {
    const vor = nachbarn.filter(x => hatDecke(x) && !alle.some(a => a.etappe === x && wahl.etappen.indexOf(x) > wahl.etappen.indexOf(etappe)));
    return vor.length && hatDecke(etappe) ? [{ id: `regel-${crypto.randomUUID()}`, name: `Decke ${etappe} nach ${vor.join(" und ")} je Geschoss`, aktiv: true, bezug: "quer", ebene, wartetage: 0,
      vor: [{ feld: "gruppe", ebene: 1, werte: vor }, { feld: "kuerzel", werte: ["DB"] }], nach: [{ feld: "gruppe", ebene: 1, werte: [etappe] }, { feld: "kuerzel", werte: ["DB"] }] }] : [];
  });
}

/** Regeln, die vorbereiten() nicht kennt: Magerbeton zuerst; Dämmung je nach Lage unter der Bodenplatte oder an der Decke */
function zusatzRegeln(e: Eingeordnet, ebene: number): AblaufRegel[] {
  if (!ebene) return [];
  const da = new Set(e.teile.map(x => x.art)), gibt = (...k: string[]) => k.filter(x => da.has(x)), erg: AblaufRegel[] = [];
  const regel = (titel: string, vor: string[], nach: string[]) => { if (vor.length && nach.length) erg.push(gleicheGruppe(titel, vor, nach, ebene)); };
  regel("Fundamente und Bodenplatte nach Magerbeton", gibt("MB"), gibt("FU", "BPL"));
  const z = (k: string) => { const h = e.teile.filter(x => x.art === k && x.t.box).map(x => mitte(x.t.box!)[2]).sort((a, b) => a - b); return h.length ? h[Math.floor(h.length / 2)] : null; };
  const daemm = z("DÄMH"), boden = z("BPL"), waende = gibt("WB", "SB", "ES", "EM", "MW");
  if (daemm !== null && boden !== null && daemm < boden) regel("Bodenplatte nach Dämmung", gibt("DÄMH"), gibt("BPL"));
  else regel("Dämmung nach Wänden und Stützen", waende, gibt("DÄMH"));
  regel("Anbauteile nach Wänden", gibt("WB"), gibt("LS", "DÄMV"));
  return erg;
}
