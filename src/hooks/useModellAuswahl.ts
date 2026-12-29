// useModellAuswahl.ts — im 3D markierte Bauteile ("modelId:::runtimeId") laufend lesen (solange aktiv) und setzen
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiInstance } from "./useApi";
import { mitTimeout } from "./mitTimeout";
import { fliegeZu, guidsZuBatch } from "../components/modelHelpers";

type Auswahl = { modelId?: string; objectRuntimeIds?: number[]; objects?: ({ id?: number } | number)[] }[];

const TAKT_MS = 700; // so oft wird die Auswahl gelesen: ein Klick im 3D soll sofort wirken

/** Aus der Antwort des Viewers die Bauteile als "modelId:::runtimeId" */
export function auswahlZuGuids(sel: unknown): string[] {
  return Array.isArray(sel) ? (sel as Auswahl).flatMap(s => [...(s?.objectRuntimeIds ?? []), ...(s?.objects ?? []).map(o => (typeof o === "object" ? o?.id : o))].map(id => `${s?.modelId ?? ""}:::${id}`)) : [];
}

/** onImModell: im 3D neu markierte Bauteile (nicht jene, die über setzen markiert wurden).
 *  nurNeue: was beim Aktivieren schon markiert ist, wird nicht gemeldet
 *  setzen(guids, zeigen): zeigen fährt die Kamera auf die Auswahl, sonst bleibt ein verdecktes Bauteil unsichtbar */
export function useModellAuswahl(api: ApiInstance | null, aktiv: boolean, onImModell?: (neu: string[]) => void, nurNeue = false): [ReadonlySet<string>, (guids: string[], zeigen?: boolean) => void] {
  const [auswahl, setAuswahl] = useState<ReadonlySet<string>>(new Set());
  const aktuell = useRef<ReadonlySet<string>>(auswahl);
  const stand = useRef(0);  // eine Abfrage von vor dem letzten Setzen gilt nicht mehr
  const laeuft = useRef(0); // solange der Viewer noch markiert, liefert er die alte Auswahl
  /** letzte Antwort des Viewers; null = seit dem Setzen noch keine. Fehlen darin Bauteile (Modell nicht geladen), gilt trotzdem die gesetzte Auswahl */
  const imModell = useRef<ReadonlySet<string> | null>(null);
  const melden = useRef(onImModell);
  useEffect(() => { melden.current = onImModell; });

  useEffect(() => {
    if (!api || !aktiv) return;
    const viewer = api.viewer as unknown as { getSelection: () => Promise<Auswahl> };
    let weg = false, erste = nurNeue;
    const lesen = async () => {
      if (laeuft.current) return;
      const nr = stand.current;
      let gelesen = new Set<string>();
      try { gelesen = new Set(auswahlZuGuids(await viewer.getSelection())); } catch { /* Viewer nicht bereit: nichts markiert */ }
      if (weg || nr !== stand.current) return;
      if (erste) {
        erste = false;
        imModell.current = aktuell.current = gelesen;
        setAuswahl(gelesen);
        return;
      }
      const gesetzt = aktuell.current, alt = imModell.current ?? gesetzt;
      const passt = [...gelesen].every(g => gesetzt.has(g));
      if (passt && (!imModell.current || gelesen.size === gesetzt.size)) { imModell.current = gelesen; return; }
      const neu = [...gelesen].filter(g => !alt.has(g));
      if (!neu.length && alt.size === gelesen.size) return;
      imModell.current = aktuell.current = gelesen;
      setAuswahl(gelesen);
      // ein einzelnes aus vielen markierten angeklickt: auch das ist eine neue Wahl
      if (neu.length || gelesen.size === 1) melden.current?.(neu.length ? neu : [...gelesen]);
    };
    void lesen();
    const uhr = setInterval(lesen, TAKT_MS);
    return () => { weg = true; clearInterval(uhr); };
  }, [api, aktiv, nurNeue]);

  const setzen = useCallback((guids: string[], zeigen = false) => {
    stand.current++;
    aktuell.current = new Set(guids);
    imModell.current = null;
    setAuswahl(aktuell.current);
    if (!api) return;
    const viewer = api.viewer as unknown as { setSelection: (s: { modelObjectIds: ReturnType<typeof guidsZuBatch> }, m: string) => Promise<void> };
    const batch = guidsZuBatch(guids);
    laeuft.current++;
    // mit Zeitgrenze: antwortet der Viewer nie, würde sonst die Auswahl nie mehr gelesen
    mitTimeout(viewer.setSelection({ modelObjectIds: batch }, "set"), 10000, "Markieren")
      .catch(e => console.warn("[Auswahl] Markieren fehlgeschlagen:", e)).finally(() => { stand.current++; laeuft.current--; });
    if (zeigen) void fliegeZu(api, batch);
  }, [api]);
  return [auswahl, setzen];
}
