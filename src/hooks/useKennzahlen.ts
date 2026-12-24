// useKennzahlen.ts — Kennzahlen für den Tab Abspielen samt Auswahl (⋮ → Kennzahlen). Die Auswahl gilt je Projekt in diesem
// Browser, darum geht sie auch ohne Schreibrecht. Gerechnet wird nur, solange der Tab sichtbar ist.
import { useMemo, useState } from "react";
import type { SimProjekt } from "../types";
import { nsKey } from "../types";
import { lsGetJson, lsSet } from "./lokalSpeicher";
import { LEERER_KALENDER } from "../components/kalenderHelpers";
import { LEERE_STAMMDATEN } from "../components/stammdatenHelpers";
import { kennzahlenBerechnen, kennzahlenWahl } from "../components/abspielKennzahlen";

export function useKennzahlen(sim: SimProjekt | null, projectId: string | null, sichtbar: boolean) {
  const key = nsKey("4d-abspielen-kennzahlen", projectId);
  // nur was vom Standard abweicht: id → an/aus
  const [gewaehlt, setGewaehlt] = useState<{ key: string; an: Record<string, boolean> }>(() => ({ key, an: lsGetJson(key, {}) }));
  if (gewaehlt.key !== key) setGewaehlt({ key, an: lsGetJson(key, {}) });

  // unsichtbar bleibt der letzte Stand stehen, damit nicht jede Änderung in anderen Tabs hier mitrechnet
  const aktuell = { tasks: sim?.tasks, stammdaten: sim?.stammdaten, kalender: sim?.kalender };
  const [stand, setStand] = useState(aktuell);
  if (sichtbar && (stand.tasks !== aktuell.tasks || stand.stammdaten !== aktuell.stammdaten || stand.kalender !== aktuell.kalender)) setStand(aktuell);
  const { tasks, stammdaten = LEERE_STAMMDATEN, kalender = LEERER_KALENDER } = stand;

  const wahl = useMemo(() => (tasks ? kennzahlenWahl(tasks, stammdaten) : []), [tasks, stammdaten]);
  const ids = wahl.filter(w => gewaehlt.an[w.id] ?? w.standard).map(w => w.id).join("\n");
  const daten = useMemo(() => (tasks && ids && sichtbar ? kennzahlenBerechnen(tasks, stammdaten, kalender, ids.split("\n")) : null),
    [tasks, stammdaten, kalender, ids, sichtbar]);
  const menue = wahl.map(w => {
    const an = gewaehlt.an[w.id] ?? w.standard;
    return {
      label: `${an ? "✓" : "\u2003"} ${w.label}`,
      title: `«${w.label}» unter dem Schieber ${an ? "ausblenden" : "einblenden"}`,
      onClick: () => { const neu = { ...gewaehlt.an, [w.id]: !an }; lsSet(key, JSON.stringify(neu)); setGewaehlt({ key, an: neu }); },
    };
  });
  return { daten, menue };
}
