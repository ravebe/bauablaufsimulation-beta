// WasFehltKarte.tsx — Tab Ressourcen und Kalkulation: gelbe Karte oben mit allem, was fehlt, je Zeile ein Knopf dazu; darunter die
// zugeklappten Zeilen (KlappZeile) mit einer kurzen Zusammenfassung rechts. Antwort: Karte oben in Tab AVOR, Kosten und Soll-Ist.
import { useState } from "react";
import type { ReactNode } from "react";

export interface FehltPunkt { id: string; titel: string; text: string; aktion?: ReactNode }
const SICHTBAR = 4;

export function WasFehltKarte({ titel, punkte, allesDa }: { titel: string; punkte: FehltPunkt[]; allesDa: string }) {
  const [alle, setAlle] = useState(false);
  if (!punkte.length) return (
    <div role="status" style={{ marginBottom: 14, padding: "9px 12px", border: "1px solid #bfe3c8", background: "#eefaf1", color: "#1e6b34", fontSize: 12, fontWeight: 600 }}>✓ {allesDa}</div>
  );
  // eine einzelne überzählige Zeile gleich zeigen, statt sie hinter einem Knopf zu verstecken
  const sichtbar = alle || punkte.length <= SICHTBAR + 1 ? punkte : punkte.slice(0, SICHTBAR);
  return (
    <section aria-label={titel} style={{ marginBottom: 14, padding: "10px 12px 4px", border: "1px solid #f0d08c", background: "#fff6e6" }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: "var(--tc-text)", marginBottom: 6 }}>{titel}</div>
      {sichtbar.map(p => (
        <div key={p.id} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px 10px", padding: "8px 0", borderTop: "1px solid #ecdfc4" }}>
          <div style={{ flex: "1 1 170px", minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--tc-text)" }}>{p.titel}</div>
            <div style={{ fontSize: 11, color: "var(--tc-text-2)", marginTop: 1 }}>{p.text}</div>
          </div>
          {p.aktion && <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "none" }}>{p.aktion}</div>}
        </div>
      ))}
      {sichtbar.length < punkte.length && (
        <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "4px 0", marginBottom: 4 }} onClick={() => setAlle(true)}>{punkte.length - sichtbar.length} weitere anzeigen</button>
      )}
    </section>
  );
}

export function KlappZeile({ titel, zusatz, info, offen, onToggle, style }: {
  titel: string; zusatz?: string; info?: ReactNode; offen: boolean; onToggle: () => void; style?: React.CSSProperties;
}) {
  return (
    <button type="button" aria-expanded={offen} onClick={onToggle}
      style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", boxSizing: "border-box", textAlign: "left", padding: "10px 12px", cursor: "pointer",
        border: "1px solid #d4dce4", background: offen ? "#f5f9fc" : "#fff", fontFamily: "inherit", fontSize: 12, color: "var(--tc-text)", ...style }}>
      <span aria-hidden style={{ fontSize: 9, transform: offen ? "rotate(90deg)" : undefined, flex: "none" }}>▶</span>
      <span style={{ fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{titel}</span>
      {zusatz && <span style={{ fontSize: 10, color: "var(--tc-text-3)", flex: "none" }}>{zusatz}</span>}
      <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--tc-text-3)", textAlign: "right", flex: "none" }}>{info}</span>
    </button>
  );
}

/** Karte ganz oben mit der Antwort; gelb = etwas ist zu tun */
export function Antwort({ frage, antwort, gelb, children, rechts }: { frage: string; antwort: string; gelb: boolean; children: ReactNode; rechts?: ReactNode }) {
  return (
    <section aria-label={frage} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px", marginBottom: 16, padding: "11px 14px", border: `1px solid ${gelb ? "#f0d08c" : "#bfe3c8"}`, background: gelb ? "#fff6e6" : "#eefaf1" }}>
      <div style={{ flex: "1 1 210px", minWidth: 0 }}>
        <div style={{ color: "#4b5a67" }}>{frage}</div>
        <div style={{ fontSize: 18, fontWeight: 700, margin: "2px 0 3px", color: gelb ? "var(--tc-text)" : "#1c6b36" }}>{antwort}</div>
        <div style={{ fontSize: 13, lineHeight: 1.45 }}>{children}</div>
      </div>
      {rechts}
    </section>
  );
}
