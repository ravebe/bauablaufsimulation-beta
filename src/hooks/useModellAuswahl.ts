// useModellAuswahl.ts — im 3D markierte Bauteile ("modelId:::runtimeId") lesen (alle 1.5 s, solange aktiv) und setzen
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiInstance } from "./useApi";
import { guidsZuBatch } from "../components/modelHelpers";

type Auswahl = { modelId?: string; objectRuntimeIds?: number[]; objects?: ({ id?: number } | number)[] }[];

export function useModellAuswahl(api: ApiInstance | null, aktiv: boolean): [ReadonlySet<string>, (guids: string[]) => void] {
  const [auswahl, setAuswahl] = useState<ReadonlySet<string>>(new Set());
  const stand = useRef(0); // eine Abfrage von vor dem letzten Setzen gilt nicht mehr

  useEffect(() => {
    if (!api || !aktiv) return;
    const viewer = api.viewer as unknown as { getSelection: () => Promise<Auswahl> };
    let weg = false;
    const lesen = async () => {
      const nr = stand.current;
      let guids: string[] = [];
      try {
        const sel = await viewer.getSelection();
        if (Array.isArray(sel)) guids = sel.flatMap(s => [...(s?.objectRuntimeIds ?? []), ...(s?.objects ?? []).map(o => (typeof o === "object" ? o?.id : o))].map(id => `${s?.modelId ?? ""}:::${id}`));
      } catch { /* Viewer nicht bereit: nichts markiert */ }
      if (weg || nr !== stand.current) return;
      setAuswahl(alt => (guids.length && alt.size === new Set(guids).size && guids.every(g => alt.has(g))) || (!guids.length && !alt.size) ? alt : new Set(guids));
    };
    void lesen();
    const uhr = setInterval(lesen, 1500);
    return () => { weg = true; clearInterval(uhr); };
  }, [api, aktiv]);

  const setzen = useCallback((guids: string[]) => {
    stand.current++;
    setAuswahl(new Set(guids));
    const viewer = api?.viewer as unknown as { setSelection: (s: { modelObjectIds: ReturnType<typeof guidsZuBatch> }, m: string) => Promise<void> } | undefined;
    viewer?.setSelection({ modelObjectIds: guidsZuBatch(guids) }, "set")
      .catch(e => console.warn("[Auswahl] Markieren fehlgeschlagen:", e)).finally(() => { stand.current++; });
  }, [api]);
  return [auswahl, setzen];
}
