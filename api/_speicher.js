// api/_speicher.js — trennt den Cloud-Speicher der Dev-App (Branch-Deployments bei Vercel) von der
// produktiven App. Beide nutzen dieselbe Redis-Datenbank; ohne Trennung würde die Dev-App in dieselben
// Simulationen schreiben. Produktion behält die bisherigen Schlüssel, alles andere bekommt "dev-" davor.
// Neben VERCEL_ENV zählt auch die Adresse ("…-git-<branch>-…"), falls die Variable einmal fehlt.
export const istDev = (req) =>
  process.env.VERCEL_ENV === "preview" || String(req.headers?.host || "").includes("-git-");

/** Schlüssel-Präfix; meldet den verwendeten Speicher im Header X-Speicher */
export function speicherPraefix(req, res) {
  const dev = istDev(req);
  res.setHeader("X-Speicher", dev ? "dev" : "prod");
  return dev ? "dev-" : "";
}
