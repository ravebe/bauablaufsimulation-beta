import { describe, it, expect } from "vitest";
import { auswahlAusBaum } from "./modellAuswahlListe";

const baum = { rootId: "r", eintraege: [
  { typ: "ordner" as const, id: "o", name: "Rohbau", parentId: "r" },
  { typ: "modell" as const, id: "a", name: "A.ifc", parentId: "o", versionId: "v1" },
] };
const m = (id: string) => ({ id, name: `${id}.ifc`, versionId: "v" });

describe("auswahlAusBaum", () => {
  it("vollständiger Baum: Modelle mit Pfad, zugewiesenes ohne Datei bleibt abwählbar", () => {
    const r = auswahlAusBaum(baum, [], [m("a"), m("weg")]);
    expect(r.alle.map(x => x.id)).toEqual(["a", "weg"]);
    expect(r.alle[0].versionId).toBe("v1");
    expect(r.eintraege.at(-1)?.name).toContain("nicht im Explorer gefunden");
  });
  it("unvollständiger Baum: fehlende Modelle aus dem Viewer ergänzt, nichts doppelt", () => {
    const r = auswahlAusBaum(baum, [m("a"), m("b")], [m("b")]);
    expect(r.alle.map(x => x.id)).toEqual(["a", "b"]);
    expect(r.eintraege.filter(e => e.id === "b")).toEqual([{ typ: "modell", id: "b", name: "b.ifc", parentId: "r" }]);
  });
});
