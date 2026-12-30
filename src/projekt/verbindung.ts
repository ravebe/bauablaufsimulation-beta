// verbindung.ts — Projekt-App (Connect → Projekt, linke Navigation): die App ist die Hauptseite und bettet den
// 3D-Viewer selbst als iframe ein. Es gibt dadurch zwei Gegenstellen der Workspace API: Connect aussen (Projekt,
// Benutzer, Token, Menü) und der eingebettete Viewer innen. projektApi() setzt beide zu einer ApiInstance zusammen,
// damit die bestehenden Tabs unverändert funktionieren.
import type { ApiInstance } from "../hooks/useApi";
import { holeAccessToken, tcEventHandler } from "../hooks/tcDateien";
import { mitTimeout, mitWiederholung } from "../hooks/mitTimeout";

export type EreignisHandler = (event: string, args: unknown) => void;

interface WorkspaceGlobal {
  connect: (ziel: Window | HTMLIFrameElement, onEvent?: EreignisHandler, timeout?: number) => Promise<unknown>;
  getConnectEmbedUrl?: () => string;
}
export type HostApi = ApiInstance & {
  ui: { setMenu: (menu: { title: string; icon?: string; command?: string }) => Promise<unknown> };
};
export type ViewerApi = Pick<ApiInstance, "viewer" | "project" | "user"> & {
  ui: {
    getUI: () => Promise<{ name: string; state: string }[]>;
    setUI: (element: { name: "SidePanel"; state: "collapsed" | "expanded" | "hidden" }) => Promise<void>;
  };
  embed: {
    setTokens: (t: { accessToken: string }) => Promise<boolean>;
    init3DViewer: (c: { projectId: string; modelId?: string }) => Promise<boolean>;
  };
};

const VIEWER_VERSUCHE = 12;
// Zeitlimit je Anfrage. Ohne Angabe bricht die Workspace API nach 10 s ab, das reicht nicht, wenn Connect langsam lädt.
const HOST_MS = 30000, VIEWER_MS = 90000;

function workspace(): WorkspaceGlobal {
  const w = (window as unknown as { TrimbleConnectWorkspace?: WorkspaceGlobal }).TrimbleConnectWorkspace;
  if (!w) throw new Error("Workspace API von Trimble nicht geladen");
  return w;
}

export const viewerAdresse = () => workspace().getConnectEmbedUrl?.() ?? "https://web.connect.trimble.com/?isEmbedded=true";

/** Verbindet mit Connect aussen und trägt die App in die linke Navigation ein */
export async function verbindeHost(onEvent: EreignisHandler, titel: string): Promise<HostApi> {
  const api = await mitTimeout(workspace().connect(window.parent, onEvent, HOST_MS), HOST_MS, "Trimble Connect") as HostApi;
  await mitTimeout(api.ui.setMenu({ title: titel, icon: `${location.origin}/icons-dev.svg`, command: "bauablauf" }), HOST_MS, "Menü");
  return api;
}

/** Verbindet mit dem eingebetteten Viewer. connect() wartet unbegrenzt, und eine Anfrage, die vor dem Start der
 *  Viewer-Seite eintrifft, geht verloren: darum mehrere Versuche mit eigenem Zeitlimit.
 *  onEvent muss derselbe Handler sein wie bei verbindeHost(): die Workspace API kennt nur einen Handler je Seite,
 *  jeder connect() ersetzt den vorherigen, und der letzte bekommt die Ereignisse beider Gegenstellen. */
export async function verbindeViewer(iframe: HTMLIFrameElement, onEvent: EreignisHandler, abgebrochen: () => boolean): Promise<ViewerApi> {
  for (let versuch = 1; ; versuch++) {
    if (abgebrochen()) throw new Error("abgebrochen");
    try { return await mitTimeout(workspace().connect(iframe, onEvent, VIEWER_MS), 5000, "3D-Viewer") as ViewerApi; }
    catch (e) { if (versuch >= VIEWER_VERSUCHE) throw e; }
  }
}

/** Kamera auf die Modelle richten, sobald alle geladen sind: beim Laden einzelner Versionen richtet der Viewer sie zu früh aus, dann
 *  liegt das Modell ausserhalb des Bildes. Läuft im Hintergrund, der Start wartet nicht darauf. */
export async function insBild(viewer: Pick<ViewerApi, "viewer">, ids: string[], pauseMs = 1000): Promise<void> {
  const kamera = viewer.viewer as unknown as { setCamera: (z: unknown, o?: unknown) => Promise<void> };
  try {
    await mitWiederholung(async () => {
      const da = new Set((await mitTimeout(viewer.viewer.getModels(), 10000, "Modell-Liste")).filter(m => m.state === "loaded").map(m => m.id));
      if (ids.some(id => !da.has(id))) throw new Error("Modelle laden noch");
    }, { versuche: 60, pauseMs });
    await kamera.setCamera({ modelObjectIds: ids.map(modelId => ({ modelId })) }, { animationTime: 0 });
  } catch (e) { console.warn("[Projekt-App] Modell nicht ins Bild gerückt:", e instanceof Error ? e.message : e); }
}

/** Token übergeben, Projekt im Viewer öffnen und die Modelle der Simulation in der gepinnten Version laden */
export async function starteViewer(host: HostApi, viewer: ViewerApi, projectId: string, modelle: { id: string; versionId?: string }[]): Promise<void> {
  const accessToken = await holeAccessToken(host);
  if (await mitTimeout(viewer.embed.setTokens({ accessToken }), 30000, "Anmeldung im 3D-Viewer") === false) throw new Error("Der 3D-Viewer nimmt das Token nicht an");
  const oeffnen = async (config: { projectId: string; modelId?: string }) => {
    if (await mitTimeout(viewer.embed.init3DViewer(config), VIEWER_MS, "Start des 3D-Viewers") === false) throw new Error("Der 3D-Viewer konnte das Projekt nicht öffnen");
  };
  // init3DViewer nimmt nur eine Version für alle Modelle: bei gepinnten Versionen zuerst ohne Modelle öffnen und dann einzeln laden
  // (wie beim Aktivieren einer Simulation im Tab Projekte), sonst würde zuerst die neueste Version geladen
  if (!modelle.some(m => m.versionId)) {
    await oeffnen({ projectId, ...(modelle.length ? { modelId: modelle.map(m => m.id).join(",") } : {}) });
    return;
  }
  await oeffnen({ projectId });
  try {
    await mitWiederholung(async () => {
      const da = new Set((await mitTimeout(viewer.viewer.getModels(), 10000, "Modell-Liste")).map(m => m.id));
      if (!modelle.some(m => da.has(m.id))) throw new Error("Modell-Liste des Viewers noch leer");
    }, { versuche: 15, pauseMs: 1000 });
    await viewer.viewer.toggleModelVersion(modelle.map(m => ({ id: m.id, versionId: m.versionId })), true, true);
    void insBild(viewer, modelle.map(m => m.id));
  } catch (e) {
    console.warn("[Projekt-App] Gepinnte Versionen nicht geladen, öffne die neuesten:", e instanceof Error ? e.message : e);
    await oeffnen({ projectId, modelId: modelle.map(m => m.id).join(",") });
  }
}

/** Symbolleiste links im Viewer (Modelle, Ansichten, ToDos …) ganz ausblenden: die App wählt die Modelle selbst.
 *  Kann der Viewer das nicht, wenigstens einklappen. */
export async function seitenleisteAusblenden(viewer: Pick<ViewerApi, "ui">): Promise<void> {
  try {
    await viewer.ui.setUI({ name: "SidePanel", state: "hidden" });
    const stand = (await viewer.ui.getUI()).find(e => e.name === "SidePanel")?.state;
    if (stand === undefined || stand === "hidden") return;
  } catch { /* einklappen */ }
  await viewer.ui.setUI({ name: "SidePanel", state: "collapsed" });
}

/** Ereignisse, die die Verbindung selbst betreffen: erneuertes Token von Connect an den Viewer weitergeben */
export async function verbindungsEreignis(event: string, args: unknown, host: HostApi | null, viewer: ViewerApi | null): Promise<void> {
  tcEventHandler(event, args);
  const neu = event === "extension.accessToken";
  const ungueltig = event === "embed.session.invalid" || event === "extension.sessionInvalid";
  if (!host || !viewer || (!neu && !ungueltig)) return;
  await viewer.embed.setTokens({ accessToken: await holeAccessToken(host) });
}

/** Wartet, bis der Benutzer die App öffnet: Connect lädt sie auf jeder Projektseite im Hintergrund (nur so kennt es den Menüeintrag).
 *  extension.command allein reicht nicht: kommt der Klick, bevor die App geladen ist, geht das Ereignis verloren. Darum zählt
 *  auch, dass die Seite sichtbar wird (IntersectionObserver sieht aus dem iframe heraus, ob Connect ihn anzeigt). */
export function sobaldSichtbar(el: Element, fn: () => void): () => void {
  const io = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting && x.intersectionRect.width > 100)) fn(); });
  io.observe(el);
  return () => io.disconnect();
}

/** Eine API für die ganze App: alles von Connect aussen, nur der Viewer vom eingebetteten iframe. Ausnahme Mitgliederliste:
 *  getMembers() schlägt auf der Projektseite fehl, im Viewer geht es */
export const projektApi = (host: HostApi, viewer: ViewerApi): ApiInstance => ({
  ...host, viewer: viewer.viewer, viewerUser: viewer.user,
  project: { ...host.project, getMembers: async () => {
    try { return await mitTimeout(viewer.project.getMembers!(), 8000, "Mitglieder"); }
    catch { return host.project.getMembers!(); }
  } },
});
