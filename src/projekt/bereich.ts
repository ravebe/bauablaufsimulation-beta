// bereich.ts — in welchem Bereich von Connect läuft die Extension? Beide laden dieselbe Adresse, nur getHost() unterscheidet sie.
import { mitTimeout, mitWiederholung } from "../hooks/mitTimeout";

export type Bereich = "projekt" | "viewer";
interface MitHost { extension?: { getHost?: () => Promise<{ name?: string }> } }
interface Workspace { connect: (ziel: Window, onEvent?: () => void) => Promise<MitHost> }

const VERSUCHE = 6; // Connect antwortet beim Laden eines Projekts manchmal erst nach über einer halben Minute

/** Läuft diese Seite im 3D-Viewer, den unsere eigene Projektseite einbettet? Dann würde die App doppelt laufen.
 *  ancestorOrigins fehlt in Firefox, dort wird nichts erkannt und alles bleibt wie ohne diese Prüfung. */
export function inEigenerProjektseite(): boolean {
  return Array.from(window.location?.ancestorOrigins ?? []).includes(window.location?.origin);
}

/** Antwortet Connect nicht, gilt der 3D-Viewer: das Seitenpanel läuft auch ohne diese Angabe */
export async function ermittleBereich(): Promise<Bereich> {
  if (window.parent === window) return "viewer"; // ausserhalb von Connect geöffnet
  try {
    const name = await mitWiederholung(async () => {
      const w = (window as unknown as { TrimbleConnectWorkspace?: Workspace }).TrimbleConnectWorkspace;
      if (!w) throw new Error("Workspace API von Trimble nicht geladen");
      // Diese Verbindung dient nur der Frage; App und Projekt-App verbinden sich danach selbst mit ihrem Ereignis-Handler
      const api = await mitTimeout(w.connect(window.parent, () => {}), 8000, "Trimble Connect");
      if (!api.extension?.getHost) return undefined; // ältere Gegenstelle ohne diese Angabe
      return (await mitTimeout(api.extension.getHost(), 8000, "Bereich in Connect"))?.name;
    }, { versuche: VERSUCHE, pauseMs: 1000 });
    return name === "project" ? "projekt" : "viewer";
  } catch (e) {
    console.warn("[Extension] Bereich nicht erkannt, öffne das Seitenpanel:", e instanceof Error ? e.message : e);
    return "viewer";
  }
}
