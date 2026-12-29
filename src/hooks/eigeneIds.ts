// eigeneIds.ts — alle IDs, unter denen Trimble die angemeldete Person meldet (siehe Person in zugriff.ts), je E-Mail im
// Browser gemerkt: 3D-Viewer und Projektseite kennen so auch die ID des anderen, ohne auf Trimble zu warten.
import { lsGetJson, lsSet } from "./lokalSpeicher";

const KEY = "4d-eigene-ids";
type Ablage = Record<string, string[]>;

/** Zusammenführen ohne Doppelte und Leere, Reihenfolge bleibt */
export const eigeneIds = (vorne: (string | undefined)[], hinten: (string | undefined)[]): string[] =>
  [...new Set([...vorne, ...hinten])].filter((id): id is string => !!id);

export function idsLaden(email: string | null): string[] {
  const ids = email ? lsGetJson<Ablage>(KEY, {})?.[email.toLowerCase()] : undefined;
  return Array.isArray(ids) ? ids : [];
}

export function idsMerken(email: string | null, ids: string[]) {
  if (email) lsSet(KEY, JSON.stringify({ ...lsGetJson<Ablage>(KEY, {}), [email.toLowerCase()]: ids }));
}
