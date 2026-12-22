// useCloudSync.ts — Laden und Speichern der Simulationen (Cloud via api/sync.js + lokale Kopie als Cache).
//  Laden:     lokale Kopie + Cloud in EINEM Ablauf zusammenführen (fuehreZusammen, syncHelpers.ts). Früher
//             zwei Effekte — die lokale Kopie konnte den Cloud-Stand überschreiben bzw. von anderen
//             gelöschte Sims wiederbeleben. Cloud nicht erreichbar → lokaler Stand, Speichern pausiert.
//  Speichern: 400 ms nach jeder Änderung, strikt nacheinander (Queue) — sich überschneidende Vorgänge
//             blockierten sich sonst als "Konflikt". Ein Fehler darf die Queue nie abbrechen (sonst wird
//             nie wieder gespeichert, siehe QuotaExceededError 2026-10-07). Beim Verlassen sofort speichern.
//             Nur wenn sich die Simulationen geändert haben: Öffnen der Extension und Wechseln der aktiven
//             Simulation (persönlich, nur lokal gemerkt) erhöhen die Cloud-Version nicht — sonst bekämen alle
//             anderen offenen Fenster beim nächsten Speichern einen Konflikt.
//  Konflikt:  jemand anderes hat gespeichert → je Simulation zusammenführen (fuehreKonfliktZusammen); nur wenn
//             dieselbe Simulation auf beiden Seiten geändert wurde: pausieren, Nutzer entscheidet ("Neu laden").
//  Vorschau:  sobald die Projekt-ID bekannt ist, sofort die lokale Kopie anzeigen — das Cloud-Laden wartet
//             oft lange auf das Zugriffs-Token (Viewer lädt Modelle). Bis zur Cloud-Antwort wird nicht
//             gespeichert. Änderungen in dieser Zeit bleiben nur erhalten, wenn die Cloud noch auf dem Stand
//             der lokalen Kopie ist (gleiche Version), sonst gilt die Cloud (ladeHinweis).
import { useCallback, useEffect, useRef, useState } from "react";
import type { SimProjekt } from "../types";
import { SIMS_KEY, AKTIV_KEY, nsKey } from "../types";
import type { ApiInstance } from "./useApi";
import { cloudSave, cloudLoad, cloudLaden } from "./useApi";
import { lsGet, lsGetJson, lsSet, lsSetSimsCache } from "./lokalSpeicher";
import { CLOUD_IDS_KEY, CLOUD_VERSION_KEY, fuehreZusammen, fuehreKonfliktZusammen, waehleAktivId } from "./syncHelpers";
import { fehlerMelden } from "./fehlerMelden";

export type SyncStatus = "idle" | "saving" | "saved" | "error";

interface Optionen {
  api: ApiInstance | null;
  ready: boolean;
  projectId: string | null;
  sims: SimProjekt[];
  setSims: (s: SimProjekt[]) => void;
  aktivId: string | null;
  setAktivId: (id: string | null) => void;
  /** Stand wurde von aussen ersetzt (Laden, Konflikt) — z.B. Rückgängig-Verlauf leeren */
  onStandErsetzt?: () => void;
}

export function useCloudSync({ api, ready, projectId, sims, setSims, aktivId, setAktivId, onStandErsetzt }: Optionen) {
  const onStandErsetztRef = useRef(onStandErsetzt);
  useEffect(() => { onStandErsetztRef.current = onStandErsetzt; });
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [syncFehler, setSyncFehler] = useState<string | null>(null);
  const [geladen, setGeladen] = useState(false);
  const [konflikt, setKonflikt] = useState(false);
  const [ladeFehler, setLadeFehler] = useState<string | null>(null);
  const [ladeVersuch, setLadeVersuch] = useState(0);
  const [ladeHinweis, setLadeHinweis] = useState<string | null>(null);
  const vorschauRef = useRef<SimProjekt[] | null>(null); // angezeigte lokale Kopie vor der Cloud-Antwort
  const simsRef = useRef(sims);
  useEffect(() => { simsRef.current = sims; });
  const merkeVersion = (pid: string | null, v: number) => { cloudVersion.current = v; lsSet(nsKey(CLOUD_VERSION_KEY, pid), String(v)); };

  // --- Vorschau aus der lokalen Kopie, bis die Cloud antwortet ---
  useEffect(() => {
    if (!projectId || geladen || vorschauRef.current) return;
    const lokal = lsGetJson<SimProjekt[]>(nsKey(SIMS_KEY, projectId), []);
    if (lokal.length === 0) return;
    vorschauRef.current = lokal;
    setSims(lokal);
    onStandErsetztRef.current?.();
    setAktivId(waehleAktivId(lsGet(nsKey(AKTIV_KEY, projectId)), null, lokal));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, geladen]);
  const cloudVersion = useRef(0);
  const projektIdRef = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const eingereicht = useRef<SimProjekt[] | null>(null); // zuletzt geladener bzw. zum Speichern eingereichter Stand (null = speichern nötig)
  const basis = useRef<SimProjekt[]>([]); // Stand in der Cloud zu cloudVersion — Grundlage fürs Zusammenführen bei Konflikt

  // --- Laden ---
  useEffect(() => {
    if (!api || !ready) return;
    let abgebrochen = false;
    (async () => {
      const r = await cloudLaden(api);
      if (abgebrochen) return;
      const pid = r.projectId ?? projectId;
      projektIdRef.current = pid;
      const lokal = lsGetJson<SimProjekt[]>(nsKey(SIMS_KEY, pid), []);
      const lokalAid = lsGet(nsKey(AKTIV_KEY, pid));
      // In der Vorschau (lokale Kopie) schon etwas geändert?
      const vorschau = vorschauRef.current;
      const vorschauGeaendert = !!vorschau && simsRef.current !== vorschau;
      if (r.status === "fehler") {
        // Cloud nicht erreichbar: lokalen Stand anzeigen, aber NICHT speichern (würde sonst als Konflikt
        // enden oder einen veralteten Stand hochladen) — Hinweis mit "Erneut laden"
        if (vorschauGeaendert) { setLadeFehler(r.fehler); fehlerMelden("Cloud-Laden", r.fehler); return; }
        setSims(lokal);
        onStandErsetztRef.current?.();
        setAktivId(waehleAktivId(lokalAid, null, lokal));
        setLadeFehler(r.fehler);
        fehlerMelden("Cloud-Laden", r.fehler);
        return;
      }
      const cloudSims = r.status === "ok" && Array.isArray(r.data.sims) ? r.data.sims as SimProjekt[] : [];
      const bekannt = lsGetJson<string[] | null>(nsKey(CLOUD_IDS_KEY, pid), null);
      const erg = fuehreZusammen(lokal, cloudSims, bekannt);
      if (erg.geloeschtVerworfen.length) console.log("[CloudSync] In der Cloud gelöscht, lokale Kopie verworfen:", erg.geloeschtVerworfen.length);
      if (erg.nurLokalBehalten.length) console.log("[CloudSync] Nur lokal vorhanden, wird hochgeladen:", erg.nurLokalBehalten.length);
      lsSet(nsKey(CLOUD_IDS_KEY, pid), JSON.stringify(cloudSims.map(s => s.id)));
      const lokalVersion = Number(lsGet(nsKey(CLOUD_VERSION_KEY, pid)) ?? NaN);
      merkeVersion(pid, r.version);
      vorschauRef.current = null;
      basis.current = cloudSims;
      if (vorschauGeaendert && lokalVersion === r.version) {
        // Cloud unverändert seit der lokalen Kopie → Änderungen aus der Vorschau behalten (werden gleich gespeichert)
        setLadeHinweis(null);
      } else {
        if (vorschauGeaendert) setLadeHinweis("Während des Ladens hat jemand anderes gespeichert — deine Änderungen aus dieser Zeit wurden durch den aktuellen Stand ersetzt.");
        // Nichts Neues gegenüber der Cloud → nicht zurückspeichern, nur die lokale Kopie nachführen
        if (erg.nurLokalBehalten.length === 0) {
          eingereicht.current = erg.sims;
          lsSetSimsCache(nsKey(SIMS_KEY, pid), JSON.stringify(erg.sims));
        }
        setSims(erg.sims);
        onStandErsetztRef.current?.();
        setAktivId(waehleAktivId(lokalAid, r.status === "ok" ? (r.data.aktivId as string | null) ?? null : null, erg.sims));
      }
      setLadeFehler(null);
      setGeladen(true);
    })();
    return () => { abgebrochen = true; };
    // projectId nur als Fallback-Schlüssel — kein Neuladen, wenn er später nachkommt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ready, ladeVersuch]);

  // --- Konflikt: aktuelle Cloud-Version übernehmen und weiterarbeiten ---
  const konfliktAufloesen = useCallback(async () => {
    if (!api) return;
    try {
      const data = await cloudLoad(api);
      if (data) {
        if (Array.isArray(data.sims)) {
          eingereicht.current = basis.current = data.sims as SimProjekt[];
          setSims(data.sims as SimProjekt[]);
          onStandErsetztRef.current?.();
          const pid = projektIdRef.current ?? projectId;
          lsSetSimsCache(nsKey(SIMS_KEY, pid), JSON.stringify(data.sims));
          lsSet(nsKey(CLOUD_IDS_KEY, pid), JSON.stringify((data.sims as SimProjekt[]).map(s => s.id)));
        }
        if (data.aktivId) setAktivId(data.aktivId as string);
        if (typeof data.version === "number") merkeVersion(projektIdRef.current ?? projectId, data.version);
      }
    } catch { /* ignore */ }
    setKonflikt(false);
  }, [api, projectId, setSims, setAktivId]);

  // --- Speichern ---
  const speichern = useCallback((simsData: SimProjekt[], aid: string | null) => {
    eingereicht.current = simsData;
    saveQueue.current = saveQueue.current.then(async () => {
      // Überholt: ein neuerer Stand ist eingereicht, oder ein Konflikt vor diesem Vorgang hat den Stand ersetzt —
      // jetzt noch zu speichern würde die eben übernommenen Änderungen der anderen überschreiben
      if (eingereicht.current !== simsData) return;
      // Lokale Kopie ist nur ein Cache — darf das Cloud-Speichern nie verhindern (localStorage voll)
      const pid = projektIdRef.current ?? projectId;
      lsSetSimsCache(nsKey(SIMS_KEY, pid), JSON.stringify(simsData));
      if (aid) lsSet(nsKey(AKTIV_KEY, pid), aid);
      if (!api) return;
      setSyncStatus("saving");
      try {
        // Sicherheitsnetz: ein leerer Zustand darf bestehende Cloud-Daten nie stillschweigend
        // überschreiben (Schutz gegen Timing-Bugs, fehlgeschlagenes Laden etc.)
        if (simsData.length === 0) {
          const bestehend = await cloudLoad(api);
          if (bestehend && Array.isArray(bestehend.sims) && bestehend.sims.length > 0) {
            console.warn("[CloudSync] Speichern übersprungen — Cloud hat noch Daten, lokal aber leer");
            setSyncStatus("idle");
            return;
          }
        }
        const result = await cloudSave(api, { sims: simsData, aktivId: aid }, cloudVersion.current);
        if (result.ok) {
          merkeVersion(pid, result.version);
          basis.current = simsData;
          lsSet(nsKey(CLOUD_IDS_KEY, pid), JSON.stringify(simsData.map(s => s.id))); // diese Sims sind jetzt in der Cloud
          setSyncFehler(null);
          setSyncStatus("saved");
          setTimeout(() => setSyncStatus("idle"), 2000);
        } else if (result.conflict) {
          eingereicht.current = null;
          const cloudSims = result.serverData?.sims, version = result.serverData?.version;
          const zusammen = Array.isArray(cloudSims) && typeof version === "number"
            ? fuehreKonfliktZusammen(basis.current, simsRef.current, cloudSims as SimProjekt[]) : null;
          if (zusammen) {
            // Andere Simulationen geändert: beides behalten — der neue Stand wird gleich nochmals gespeichert
            console.log("[CloudSync] Gleichzeitige Änderungen zusammengeführt");
            basis.current = cloudSims as SimProjekt[];
            merkeVersion(pid, version as number);
            setSims(zusammen);
            onStandErsetztRef.current?.();
            return;
          }
          setKonflikt(true);
          setSyncFehler("Konflikt — jemand anderes hat inzwischen gespeichert");
          setSyncStatus("error");
        } else {
          if (eingereicht.current === simsData) eingereicht.current = null; // bei der nächsten Änderung nochmals versuchen
          setSyncFehler(result.fehler);
          setSyncStatus("error");
          fehlerMelden("Cloud-Speichern", result.fehler);
        }
      } catch (e) { if (eingereicht.current === simsData) eingereicht.current = null; setSyncFehler(e instanceof Error ? e.message : String(e)); setSyncStatus("error"); fehlerMelden("Cloud-Speichern", e); }
    }).catch(e => {
      // Eine abgelehnte Queue überspringt jeden weiteren .then() — danach würde nie wieder gespeichert
      console.error("[CloudSync] Speichern fehlgeschlagen:", e);
      fehlerMelden("Speicher-Queue", e);
      setSyncFehler(e instanceof Error ? e.message : String(e));
      setSyncStatus("error");
    });
  }, [api, projectId, setSims]);

  useEffect(() => {
    // Erst speichern, wenn das Laden abgeschlossen ist — sonst überschreibt der leere Startzustand echte
    // Cloud-Daten. Bei ungelöstem Konflikt pausieren, bis der Nutzer neu geladen hat.
    if (!ready || !geladen || konflikt) return;
    if (aktivId) lsSet(nsKey(AKTIV_KEY, projektIdRef.current ?? projectId), aktivId);
    if (sims === eingereicht.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => speichern(sims, aktivId), 400);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [sims, aktivId, speichern, ready, geladen, konflikt, projectId]);

  // Beim Tab-Wechsel/Schliessen sofort speichern statt auf die Verzögerung zu warten
  useEffect(() => {
    const sofortSpeichern = () => {
      if (document.visibilityState === "visible") return; // nur beim Verlassen/Verstecken
      if (konflikt) return; // bei ungelöstem Konflikt nicht blind weiterspeichern
      if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; speichern(sims, aktivId); }
    };
    document.addEventListener("visibilitychange", sofortSpeichern);
    window.addEventListener("pagehide", sofortSpeichern);
    return () => {
      document.removeEventListener("visibilitychange", sofortSpeichern);
      window.removeEventListener("pagehide", sofortSpeichern);
    };
  }, [sims, aktivId, speichern, konflikt]);

  return {
    syncStatus, syncFehler, geladen, konflikt, konfliktAufloesen, ladeFehler, ladeHinweis, ladeHinweisSchliessen: () => setLadeHinweis(null),
    erneutLaden: () => { setLadeFehler(null); setLadeVersuch(v => v + 1); },
  };
}
