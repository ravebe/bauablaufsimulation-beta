// modellKlicks.ts — Klicks im Modell als neu gewählte Bauteile melden ("modelId:::runtimeId"), auch wenn die App selbst Bauteile markiert:
// Was sie markiert (soll), zählt nicht als Klick. Ohne soll bleibt nach einem Klick stehen, was der Viewer markiert.
import { mitTimeout } from "./mitTimeout";
import { auswahlZuGuids } from "./useModellAuswahl";

interface Optionen {
  lesen: () => Promise<unknown>; setzen: (guids: string[]) => Promise<unknown>;
  /** Was im Modell markiert sein soll; null: die App markiert nichts */ soll: () => readonly string[] | null;
  /** Ohne soll: bleibt stehen, was beim Beginn schon markiert ist? */ behalten: (guids: string[]) => boolean;
  onKlick: (guids: string[]) => void;
}
/** So lange nach dem letzten Klick wartet das Markieren: Es ersetzt die Auswahl im Viewer, ein rascher zweiter Klick ginge sonst verloren */
export const RUHE_MS = 500;
const WARTEN_MS = 2000; // so lange darf der Viewer nach dem Markieren noch die alte Auswahl liefern

const schluessel = (guids: readonly string[]) => [...guids].sort().join(" ");

/** Welche Bauteile wurden angeklickt? Der Viewer ersetzt die Auswahl beim Klick, mit Ctrl kommt ein Bauteil dazu oder fällt weg */
export function angeklickt(jetzt: readonly string[], vorher: readonly string[]): string[] {
  const alt = new Set(vorher), neu = jetzt.filter(g => !alt.has(g));
  if (neu.length) return neu;
  return jetzt.length > 1 && jetzt.length === alt.size - 1 ? [] : [...jetzt];
}

/** takt() regelmässig aufrufen; sollGeaendert(), wenn soll neu ist; stop() am Schluss */
export function modellKlicks({ lesen, setzen, soll, behalten, onKlick }: Optionen) {
  let weg = false, laeuft = false, alt: readonly string[] | null = null;
  let faellig: number | null = 0; // ab wann soll markiert wird; null = ist erledigt
  let warten: { auf: string; bis: number; gesetzt: readonly string[] } | null = null;
  const takt = async () => {
    if (laeuft || weg) return;
    laeuft = true;
    try {
      const guids = auswahlZuGuids(await lesen()), jetzt = schluessel(guids);
      if (weg) return;
      const ziel = soll();
      if (alt === null) {
        alt = guids;
        if (!ziel) { if (!behalten(guids)) await setzen([]); return; }
      } else if (warten) {
        if (jetzt === warten.auf) {
          if (Date.now() < warten.bis) return;
          alt = guids; // nicht markiert, z.B. Modell nicht geladen
        } else { const { gesetzt } = warten, s = new Set(gesetzt); alt = guids.every(g => s.has(g)) ? guids : gesetzt; }
        warten = null;
      }
      if (jetzt !== schluessel(alt)) {
        const klick = angeklickt(guids, alt);
        alt = guids;
        if (!guids.length) return;
        if (ziel) faellig = Date.now() + RUHE_MS;
        if (klick.length) onKlick(ziel ? klick : guids);
        return;
      }
      if (!ziel || faellig === null || Date.now() < faellig) return;
      faellig = null;
      if (schluessel(ziel) === jetzt) return;
      await mitTimeout(setzen([...ziel]), 10000, "Markieren");
      warten = { auf: jetzt, bis: Date.now() + WARTEN_MS, gesetzt: ziel };
    } catch { /* Viewer nicht bereit: nächster Takt */ } finally { laeuft = false; }
  };
  return { takt, sollGeaendert: () => { faellig ??= Date.now(); }, stop: () => { weg = true; } };
}
