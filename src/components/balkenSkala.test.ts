import { describe, it, expect } from "vitest";
import { skalaGrenze } from "./balkenSkala";

describe("Skala der Balkendiagramme bei Ausreissern", () => {
  it("begrenzt auf die übrigen Werte, wenn einer alle weit überragt", () => {
    expect(skalaGrenze([20, 900, 35, 40, 12])).toBeCloseTo(46);
    expect(skalaGrenze([900, 800, 35, 40, 12, 9, 8, 7])).toBeCloseTo(46); // zwei von acht
  });
  it("lässt die volle Skala bei normaler Verteilung, wenigen oder leeren Kategorien", () => {
    expect(skalaGrenze([100, 60, 35, 20, 12])).toBeNull();
    expect(skalaGrenze([900, 20, 10])).toBeNull();
    expect(skalaGrenze([900, 800, 700, 20, 10])).toBeNull(); // kein einzelner Ausreisser
    expect(skalaGrenze([])).toBeNull();
    expect(skalaGrenze([50, 0, 0, 0, 0])).toBeNull();
  });
});
