// useStatusFarben.ts — färbt die Bauteile im 3D nach ihrem Baufortschritt, solange der Tab sichtbar ist, und nimmt die Farben
// beim Verlassen (oder Wechsel der Simulation) wieder weg. Geschickt wird nur, was sich geändert hat.
import { useEffect, useRef } from "react";
import type { ApiInstance } from "./useApi";
import { mitTimeout } from "./mitTimeout";
import { guidsZuBatch } from "../components/modelHelpers";
import type { IstStatus } from "../components/istStand";
import { IST_STATUS } from "../components/istStand";

type Zustand = { visible?: boolean; color?: string };

async function setze(api: ApiInstance, guids: string[], zustand: Zustand) {
  const batch = guidsZuBatch(guids);
  if (batch.length === 0) return; // ein leerer Selektor würde auf ALLE Objekte wirken
  const viewer = api.viewer as unknown as { setObjectState: (s: { modelObjectIds: typeof batch }, z: Zustand) => Promise<void> };
  try { await mitTimeout(viewer.setObjectState({ modelObjectIds: batch }, zustand), 30000, "Einfärben"); }
  catch (e) { console.warn("[Baufortschritt] Einfärben fehlgeschlagen:", e); }
}

/** bauteile: Status je Bauteil (stabil halten, z.B. useMemo); undefined = keine Farben. stand: Zähler, der nach einem Modellwechsel steigt */
export function useStatusFarben(api: ApiInstance | null, bauteile: Map<string, IstStatus> | undefined, stand: number) {
  const gesetzt = useRef(new Map<string, IstStatus>());
  const letzterStand = useRef(stand);
  const kette = useRef<Promise<void>>(Promise.resolve()); // nacheinander, sonst kann eine alte Farbe die neue überholen

  const anpassen = useRef((a: ApiInstance, ziel: Map<string, IstStatus>) => {
    const vorher = gesetzt.current;
    gesetzt.current = new Map(ziel);
    const neu = [...ziel.keys()].filter(g => !vorher.has(g)), weg = [...vorher.keys()].filter(g => !ziel.has(g));
    const je = new Map<IstStatus, string[]>();
    for (const [g, s] of ziel) if (vorher.get(g) !== s) { const l = je.get(s); if (l) l.push(g); else je.set(s, [g]); }
    if (!neu.length && !weg.length && !je.size) return;
    kette.current = kette.current.then(async () => {
      await setze(a, weg, { color: "reset" });
      await setze(a, neu, { visible: true }); // Tab Abspielen kann spätere Bauteile ausgeblendet haben
      for (const [s, guids] of je) await setze(a, guids, { color: IST_STATUS[s].farbe });
    });
  });

  useEffect(() => {
    if (!api) return;
    if (letzterStand.current !== stand) { letzterStand.current = stand; gesetzt.current = new Map(); }
    anpassen.current(api, bauteile ?? new Map());
  }, [api, bauteile, stand]);
  useEffect(() => { const f = anpassen.current; return () => { if (api) f(api, new Map()); }; }, [api]);
}
