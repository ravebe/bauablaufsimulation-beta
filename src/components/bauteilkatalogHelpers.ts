// bauteilkatalogHelpers.ts — Zuordnung IFC-Objektname → Bauteil-Kürzel (AVOR-Bauteilkatalog),
// ermöglicht einen automatischen Kürzel-Vorschlag je Task aus dessen verknüpften Bauteilen.
import type { ApiInstance } from "../hooks/useApi";
import { ladeObjektAttribute, ladeObjektKlassen } from "./modelHelpers";
import { artVonBauteil } from "./modellErkennung";
import { begriffeVon } from "./begriffe";
import { alleKuerzel, LEERE_STAMMDATEN } from "./stammdatenHelpers";
import type { SimProjekt } from "../types";

export interface KatalogEintrag { objektname: string; kuerzel: string; }

export const BAUTEILKATALOG: KatalogEintrag[] = [
  { objektname: "Magerbetontatzen_Ortbau", kuerzel: "BPL" },
  { objektname: "Magerbeton_Ortbau", kuerzel: "BPL" },
  { objektname: "Füllbeton_Ortbau", kuerzel: "BPL" },
  { objektname: "Dämmung unter Bodenplatte_Ortbau", kuerzel: "DÄMH" },
  { objektname: "Fundament_Ortbau", kuerzel: "BPL" },
  { objektname: "Frostriegel_Ortbau", kuerzel: "BPL" },
  { objektname: "Negativbeton_Ortbau", kuerzel: "BPL" },
  { objektname: "Bodenplatte_Ortbau", kuerzel: "BPL" },
  { objektname: "Schleppplatte_Ortbau", kuerzel: "BPL" },
  { objektname: "Wand Beton tragend_Ortbau", kuerzel: "WB" },
  { objektname: "Wand Beton tragend_Element", kuerzel: "EM" },
  { objektname: "Brüstung_Ortbau", kuerzel: "BR" },
  { objektname: "Brüstung_Element", kuerzel: "EM" },
  { objektname: "Sturz_Ortbau", kuerzel: "BR" },
  { objektname: "Sturz_Element", kuerzel: "EM" },
  { objektname: "Perimeterdämmung Wände_Ortbau", kuerzel: "DÄMV" },
  { objektname: "Sockeldämmung_Ortbau", kuerzel: "DÄMV" },
  { objektname: "Konsole_Ortbau", kuerzel: "WB" },
  { objektname: "Konsole_Element", kuerzel: "WB" },
  { objektname: "Schrammbord_Ortbau", kuerzel: "WB" },
  { objektname: "Mauerwerk tragend_Ortbau", kuerzel: "MW" },
  { objektname: "Mauerwerk nicht tragend_Ortbau", kuerzel: "MW" },
  { objektname: "Mauerwerk tragend_Element", kuerzel: "MW" },
  { objektname: "Stütze tragend_Ortbau", kuerzel: "SB" },
  { objektname: "Stütze tragend_Element", kuerzel: "EM" },
  { objektname: "Stütze nicht tragend_Element", kuerzel: "EM" },
  { objektname: "Betonpilz_Ortbau", kuerzel: "DB" },
  { objektname: "Betonpilz_Element", kuerzel: "EM" },
  { objektname: "Unterzug_Ortbau", kuerzel: "UZ" },
  { objektname: "Unterzug_Element", kuerzel: "EM" },
  { objektname: "Treppenpodest_Ortbau", kuerzel: "DB" },
  { objektname: "Treppenpodest_Element", kuerzel: "EM" },
  { objektname: "Treppe_Ortbau", kuerzel: "DB" },
  { objektname: "Treppe_Element", kuerzel: "EM" },
  { objektname: "Geschossdecke_Ortbau", kuerzel: "DB" },
  { objektname: "Geschossdecke_Element", kuerzel: "EM" },
  { objektname: "Balkonplatte_Ortbau", kuerzel: "DB" },
  { objektname: "Balkonplatte_Element", kuerzel: "EM" },
  { objektname: "Rampendecke_Ortbau", kuerzel: "DB" },
  { objektname: "Kanalisation / Werkleitungen", kuerzel: "KANAL" },
  { objektname: "Folien / Abdichtung", kuerzel: "FOL" },
  { objektname: "Aushub / Hinterfüllung", kuerzel: "ERD" },
];

/** Bauteil-Kürzel für einen IFC-Objektnamen (exakter Match, getrimmt). */
export function kuerzelFuerObjektname(name: string | undefined | null): string | undefined {
  if (!name) return undefined;
  const n = name.trim();
  return BAUTEILKATALOG.find(e => e.objektname === n)?.kuerzel;
}

export interface KuerzelVorschlag { kuerzel: string | null; uneindeutig: string[]; }

/** Gibt es ein Kürzel in Tab Ressourcen nicht, gilt das nächstverwandte */
const VERWANDT: Record<string, string[]> = { MB: ["BPL"], FU: ["BPL"], ES: ["EM"], LS: ["EM"], UZ: ["DB"], BR: ["WB"], SB: ["WB"] };

/**
 * Ermittelt ein Kürzel aus den mit einem Task verknüpften Bauteilen (objektGuids, Format "modelId:::runtimeId"): zuerst der genaue
 * Objektname aus dem Katalog, sonst Bauteilart aus Attributen, Name, Typ oder IFC-Klasse (modellErkennung.ts). Genau ein Kürzel unter
 * allen Treffern → kuerzel gesetzt. Mehrere unterschiedliche → kuerzel=null, uneindeutig listet sie.
 */
export async function kuerzelVorschlag(api: ApiInstance, objektGuids: string[], sim?: Pick<SimProjekt, "stammdaten" | "begriffe">): Promise<KuerzelVorschlag> {
  const klassen = new Map<string, string | null>(), jeModell = new Map<string, number[]>();
  for (const g of objektGuids) { const [m, id] = g.split(":::"); if (id && !isNaN(Number(id))) jeModell.set(m, [...(jeModell.get(m) ?? []), Number(id)]); }
  for (const [m, ids] of jeModell) for (const [id, k] of await ladeObjektKlassen(api, m, ids)) klassen.set(`${m}:::${id}`, k);
  const vorhanden = new Set(alleKuerzel(sim?.stammdaten ?? LEERE_STAMMDATEN)), begriffe = begriffeVon(sim);
  const gefunden = new Set<string>();
  for (const [guid, werte] of await ladeObjektAttribute(api, objektGuids)) {
    const k = kuerzelFuerObjektname(werte["Product||Product Name"]) ?? artVonBauteil({ guid, werte, klasse: klassen.get(guid) }, begriffe);
    if (k) gefunden.add(vorhanden.size && !vorhanden.has(k) ? VERWANDT[k]?.find(v => vorhanden.has(v)) ?? k : k);
  }
  return gefunden.size === 1 ? { kuerzel: [...gefunden][0], uneindeutig: [] } : { kuerzel: null, uneindeutig: [...gefunden] };
}
