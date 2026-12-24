import { describe, expect, it } from "vitest";
import { folgeScroll } from "./listenScroll";

describe("folgeScroll", () => {
  const zeile = (i: number) => ({ oben: i * 20, unten: i * 20 + 20 });
  it("bleibt stehen, solange ein laufender Task sichtbar ist", () => {
    expect(folgeScroll(100, 300, [zeile(2), zeile(8)])).toBe(100);
  });
  it("springt sonst zum ersten laufenden Task", () => {
    expect(folgeScroll(0, 300, [zeile(50), zeile(60)])).toBe(900);
    expect(folgeScroll(900, 300, [zeile(2)])).toBe(0);
  });
  it("nichts läuft oder Tab nicht sichtbar", () => {
    expect(folgeScroll(40, 300, [])).toBe(40);
    expect(folgeScroll(40, 0, [zeile(50)])).toBe(40);
  });
});
