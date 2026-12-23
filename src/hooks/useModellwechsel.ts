// useModellwechsel.ts — Zustände des Modellwechsels (rechnen → evtl. Warnung → Bericht → übernehmen) für TabProjekte; Rechnung in
// modellwechselAblauf.ts, Oberfläche in ModellwechselDialog.tsx. Bis zum Übernehmen bleibt die Simulation unverändert; Abbrechen
// oder ein Fehler lädt wieder die bisherige Version in den Viewer. Nach «Rückgängig»/«Wiederholen» zieht der Viewer nach.
import { useEffect, useRef, useState } from "react";
import type { SimProjekt } from "../types";
import type { ApiInstance } from "./useApi";
import type { Schritt, Vorbereitung, Wechselplan } from "../components/modellwechselAblauf";
import { modellwechselRechnen, modellwechselUebernehmen, modellwechselVorbereiten } from "../components/modellwechselAblauf";
import { zuVieleFehlen } from "../components/modellwechselBericht";
import { clearModellCaches, guidsZuBatch, markiereImModell } from "../components/modelHelpers";

export interface WechselZiel { simId: string; modellId: string; zielVersionId: string; altLabel: string; neuLabel: string }
export interface Modellwechsel extends WechselZiel {
  modellName: string;
  autoNachfuehren: boolean;
  schritt: Schritt;
  zusatz?: string;
  abbrechen?: boolean;
  warnung?: Vorbereitung;
  plan?: Wechselplan;
}

class Abgebrochen extends Error {}

interface Optionen {
  api: ApiInstance | null;
  sims: SimProjekt[];
  /** Simulationen, deren Modelle der Viewer gerade zeigt (aktive und aufgeklappte) */
  sichtbareSimIds: (string | null)[];
  setSims: React.Dispatch<React.SetStateAction<SimProjekt[]>>;
  melden: (simId: string, typ: "ok" | "err", text: string) => void;
  onUebernommen: (z: WechselZiel) => void;
  /** Viewer zeigt eine andere Modellversion → Bauteile neu zählen */
  onModellGeladen?: () => void;
}

export function useModellwechsel({ api, sims, sichtbareSimIds, setSims, melden, onUebernommen, onModellGeladen }: Optionen) {
  const [wechsel, setWechsel] = useState<Modellwechsel | null>(null);
  // Stand der Simulation, mit dem gerechnet wurde — hat sie sich inzwischen geändert (z.B. Cloud-Konflikt), gilt der Bericht nicht mehr
  const basis = useRef<SimProjekt | null>(null);
  const abbruch = useRef(false);
  const simsRef = useRef(sims);
  useEffect(() => { simsRef.current = sims; }, [sims]);
  // "simId|modellId" → Version, die der Viewer nach einem Wechsel hier zeigt
  const imViewer = useRef(new Map<string, string | undefined>());

  async function versionLaden(modellId: string, versionId: string | undefined) {
    if (!api) return;
    try { await api.viewer.toggleModelVersion({ id: modellId, versionId }, true, false); } catch { /* Viewer behält den bisherigen Stand */ }
    clearModellCaches(modellId);
    onModellGeladen?.();
  }
  const altVersion = (z: WechselZiel) => basis.current?.modelle.find(m => m.id === z.modellId)?.versionId;

  async function zurueck(z: WechselZiel, typ: "ok" | "err", text: string) {
    setWechsel(w => w && { ...w, plan: undefined, warnung: undefined, abbrechen: true });
    await versionLaden(z.modellId, altVersion(z));
    setWechsel(null);
    melden(z.simId, typ, text);
  }

  /** Rechnet und fängt Abbrechen/Fehler ab */
  async function ausfuehren(z: WechselZiel, arbeit: (sim: SimProjekt, schritt: (s: Schritt, zusatz?: string) => void) => Promise<void>) {
    const sim = basis.current;
    if (!sim) return;
    abbruch.current = false;
    const pruefen = () => { if (abbruch.current) throw new Abgebrochen(); };
    try {
      await arbeit(sim, (schritt, zusatz) => { pruefen(); setWechsel(w => w && { ...w, schritt, zusatz }); });
    } catch (e) {
      await (e instanceof Abgebrochen ? zurueck(z, "ok", `Abgebrochen. Die Simulation bleibt unverändert auf ${z.altLabel}.`)
        : zurueck(z, "err", `Modellwechsel fehlgeschlagen: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, "")}. Die Simulation ist unverändert.`));
    }
  }

  async function rechnen(z: WechselZiel, v: Vorbereitung) {
    await ausfuehren(z, async (sim, schritt) => {
      setWechsel(w => w && { ...w, warnung: undefined });
      const plan = await modellwechselRechnen(api!, sim, v, schritt);
      if (abbruch.current) throw new Abgebrochen();
      setWechsel(w => w && { ...w, plan });
    });
  }

  async function starten({ simId, modellId, zielVersionId, altLabel, neuLabel }: WechselZiel) {
    const z: WechselZiel = { simId, modellId, zielVersionId, altLabel, neuLabel };
    const sim = simsRef.current.find(s => s.id === z.simId);
    const modell = sim?.modelle.find(m => m.id === z.modellId);
    if (!api || !sim || !modell) return;
    basis.current = sim;
    setWechsel({ ...z, modellName: modell.name, autoNachfuehren: !!sim.autoNachfuehren, schritt: "lesen" });
    let v: Vorbereitung | null = null;
    await ausfuehren(z, async (s, schritt) => {
      const ergebnis = await modellwechselVorbereiten(api, s, z.modellId, z.zielVersionId, schritt);
      if (abbruch.current) throw new Abgebrochen();
      if (zuVieleFehlen(ergebnis.bauteile)) setWechsel(w => w && { ...w, warnung: ergebnis });
      else v = ergebnis;
    });
    if (v) await rechnen(z, v);
  }

  function abbrechen() {
    if (!wechsel) return;
    if (wechsel.plan || wechsel.warnung) { void zurueck(wechsel, "ok", `Abgebrochen. Die Simulation bleibt unverändert auf ${wechsel.altLabel}.`); return; }
    abbruch.current = true; // laufende Rechnung hält beim nächsten Schritt an
    setWechsel({ ...wechsel, abbrechen: true });
  }

  function uebernehmen(mitMengen: boolean) {
    const plan = wechsel?.plan;
    if (!wechsel || !plan) return;
    const jetzt = simsRef.current.find(s => s.id === wechsel.simId), alt = basis.current;
    if (!jetzt || !alt || jetzt.tasks !== alt.tasks || jetzt.ausgeschlossen !== alt.ausgeschlossen || jetzt.modelle !== alt.modelle || jetzt.stammdaten !== alt.stammdaten) {
      void zurueck(wechsel, "err", "Die Simulation wurde inzwischen geändert. Bitte den Modellwechsel nochmals starten.");
      return;
    }
    imViewer.current.set(`${wechsel.simId}|${wechsel.modellId}`, wechsel.zielVersionId);
    setSims(prev => prev.map(s => s.id === wechsel.simId ? modellwechselUebernehmen(s, plan, mitMengen) : s));
    const { zugeordnet, fehlend } = plan.bauteile;
    melden(wechsel.simId, "ok", `Auf ${wechsel.neuLabel} gewechselt: ${zugeordnet} Bauteile zugeordnet, ${fehlend} entfernt`
      + (plan.neue?.length ? `, ${plan.neue.length} neu ohne Task` : "") + "." + (mitMengen ? "" : ` Die Mengen sind noch auf dem Stand vor ${wechsel.neuLabel}.`));
    setWechsel(null);
    onUebernommen(wechsel);
    onModellGeladen?.();
  }

  // «Rückgängig»/«Wiederholen» ändert die Version in der Simulation, nicht im Viewer → nachladen
  const sichtbar = sichtbareSimIds.join("|");
  useEffect(() => {
    if (wechsel) return;
    for (const [key, version] of imViewer.current) {
      const [simId, modellId] = key.split("|");
      const modell = sims.find(s => s.id === simId)?.modelle.find(m => m.id === modellId);
      if (!modell || !sichtbar.split("|").includes(simId)) { imViewer.current.delete(key); continue; }
      if (modell.versionId === version) continue;
      imViewer.current.set(key, modell.versionId);
      void versionLaden(modellId, modell.versionId);
      melden(simId, "ok", `${modell.name}: Der Viewer zeigt wieder die Version, die zur Simulation gehört.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sims, wechsel, sichtbar]);

  return {
    wechsel, starten, abbrechen, uebernehmen,
    nochmals: () => { if (wechsel) void starten(wechsel); },
    weiter: () => { if (wechsel?.warnung) void rechnen(wechsel, wechsel.warnung); },
    zeigen: async (guids: string[]) => { if (api) await markiereImModell(api, guidsZuBatch(guids)); },
  };
}
