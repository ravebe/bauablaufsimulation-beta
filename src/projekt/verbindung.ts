// verbindung.ts — Projekt-App (Connect → Projekt, linke Navigation): die App ist die Hauptseite und bettet den
// 3D-Viewer selbst als iframe ein. Es gibt dadurch zwei Gegenstellen der Workspace API: Connect aussen (Projekt,
// Benutzer, Token, Menü) und der eingebettete Viewer innen. projektApi() setzt beide zu einer ApiInstance zusammen,
// damit die bestehenden Tabs unverändert funktionieren.
import type { ApiInstance } from "../hooks/useApi";
import { holeAccessToken, tcEventHandler } from "../hooks/tcDateien";
import { mitTimeout } from "../hooks/mitTimeout";

export type EreignisHandler = (event: string, args: unknown) => void;

interface WorkspaceGlobal {
  connect: (ziel: Window | HTMLIFrameElement, onEvent?: EreignisHandler, timeout?: number) => Promise<unknown>;
  getConnectEmbedUrl?: () => string;
}
export type HostApi = ApiInstance & {
  ui: { setMenu: (menu: { title: string; icon?: string; command?: string }) => Promise<unknown> };
};
export type ViewerApi = Pick<ApiInstance, "viewer"> & {
  embed: {
    setTokens: (t: { accessToken: string }) => Promise<boolean>;
    init3DViewer: (c: { projectId: string; modelId?: string }) => Promise<boolean>;
  };
};

const VIEWER_VERSUCHE = 12;

function workspace(): WorkspaceGlobal {
  const w = (window as unknown as { TrimbleConnectWorkspace?: WorkspaceGlobal }).TrimbleConnectWorkspace;
  if (!w) throw new Error("Workspace API von Trimble nicht geladen");
  return w;
}

export const viewerAdresse = () => workspace().getConnectEmbedUrl?.() ?? "https://web.connect.trimble.com/?isEmbedded=true";

/** Verbindet mit Connect aussen und trägt die App in die linke Navigation ein */
export async function verbindeHost(onEvent: EreignisHandler, titel: string): Promise<HostApi> {
  const api = await mitTimeout(workspace().connect(window.parent, onEvent), 15000, "Trimble Connect") as HostApi;
  await mitTimeout(api.ui.setMenu({ title: titel, icon: `${location.origin}/icons-dev.svg`, command: "bauablauf" }), 10000, "Menü");
  return api;
}

/** Verbindet mit dem eingebetteten Viewer. connect() wartet unbegrenzt, und eine Anfrage, die vor dem Start der
 *  Viewer-Seite eintrifft, geht verloren: darum mehrere Versuche mit eigenem Zeitlimit.
 *  onEvent muss derselbe Handler sein wie bei verbindeHost(): die Workspace API kennt nur einen Handler je Seite,
 *  jeder connect() ersetzt den vorherigen, und der letzte bekommt die Ereignisse beider Gegenstellen. */
export async function verbindeViewer(iframe: HTMLIFrameElement, onEvent: EreignisHandler, abgebrochen: () => boolean): Promise<ViewerApi> {
  for (let versuch = 1; ; versuch++) {
    if (abgebrochen()) throw new Error("abgebrochen");
    try { return await mitTimeout(workspace().connect(iframe, onEvent, 30000), 5000, "3D-Viewer") as ViewerApi; }
    catch (e) { if (versuch >= VIEWER_VERSUCHE) throw e; }
  }
}

/** Token übergeben und Projekt (bei Bedarf mit Modellen) im Viewer öffnen */
export async function starteViewer(host: HostApi, viewer: ViewerApi, projectId: string, modellIds: string[]): Promise<void> {
  const accessToken = await holeAccessToken(host);
  if (await mitTimeout(viewer.embed.setTokens({ accessToken }), 30000, "Anmeldung im 3D-Viewer") === false) throw new Error("Der 3D-Viewer nimmt das Token nicht an");
  const config = { projectId, ...(modellIds.length ? { modelId: modellIds.join(",") } : {}) };
  if (await mitTimeout(viewer.embed.init3DViewer(config), 60000, "Start des 3D-Viewers") === false) throw new Error("Der 3D-Viewer konnte das Projekt nicht öffnen");
}

/** Ereignisse, die die Verbindung selbst betreffen: erneuertes Token von Connect an den Viewer weitergeben */
export async function verbindungsEreignis(event: string, args: unknown, host: HostApi | null, viewer: ViewerApi | null): Promise<void> {
  tcEventHandler(event, args);
  const neu = event === "extension.accessToken";
  const ungueltig = event === "embed.session.invalid" || event === "extension.sessionInvalid";
  if (!host || !viewer || (!neu && !ungueltig)) return;
  await viewer.embed.setTokens({ accessToken: await holeAccessToken(host) });
}

/** Eine API für die ganze App: alles von Connect aussen, nur der Viewer vom eingebetteten iframe */
export const projektApi = (host: HostApi, viewer: ViewerApi): ApiInstance => ({ ...host, viewer: viewer.viewer });
