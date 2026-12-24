import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SimProjekt, Task } from "../types";
import type { Stammdaten } from "./stammdatenHelpers";
import PlausiHinweis from "./PlausiHinweis";

const stammdaten = { gewerke: [{ key: "schalung", label: "Schalung", einheit: "m²", raten: [{ kuerzel: "FU", bezeichnung: "Fundamentschalung", chfProEinheit: 55 }] }] } as unknown as Stammdaten;
const sim = (schalung: number, quelle?: "manuell"): SimProjekt => ({ id: "s", name: "s", stammdaten, tasks: [{ id: "f", name: "Fundament", start: "2026-01-05", end: "2026-01-06",
  typ: "neubau", objektGuids: ["a"], bauteilKuerzel: "FU", mengen: { schalung }, mengenQuelle: quelle && { schalung: quelle } } as Task] }) as unknown as SimProjekt;

describe("PlausiHinweis", () => {
  it("mm² statt m²: Hinweis mit Knopf", () => {
    const html = renderToStaticMarkup(<PlausiHinweis sim={sim(40e6)} updateSim={() => {}} />);
    expect(html).toContain("Fundamentschalung");
    expect(html).toContain("Mengen korrigieren</button>");
    expect(html).not.toContain("von Hand gesetzt");
  });
  it("nennt von Hand gesetzte Werte, die der Knopf ersetzt", () => {
    expect(renderToStaticMarkup(<PlausiHinweis sim={sim(40e6, "manuell")} updateSim={() => {}} />)).toContain("1 Wert von Hand gesetzt");
  });
  it("ohne Schreibrecht kein Knopf, bei richtigen Mengen kein Hinweis", () => {
    expect(renderToStaticMarkup(<PlausiHinweis sim={sim(40e6)} />)).not.toContain("<button");
    expect(renderToStaticMarkup(<PlausiHinweis sim={sim(40)} updateSim={() => {}} />)).toBe("");
  });
});
