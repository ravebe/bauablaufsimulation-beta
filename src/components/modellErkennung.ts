// modellErkennung.ts — liest aus den Attributen der Bauteile heraus, wie ein Modell aufgebaut ist: welches Attribut die Etappe, welches das
// Geschoss und welches die Bauteilart nennt. Kein Attribut- oder Pset-Name ist fest vorgegeben: jedes Attribut wird daran gemessen, wie
// viele Bauteile einen passenden Wert tragen; der Name zählt nur als Hinweis. Grundlage für «Bauablauf aus Modell erstellen»
// (ablaufAusModell.ts) und den Vorschlag der Leistungsposition in Tab Kalkulation (bauteilkatalogHelpers.ts).
import type { Grundriss } from "./sammelAufteilen";
import { STANDARD_BEGRIFFE, enthaeltBegriff } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";
import { geschossRang, etappenNr, etappeUnbekannt } from "./gruppieren";

export interface Bauteil { guid: string; werte: Record<string, string>; /** IFC-Klasse */ klasse?: string | null; box?: Grundriss }

const NAME = "Product||Product Name", TYP = "Reference Object||Common Type", TEXT = "Product||Description", LAYER = "Layer||Layer";
const attributName = (key: string) => key.split("||").pop() ?? key;

/** Wörter → Kürzel der Leistungsposition; das erste Muster, das passt, gilt («Dämmung unter Bodenplatte» ist eine Dämmung) */
const ARTEN: [RegExp, string][] = [
  [/kanalisation|werkleitung|^ifcpipe|^ifcflow/, "KANAL"],
  [/folie|abdichtung|membrane/, "FOL"],
  [/aushub|hinterfüll|hinterfuell|excavat|earthwork/, "ERD"],
  [/lichtschacht|lichtschächte|light ?well/, "LS"],
  [/(dämm|daemm|insulat).*(wand|wänd|vertikal|sockel|fassade)|(wand|wänd|perimeter|sockel|fassaden).*(dämm|daemm|insulat)/, "DÄMV"],
  [/dämm|daemm|insulat/, "DÄMH"],
  [/magerbeton|sauberkeitsschicht|füllbeton|blinding|lean ?concrete/, "MB"],
  [/(fertigteil|element|precast|vorfabr).*(stütze|stuetze|column|pfeiler)|(stütze|stuetze|column|pfeiler).*(fertigteil|element|precast|vorfabr)/, "ES"],
  [/fertigteil|vorfabriziert|precast|prefab|betonelement|_element\b/, "EM"],
  [/bodenplatte|fundamentplatte|bodenpl|base ?slab|ground ?slab|raft/, "BPL"],
  [/fundament|fundation|frostriegel|footing|foundation|pfahl|\bpile/, "FU"],
  [/mauerwerk|masonry|backstein/, "MW"],
  [/unterz(u|ü)g|überzug|träger|\bbeam/, "UZ"],
  [/brüstung|bruestung|sturz|parapet/, "BR"],
  [/decke|slab|balkon|podest|treppe|stair|rampe/, "DB"],
  [/stütze|stuetze|pfeiler|column/, "SB"],
  [/wand|wände|wände|wall|unterfangung|konsole/, "WB"],
];
const KLASSEN: Record<string, string> = { wall: "WB", wallstandardcase: "WB", slab: "DB", column: "SB", beam: "UZ", footing: "FU", pile: "FU", stair: "DB", stairflight: "DB", ramp: "DB", pipesegment: "KANAL" };

/** Kürzel der Leistungsposition zu einem Text, z.B. «Ortbetonwand» → WB; eigene Begriffe des Projekts gehen vor */
export function artAusText(text: string, b: AlleBegriffe = STANDARD_BEGRIFFE): string | null {
  const t = text.toLowerCase().trim();
  if (!t) return null;
  const eigene = (feld: "bodenplatten" | "fundamente" | "platten" | "waende") => b[feld].filter(w => !STANDARD_BEGRIFFE[feld].includes(w));
  for (const [feld, k] of [["bodenplatten", "BPL"], ["fundamente", "FU"], ["platten", "DB"], ["waende", "WB"]] as const) if (enthaeltBegriff(t, eigene(feld))) return k;
  return ARTEN.find(([m]) => m.test(t))?.[1] ?? null;
}

const ART_NAME = /bauteil-?_? ?(typ|art|gruppe|kategorie)|ortbetontyp|element-?_? ?(type|typ)|kategorie|category/i;
const HERSTELLUNG = /herstellung|fertigungsart|ausführungsart|construction ?method|bauweise/i;
const istStuetze = (t: Bauteil) => /column$/i.test(t.klasse ?? "") || Object.entries(t.werte).some(([k, v]) => (k === NAME || k === TYP || ART_NAME.test(k)) && /stütze|stuetze|column|pfeiler/i.test(v));

/** Kürzel eines Bauteils: gewähltes Attribut, dann Attribute, die nach einer Bauteilart heissen, Name, Typ, Beschreibung, Layer, IFC-Klasse */
export function artVonBauteil(t: Bauteil, b: AlleBegriffe = STANDARD_BEGRIFFE, attribut?: string): string | null {
  const w = t.werte;
  const felder = [attribut, ...Object.keys(w).filter(k => ART_NAME.test(attributName(k))), NAME, TYP, TEXT, LAYER];
  let art: string | null = null;
  for (const f of felder) if (f && w[f] && (art = artAusText(w[f], b))) break;
  art ??= KLASSEN[(t.klasse ?? "").toLowerCase().replace(/^ifc/, "")] ?? null;
  // «Stütze» am Ort betoniert oder als Fertigteil versetzt? Das steht oft in einem eigenen Attribut
  if (["SB", "WB", "DB", "UZ", "BR"].includes(art ?? "") && Object.entries(w).some(([k, v]) => HERSTELLUNG.test(attributName(k)) && /fertigteil|precast|vorfabr|^element/i.test(v))) art = "EM";
  return art === "EM" && istStuetze(t) ? "ES" : art;
}

/** einheit = Betonageeinheit: was in einem Guss betoniert wird */
export interface AttributWahl { etappe: string; geschoss: string; art: string; einheit: string }
export interface AttributAngebot { key: string; label: string; werte: string[]; anteil: number }
export interface Erkennung { wahl: AttributWahl; angebot: Record<keyof AttributWahl, AttributAngebot[]>; /** jedes Attribut mit Wert, nach Pset und Name: gewählt werden darf jedes */ alle: AttributAngebot[] }

/** Name eines Attributs, das eine Etappe nennt. Kurze Begriffe («BA», «Los») nur als ganzes Wort */
export function heisstEtappe(name: string, b: AlleBegriffe): boolean {
  return [...b.etappen, "Bauphase", "Takt", "Sektor"].some(w => {
    const s = w.replace(/\.+$/, "").trim().toLowerCase();
    return s.length > 3 ? name.toLowerCase().includes(s) : !!s && name.toLowerCase().split(/[^\p{L}]+/u).includes(s);
  });
}
/** Kostengliederungen («NPK Abschnitt Beton», «eBKP-H») teilen nach Arbeit ein, nicht nach Etappe */
const GLIEDERUNG = /(^|[^\p{L}])(npk|e?bkp|crb|din ?276|omniclass|uniclass|uniformat)([^\p{L}]|$)/iu;
const EINHEIT_NAME = /betonage|betonier|\bguss|\bpour/i, KEINE_EINHEIT = /datum|date|reihenfolge|typ|type|dauer|status/i;
/** So heissen die Attribute aus dem IFC-Generator. Gibt es sie im Modell, gehen sie bei sonst gleicher Eignung vor; vorausgesetzt werden sie nicht */
const GENERATOR: AttributWahl = { etappe: "Bauablauf||Etappe", geschoss: "Bauablauf||Geschoss", art: "Mengen||Bauteiltyp", einheit: "Bauablauf||Betonageeinheit" };
const GESCHOSS_NAME = /geschoss|geschoß|storey|story|stockwerk|etage|\blevel|\bebene/i;

/** Attribute, die sich für Etappe, Geschoss und Bauteilart eignen, die besten zuerst; wahl = der jeweils beste ("" = keines) */
export function modellErkennen(bauteile: Bauteil[], b: AlleBegriffe = STANDARD_BEGRIFFE): Erkennung {
  const je = new Map<string, Map<string, number>>();
  for (const t of bauteile) for (const [k, v] of Object.entries(t.werte)) {
    const m = je.get(k) ?? new Map<string, number>();
    m.set(v, (m.get(v) ?? 0) + 1); je.set(k, m);
  }
  const n = Math.max(1, bauteile.length);
  type Kandidat = AttributAngebot & { punkte: number };
  const listen = { etappe: [] as Kandidat[], geschoss: [] as Kandidat[], art: [] as Kandidat[], einheit: [] as Kandidat[] };
  for (const [key, werte] of je) {
    if (EINHEIT_NAME.test(attributName(key)) && !KEINE_EINHEIT.test(attributName(key)) && !GLIEDERUNG.test(key) && werte.size > 1) {
      const a = [...werte.values()].reduce((s, x) => s + x, 0) / n;
      listen.einheit.push({ key, label: key.replace("||", " › "), werte: [...werte.keys()], anteil: a, punkte: a });
    }
    if (werte.size > 80) continue; // Nummern, Gewichte, Namen je Bauteil: gliedern nichts
    const name = attributName(key), belegt = [...werte.values()].reduce((s, x) => s + x, 0);
    const anteil = (passt: (w: string) => boolean) => [...werte].reduce((s, [w, x]) => s + (passt(w) ? x : 0), 0);
    const eintrag = (a: number, punkte: number): Kandidat => ({ key, label: key.replace("||", " › "), werte: [...werte.keys()], anteil: a / n, punkte });
    const geschoss = anteil(w => geschossRang(w, b) !== null), gName = GESCHOSS_NAME.test(name);
    if (geschoss >= belegt * 0.8 || (gName && werte.size > 1 && !/^-?[\d.,]+$/.test([...werte.keys()][0]))) listen.geschoss.push(eintrag(belegt, belegt / n + (gName ? 0.3 : 0) + geschoss / belegt * 0.2));
    const eName = heisstEtappe(name, b), etappe = anteil(w => etappenNr(w, b, eName) !== null || etappeUnbekannt(w, b));
    if (werte.size <= 40 && !gName && !GLIEDERUNG.test(key) && (eName || etappe >= belegt * 0.8)) listen.etappe.push(eintrag(belegt, belegt / n + (eName ? 0.3 : 0) + etappe / belegt * 0.2 - (werte.size < 2 ? 0.4 : 0)));
    const arten = new Set([...werte.keys()].map(w => artAusText(w, b)).filter(Boolean)), art = anteil(w => w.length <= 60 && artAusText(w, b) !== null);
    if (art) listen.art.push(eintrag(art, art / n + Math.min(arten.size, 10) * 0.03 + (ART_NAME.test(name) ? 0.05 : 0)));
  }
  for (const k of Object.keys(GENERATOR) as (keyof AttributWahl)[]) for (const x of listen[k]) if (x.key === GENERATOR[k]) x.punkte += 0.15;
  const ordnen = (l: Kandidat[]): AttributAngebot[] => l.sort((x, y) => y.punkte - x.punkte || x.key.localeCompare(y.key)).slice(0, 15).map(({ key, label, werte, anteil }) => ({ key, label, werte, anteil }));
  const angebot = { etappe: ordnen(listen.etappe), geschoss: ordnen(listen.geschoss), art: ordnen(listen.art), einheit: ordnen(listen.einheit) };
  const beste = (l: AttributAngebot[], min: number) => l.find(a => a.anteil >= min)?.key ?? "";
  const alle = [...je].map(([key, werte]): AttributAngebot => ({ key, label: key.replace("||", " › "), werte: [...werte.keys()], anteil: [...werte.values()].reduce((s, x) => s + x, 0) / n })).sort((x, y) => x.key.localeCompare(y.key, "de"));
  return { angebot, alle, wahl: { etappe: beste(angebot.etappe, 0.3), geschoss: beste(angebot.geschoss, 0.3), art: beste(angebot.art, 0.3), einheit: beste(angebot.einheit, 0.3) } };
}
