// BegriffeEditor.tsx — Begriffe je Projekt bearbeiten (begriffe.ts): Tab Bauablauf → Begriffe im Modell und im Fenster «Bauablauf
// erstellen». Listen mit Komma getrennt; gespeichert wird beim Verlassen des Felds, nur was vom Standard abweicht.
import type { Begriffe } from "../types";
import { STANDARD_BEGRIFFE, begriffeVon, begriffSetzen } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";

type ListenFeld = { [K in keyof AlleBegriffe]: AlleBegriffe[K] extends string[] ? K : never }[keyof AlleBegriffe];
type ZahlFeld = { [K in keyof AlleBegriffe]: AlleBegriffe[K] extends number ? K : never }[keyof AlleBegriffe];

const LISTEN: [ListenFeld, string, string][] = [
  ["etappen", "Etappe", "Wörter vor der Nummer, z.B. «Et. 3»"],
  ["ohneEtappe", "Etappe fehlt", "Platzhalter: diese Bauteile werden nach ihrer Lage im Modell verteilt"],
  ["alleEtappen", "Gilt für alle Etappen", "So beginnt der Name von Gruppen, die zu jeder Etappe gehören"],
  ["geschosse", "Geschoss mit Nummer", "z.B. «Level 2» oder «3. Stock». UG, EG, OG, Attika und Dach kennt die App immer"],
  ["platten", "Platten", "In der Bezeichnung der Leistungsposition: trägt das Geschoss darüber"],
  ["bodenplatten", "Bodenplatten", "Welche der Platten auf den Fundamenten liegen"],
  ["waende", "Wände und Stützen", "In der Bezeichnung der Leistungsposition: kommt vor der Decke desselben Geschosses"],
  ["nichtTragend", "Nicht tragend", "Im Task-Namen oder in der Leistungsposition: darf nach der Decke darüber kommen"],
  ["fundamente", "Fundamente", "In der Bezeichnung der Leistungsposition"],
  ["kranfundament", "Kranfundament", "Im Task-Namen: wird zuerst gebaut"],
  ["kranaussparung", "Kranaussparung", "Im Task-Namen: wird nach dem Kranabbau geschlossen"],
];
const ZAHLEN: [ZahlFeld, string, string][] = [
  ["kranfundamentTage", "Tage bis zum Kran", "Kalendertage nach dem letzten Kranfundament"],
  ["kranabbauTage", "Tage für den Kranabbau", "Kalendertage bis zur Kranaussparung"],
  ["preisFraglich", "Fraglicher Preis bis CHF", "Einheitspreise bis zu diesem Betrag gelten als Platzhalter"],
];
const feld: React.CSSProperties = { fontSize: 11, padding: "3px 6px", border: "1px solid #d4dce4", fontFamily: "inherit", width: "100%", boxSizing: "border-box" };

export default function BegriffeEditor({ wert, onChange, readOnly = false }: { wert: Begriffe | undefined; onChange: (b: Begriffe | undefined) => void; readOnly?: boolean }) {
  const b = begriffeVon({ begriffe: wert });
  const setzen = <K extends keyof Begriffe>(k: K, w: AlleBegriffe[K]) => { if (JSON.stringify(w) !== JSON.stringify(b[k])) onChange(begriffSetzen(wert, k, w)); };
  // key = gespeicherter Wert: nach «Standard» oder Rückgängig zeigt das Feld wieder den gültigen Stand
  const zeile = (k: keyof Begriffe, label: string, hinweis: string, eingabe: React.ReactNode) => (
    <label key={k} style={{ display: "grid", gridTemplateColumns: "minmax(110px, 150px) 1fr", gap: "0 8px", alignItems: "center" }}>
      <span style={{ fontWeight: 600, color: "var(--tc-text-2)" }}>{label}{wert?.[k] !== undefined && <span title="Vom Standard abweichend" style={{ color: "var(--tc-blue)" }}> •</span>}</span>
      {eingabe}
      <span style={{ gridColumn: 2, fontSize: 10, color: "var(--tc-text-3)" }}>{hinweis}</span>
    </label>
  );
  const tasten = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };
  return (
    <div style={{ display: "grid", gap: 6, fontSize: 11, padding: "6px 0" }}>
      <div style={{ color: "var(--tc-text-3)" }}>Mehrere mit Komma trennen. Ein leeres Feld schaltet die Erkennung aus.</div>
      {zeile("trenner", "Trenner im Task-Namen", "Teilt «Wand_EG_Et. 1» in Bauteil, Geschoss und Etappe",
        <input key={b.trenner} defaultValue={b.trenner} disabled={readOnly} maxLength={5} style={{ ...feld, width: 60 }} onKeyDown={tasten} onBlur={e => setzen("trenner", e.target.value)} />)}
      {LISTEN.map(([k, label, hinweis]) => zeile(k, label, hinweis,
        <input key={b[k].join(", ")} defaultValue={b[k].join(", ")} disabled={readOnly} style={feld} onKeyDown={tasten}
          onBlur={e => setzen(k, [...new Set(e.target.value.split(",").map(s => s.trim()).filter(Boolean))])} />))}
      {ZAHLEN.map(([k, label, hinweis]) => zeile(k, label, hinweis,
        <input key={b[k]} type="number" min={0} defaultValue={b[k]} disabled={readOnly} style={{ ...feld, width: 80 }} onKeyDown={tasten}
          onBlur={e => { const n = Number(e.target.value); if (e.target.value === "" || !Number.isFinite(n) || n < 0) e.target.value = String(b[k]); else setzen(k, k === "preisFraglich" ? n : Math.round(n)); }} />))}
      {b.reihenfolge.length > 0 && <div><b>Von Hand geordnet:</b> {b.reihenfolge.join(" → ")}
        {!readOnly && <button type="button" className="tc-btn-ghost" style={{ fontSize: 11, padding: "0 6px", height: 20, marginLeft: 6 }} onClick={() => setzen("reihenfolge", STANDARD_BEGRIFFE.reihenfolge)}>aufheben</button>}</div>}
      {wert && !readOnly && <div><button type="button" className="tc-btn-secondary" style={{ fontSize: 11, padding: "3px 10px" }} onClick={() => onChange(undefined)}>Alles auf Standard</button></div>}
    </div>
  );
}
