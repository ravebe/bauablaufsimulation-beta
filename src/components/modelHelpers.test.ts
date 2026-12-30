import { describe, it, expect } from "vitest";
import { istBauteilKlasse, istBehaelterKlasse, zaehleBauteile } from "./modelHelpers";
import type { ApiInstance } from "../hooks/useApi";

describe("istBauteilKlasse", () => {
  it("physische Bauteile zählen", () => {
    for (const k of ["IfcWall", "IFCWALLSTANDARDCASE", "IfcSlab", "IfcColumn", "IfcBeam", "IfcBuildingElementProxy", "IfcReinforcingBar", "IfcElementAssembly"]) {
      expect(istBauteilKlasse(k), k).toBe(true);
    }
  });
  it("Struktur, Räume, Öffnungen, Raster, Beschriftungen zählen nicht", () => {
    for (const k of ["IfcProject", "IfcSite", "IfcBuilding", "IFCBUILDINGSTOREY", "IfcSpace", "IfcOpeningElement",
      "IfcOpeningStandardCase", "IfcGrid", "IfcGridAxis", "IfcAnnotation", "IfcVirtualElement", "IfcZone"]) {
      expect(istBauteilKlasse(k), k).toBe(false);
    }
  });
  it("unbekannt/leer → zählt (lieber zeigen als verstecken)", () => {
    expect(istBauteilKlasse(undefined)).toBe(true);
    expect(istBauteilKlasse("")).toBe(true);
  });
});

describe("istBehaelterKlasse", () => {
  it("Baugruppen sind Behälter, Einzelteile nicht", () => {
    expect(istBehaelterKlasse("IFCELEMENTASSEMBLY")).toBe(true);
    expect(istBehaelterKlasse("IfcElementAssembly")).toBe(true);
    expect(istBehaelterKlasse("IfcWall")).toBe(false);
    expect(istBehaelterKlasse(undefined)).toBe(false);
  });
});

describe("zaehleBauteile", () => {
  const viewer = (zustand: Record<string, string>, haengt: Set<string>, ohneWerte = new Set<string>()) => ({ viewer: {
    getModels: async () => Object.entries(zustand).map(([id, state]) => ({ id, state })),
    getObjects: async (a: { modelObjectIds: { modelId: string }[] }) => [{ objectRuntimeIds: a.modelObjectIds[0].modelId.startsWith("eg") ? [1, 2, 3] : [1, 2] }],
    getObjectProperties: (mid: string, ids: number[]) => haengt.has(mid) ? new Promise(() => {})
      : Promise.resolve(ohneWerte.has(mid) ? [] : ids.map(id => ({ id, class: "IfcWall" }))),
  } }) as unknown as ApiInstance;

  it("lässt ein ladendes Modell aus und zählt es danach mit", async () => {
    const zustand = { eg1: "loaded", da1: "loading" }, api = viewer(zustand, new Set(["da1"]));
    expect(await zaehleBauteile(api, "s1", ["eg1", "da1"], new Set(), 50)).toEqual({ guids: ["eg1:::1", "eg1:::2", "eg1:::3"], fehlt: true });
    expect(await zaehleBauteile(viewer({ eg1: "loaded", da1: "loaded" }, new Set()), "s1", ["eg1", "da1"], new Set(), 50)).toMatchObject({ fehlt: false, guids: { length: 5 } });
  });
  it("bleibt an einer Anfrage ohne Antwort nicht hängen", async () => {
    const zustand = { eg2: "loaded", da2: "loaded" }, haengt = new Set(["da2"]), api = viewer(zustand, haengt);
    expect(await zaehleBauteile(api, "s2", ["da2", "eg2"], new Set(), 50)).toMatchObject({ fehlt: true, guids: { length: 3 } });
    haengt.clear();
    expect(await zaehleBauteile(api, "s2", ["da2", "eg2"], new Set(), 50)).toMatchObject({ fehlt: false, guids: { length: 5 } });
  });
  it("merkt sich ein Modell ohne Eigenschaften nicht als leer", async () => {
    const ohne = new Set(["da3"]), api = viewer({ da3: "loaded" }, new Set(), ohne);
    expect(await zaehleBauteile(api, "s3", ["da3"], new Set(), 50)).toEqual({ guids: [], fehlt: true });
    ohne.clear();
    expect(await zaehleBauteile(api, "s3", ["da3"], new Set(), 50)).toMatchObject({ fehlt: false, guids: { length: 2 } });
  });
});
