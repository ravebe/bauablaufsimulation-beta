// useUndo.ts — alle Änderungen an den Simulationen laufen über aendereSims (bzw. setSimsMitUndo mit der
// Signatur von setState, für Komponenten wie TabProjekte) → jede Benutzeraktion ist rückgängig machbar,
// letzte 15 Schritte je Sitzung. Laden/Konflikt-Auflösung (useCloudSync) setzen den Stand direkt und
// leeren den Verlauf — sonst würde "Rückgängig" den Cloud-Stand durch einen älteren lokalen ersetzen.
// Logik in undoVerlauf.ts. Ist bei einer Simulation «Automatisch nachführen» an, wird sie im selben Schritt nachgeführt.
import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { SimProjekt } from "../types";
import { LEERER_VERLAUF, aufzeichnen, gleicherStand, rueckgaengig, wiederholen } from "./undoVerlauf";
import type { Verlauf } from "./undoVerlauf";
import { simNachfuehren } from "../components/nachfuehren";
import { simRegelnAnwenden } from "../components/ablaufRegeln";
import { istMitnehmen } from "../components/istStand";

export function useUndo(sims: SimProjekt[], setSims: Dispatch<SetStateAction<SimProjekt[]>>, userName: string) {
  const verlauf = useRef<Verlauf>(LEERER_VERLAUF);
  // Aktueller Stand auch zwischen zwei Renderings (mehrere Änderungen im selben Klick bauen aufeinander auf)
  const aktuell = useRef(sims);
  useEffect(() => { aktuell.current = sims; }, [sims]);
  // Stapel-Längen als echter State, damit die Undo-/Redo-Buttons korrekt neu rendern
  const [undoLen, setUndoLen] = useState(0);
  const [redoLen, setRedoLen] = useState(0);
  const anzeigen = () => { setUndoLen(verlauf.current.undo.length); setRedoLen(verlauf.current.redo.length); };

  function aendereSims(fn: (prev: SimProjekt[]) => SimProjekt[], aktion?: string) {
    const vorher = aktuell.current;
    // Ablaufregeln (ablaufRegeln.ts) neu anwenden und «Automatisch nachführen» (nachfuehren.ts): geänderte Simulationen gleich
    // neu optimieren — im selben Schritt wie die Änderung
    const nachher = fn(vorher).map(s => vorher.includes(s) ? s
      : simNachfuehren(simRegelnAnwenden(istMitnehmen(vorher.find(v => v.id === s.id)?.tasks ?? [], s))));
    if (gleicherStand(vorher, nachher)) return;
    verlauf.current = aufzeichnen(verlauf.current, vorher, aktion);
    aktuell.current = nachher;
    setSims(nachher);
    anzeigen();
  }

  /** Drop-in für setSims (gleiche Signatur), aber mit Rückgängig */
  const setSimsMitUndo: Dispatch<SetStateAction<SimProjekt[]>> = action =>
    aendereSims(prev => (typeof action === "function" ? action(prev) : action));

  /** aktion: gleiche Kennung für alle Änderungen, die zusammen EIN Rückgängig-Schritt sein sollen (z.B. ein Zug am Balken) */
  function updateSim(updated: SimProjekt, aktion?: string) {
    const gestempelt = { ...updated, geaendertAm: new Date().toISOString(), geaendertVon: userName || undefined };
    aendereSims(prev => prev.map(s => (s.id === updated.id ? gestempelt : s)), aktion);
  }

  function undo() {
    const r = rueckgaengig(verlauf.current, aktuell.current);
    if (!r) return;
    verlauf.current = r.verlauf; aktuell.current = r.stand;
    setSims(r.stand); anzeigen();
  }

  function redo() {
    const r = wiederholen(verlauf.current, aktuell.current);
    if (!r) return;
    verlauf.current = r.verlauf; aktuell.current = r.stand;
    setSims(r.stand); anzeigen();
  }

  function verlaufLeeren() {
    verlauf.current = LEERER_VERLAUF;
    anzeigen();
  }

  return { updateSim, aendereSims, setSimsMitUndo, undo, redo, undoLen, redoLen, verlaufLeeren };
}
