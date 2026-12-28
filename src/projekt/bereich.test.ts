import { afterEach, describe, expect, it, vi } from "vitest";
import { ermittleBereich, inEigenerProjektseite } from "./bereich";

const inConnect = (getHost?: () => Promise<{ name?: string }>) =>
  vi.stubGlobal("window", { parent: {}, TrimbleConnectWorkspace: { connect: async () => ({ extension: { getHost } }) } });

describe("ermittleBereich", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("Projekt-Navigation → eigene Seite", async () => {
    inConnect(async () => ({ name: "project" }));
    expect(await ermittleBereich()).toBe("projekt");
  });
  it("3D-Viewer → Seitenpanel", async () => {
    inConnect(async () => ({ name: "3dviewer" }));
    expect(await ermittleBereich()).toBe("viewer");
  });
  it("ausserhalb von Connect → Seitenpanel, ohne zu warten", async () => {
    const w: Record<string, unknown> = {}; w.parent = w;
    vi.stubGlobal("window", w);
    expect(await ermittleBereich()).toBe("viewer");
  });
  it("erste Anfrage scheitert → zweiter Versuch zählt", async () => {
    vi.useFakeTimers();
    let n = 0;
    inConnect(async () => { if (++n === 1) throw new Error("noch nicht bereit"); return { name: "project" }; });
    const b = ermittleBereich();
    await vi.runAllTimersAsync();
    expect(await b).toBe("projekt");
  });
  it("Connect antwortet erst beim fünften Versuch → eigene Seite", async () => {
    vi.useFakeTimers();
    let n = 0;
    inConnect(() => ++n < 5 ? new Promise(() => {}) : Promise.resolve({ name: "project" }));
    const b = ermittleBereich();
    await vi.runAllTimersAsync();
    expect(await b).toBe("projekt");
  });
  it("ohne getHost → Seitenpanel, ohne zu warten", async () => {
    inConnect(undefined);
    expect(await ermittleBereich()).toBe("viewer");
  });
  it("Connect antwortet nie → Seitenpanel", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    inConnect(() => new Promise(() => {}));
    const b = ermittleBereich();
    await vi.runAllTimersAsync();
    expect(await b).toBe("viewer");
  });
});

describe("inEigenerProjektseite", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const seite = (ancestorOrigins?: string[]) => vi.stubGlobal("window", { location: { origin: "https://app", ancestorOrigins } });

  it("erkennt den Viewer, den die eigene Projektseite einbettet", () => {
    seite(["https://connect", "https://app", "https://connect"]);
    expect(inEigenerProjektseite()).toBe(true);
  });
  it("direkt in Connect oder ohne Angabe des Browsers: nein", () => {
    seite(["https://connect"]);
    expect(inEigenerProjektseite()).toBe(false);
    seite(undefined);
    expect(inEigenerProjektseite()).toBe(false);
  });
});
