import { describe, it, expect } from "vitest";
import { explorerBaum } from "./tc-datei.js";

const warte = (ms, signal) => new Promise((ok, nein) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); nein(new Error("abgebrochen")); });
});
const ordner = (id) => ({ id, name: id, type: "FOLDER" });
const datei = (id) => ({ id, name: `${id}.ifc`, type: "FILE", versionId: "v" });
/** baum: Ordner-ID → Inhalt; langsam: Ordner, die nie rechtzeitig antworten */
const aufrufMit = (baum, langsam = []) => async (_r, pfad, _a, init) => {
  if (pfad.startsWith("projects/")) return { region: "europe", json: { rootId: "r" } };
  const id = pfad.split("/")[1];
  await warte(langsam.includes(id) ? 60000 : 1, init?.signal);
  return { region: "europe", json: baum[id] ?? [] };
};

describe("explorerBaum", () => {
  it("nur Ordner mit Modellen, vollständig", async () => {
    const r = await explorerBaum(["europe"], "P", "Bearer x", { aufruf: aufrufMit({ r: [ordner("a"), ordner("leer")], a: [ordner("b")], b: [datei("m")] }) });
    expect(r.unvollstaendig).toBe(false);
    expect(r.eintraege.map(e => e.id).sort()).toEqual(["a", "b", "m"]);
  });
  it("Zeitbudget abgelaufen: liefert, was gelesen ist, statt gar nichts", async () => {
    const start = Date.now();
    const r = await explorerBaum(["europe"], "P", "Bearer x", { budgetMs: 200, aufruf: aufrufMit({ r: [ordner("zaeh"), datei("m")] }, ["zaeh"]) });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(r.unvollstaendig).toBe(true);
    expect(r.eintraege.map(e => e.id)).toEqual(["m"]);
  });
});
