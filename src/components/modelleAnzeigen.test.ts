import { describe, it, expect } from "vitest";
import type { ApiInstance } from "../hooks/useApi";
import { zeigeNurModelle } from "./modelleAnzeigen";

const pause = async () => {};
/** Viewer mit Modellen; toggleModelGeht = false: Entladen klappt nur über die Version */
function viewer(geladen: string[], { toggleModelGeht = true, entladbar = true } = {}) {
  const state = new Map([["mpk", "unloaded"], ["baugrube", "unloaded"], ["neu", "unloaded"], ...geladen.map(id => [id, "loaded"] as [string, string])]);
  const zoom: boolean[] = [];
  const setze = (id: string, an: boolean) => { if (an || entladbar) state.set(id, an ? "loaded" : "unloaded"); };
  const api = { viewer: {
    getModels: async () => [...state].map(([id, s]) => ({ id, name: id, versionId: "v", state: s })),
    toggleModel: async (id: string, an: boolean) => { if (toggleModelGeht) setze(id, an); },
    toggleModelVersion: async (m: { id: string } | { id: string }[], an: boolean, fit: boolean) => { for (const x of [m].flat()) setze(x.id, an); if (an) zoom.push(fit); },
  } } as unknown as ApiInstance;
  return { api, zoom, offen: () => [...state].filter(([, s]) => s === "loaded").map(([id]) => id) };
}

describe("zeigeNurModelle", () => {
  it("andere Modelle verschwinden, das gewählte ist geladen", async () => {
    const v = viewer(["mpk", "baugrube"]);
    await zeigeNurModelle(v.api, [{ id: "neu" }], { zoomen: true, pause });
    expect(v.offen()).toEqual(["neu"]);
    expect(v.zoom).toEqual([true]);
  });
  it("entlädt über die Version, wenn toggleModel nichts bewirkt", async () => {
    const v = viewer(["mpk"], { toggleModelGeht: false });
    await zeigeNurModelle(v.api, [{ id: "neu" }], { pause });
    expect(v.offen()).toEqual(["neu"]);
  });
  it("meldet, wenn ein anderes Modell sichtbar bleibt", async () => {
    const v = viewer(["mpk"], { entladbar: false });
    await expect(zeigeNurModelle(v.api, [{ id: "neu" }], { pause })).rejects.toThrow("nicht ausblenden");
  });
  it("ohne ladbare Modelle bleibt der Viewer unverändert", async () => {
    const v = viewer(["mpk"]);
    await zeigeNurModelle(v.api, [{ id: "model-0" }], { pause });
    expect(v.offen()).toEqual(["mpk"]);
  });
  it("ein neuerer Aufruf gewinnt", async () => {
    const v = viewer(["mpk"]);
    await Promise.all([zeigeNurModelle(v.api, [{ id: "neu" }], { pause }), zeigeNurModelle(v.api, [{ id: "baugrube" }], { pause })]);
    expect(v.offen()).toEqual(["baugrube"]);
  });
});
