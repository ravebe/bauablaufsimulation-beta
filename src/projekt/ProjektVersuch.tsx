// ProjektVersuch.tsx — Versuch in der Dev-App: läuft der eingebettete 3D-Viewer auf einer eigenen Projektseite?
// Prüft Anmeldung, Laden, Auswählen, Ausblenden und Klicks im Modell und zeigt die gemessenen Zeiten.
// Wird durch die grosse Ansicht ersetzt, sobald der Versuch gezeigt hat, dass es geht.
import { useEffect, useRef, useState } from "react";
import { cloudLaden } from "../hooks/useApi";
import type { SimProjekt } from "../types";
import { projektApi, starteViewer, verbindeHost, verbindeViewer, verbindungsEreignis, viewerAdresse, type HostApi, type ViewerApi } from "./verbindung";

type Auswahl = { modelId: string; objectRuntimeIds?: number[] }[];
type ViewerAufrufe = {
  getModels: () => Promise<{ id: string; name: string; state?: string }[]>;
  getObjects: () => Promise<{ modelId: string; objects: { id: number }[] }[]>;
  getSelection: () => Promise<Auswahl>;
  setSelection: (s: { modelObjectIds: Auswahl }, modus: "set") => Promise<void>;
  setObjectState: (s: { modelObjectIds: Auswahl } | undefined, z: { visible: boolean }) => Promise<void>;
};
interface Schritt { text: string; ok: boolean; ms: number }

const anzahl = (a: Auswahl) => a.reduce((n, m) => n + (m.objectRuntimeIds?.length ?? 0), 0);
const text = (e: unknown) => e instanceof Error ? e.message : String(e);

export default function ProjektVersuch() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const viewerRef = useRef<ViewerApi | null>(null);
  const [schritte, setSchritte] = useState<Schritt[]>([]);
  const [laeuft, setLaeuft] = useState<string | null>("Verbindung zu Trimble Connect");
  const [bereit, setBereit] = useState(false);
  const [offen, setOffen] = useState(false);
  const [klick, setKlick] = useState("noch kein Klick im Modell");
  const melde = (s: Schritt) => { console.log("[Projekt-Versuch]", s.ok ? "ok" : "FEHLER", s.text, `${s.ms} ms`); setSchritte(v => [...v, s]); };

  useEffect(() => {
    let abgebrochen = false;
    let host: HostApi | null = null;
    // Connect lädt die Projekt-App auf jeder Projektseite im Hintergrund (nur so kennt es den Menüeintrag). Token und Viewer
    // darum erst anfordern, wenn der Benutzer den Eintrag öffnet, sonst käme die Zugriffsfrage auch im Explorer.
    let oeffnen = () => {};
    const geoeffnet = new Promise<void>(r => { oeffnen = r; });
    const onEvent = (event: string, args: unknown) => {
      if (abgebrochen) return;
      if (event === "extension.command") oeffnen();
      verbindungsEreignis(event, args, host, viewerRef.current).catch(e => console.warn("[Projekt-Versuch] Token nicht erneuert:", text(e)));
      if (event === "viewer.onSelectionChanged") {
        const data = (args as { data?: Auswahl })?.data;
        setKlick(Array.isArray(data) ? `${anzahl(data)} Bauteil(e) ausgewählt` : "Auswahl geändert");
      }
    };
    async function schritt<T>(name: string, fn: () => Promise<T>, ergebnis: (t: T) => string = () => ""): Promise<T> {
      if (abgebrochen) throw new Error("abgebrochen");
      setLaeuft(name);
      const start = performance.now();
      const ms = () => Math.round(performance.now() - start);
      try {
        const r = await fn();
        if (!abgebrochen) melde({ text: [name, ergebnis(r)].filter(Boolean).join(": "), ok: true, ms: ms() });
        return r;
      } catch (e) {
        if (!abgebrochen) melde({ text: `${name}: ${text(e)}`, ok: false, ms: ms() });
        throw e;
      }
    }
    (async () => {
      const h = host = await schritt("Verbindung zu Trimble Connect", () => verbindeHost(onEvent, "4D Bauablauf DEV"));
      setLaeuft("wartet auf das Öffnen über die Navigation");
      await geoeffnet;
      setOffen(true);
      const projekt = await schritt("Projekt", () => h.project.getProject(), p => p.name);
      const cloud = await schritt("Simulationen laden", () => cloudLaden(h), c => c.status === "ok" ? `${(c.data.sims as SimProjekt[]).length}` : c.status);
      const sims = cloud.status === "ok" ? cloud.data.sims as SimProjekt[] : [];
      const sim = sims.find(s => cloud.status === "ok" && s.id === cloud.data.aktivId) ?? sims[0];
      const modellIds = (sim?.modelle ?? []).map(m => m.id);
      const v = await schritt("Verbindung zum 3D-Viewer", () => verbindeViewer(iframeRef.current!, onEvent, () => abgebrochen));
      viewerRef.current = v;
      await schritt("Anmeldung und Start des Viewers", () => starteViewer(h, v, projekt.id, modellIds));
      const viewer = projektApi(h, v).viewer as unknown as ViewerAufrufe;
      await schritt(`Modelle laden (${sim?.name ?? "keine Simulation"}, ${modellIds.length} Modell(e))`, async () => {
        const ende = performance.now() + 5 * 60000;
        while (!abgebrochen && performance.now() < ende) {
          const geladen = (await viewer.getModels().catch(() => [])).filter(m => m.state === "loaded");
          if (geladen.length >= Math.max(1, modellIds.length)) return geladen;
          await new Promise(r => setTimeout(r, 1000));
        }
        throw new Error("nach 5 Minuten nicht geladen");
      }, g => g.map(m => m.name).join(", "));
      if (!abgebrochen) { setBereit(true); setLaeuft(null); }
    })().catch(() => { if (!abgebrochen) setLaeuft(null); });
    return () => { abgebrochen = true; };
  }, []);

  /** Führt einen Test im Viewer aus und zeigt Ergebnis und Dauer */
  async function test(name: string, fn: (v: ViewerAufrufe) => Promise<string>) {
    const start = performance.now();
    try {
      const r = await fn(viewerRef.current!.viewer as unknown as ViewerAufrufe);
      melde({ text: `${name}: ${r}`, ok: true, ms: Math.round(performance.now() - start) });
    } catch (e) { melde({ text: `${name}: ${text(e)}`, ok: false, ms: Math.round(performance.now() - start) }); }
  }
  const auswaehlen = () => test("Bauteil auswählen", async v => {
    const alle = await v.getObjects();
    const modell = alle.reduce((a, b) => b.objects.length > a.objects.length ? b : a);
    const id = modell.objects[Math.floor(modell.objects.length / 2)].id;
    await v.setSelection({ modelObjectIds: [{ modelId: modell.modelId, objectRuntimeIds: [id] }] }, "set");
    const n = anzahl(await v.getSelection());
    if (n < 1) throw new Error("der Viewer meldet keine Auswahl");
    return `Bauteil ${id} von ${alle.reduce((s, m) => s + m.objects.length, 0)}`;
  });
  const ausblenden = () => test("Auswahl ausblenden", async v => {
    const auswahl = await v.getSelection();
    if (!anzahl(auswahl)) throw new Error("zuerst ein Bauteil auswählen");
    await v.setObjectState({ modelObjectIds: auswahl }, { visible: false });
    return `${anzahl(auswahl)} Bauteil(e)`;
  });
  const einblenden = () => test("Alles einblenden", async v => { await v.setObjectState(undefined, { visible: true }); return "fertig"; });

  return (
    <div className="tc-app" style={{ height: "100vh" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--tc-border)" }}>
        <b>Versuch: 3D-Viewer in der App</b>
        <button className="tc-btn-secondary" disabled={!bereit} onClick={auswaehlen}>Bauteil auswählen</button>
        <button className="tc-btn-secondary" disabled={!bereit} onClick={ausblenden}>Auswahl ausblenden</button>
        <button className="tc-btn-secondary" disabled={!bereit} onClick={einblenden}>Alles einblenden</button>
        <span>Klick im Modell: {klick}</span>
      </div>
      <div style={{ maxHeight: 170, overflowY: "auto", padding: "6px 12px", fontSize: 12, borderBottom: "1px solid var(--tc-border)" }}>
        {schritte.map((s, i) => <div key={i} style={s.ok ? undefined : { color: "var(--tc-red)" }}>{s.ok ? "✓" : "✗"} {s.text} ({(s.ms / 1000).toFixed(1)} s)</div>)}
        {laeuft && <div>… {laeuft}</div>}
      </div>
      <iframe ref={iframeRef} src={offen ? viewerAdresse() : undefined} title="3D-Viewer" allow="fullscreen" style={{ flex: 1, minHeight: 0, width: "100%", border: 0 }} />
    </div>
  );
}
