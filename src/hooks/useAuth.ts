// useAuth.ts — angemeldeter Trimble-Connect-Benutzer. Ohne person gilt niemand als Ersteller: alles
// schreibgeschützt, Löschen/Bearbeiten ausgeblendet. getUser() kann (wie getAccessToken) mit "Operation
// timed out" scheitern oder hängen, solange der Viewer ein Modell lädt — daher Zeitlimit + Wiederholung.
import { useEffect, useState } from "react";
import type { ApiInstance } from "./useApi";
import { mitTimeout, mitWiederholung } from "./mitTimeout";
import { gleicheEmail, type Person } from "../zugriff";
import { eigeneIds, idsLaden, idsMerken } from "./eigeneIds";

export interface Auth {
  /** null = noch nicht ermittelt; ids[0] ist die ID für neue Simulationen */
  person: Person | null;
  userName: string;
  userEmail: string | null;
  /** Benutzer endgültig nicht ermittelt (nach allen Versuchen) */
  userFehler: string | null;
  erneutVersuchen: () => void;
}

const VERSUCHE = 6;

export function useAuth(api: ApiInstance | null): Auth {
  const [person, setPerson] = useState<Person | null>(null);
  const [userName, setUserName] = useState("");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userFehler, setUserFehler] = useState<string | null>(null);
  const [versuch, setVersuch] = useState(0);

  useEffect(() => {
    if (!api) return;
    let abgebrochen = false;
    mitWiederholung(async () => {
      if (abgebrochen) return null;
      const user = await mitTimeout(api.user.getUser(), 8000, "Benutzer-Abfrage");
      if (!user?.id) throw new Error("keine Benutzer-ID erhalten");
      return user;
    }, {
      versuche: VERSUCHE, pauseMs: 3000,
      onFehler: (e, v) => console.warn(`[Auth] Benutzer nicht ermittelt (Versuch ${v}/${VERSUCHE}):`, e instanceof Error ? e.message : e),
    }).then(user => {
      if (abgebrochen || !user?.id) return;
      const email = user.email ?? null;
      let ids = eigeneIds(idsLaden(email), [user.id]);
      setPerson({ ids, email });
      // Weitere IDs derselben Person nachladen (siehe Person in zugriff.ts): die der Mitgliederliste zuerst, sie gilt überall
      const ergaenzen = (vorne: (string | undefined)[], hinten: (string | undefined)[]) => {
        const neu = eigeneIds(vorne, [...ids, ...hinten]);
        if (abgebrochen || neu.join() === ids.join()) return;
        ids = neu;
        idsMerken(email, ids);
        setPerson({ ids, email });
      };
      if (email) {
        const nochmals = { versuche: VERSUCHE, pauseMs: 3000 };
        mitWiederholung(async () => {
          if (abgebrochen || !api.project.getMembers) return;
          const liste = await mitTimeout(api.project.getMembers(), 20000, "Mitglieder");
          ergaenzen([liste.find(m => m.status !== "REMOVED" && gleicheEmail(m.email, email))?.id], []);
        }, nochmals).catch(e => console.warn("[Auth] Mitglieder-ID nicht ermittelt:", e instanceof Error ? e.message : e));
        mitWiederholung(async () => {
          if (abgebrochen || !api.viewerUser) return;
          const imViewer = await mitTimeout(api.viewerUser.getUser(), 8000, "Benutzer im 3D-Viewer");
          if (gleicheEmail(imViewer?.email, email)) ergaenzen([], [imViewer?.id]);
        }, nochmals).catch(e => console.warn("[Auth] Viewer-ID nicht ermittelt:", e instanceof Error ? e.message : e));
      }
      setUserEmail(user.email ?? null);
      const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
      setUserName(name || user.email || "Kollege");
      setUserFehler(null);
      console.log("[Auth] User:", user.id, user.email);
    }).catch(e => {
      if (!abgebrochen) setUserFehler(e instanceof Error ? e.message : String(e));
    });
    return () => { abgebrochen = true; };
  }, [api, versuch]);

  return { person, userName, userEmail, userFehler, erneutVersuchen: () => { setUserFehler(null); setVersuch(v => v + 1); } };
}
