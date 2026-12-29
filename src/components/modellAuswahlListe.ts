// modellAuswahlListe.ts — Modellauswahl (Tab Projekte) aus dem Ordnerbaum des Explorers zusammenstellen.
import type { SimModell } from "../types";
import { modellPfade, type TcExplorerEintrag } from "../hooks/tcDateien";

/** ausViewer: Modelle aus dem Viewer, um einen unvollständigen Baum zu ergänzen (sonst leer).
 *  Modelle ohne bekannten Ordner und zugewiesene, die es nicht mehr gibt, stehen im Stammordner. */
export function auswahlAusBaum(baum: { rootId: string; eintraege: TcExplorerEintrag[] }, ausViewer: SimModell[], zugewiesen: SimModell[]) {
  const pfade = modellPfade(baum.rootId, baum.eintraege);
  const imBaum: SimModell[] = baum.eintraege.filter(e => e.typ === "modell")
    .map(e => ({ id: e.id, name: e.name, versionId: e.versionId, pfad: pfade.get(e.id) }));
  const bekannt = new Set(imBaum.map(m => m.id));
  const ohneOrdner = ausViewer.filter(m => !bekannt.has(m.id));
  ohneOrdner.forEach(m => bekannt.add(m.id));
  const fehlend = zugewiesen.filter(m => !bekannt.has(m.id));
  const imStamm = (m: SimModell, name: string): TcExplorerEintrag => ({ typ: "modell", id: m.id, name, parentId: baum.rootId });
  return {
    alle: [...imBaum, ...ohneOrdner, ...fehlend],
    eintraege: [...baum.eintraege, ...ohneOrdner.map(m => imStamm(m, m.name)), ...fehlend.map(m => imStamm(m, `${m.name} (nicht im Explorer gefunden)`))],
  };
}
