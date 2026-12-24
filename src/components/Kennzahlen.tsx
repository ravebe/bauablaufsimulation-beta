// Kennzahlen.tsx — Felder unter dem Schieber im Tab Abspielen (Mengen, Personal, Ertrag). Die Werte schreibt zeige(position)
// direkt ins DOM, weil React-Rendern je Tag die Gantt-Nadel stocken lässt. Alle Wege (Abspielen, Schieber, Klick) laufen darüber.
import { useLayoutEffect, useRef } from "react";
import type { Kennzahlen as Daten } from "./abspielKennzahlen";
import { ERTRAG, indexAnPosition, kennzahlText, PERSONAL, restText } from "./abspielKennzahlen";

interface Props {
  daten: Daten;
  minDate: Date;
  /** aktuelle Position des Schiebers in Tagen ab minDate, beim Abspielen fliessend */
  tagRef: React.RefObject<number>;
  /** wird gesetzt: Werte für eine Position anzeigen */
  zeigeRef: React.RefObject<((position: number) => void) | null>;
}

export default function Kennzahlen({ daten, minDate, tagRef, zeigeRef }: Props) {
  const wurzel = useRef<HTMLDivElement>(null);
  // nach jedem Rendern, damit nie ein älterer Stand stehen bleibt
  useLayoutEffect(() => {
    const zeige = (position: number) => {
      const i = indexAnPosition(daten, minDate, position);
      daten.liste.forEach((k, n) => {
        const feld = wurzel.current?.children[n];
        if (!feld) return;
        const wert = k.werte[i] ?? 0, anteil = k.gesamt ? Math.min(1, wert / k.gesamt) : 0;
        const text = feld.querySelector("[data-wert]"), prozent = feld.querySelector("[data-prozent]"), balken = feld.querySelector<HTMLElement>("[data-balken]");
        if (text) text.textContent = `${k.id === PERSONAL ? "Ø " : ""}${kennzahlText(k, wert)}${k.id === ERTRAG ? "" : ` ${k.einheit}`}`;
        if (prozent) prozent.textContent = `${Math.floor(anteil * 100 + 1e-6)} %`;
        if (balken) balken.style.width = `${anteil * 100}%`;
      });
    };
    zeigeRef.current = zeige;
    zeige(tagRef.current);
    return () => { zeigeRef.current = null; };
  });

  const ohneTag = daten.liste.filter(k => k.ohneTag);
  return (
    <div className="kennzahlen" style={{ marginTop: 8 }}>
      <div ref={wurzel} className="kennzahlen-raster">
        {daten.liste.map(k => (
          <div key={k.id} title={k.id === PERSONAL
            ? "Durchschnittlich an diesem Tag arbeitende Personen (Personenstunden ÷ Std./Tag). Die Tagesspitze zeigt Tab AVOR."
            : "Stand am Ende dieses Tages laut Terminplan"}
            style={{ border: "1px solid var(--tc-border)", borderRadius: 4, padding: "5px 8px", minWidth: 0 }}>
            <div style={{ fontSize: 10, color: "var(--tc-text-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k.label}{k.id === ERTRAG ? " CHF" : ""}</div>
            <div data-wert style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }} />
            {k.gesamt === undefined ? <div style={{ fontSize: 10, color: "var(--tc-text-3)" }}>an diesem Tag</div> : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", columnGap: 6, fontSize: 10, color: "var(--tc-text-3)", fontVariantNumeric: "tabular-nums" }}>
                  <span>von {kennzahlText(k, k.gesamt)}</span><span data-prozent />
                </div>
                <div style={{ height: 3, marginTop: 3, background: "var(--tc-border-light)" }}><div data-balken style={{ height: 3, background: "var(--tc-blue)" }} /></div>
              </>
            )}
          </div>
        ))}
      </div>
      {ohneTag.length > 0 && (
        <div style={{ marginTop: 4, fontSize: 10, color: "#7a5a10" }} title="Diese Tasks haben keinen Termin oder liegen nur auf arbeitsfreien Tagen, darum erreicht der letzte Tag das Total nicht.">
          Ohne Termin: {ohneTag.map(k => `${k.label} ${restText(k.ohneTag!)} ${k.einheit}`).join(", ")}
        </div>
      )}
    </div>
  );
}
