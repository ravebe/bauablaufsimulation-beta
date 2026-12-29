// avorAntwort.ts — Tab AVOR: Reichen Leute und Kräne? Fasst die Tagesauswertung in einem Satz zusammen und nennt, wo es eng wird
// und wo noch Luft ist, je mit den Tagen, zu denen «Zeigen» im Diagramm springt. Nur Zusammenfassung, gerechnet wird in tagesplan.ts und kranHelpers.ts.
import { fmtZahl } from "./zahlFormat";

export interface AvorTag { iso: string; arbeit: number; /** fertig nach h ab Arbeitsbeginn */ dauer: number; imEinsatz: number; eingeplant: number }
/** tage = Indizes in der Tagesreihe, chronologisch */
export interface AvorPunkt { id: string; titel: string; text: string; diagramm: "personal" | "kran"; tage: number[] }
export interface AvorAntwort { gut: boolean; antwort: string; text: string; eng: AvorPunkt[]; luft: AvorPunkt[] }

const AUSGELASTET = 0.9; // wie im Tagesablauf: erst darunter lohnt sich ein Blick
const HALB = 0.5;
const mehr = (n: number, eins: string, viele: string) => `${n} ${n === 1 ? eins : viele}`;

export function avorAntwort({ tage, std, ueberstunden, kranZeitraeume, raster, ohneKran, ohneKranPersonal, auslastung, optimiert }: {
  tage: AvorTag[]; std: number; /** Personenstunden nach Arbeitsende über alle Tage */ ueberstunden: number;
  /** Monate/Wochen, in denen ein Kran mehr Arbeit als Zeit hat */ kranZeitraeume: { start: string; end: string }[]; raster: "monat" | "woche";
  /** Tage mit Kranarbeit ohne verfügbaren Kran bzw. ohne Personal unter dem Kran */ ohneKran: string[]; ohneKranPersonal: string[];
  auslastung: number | null; optimiert: number | null;
}): AvorAntwort {
  const mitArbeit = tage.map((t, i) => ({ ...t, i })).filter(t => t.arbeit > 1e-9);
  if (!mitArbeit.length) return { gut: false, antwort: "Noch nicht berechenbar", text: "Es fehlen Leistungswerte (Tab Ressourcen) oder Termine.", eng: [], luft: [] };
  const index = new Map(tage.map((t, i) => [t.iso, i]));
  const indizes = (isos: string[]) => [...new Set(isos)].sort().flatMap(iso => index.get(iso) ?? []);
  const spaet = mitArbeit.filter(t => t.dauer > std + 1e-6).map(t => t.i);
  const immerSpaet = spaet.length === mitArbeit.length;
  const zuWenig = mitArbeit.filter(t => t.imEinsatz > t.eingeplant + 1e-6).map(t => t.i);
  const kranTage = kranZeitraeume.flatMap(z => mitArbeit.find(t => t.iso >= z.start && t.iso <= z.end)?.i ?? []);
  const zeitraum = mehr(kranZeitraeume.length, raster === "monat" ? "Monat" : "Woche", raster === "monat" ? "Monate" : "Wochen");

  const eng: AvorPunkt[] = [];
  if (ohneKran.length) eng.push({ id: "ohneKran", titel: "Kran fehlt", text: `${mehr(ohneKran.length, "Tag", "Tage")} mit Kranarbeit, aber ohne Kran`, diagramm: "kran", tage: indizes(ohneKran) });
  if (ohneKranPersonal.length) eng.push({ id: "ohneKranPersonal", titel: "Leute unter dem Kran fehlen", text: `${mehr(ohneKranPersonal.length, "Tag", "Tage")} mit Arbeit, aber ohne Personal unter dem Kran`, diagramm: "kran", tage: indizes(ohneKranPersonal) });
  if (spaet.length) eng.push({ id: "spaet", titel: "Zu viel Arbeit am Tag", text: `${mehr(spaet.length, "Tag", "Tage")}, zusammen ${fmtZahl(Math.round(ueberstunden))} Überstunden`, diagramm: "personal", tage: spaet });
  if (zuWenig.length) eng.push({ id: "zuWenig", titel: "Zu wenig Leute eingeplant", text: `${mehr(zuWenig.length, "Tag", "Tage")}, an denen gleichzeitig mehr Leute arbeiten`, diagramm: "personal", tage: zuWenig });
  if (kranZeitraeume.length) eng.push({ id: "kran", titel: "Kran überlastet", text: zeitraum, diagramm: "kran", tage: kranTage });

  const spitze = Math.max(...mitArbeit.map(t => t.imEinsatz));
  const luft: AvorPunkt[] = [];
  if (auslastung !== null && auslastung < AUSGELASTET) luft.push({ id: "luft", titel: "Leute nicht ausgelastet",
    text: `Im Schnitt ${Math.round(auslastung * 100)} % ausgelastet${optimiert !== null && Math.round(optimiert * 100) > Math.round(auslastung * 100) ? `, mit «Optimieren» ${Math.round(optimiert * 100)} %` : ""}`,
    diagramm: "personal", tage: mitArbeit.filter(t => std > 0 && t.eingeplant > 0 && t.arbeit / (t.eingeplant * std) < HALB).map(t => t.i) });

  const text = ohneKran.length ? `An ${mehr(ohneKran.length, "Tag", "Tagen")} fehlt ein Kran.`
    : immerSpaet ? "An keinem Arbeitstag wird die Arbeit rechtzeitig fertig."
    : spaet.length ? `An ${spaet.length} von ${mehr(mitArbeit.length, "Arbeitstag", "Arbeitstagen")} wird die Arbeit nicht rechtzeitig fertig.`
    : ohneKranPersonal.length ? `An ${mehr(ohneKranPersonal.length, "Tag", "Tagen")} fehlen die Leute unter dem Kran.`
    : zuWenig.length ? `An ${mehr(zuWenig.length, "Tag", "Tagen")} braucht es mehr Leute, als eingeplant sind.`
    : kranZeitraeume.length ? `In ${kranZeitraeume.length === 1 ? (raster === "monat" ? "1 Monat" : "1 Woche") : `${kranZeitraeume.length} ${raster === "monat" ? "Monaten" : "Wochen"}`} hat ein Kran mehr Arbeit als Zeit.`
    : `Die Arbeit wird jeden Tag rechtzeitig fertig, mit höchstens ${fmtZahl(spitze)} Personen gleichzeitig.`;
  return { gut: !eng.length, antwort: immerSpaet ? "Nein" : eng.length ? "Nicht immer" : "Ja", text, eng, luft };
}
