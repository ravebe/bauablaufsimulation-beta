// modelleAnzeigen.ts — im 3D-Viewer nur die Modelle einer Simulation zeigen: alle anderen entladen, die eigenen laden.
import type { ApiInstance } from "../hooks/useApi";
import { mitTimeout } from "../hooks/mitTimeout";

type Modell = { id: string; versionId?: string };
const warten = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
/** Platzhalter-IDs aus alten Ständen kennt der Viewer nicht */
export const ladbareModelle = <T extends Modell>(modelle: T[]) => modelle.filter(m => m.id && !m.id.startsWith("model-") && m.id !== "undefined");

let laufNr = 0;

/** Wirft, wenn die eigenen Modelle nicht geladen werden konnten oder andere sich nicht entladen lassen. Ein neuerer Aufruf
 *  löst einen laufenden ab. Ohne ladbare Modelle bleibt der Viewer, wie er ist. */
export async function zeigeNurModelle(api: ApiInstance, modelle: Modell[], { zoomen = false, pause = warten } = {}): Promise<void> {
  const eigene = ladbareModelle(modelle);
  if (eigene.length === 0) return;
  const nr = ++laufNr;
  const ids = new Set(eigene.map(m => m.id));
  const fremde = async () => (await mitTimeout(api.viewer.getModels(), 15000, "Modell-Liste")).filter(m => m.state === "loaded" && m.id && !ids.has(m.id));

  // zuerst entladen: gibt Speicher frei und wirkt sofort
  const entladen = async (versuch: number) => {
    const weg = await fremde();
    if (weg.length === 0) return true;
    for (const m of weg) {
      if (nr !== laufNr) return true;
      // getModels() nennt unter versionId evtl. nicht die geladene Version; toggleModel braucht keine, darum zuerst
      try {
        if (versuch % 2 === 0) await mitTimeout(api.viewer.toggleModel(m.id, false, false), 15000, "Entladen");
        else await mitTimeout(api.viewer.toggleModelVersion({ id: m.id, versionId: m.versionId }, false, false), 15000, "Entladen");
      } catch { /* der nächste Versuch nimmt den anderen Weg */ }
    }
    return false;
  };
  try { await entladen(0); } catch { /* Kontrolle nach dem Laden */ }
  if (nr !== laufNr) return;

  await api.viewer.toggleModelVersion(eigene.map(m => ({ id: m.id, versionId: m.versionId })), true, zoomen);

  // Der Viewer kann beim Klick noch am Laden eines anderen Modells sein: nochmals kontrollieren
  for (let versuch = 0; versuch < 4; versuch++) {
    if (nr !== laufNr || await entladen(versuch)) return;
    await pause(1500);
  }
  if (nr === laufNr && (await fremde()).length > 0) throw new Error("Andere Modelle liessen sich nicht ausblenden");
}
