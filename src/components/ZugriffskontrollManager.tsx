// ZugriffskontrollManager.tsx — Fenster im Organizer-Design zur Zugriffskontrolle pro Projektmitglied.
// Trimble Connect stellt über die Workspace-API keine Connect-Gruppen bereit (Gruppen leben in der separaten
// Core-REST-API, die einen eigenen OAuth-Login bräuchte) — echte Connect-Gruppen sind einzelnen Nutzern
// (project.getMembers()) gewichen.
// Einzige noch verbliebene Zugriffskontroll-UI der App (das frühere ⋮-Menü "Zugriff für Projektmitglieder"
// je Simulations-Karte wurde entfernt, siehe SimKebabMenu.tsx) — schreibt direkt in sim.zugriff über setSims,
// dieselbe Datenstruktur, die App.tsx's getZugriff() zur Durchsetzung liest.
import { useState, useEffect } from "react";
import type { ApiInstance, TcProjectMember } from "../hooks/useApi";
import type { SimProjekt } from "../types";
import { darfRechteVerwalten, gleicheEmail, istErsteller, STANDARD_ZUGRIFF_KEY, zugriffFuer, type Person } from "../zugriff";
import { useClickOutside } from "../hooks/useClickOutside";

type Zugriff = "edit" | "read" | "none";
interface Mitglied { id: string; name: string; email?: string; }

const OPTIONEN = [
  { key: "edit" as const, label: "Zugriff bearbeiten", icon: "✏", desc: "Inhalt hinzufügen, bearbeiten oder entfernen" },
  { key: "read" as const, label: "Schreibgeschützt", icon: "👁", desc: "Nur Anzeigen von Inhalt" },
  { key: "none" as const, label: "Kein Zugriff", icon: "🚫", desc: "Kein Zugriff auf diese Simulation" },
];

function mitgliedName(m: TcProjectMember): string {
  const n = [m.firstName, m.lastName].filter(Boolean).join(" ").trim();
  return n || m.email || m.id;
}

interface Props {
  api: ApiInstance | null;
  onClose: () => void;
  sims: SimProjekt[];
  setSims: React.Dispatch<React.SetStateAction<SimProjekt[]>>;
  aktivId: string | null;
  onWechsel: (id: string) => void;
  person: Person | null;
}

// Auf Modulebene definiert (nicht mehr innerhalb von ZugriffskontrollManager) — sonst entstünde bei
// jedem Render der Elternkomponente ein neuer Komponenten-Typ, der React zwingt, dieses Dropdown
// (und ein offen stehendes Menü) komplett neu zu mounten statt es nur zu aktualisieren.
function AccessDropdown({ id, aktuell, onSelect, offenerDropdown, setOffenerDropdown, disabled }: {
  id: string; aktuell: Zugriff; onSelect: (v: Zugriff) => void;
  offenerDropdown: string | null; setOffenerDropdown: (v: string | null | ((prev: string | null) => string | null)) => void;
  disabled: boolean;
}) {
  const opt = OPTIONEN.find(o => o.key === aktuell)!;
  const ref = useClickOutside<HTMLDivElement>(offenerDropdown === id, () => setOffenerDropdown(null));
  if (disabled) {
    return (
      <div style={{ fontSize: 11, padding: "5px 10px", color: "var(--tc-text-3)", minWidth: 150 }}>
        {opt.icon} {opt.label}
      </div>
    );
  }
  return (
    <div ref={ref} style={{ position: "relative" }} onClick={e => e.stopPropagation()}>
      <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "5px 10px", minWidth: 150, justifyContent: "space-between", display: "flex" }}
        onClick={() => setOffenerDropdown(d => d === id ? null : id)}>
        <span>{opt.icon} {opt.label}</span>
        <span>{offenerDropdown === id ? "▲" : "▼"}</span>
      </button>
      {offenerDropdown === id && (
        <div className="tc-header-dropdown" style={{ top: "100%", left: 0, right: "auto", minWidth: 230 }}>
          {OPTIONEN.map(o => (
            <div key={o.key} className={`tc-header-dropdown-item ${aktuell === o.key ? "active" : ""}`}
              onClick={() => { onSelect(o.key); setOffenerDropdown(null); }}>
              <div>
                <div style={{ fontWeight: 500 }}>{o.icon} {o.label}</div>
                <div style={{ fontSize: 9, color: "var(--tc-text-3)" }}>{o.desc}</div>
              </div>
              {aktuell === o.key && <span>✓</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ZugriffskontrollManager({ api, onClose, sims, setSims, aktivId, onWechsel, person }: Props) {
  const aktiveSim = sims.find(s => s.id === aktivId) ?? null;
  const [mitglieder, setMitglieder] = useState<Mitglied[] | null>(null);
  const [istAdmin, setIstAdmin] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const [offenerDropdown, setOffenerDropdown] = useState<string | null>(null);
  const [simDropdownOffen, setSimDropdownOffen] = useState(false);
  const simDropdownRef = useClickOutside<HTMLDivElement>(simDropdownOffen, () => setSimDropdownOffen(false));

  useEffect(() => {
    if (!api?.project.getMembers) { setFehler("Projektmitglieder nicht verfügbar"); return; }
    (async () => {
      try {
        const liste = await api.project.getMembers!();
        const aktive = liste.filter(m => m.status !== "REMOVED");
        setMitglieder(aktive.map(m => ({ id: m.id, name: mitgliedName(m), email: m.email })));
        // "Admin" = Trimble-Connect-Projektrolle enthält "admin" (z.B. "Project Administrator") — die API
        // liefert role als freien String ohne dokumentierte Literale, daher bewusst case-insensitiver
        // Teilstring-Vergleich statt exaktem Abgleich.
        // Abgleich über alle bekannten IDs und die E-Mail: im 3D-Viewer ist getUser().id eine andere als in der Mitgliederliste.
        const eigenes = liste.find(m => person?.ids.includes(m.id) || gleicheEmail(m.email, person?.email));
        setIstAdmin(!!eigenes?.role && eigenes.role.toLowerCase().includes("admin"));
      } catch {
        setFehler("Projektmitglieder konnten nicht geladen werden");
      }
    })();
  }, [api, person]);

  const darfBearbeiten = darfRechteVerwalten(aktiveSim, person, istAdmin);
  const standard: Zugriff = (aktiveSim?.zugriff?.[STANDARD_ZUGRIFF_KEY] as Zugriff) ?? "read";

  function zugriffSetzen(key: string, wert: Zugriff) {
    if (!aktiveSim) return;
    setSims(prev => prev.map(s => s.id === aktiveSim.id ? { ...s, zugriff: { ...(s.zugriff || {}), [key]: wert } } : s));
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={onClose}>
      <div style={{ background: "#fff", borderRadius: 8, width: 520, maxWidth: "92vw", maxHeight: "85vh", overflowY: "auto",
        boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}
        onClick={e => { e.stopPropagation(); setOffenerDropdown(null); setSimDropdownOffen(false); }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--tc-border-light)" }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: "var(--tc-text)" }}>Zugriffskontrollmanager</div>
            <div ref={simDropdownRef} style={{ position: "relative" }}>
              <div style={{ fontSize: 11, color: "var(--tc-text-3)", cursor: sims.length > 1 ? "pointer" : "default", userSelect: "none", marginTop: 2 }}
                onClick={e => { if (sims.length > 1) { e.stopPropagation(); setSimDropdownOffen(o => !o); } }}>
                {aktiveSim ? aktiveSim.name : "Keine Simulation"} {sims.length > 1 && (simDropdownOffen ? "▲" : "▼")}
              </div>
              {simDropdownOffen && (
                <div className="tc-header-dropdown" style={{ top: "100%", left: 0, right: "auto", minWidth: 220 }} onClick={e => e.stopPropagation()}>
                  {sims.map(s => (
                    <div key={s.id} className={`tc-header-dropdown-item ${s.id === aktivId ? "active" : ""}`}
                      onClick={() => { onWechsel(s.id); setSimDropdownOffen(false); }}>
                      <div style={{ fontWeight: 500 }}>{s.name}</div>
                      {s.id === aktivId && <span>✓</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} onClick={onClose}>✕</button>
        </div>

        <div style={{ padding: "14px 18px" }}>
          <div style={{ fontSize: 11, color: "var(--tc-text-2)", lineHeight: 1.5, marginBottom: 12 }}>
            Legt fest, welche Projektmitglieder wie auf die 4D-Simulationen dieses Projekts zugreifen dürfen.
            Für ein Mitglied angewendete Zugriffskontrolle setzt den Standardzugriff außer Kraft.
          </div>

          {aktiveSim && !darfBearbeiten && (
            <div style={{ fontSize: 11, color: "var(--tc-text-3)", background: "var(--tc-bg-hover)", border: "1px solid var(--tc-border-light)", padding: "6px 10px", marginBottom: 12 }}>
              Nur der Ersteller dieser Simulation oder Projekt-Administratoren können die Zugriffsrechte ändern.
            </div>
          )}

          <div style={{ fontSize: 9, fontWeight: 600, color: "var(--tc-text-3)", letterSpacing: ".5px", marginBottom: 6 }}>STANDARDZUGRIFF</div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 10px",
            border: "1px solid var(--tc-border-light)", marginBottom: 16, background: "var(--tc-bg-hover)" }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600 }}>Standardzugriff</div>
              <div style={{ fontSize: 10, color: "var(--tc-text-3)" }}>Alle Projektmitglieder ohne eigene Regel, ausser dem Ersteller</div>
            </div>
            <AccessDropdown id="standard" aktuell={standard} onSelect={v => zugriffSetzen(STANDARD_ZUGRIFF_KEY, v)}
              offenerDropdown={offenerDropdown} setOffenerDropdown={setOffenerDropdown} disabled={!darfBearbeiten} />
          </div>

          <div style={{ fontSize: 9, fontWeight: 600, color: "var(--tc-text-3)", letterSpacing: ".5px", marginBottom: 6 }}>ZUGRIFF PRO MITGLIED</div>
          {fehler && <div style={{ fontSize: 11, color: "var(--tc-red)" }}>{fehler}</div>}
          {!fehler && mitglieder === null && <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>Lade Projektmitglieder…</div>}
          {!fehler && mitglieder?.length === 0 && <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>Keine weiteren Projektmitglieder gefunden</div>}
          {mitglieder?.map(m => {
            // Bin ich das? Dann mit allen eigenen IDs, sonst fehlte hier der Ersteller, der im 3D-Viewer angelegt hat
            const ich = person && (person.ids.includes(m.id) || gleicheEmail(m.email, person.email));
            const wer: Person = { ids: ich ? [m.id, ...person.ids] : [m.id], email: m.email };
            return (
            <div key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 10px",
              borderBottom: "1px solid var(--tc-border-light)" }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 500 }}>👤 {m.name}{istErsteller(aktiveSim, wer) && <span style={{ fontWeight: 400, color: "var(--tc-text-3)" }}> · Ersteller</span>}</div>
                {m.email && m.email !== m.name && <div style={{ fontSize: 9, color: "var(--tc-text-3)" }}>{m.email}</div>}
              </div>
              <AccessDropdown id={m.id} aktuell={zugriffFuer(aktiveSim, wer)}
                onSelect={v => zugriffSetzen(m.id, v)}
                offenerDropdown={offenerDropdown} setOffenerDropdown={setOffenerDropdown} disabled={!darfBearbeiten} />
            </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
