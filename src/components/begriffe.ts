// begriffe.ts — Begriffe je Projekt (SimProjekt.begriffe): wie in diesem Modell Etappen, Geschosse, Platten, Fundamente usw. heissen.
// Modelle sind ganz unterschiedlich gegliedert und attributiert — alles, was die App aus Namen erkennt («Bauablauf erstellen», Kräne
// vorschlagen, Kranfundamente beim Optimieren), fragt diese Begriffe ab. Gespeichert wird nur, was vom Standard abweicht; eine leere
// Liste schaltet die Erkennung aus. Bearbeiten: BegriffeEditor.tsx.
import type { Begriffe } from "../types";

export type AlleBegriffe = Required<Begriffe>;
export const STANDARD_BEGRIFFE: AlleBegriffe = {
  trenner: "_",
  etappen: ["Et.", "Etappe", "Bauetappe", "Abschnitt", "Bauabschnitt", "BA", "Los"],
  ohneEtappe: ["X", "unbekannt", "n/a"],
  alleEtappen: ["alle", "divers", "übrige"],
  geschosse: ["Level", "Ebene", "Stock", "Stockwerk", "Etage", "Geschoss"],
  reihenfolge: [],
  platten: ["Decke", "Bodenplatte"],
  bodenplatten: ["Bodenplatte"],
  waende: ["Wand", "Wände", "Stütze", "Pfeiler"],
  nichtTragend: ["nicht tragend", "nichttragend", "Brüstung", "Fassade", "Dämmung"],
  fundamente: ["Fundament"],
  kranfundament: ["Kranfund"],
  kranaussparung: ["Kranaussparung", "Kranöffnung"],
  kranfundamentTage: 14,
  kranabbauTage: 2,
  preisFraglich: 2,
};

/** Begriffe eines Projekts, wo nichts eingestellt ist der Standard */
export const begriffeVon = (sim: { begriffe?: Begriffe } | null | undefined): AlleBegriffe =>
  sim?.begriffe ? { ...STANDARD_BEGRIFFE, ...Object.fromEntries(Object.entries(sim.begriffe).filter(([, w]) => w !== undefined)) } : STANDARD_BEGRIFFE;

/** Eine Einstellung ändern; was dem Standard entspricht, wird nicht gespeichert (undefined = alles Standard) */
export function begriffSetzen<K extends keyof Begriffe>(b: Begriffe | undefined, feld: K, wert: AlleBegriffe[K]): Begriffe | undefined {
  const neu: Begriffe = { ...b, [feld]: wert };
  if (JSON.stringify(wert) === JSON.stringify(STANDARD_BEGRIFFE[feld])) delete neu[feld];
  return Object.keys(neu).length ? neu : undefined;
}

/** Reihenfolge der Werte einer Gruppenebene festhalten; die Reihenfolge anderer Ebenen bleibt */
export const reihenfolgeFestlegen = (b: Begriffe | undefined, werte: string[]): Begriffe | undefined =>
  begriffSetzen(b, "reihenfolge", [...(b?.reihenfolge ?? []).filter(w => !werte.includes(w)), ...werte]);

/** Kommt einer der Begriffe im Text vor? (Gross-/Kleinschreibung egal) */
export const enthaeltBegriff = (text: string, begriffe: string[]): boolean => {
  const t = text.toLowerCase();
  return begriffe.some(b => !!b.trim() && t.includes(b.trim().toLowerCase()));
};

const maske = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Begriffe als Teil eines regulären Ausdrucks, längste zuerst («Bauetappe» vor «BA»); Punkt am Ende zählt nicht. "" = keine */
export const alsMuster = (begriffe: string[]): string =>
  begriffe.map(b => maske(b.trim().replace(/\.+$/, ""))).filter(Boolean).sort((a, b) => b.length - a.length).join("|");
