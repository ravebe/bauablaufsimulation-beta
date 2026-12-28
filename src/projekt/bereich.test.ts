import { afterEach, describe, expect, it, vi } from "vitest";
import { ermittleBereich } from "./bereich";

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
  it("Connect antwortet nie → Seitenpanel", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    inConnect(() => new Promise(() => {}));
    const b = ermittleBereich();
    await vi.runAllTimersAsync();
    expect(await b).toBe("viewer");
  });
});
