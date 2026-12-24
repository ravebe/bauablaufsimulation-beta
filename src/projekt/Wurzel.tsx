// Wurzel.tsx — Seitenpanel im 3D-Viewer oder Projekt-App (linke Navigation in Connect, public/manifest-dev-projekt.json)
import { lazy, Suspense } from "react";
import App from "../App";
import "./projekt.css";

const ProjektApp = lazy(() => import("./ProjektApp"));
const IST_PROJEKT_APP = location.pathname.startsWith("/projekt");

export default function Wurzel() {
  return IST_PROJEKT_APP ? <Suspense fallback={<p className="projekt-start">Wird geladen…</p>}><ProjektApp /></Suspense> : <App />;
}
