import { describe, expect, it } from "vitest";
import { insBild } from "./verbindung";

describe("insBild", () => {
  it("richtet die Kamera erst aus, wenn alle Modelle geladen sind", async () => {
    let abfragen = 0;
    const kamera: unknown[] = [];
    const viewer = { viewer: { getModels: async () => [{ id: "a", state: "loaded" }, { id: "b", state: ++abfragen < 3 ? "loading" : "loaded" }], setCamera: async (z: unknown) => { kamera.push([abfragen, z]); } } };
    await insBild(viewer as never, ["a", "b"], 0);
    expect(kamera).toEqual([[3, { modelObjectIds: [{ modelId: "a" }, { modelId: "b" }] }]]);
  });
});
