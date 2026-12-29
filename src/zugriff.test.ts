import { describe, it, expect } from "vitest";
import { zugriffFuer, darfBearbeiten, istSichtbar, darfRechteVerwalten, mitBearbeitungGeteilt } from "./zugriff";
import type { Zugriff } from "./types";

const sim = (erstellerId: string | undefined, zugriff?: Record<string, Zugriff>, erstellerEmail?: string) => ({ erstellerId, erstellerEmail, zugriff });
const p = (...ids: string[]) => ({ ids });

describe("zugriffFuer", () => {
  it("Ersteller → edit, der Standard schränkt nicht ein, nur ein eigener Eintrag von Hand", () => {
    expect(zugriffFuer(sim("u1"), p("u1"))).toBe("edit");
    expect(zugriffFuer(sim("u1", { __default__: "read" }), p("u1"))).toBe("edit");
    expect(zugriffFuer(sim("u1", { u1: "read" }), p("u1"))).toBe("read");
    expect(darfRechteVerwalten(sim("u1", { u1: "none" }), p("u1"), false)).toBe(true); // kann es selbst zurückstellen
  });
  it("dieselbe Person mit anderer ID im 3D-Viewer: Ersteller und eigener Eintrag gelten trotzdem", () => {
    const imViewer = p("mitglied", "viewer");
    expect(zugriffFuer(sim("mitglied"), p("viewer"))).toBe("read"); // so war der Fehler
    expect(zugriffFuer(sim("mitglied"), imViewer)).toBe("edit");
    expect(zugriffFuer(sim("viewer"), imViewer)).toBe("edit");
    expect(zugriffFuer(sim("x", { mitglied: "edit" }), imViewer)).toBe("edit");
  });
  it("Ersteller über die E-Mail, fremde oder fehlende E-Mail zählt nicht", () => {
    const s = sim("a", undefined, "Rave@firma.ch");
    expect(zugriffFuer(s, { ids: ["b"], email: "rave@firma.ch" })).toBe("edit");
    expect(zugriffFuer(s, { ids: ["b"], email: "andere@firma.ch" })).toBe("read");
    expect(zugriffFuer(sim("a"), { ids: ["b"], email: null })).toBe("read");
  });
  it("individueller Eintrag vor Standard", () => {
    expect(zugriffFuer(sim("x", { __default__: "read", u2: "edit" }), p("u2"))).toBe("edit");
    expect(zugriffFuer(sim("x", { __default__: "edit", u2: "none" }), p("u2"))).toBe("none");
  });
  it("ohne Eintrag → Standard, ohne Standard → read", () => {
    expect(zugriffFuer(sim("x", { __default__: "edit" }), p("u2"))).toBe("edit");
    expect(zugriffFuer(sim("x"), p("u2"))).toBe("read");
  });
  it("Benutzer unbekannt → read; keine Sim → read", () => {
    expect(zugriffFuer(sim("x", { __default__: "edit" }), null)).toBe("read");
    expect(zugriffFuer(null, p("u1"))).toBe("read");
  });
});

describe("abgeleitete Regeln", () => {
  it("darfBearbeiten nur bei edit", () => {
    expect(darfBearbeiten(sim("x", { u2: "edit" }), p("u2"))).toBe(true);
    expect(darfBearbeiten(sim("x", { u2: "read" }), p("u2"))).toBe(false);
  });
  it("istSichtbar: none blendet aus, unbekannter Benutzer sieht alles, Ersteller immer", () => {
    expect(istSichtbar(sim("x", { u2: "none" }), p("u2"))).toBe(false);
    expect(istSichtbar(sim("x", { __default__: "none" }), null)).toBe(true);
    expect(istSichtbar(sim("u1", { __default__: "none" }), p("u1"))).toBe(true);
  });
  it("Rechte verwalten: Admin oder Ersteller, nicht blosser Bearbeiter", () => {
    expect(darfRechteVerwalten(sim("u1"), p("u1"), false)).toBe(true);
    expect(darfRechteVerwalten(sim("x", { u2: "edit" }), p("u2"), false)).toBe(false);
    expect(darfRechteVerwalten(sim("x"), p("u2"), true)).toBe(true);
    expect(darfRechteVerwalten(null, p("u2"), true)).toBe(false);
  });
  it("mitBearbeitungGeteilt: anderer Bearbeiter, Standard edit oder anderer Ersteller", () => {
    expect(mitBearbeitungGeteilt(sim("u1"), p("u1"))).toBe(false);
    expect(mitBearbeitungGeteilt(sim("u1", { u2: "edit" }), p("u1"))).toBe(true);
    expect(mitBearbeitungGeteilt(sim("u1", { __default__: "edit" }), p("u1"))).toBe(true);
    expect(mitBearbeitungGeteilt(sim("u1", { u2: "edit" }), p("u2"))).toBe(true); // Ersteller u1 kann auch
  });
});
