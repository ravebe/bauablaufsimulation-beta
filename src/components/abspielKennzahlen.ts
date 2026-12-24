// abspielKennzahlen.ts — Kennzahlen im Tab Abspielen: Mengen und Ertrag kumuliert und Personal je Tag, einmal vorausgerechnet
// und beim Abspielen nur noch nachgeschlagen. Rechnet mit den Auswertungen aus avorHelpers.ts (wie Tab AVOR und Kosten).
// Anzeige: Kennzahlen.tsx. Werte gelten am Ende des Tages.
import type { Task } from "../types";
import { istGruppe } from "../types";
import type { Kalender } from "./kalenderHelpers";
import { toIso } from "./kalenderHelpers";
import type { Gewerk, Stammdaten } from "./stammdatenHelpers";
import { ertragUndLohnJeGewerk, rateFuerKuerzel } from "./stammdatenHelpers";
import { ertragsoptik, mengenProTag, personalauslastung } from "./avorHelpers";

export const PERSONAL = "personal", ERTRAG = "ertrag";

export interface Kennzahl {
  /** Gewerk.key mit Präfix «menge:», PERSONAL oder ERTRAG */
  id: string;
  label: string;
  einheit: string;
  /** je Tag: kumuliert, bei Personal der Tageswert */
  werte: number[];
  /** Summe über alle Tasks wie in Tab Kalkulation bzw. Kosten; fehlt bei Personal */
  gesamt?: number;
  /** Teil von gesamt, der an keinem Tag liegt (Task ohne Termin oder nur an arbeitsfreien Tagen) */
  ohneTag?: number;
}
export interface Kennzahlen { tagIndex: Map<string, number>; anzahlTage: number; liste: Kennzahl[] }
export interface KennzahlWahl { id: string; label: string; standard: boolean }

const mengenId = (g: Gewerk) => `menge:${g.key}`;
const blaetter = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));
const mengeGesamt = (tasks: Task[], g: Gewerk) => tasks.reduce((s, t) => s + (t.mengen?.[g.key] || 0), 0);
const ertragGesamt = (tasks: Task[], s: Stammdaten) =>
  tasks.reduce((summe, t) => { for (const w of ertragUndLohnJeGewerk(t, s).values()) summe += w.ertrag; return summe; }, 0);

/** Was sich anzeigen lässt. Standard: erste Kategorie in m³ und erste in m² (gibt es keine von beiden, die ersten zwei), Personal, Ertrag. */
export function kennzahlenWahl(alle: Task[], stammdaten: Stammdaten): KennzahlWahl[] {
  const tasks = blaetter(alle);
  const mitMenge = stammdaten.gewerke.filter(g => mengeGesamt(tasks, g) > 0);
  if (mitMenge.length === 0) return [];
  const erste = (...einheiten: string[]) => mitMenge.find(g => einheiten.includes(g.einheit.trim().toLowerCase()));
  const passend = [erste("m³", "m3"), erste("m²", "m2")].filter((g): g is Gewerk => !!g);
  const standard = new Set(passend.length ? passend : mitMenge.slice(0, 2));
  const mitAufwand = tasks.some(t => mitMenge.some(g => t.mengen?.[g.key] && t.bauteilKuerzel && rateFuerKuerzel(g, t.bauteilKuerzel)?.leistungswertHProEinheit));
  return [
    ...mitMenge.map(g => ({ id: mengenId(g), label: g.label || g.key, standard: standard.has(g) })),
    ...(mitAufwand ? [{ id: PERSONAL, label: "Personal", standard: true }] : []),
    ...(ertragGesamt(tasks, stammdaten) > 0 ? [{ id: ERTRAG, label: "Ertrag", standard: true }] : []),
  ];
}

/** Rechnet nur die gewählten Kennzahlen; null, wenn es nichts zu zeigen gibt. */
export function kennzahlenBerechnen(alle: Task[], stammdaten: Stammdaten, kalender: Kalender, ids: string[]): Kennzahlen | null {
  const tasks = blaetter(alle);
  const liste: Kennzahl[] = [];
  let tage: string[] = [];
  const kumuliert = (id: string, label: string, einheit: string, werte: number[], gesamt: number) => {
    const rest = gesamt - (werte.at(-1) ?? 0);
    liste.push({ id, label, einheit, werte, gesamt, ohneTag: rest > gesamt * 1e-6 ? rest : 0 });
  };
  for (const g of stammdaten.gewerke) {
    if (!ids.includes(mengenId(g))) continue;
    const proTag = mengenProTag(tasks, g.key, kalender, undefined, stammdaten);
    tage = proTag.map(t => t.tag);
    let summe = 0;
    kumuliert(mengenId(g), g.label || g.key, g.einheit, proTag.map(t => (summe += t.menge)), mengeGesamt(tasks, g));
  }
  if (ids.includes(PERSONAL)) {
    const proTag = personalauslastung(tasks, stammdaten, kalender);
    tage = proTag.map(t => t.tag);
    liste.push({ id: PERSONAL, label: "Personal", einheit: "Pers.", werte: proTag.map(t => Object.values(t.werte).reduce((a, b) => a + b, 0)) });
  }
  if (ids.includes(ERTRAG)) {
    const verlauf = ertragsoptik(tasks, stammdaten, kalender);
    tage = verlauf.map(t => t.tag);
    kumuliert(ERTRAG, "Ertrag", "CHF", verlauf.map(t => t.ertragKum), ertragGesamt(tasks, stammdaten));
  }
  if (liste.length === 0 || tage.length === 0) return null;
  return { tagIndex: new Map(tage.map((t, i) => [t, i])), anzahlTage: tage.length, liste };
}

/** Index des Tages an der Position des Schiebers (0 = minDate) — über das Datum, danach gilt der letzte Tag. */
export function indexAnPosition(k: Kennzahlen, minDate: Date, position: number): number {
  const d = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate() + Math.floor(position + 1e-9));
  return k.tagIndex.get(toIso(d)) ?? (position <= 0 ? 0 : k.anzahlTage - 1);
}

const GANZ = new Intl.NumberFormat("de-CH", { maximumFractionDigits: 0 });
const EINE = new Intl.NumberFormat("de-CH", { maximumFractionDigits: 1 });
const MIO = new Intl.NumberFormat("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Fehlende Menge im Hinweis: klein gegenüber dem Total, darum nie in Mio. */
export const restText = (rest: number) => (rest >= 100 ? GANZ : EINE).format(rest);

/** Zahl ohne Einheit. Die Grösse des Totals bestimmt die Stellen, damit die Anzeige beim Abspielen nicht springt. */
export function kennzahlText(k: Kennzahl, wert: number): string {
  if (k.id === ERTRAG && (k.gesamt ?? 0) >= 1e6) return `${MIO.format(wert / 1e6)} Mio.`;
  return (k.gesamt !== undefined && k.gesamt >= 100 ? GANZ : EINE).format(wert);
}
