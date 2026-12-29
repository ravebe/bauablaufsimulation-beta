import { describe, it, expect } from "vitest";
import { eigeneIds } from "./eigeneIds";

describe("eigeneIds", () => {
  it("Mitglieder-ID kommt nach vorne, nichts doppelt, Leeres fällt weg", () => {
    expect(eigeneIds(["mitglied"], ["viewer", "mitglied", undefined])).toEqual(["mitglied", "viewer"]);
    expect(eigeneIds([undefined], ["viewer"])).toEqual(["viewer"]);
  });
});
