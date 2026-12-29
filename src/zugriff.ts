// zugriff.ts — die EINE Stelle für die Zugriffsregeln je Simulation (vorher dreifach in App.tsx,
// TabProjekte.tsx und ZugriffskontrollManager.tsx, jeweils leicht anders formuliert).
//   eigener Eintrag (im Zugriffskontrollmanager von Hand gesetzt) → gilt, auch für den Ersteller
//   Ersteller        → "edit"; der Standardzugriff schränkt den Ersteller nicht ein
//   sonst            → Standard ("__default__"), sonst "read"
//   Benutzer unbekannt (noch nicht geladen) → "read", aber sichtbar
// Rechte verwalten dürfen Ersteller und Admins (Admin-Erkennung siehe ZugriffskontrollManager.tsx).
import type { SimProjekt, Zugriff } from "./types";

export const STANDARD_ZUGRIFF_KEY = "__default__";

/** Eine angemeldete Person. Trimble meldet dieselbe Person je nach Ort mit verschiedenen IDs: im 3D-Viewer liefert
 *  user.getUser() eine andere als auf der Projektseite und in der Mitgliederliste. Darum alle bekannten IDs + E-Mail. */
export interface Person { ids: readonly string[]; email?: string | null }

type SimZugriff = Pick<SimProjekt, "erstellerId" | "erstellerEmail" | "zugriff">;

export const gleicheEmail = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function istErsteller(sim: SimZugriff | null | undefined, person: Person | null | undefined): boolean {
  if (!sim || !person) return false;
  return (!!sim.erstellerId && person.ids.includes(sim.erstellerId)) || gleicheEmail(sim.erstellerEmail, person.email);
}

export function zugriffFuer(sim: SimZugriff | null | undefined, person: Person | null | undefined): Zugriff {
  if (!sim || !person) return "read";
  const eigener = person.ids.map(id => sim.zugriff?.[id]).find(z => z !== undefined);
  if (eigener) return eigener;
  if (istErsteller(sim, person)) return "edit";
  return sim.zugriff?.[STANDARD_ZUGRIFF_KEY] ?? "read";
}

export function darfBearbeiten(sim: SimZugriff | null | undefined, person: Person | null | undefined): boolean {
  return zugriffFuer(sim, person) === "edit";
}

/** "none" blendet die Simulation aus — solange der Benutzer unbekannt ist, bleibt alles sichtbar */
export function istSichtbar(sim: SimZugriff, person: Person | null | undefined): boolean {
  return !person || zugriffFuer(sim, person) !== "none";
}

export function darfRechteVerwalten(sim: SimZugriff | null | undefined, person: Person | null | undefined, istAdmin: boolean): boolean {
  return !!sim && (istAdmin || istErsteller(sim, person));
}

/** Kann ausser mir noch jemand bearbeiten? (dann lohnt die Anwesenheitsanzeige) */
export function mitBearbeitungGeteilt(sim: SimZugriff, person: Person | null | undefined): boolean {
  const z = sim.zugriff ?? {};
  if (z[STANDARD_ZUGRIFF_KEY] === "edit") return true;
  if (sim.erstellerId && !istErsteller(sim, person)) return true; // der Ersteller kann in der Regel auch bearbeiten
  return Object.entries(z).some(([uid, zz]) => uid !== STANDARD_ZUGRIFF_KEY && !person?.ids.includes(uid) && zz === "edit");
}
