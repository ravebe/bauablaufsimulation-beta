// ProjektApp.tsx — die App als eigene Seite im Projekt (linke Navigation in Connect): links die gleichen Tabs wie im
// Seitenpanel, rechts der eingebettete 3D-Viewer, darunter auf Wunsch der Gantt. Ist die Liste zu, steht dazwischen die Abspielleiste. Alle Flächen sind verstellbar.
import { useEffect, useMemo, useRef, useState } from "react";
import App from "../App";
import { cloudLaden, type FertigeVerbindung } from "../hooks/useApi";
import { mitWiederholung } from "../hooks/mitTimeout";
import { lsGet, lsSet } from "../hooks/lokalSpeicher";
import { waehleAktivId } from "../hooks/syncHelpers";
import { AKTIV_KEY, nsKey, type SimProjekt } from "../types";
import { IST_DEV } from "../hooks/fehlerMelden";
import { GanttDockContext } from "./ganttDock";
import { projektApi, seitenleisteAusblenden, sobaldSichtbar, starteViewer, verbindeHost, verbindeViewer, verbindungsEreignis, viewerAdresse, type EreignisHandler, type HostApi, type ViewerApi } from "./verbindung";

const LS_LISTE = "4d-projekt-liste", LS_GANTT = "4d-projekt-gantt", LS_BREITE = "4d-projekt-breite", LS_HOEHE = "4d-projekt-hoehe";
const GRIFF = 6;
const grenze = (n: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), n));

/** Einstellung mit Gedächtnis im Browser */
function useGemerkt(key: string, standard: number): [number, (n: number) => void] {
  const [wert, setWert] = useState(() => { const g = lsGet(key); return g !== null && Number.isFinite(Number(g)) ? Number(g) : standard; });
  return [wert, n => { setWert(n); lsSet(key, String(n)); }];
}

/** Trennlinie zum Ziehen. Pointer Capture hält die Maus auch über den iframes fest. */
function Griff({ richtung, onZug }: { richtung: "spalte" | "zeile"; onZug: (e: { x: number; y: number }) => void }) {
  return <div className={`projekt-griff ${richtung}`} title="Ziehen, um die Grösse zu ändern"
    onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) onZug({ x: e.clientX, y: e.clientY }); }} />;
}

export default function ProjektApp() {
  const wurzelRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const rechtsRef = useRef<HTMLDivElement>(null);
  const [offen, setOffen] = useState(false);
  const [schritt, setSchritt] = useState("Verbindung zu Trimble Connect");
  const [fehler, setFehler] = useState<string | null>(null);
  const [verbindung, setVerbindung] = useState<FertigeVerbindung | null>(null);
  const [kopf, setKopf] = useState<HTMLDivElement | null>(null);
  const [ganttZiel, setGanttZiel] = useState<HTMLDivElement | null>(null);
  const [leisteZiel, setLeisteZiel] = useState<HTMLDivElement | null>(null);
  const [liste, setListe] = useGemerkt(LS_LISTE, 1);
  const [gantt, setGantt] = useGemerkt(LS_GANTT, 1);
  const [breite, setBreite] = useGemerkt(LS_BREITE, 400);
  const [hoeheWunsch, setHoehe] = useGemerkt(LS_HOEHE, 300);
  const [fenster, setFenster] = useState(() => ({ b: window.innerWidth, h: window.innerHeight }));
  // auch bei kleinem Fenster bleibt vom Modell immer etwas sichtbar
  const hoehe = grenze(hoeheWunsch, 120, fenster.h - 250);
  const listenBreite = grenze(breite, 300, fenster.b - 300);

  // ohne Verbindung bleibt die Liste sichtbar: dort stehen Ladestand und Fehler
  const listeSichtbar = !!liste || !verbindung;

  useEffect(() => {
    const f = () => setFenster({ b: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, []);

  useEffect(() => {
    let abgebrochen = false;
    let host: HostApi | null = null, viewer: ViewerApi | null = null;
    const hoerer = new Set<EreignisHandler>();
    let oeffnen = () => {};
    const geoeffnet = new Promise<void>(r => { oeffnen = r; });
    const beobachtungEnde = sobaldSichtbar(wurzelRef.current!, () => oeffnen());
    const onEvent: EreignisHandler = (event, args) => {
      if (abgebrochen) return;
      if (event === "extension.command") oeffnen();
      verbindungsEreignis(event, args, host, viewer).catch(e => console.warn("[Projekt-App] Token nicht erneuert:", e instanceof Error ? e.message : e));
      hoerer.forEach(h => h(event, args));
    };
    (async () => {
      const h = host = await verbindeHost(onEvent, IST_DEV ? "4D Bauablauf DEV" : "4D Bauablauf");
      // Token und Viewer erst nach dem Öffnen, sonst käme die Zugriffsfrage auch auf anderen Projektseiten
      await geoeffnet;
      if (abgebrochen) return;
      setOffen(true);
      setSchritt("Simulationen laden");
      const projekt = await mitWiederholung(() => h.project.getProject());
      const cloud = await cloudLaden(h);
      const sims = cloud.status === "ok" ? cloud.data.sims as SimProjekt[] : [];
      const aktivId = waehleAktivId(lsGet(nsKey(AKTIV_KEY, projekt.id)), cloud.status === "ok" ? cloud.data.aktivId as string | null : null, sims);
      const modelle = (sims.find(s => s.id === aktivId)?.modelle ?? []).filter(m => m.id && !m.id.startsWith("model-"));
      setSchritt("3D-Viewer starten");
      const v = await verbindeViewer(iframeRef.current!, onEvent, () => abgebrochen);
      await starteViewer(h, v, projekt.id, modelle);
      viewer = v;
      seitenleisteAusblenden(v).catch(e => console.warn("[Projekt-App] Seitenleiste des Viewers nicht ausgeblendet:", e));
      if (abgebrochen) return;
      setVerbindung({ api: projektApi(h, v), abonniere: handler => { hoerer.add(handler); return () => { hoerer.delete(handler); }; } });
    })().catch(e => { if (!abgebrochen) setFehler(e instanceof Error ? e.message : String(e)); });
    return () => { abgebrochen = true; beobachtungEnde(); };
  }, []);

  const dock = useMemo(() => ({ ziel: gantt ? ganttZiel : null, hoehe, kopf, leiste: listeSichtbar ? null : leisteZiel }), [gantt, ganttZiel, hoehe, kopf, listeSichtbar, leisteZiel]);

  return (
    <div ref={wurzelRef} className="projekt-app">
      <div className="projekt-leiste">
        <div ref={setKopf} className="projekt-kopf" />
        <button className={`tc-btn-secondary projekt-schalter ${liste ? "an" : ""}`} aria-pressed={!!liste} onClick={() => setListe(liste ? 0 : 1)}
          title={liste ? "Liste ausblenden: mehr Platz für Modell und Gantt, Abspielen unter dem Modell" : "Liste einblenden"}>☰ Liste</button>
        <button className={`tc-btn-secondary projekt-schalter ${gantt ? "an" : ""}`} aria-pressed={!!gantt} onClick={() => setGantt(gantt ? 0 : 1)}
          title={gantt ? "Gantt ausblenden: mehr Platz für das Modell" : "Gantt unter dem Modell anzeigen"}>▤ Gantt</button>
      </div>
      <div className="projekt-inhalt">
        <div className="projekt-liste" style={{ width: listenBreite, display: listeSichtbar ? undefined : "none" }}>
          {verbindung ? <GanttDockContext.Provider value={dock}><App verbindung={verbindung} /></GanttDockContext.Provider>
            : fehler ? (
              <div className="projekt-start">
                <p>⚠ Die App konnte nicht starten: {fehler}</p>
                <button className="tc-btn-primary" onClick={() => location.reload()}>Erneut versuchen</button>
              </div>
            ) : <p className="projekt-start">{schritt}…</p>}
        </div>
        {listeSichtbar && <Griff richtung="spalte" onZug={p => setBreite(grenze(p.x - GRIFF / 2, 300, fenster.b - 300))} />}
        <div ref={rechtsRef} className="projekt-rechts">
          <iframe ref={iframeRef} src={offen ? viewerAdresse() : undefined} title="3D-Viewer" allow="fullscreen" />
          {!listeSichtbar && <div ref={setLeisteZiel} className="projekt-abspielen" />}
          {!!gantt && <>
            <Griff richtung="zeile" onZug={p => setHoehe(grenze(rechtsRef.current!.getBoundingClientRect().bottom - p.y - GRIFF / 2, 120, fenster.h - 250))} />
            <div ref={setGanttZiel} style={{ height: hoehe, flexShrink: 0 }} />
          </>}
        </div>
      </div>
    </div>
  );
}
