// Wurzel.tsx — eine Extension für beide Bereiche von Connect (extensionType in public/manifest-dev.json): im 3D-Viewer das
// Seitenpanel, im Projekt (linke Navigation) die eigene Seite mit eingebettetem Viewer. Welcher Bereich es ist, sagt Connect.
import { lazy, Suspense, useEffect, useState } from "react";
import App from "../App";
import { ermittleBereich, inEigenerProjektseite, type Bereich } from "./bereich";
import "./projekt.css";

const ProjektApp = lazy(() => import("./ProjektApp"));
const LADEN = <p className="projekt-start">Wird geladen…</p>;

export default function Wurzel() {
  const [bereich, setBereich] = useState<Bereich | null>(null);
  const [doppelt] = useState(inEigenerProjektseite);
  useEffect(() => {
    if (doppelt) return;
    let da = true;
    ermittleBereich().then(b => { if (da) setBereich(b); });
    return () => { da = false; };
  }, [doppelt]);
  if (doppelt) return <p className="projekt-start">4D Bauablauf ist auf dieser Seite schon offen: Liste links, Gantt unter dem Modell.</p>;
  if (!bereich) return LADEN;
  return bereich === "projekt" ? <Suspense fallback={LADEN}><ProjektApp /></Suspense> : <App />;
}
