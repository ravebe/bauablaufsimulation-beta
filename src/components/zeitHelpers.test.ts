import { describe, it, expect } from "vitest";
import { minZuZeit } from "./zeitHelpers";

describe("minZuZeit", () => {
  it("rundet auf ganze Minuten, ohne «11:60»", () => {
    expect(minZuZeit(719.6)).toBe("12:00");
    expect(minZuZeit(450)).toBe("07:30");
    expect(minZuZeit(1320.4)).toBe("22:00");
  });
});
