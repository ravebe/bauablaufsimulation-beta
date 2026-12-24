import { describe, expect, it } from "vitest";
import { auswahlZuGuids } from "./useModellAuswahl";

describe("auswahlZuGuids", () => {
  it("liest beide Formen, in denen der Viewer eine Auswahl meldet", () => {
    expect(auswahlZuGuids([{ modelId: "m", objectRuntimeIds: [1, 2] }, { modelId: "n", objects: [{ id: 3 }, 4] }])).toEqual(["m:::1", "m:::2", "n:::3", "n:::4"]);
  });
  it("nichts markiert oder keine brauchbare Antwort", () => {
    expect(auswahlZuGuids([])).toEqual([]);
    expect(auswahlZuGuids(undefined)).toEqual([]);
  });
});
