// TabSollIst.tsx — Sind wir im Plan? Ein Satz zum Bauende, drei Kennzahlen, Ertrag über die Bauzeit und die Tasks, bei denen Zeit
// verloren ging. Rein lesend; gerechnet wird in sollIst.ts. Bedienflächen mindestens 44 px hoch (Tablet).
import { useMemo, useState } from "react";
import type { ApiInstance } from "../hooks/useApi";
import type { SimProjekt } from "../types";
import { useModellAuswahl } from "../hooks/useModellAuswahl";
import { BASISPLAN_FARBE } from "./basisplan";
import { useMeasuredWidth } from "./cockpitCharts";
import { hatIst, kommentare } from "./istStand";
import type { ErtragsLinien, SollIstZeile } from "./sollIst";
import { sollIst } from "./sollIst";
import { fmtZahl } from "./zahlFormat";

interface Props { sim: SimProjekt | null; api: ApiInstance | null; sichtbar: boolean; onZuBaufortschritt: () => void }

const ROT = "#8f1d2f", GRUEN = "#1c6b36", GRAU = "#4b5a67", IST_FARBE = "#1f6aa5";
const heuteIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const lang = (iso: string) => `${iso.slice(8)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
/** 03.03. — mit Jahr, wenn es nicht das Jahr des Stichtags ist */
const kurz = (iso: string, stichtag: string) => (iso.slice(0, 4) === stichtag.slice(0, 4) ? lang(iso).slice(0, 6) : lang(iso));
const arbeitstage = (n: number) => `${n} Arbeitstag${n === 1 ? "" : "e"}`;
const chf = (v: number) => fmtZahl(Math.round(v));

function Kachel({ titel, wert, soll, abw, gut, hinweis }: { titel: string; wert: string; soll: string; abw?: string; gut?: boolean; hinweis?: string }) {
  return (
    <div title={hinweis} style={{ flex: "1 1 170px", boxSizing: "border-box", border: "1px solid #dbeafe", background: "#f5f9ff", borderRadius: 8, padding: "10px 12px" }}>
      <div style={{ fontWeight: 600, color: GRAU }}>{titel}</div>
      <div style={{ fontSize: 19, fontWeight: 700, margin: "2px 0", overflowWrap: "anywhere" }}>{wert}</div>
      <div style={{ color: GRAU }}>{soll}</div>
      {abw && <div style={{ fontWeight: 600, color: gut ? GRUEN : ROT }}>{abw}</div>}
    </div>
  );
}

function grundText(z: SollIstZeile, stichtag: string): string {
  const stand = z.fertig ? "Fertig" : z.task.objektGuids.length ? `${z.fortschritt.fertig} von ${z.fortschritt.alle} fertig` : "Offen";
  const g = z.grund;
  if (!g) return z.abw < 0 ? `${stand} · ${arbeitstage(-z.abw)} früher` : stand;
  if (g.art === "geerbt") return `${stand} · verspätet wegen ${g.wegen}`;
  if (g.art === "plan") return `${stand} · im aktuellen Plan ${arbeitstage(z.verloren)} später`;
  if (g.ueberfaellig && z.sollEnde <= stichtag) return `Noch nichts gemeldet · seit ${kurz(z.sollEnde, stichtag)} fällig`;
  return `${stand} · hier ${arbeitstage(z.verloren)} verloren`;
}

export default function TabSollIst({ sim, api, sichtbar, onZuBaufortschritt }: Props) {
  const [stichtag, setStichtag] = useState(heuteIso);
  const [alle, setAlle] = useState(false);
  const [gewaehlt, setGewaehlt] = useState<string | null>(null);
  const [, setAuswahl] = useModellAuswahl(api, false); // nur setzen, nicht laufend lesen
  const gemeldet = useMemo(() => !!sim?.tasks.some(hatIst), [sim]);
  // versteckt nicht rechnen: der Tab bleibt nach dem ersten Öffnen geladen
  const u = useMemo(() => (sichtbar && sim && gemeldet ? sollIst(sim, stichtag) : undefined), [sichtbar, sim, gemeldet, stichtag]);

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;
  if (!sichtbar) return null;
  if (!gemeldet) return (
    <div className="tc-empty" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <div className="tc-empty-title" style={{ fontSize: 15 }}>Noch kein Bauteil fertig gemeldet</div>
      <div style={{ maxWidth: 440, fontSize: 13, lineHeight: 1.55, color: "var(--tc-text-2)" }}>
        Sobald im Baufortschritt Bauteile fertig gemeldet sind, siehst du hier, ob ihr im Plan seid und wann der Bau voraussichtlich endet.
      </div>
      <button type="button" className="tc-btn-primary" style={{ minHeight: 44, height: "auto", padding: "0 18px", fontSize: 13 }} onClick={onZuBaufortschritt}>Zum Baufortschritt</button>
    </div>
  );
  if (!u) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen.</div>;

  const spaet = u.abwEnde > 0, abwText = u.abwEnde === 0 ? "wie geplant" : `${arbeitstage(Math.abs(u.abwEnde))} ${spaet ? "später" : "früher"}`;
  const kopf = u.allesFertig ? `Alles fertig, ${abwText}${u.abwEnde ? " als geplant" : ""}` : u.abwEnde === 0 ? "Auf Kurs: Bauende wie geplant" : `Bauende voraussichtlich ${abwText}`;
  const dTeile = u.ist.fertig - u.sollFertig, e = u.ertrag, dErtrag = e?.soll === undefined ? 0 : Math.round(e.ist) - Math.round(e.soll);
  const verloren = u.zeilen.filter(z => z.verloren > 0).sort((a, b) => b.verloren - a.verloren);
  const zeilen = alle ? u.zeilen : verloren;
  const zeigen = (z: SollIstZeile) => {
    const an = gewaehlt !== z.task.id;
    setGewaehlt(an ? z.task.id : null);
    setAuswahl(an ? z.task.objektGuids : [], an);
  };
  const kopfZelle: React.CSSProperties = { padding: "6px 8px", fontSize: 11, fontWeight: 600, color: "#5b6b79", textAlign: "right", borderBottom: "1px solid var(--tc-border)" };

  return (
    <div style={{ padding: 14, fontSize: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", marginBottom: 12 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: spaet ? ROT : GRUEN }}>{kopf}</div>
          <div style={{ color: "#5b6b79" }}>Verglichen mit {sim.basisplan ? `Basisplan «${sim.basisplan.name}»` : "dem aktuellen Terminplan"}</div>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>Stand am
          <input type="date" value={stichtag} onChange={ev => { if (ev.target.value) setStichtag(ev.target.value); }}
            style={{ minHeight: 44, padding: "0 10px", fontSize: 13, border: "1px solid var(--tc-border)", borderRadius: 3, background: "#fff", color: "var(--tc-text)", fontFamily: "inherit", boxSizing: "border-box" }} /></label>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        <Kachel titel="Bauende" wert={lang(u.ende)} soll={`Soll ${lang(u.sollEnde)}`} abw={abwText} gut={!spaet} />
        <Kachel titel={u.einheit === "bauteile" ? "Bauteile fertig" : "Tasks fertig"} wert={`${u.ist.fertig} von ${u.ist.alle}`} soll={`Soll ${u.sollFertig} von ${u.ist.alle}`}
          abw={dTeile === 0 ? "wie geplant" : `${Math.abs(dTeile)} ${dTeile < 0 ? "weniger" : "mehr"}`} gut={dTeile >= 0} hinweis="Soll: laufende Tasks zählen anteilig nach Arbeitstagen" />
        <Kachel titel="Ertrag" wert={e ? `${chf(e.ist)} CHF` : "–"} soll={!e ? "Keine Einheitspreise erfasst" : e.soll === undefined ? "Im Basisplan fehlen die Preise" : `Soll ${chf(e.soll)} CHF`}
          abw={e?.soll === undefined ? undefined : dErtrag === 0 ? "wie geplant" : `${chf(Math.abs(dErtrag))} ${dErtrag < 0 ? "weniger" : "mehr"}`} gut={dErtrag >= 0}
          hinweis="Ist: Ertrag der Tasks × Anteil fertiger Bauteile (nach Anzahl, nicht nach Menge)" />
      </div>
      {e && <ErtragsDiagramm l={e.linien} />}

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, margin: "16px 0 8px" }}>
        {([[false, `Hier ging Zeit verloren ${verloren.length}`], [true, `Alle Tasks ${u.zeilen.length}`]] as const).map(([wert, text]) => (
          <button key={text} type="button" aria-pressed={alle === wert} onClick={() => setAlle(wert)}
            style={{ minHeight: 44, padding: "0 14px", fontSize: 13, fontFamily: "inherit", cursor: "pointer", borderRadius: 22, border: `1px solid ${alle === wert ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: alle === wert ? "var(--tc-blue-light)" : "#fff", color: alle === wert ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}>{text}</button>
        ))}
        {zeilen.length > 0 && <span style={{ flex: "1 1 160px", textAlign: "right", color: "#5b6b79" }}>Task antippen zeigt ihn im 3D</span>}
      </div>
      {zeilen.length === 0 ? <div style={{ padding: 12, border: "1px solid var(--tc-border)", borderRadius: 4, color: "var(--tc-text-2)" }}>Bis zu diesem Tag ging nirgends Zeit verloren.</div> : (
        <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontVariantNumeric: "tabular-nums" }}>
          <thead><tr><th style={{ ...kopfZelle, textAlign: "left" }}>Task</th><th style={kopfZelle}>Ende Soll</th><th style={kopfZelle}>Ende Ist</th><th style={kopfZelle} title="Verschiebung des Endes in Arbeitstagen: später +, früher −">Abw.</th></tr></thead>
          <tbody>
            {zeilen.map(z => {
              const an = gewaehlt === z.task.id, zelle: React.CSSProperties = { padding: "5px 8px", textAlign: "right", borderBottom: "1px solid var(--tc-border-light)", background: an ? "#fff8df" : undefined };
              return (
                <tr key={z.task.id}>
                  <td style={{ ...zelle, padding: 0, textAlign: "left" }}>
                    <button type="button" aria-pressed={an} disabled={!z.task.objektGuids.length} onClick={() => zeigen(z)}
                      style={{ width: "100%", minHeight: 44, padding: "5px 8px", border: "none", background: "none", textAlign: "left", fontFamily: "inherit", fontSize: 12, color: "var(--tc-text)", cursor: z.task.objektGuids.length ? "pointer" : "default" }}>
                      <span style={{ display: "block", fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{z.task.name}</span>
                      <span style={{ display: "block", color: GRAU, overflowWrap: "anywhere" }}>{grundText(z, stichtag)}</span>
                      {kommentare(z.task).slice(0, 2).map(k => <span key={k.text} style={{ display: "block", overflowWrap: "anywhere" }}>«{k.text}»</span>)}
                    </button>
                  </td>
                  <td style={zelle}>{kurz(z.sollEnde, stichtag)}</td>
                  <td style={zelle}>{kurz(z.ende, stichtag)}{z.fertig ? "\u00a0✓" : <span style={{ display: "block", color: "#5b6b79" }}>erwartet</span>}</td>
                  <td style={{ ...zelle, fontWeight: 600, color: z.abw > 0 ? ROT : z.abw < 0 ? GRUEN : GRAU }}>{z.abw > 0 ? `+${z.abw}` : z.abw < 0 ? `−${-z.abw}` : "0"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div style={{ marginTop: 10, color: "#5b6b79", lineHeight: 1.5 }}>Abweichung in Arbeitstagen. Erwartet: Offene Tasks beginnen frühestens am nächsten Arbeitstag und nach ihren Vorgängern, ihre Dauer bleibt. Am Terminplan ändert sich dadurch nichts.</div>
    </div>
  );
}

const MONATE = ["Jan", "Feb", "März", "April", "Mai", "Juni", "Juli", "Aug", "Sept", "Okt", "Nov", "Dez"];
const LINKS = 58, RECHTS = 8, OBEN = 20, HOEHE = 210, UNTEN = 24;

/** Ertrag kumuliert: Soll grau, Ist blau bis zum Stichtag, danach die Prognose gestrichelt */
function ErtragsDiagramm({ l }: { l: ErtragsLinien }) {
  const [ref, breite] = useMeasuredWidth<HTMLDivElement>(640);
  const n = l.tage.length, max = Math.max(1, l.ist[n - 1], l.soll?.[n - 1] ?? 0);
  const x = (i: number) => LINKS + (i / Math.max(1, n - 1)) * (breite - LINKS - RECHTS), y = (v: number) => HOEHE - UNTEN - (v / max) * (HOEHE - UNTEN - OBEN);
  const pfad = (w: number[], von: number, bis: number) => w.slice(von, bis + 1).map((v, i) => `${i ? "L" : "M"}${x(von + i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  // drei bis fünf runde Werte an der Achse
  const roh = max / 4, zehner = 10 ** Math.floor(Math.log10(roh)), schritt = [1, 2, 2.5, 5, 10].map(f => f * zehner).find(s => s >= roh)!;
  const achse = Array.from({ length: Math.floor(max / schritt) + 1 }, (_, i) => i * schritt);
  const achsText = (v: number) => (max >= 1e9 ? `${fmtZahl(v / 1e9)} Mrd.` : max >= 2e6 ? `${fmtZahl(v / 1e6)} Mio.` : fmtZahl(v));
  const monate: { i: number; text: string }[] = [];
  for (const [i, t] of l.tage.entries()) {
    if ((i > 0 && !t.endsWith("-01")) || x(i) > breite - 40 || (monate.length && x(i) - x(monate[monate.length - 1].i) < 52)) continue;
    monate.push({ i, text: t.slice(5, 7) === "01" ? t.slice(0, 4) : MONATE[+t.slice(5, 7) - 1] });
  }
  const s = l.stichtagIdx, legende = (text: string, farbe: string, gestrichelt = false) => (
    <span style={{ display: "flex", alignItems: "center", gap: 6, color: GRAU }}><span style={{ width: 22, borderTop: `3px ${gestrichelt ? "dashed" : "solid"} ${farbe}` }} />{text}</span>);
  return (
    <div ref={ref}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", marginBottom: 4 }}>
        <span style={{ flex: "1 1 150px", fontSize: 13, fontWeight: 600 }}>Ertrag über die Bauzeit in CHF</span>
        {l.soll && legende("Soll", BASISPLAN_FARBE)}{legende("Ist", IST_FARBE)}{s < n - 1 && legende("Prognose", IST_FARBE, true)}
      </div>
      <svg width={breite} height={HOEHE} viewBox={`0 0 ${breite} ${HOEHE}`} role="img" aria-label="Ertrag über die Bauzeit: Soll, Ist und Prognose" style={{ display: "block" }} fontSize={11} fill="#5b6b79">
        {achse.map(v => <g key={v}><path d={`M${LINKS} ${y(v)}H${breite - RECHTS}`} stroke="#e4e9ed" /><text x={LINKS - 6} y={y(v) + 4} textAnchor="end">{achsText(v)}</text></g>)}
        {monate.map(m => <g key={m.i}><path d={`M${x(m.i)} ${HOEHE - UNTEN}v6`} stroke="#b9c5cf" /><text x={x(m.i)} y={HOEHE - 5}>{m.text}</text></g>)}
        <path d={`M${x(s)} ${OBEN - 4}V${HOEHE - UNTEN}`} stroke="#333" strokeDasharray="2 3" />
        <text x={Math.min(breite - 45, Math.max(45, x(s)))} y={11} textAnchor="middle" fontWeight={600} fill="#333">Stand {lang(l.tage[s]).slice(0, 6)}</text>
        <g fill="none">
          {l.soll && <path d={pfad(l.soll, 0, n - 1)} stroke={BASISPLAN_FARBE} strokeWidth={2} />}
          <path d={pfad(l.ist, s, n - 1)} stroke={IST_FARBE} strokeWidth={2.5} strokeDasharray="7 4" />
          <path d={pfad(l.ist, 0, s)} stroke={IST_FARBE} strokeWidth={3} />
        </g>
      </svg>
    </div>
  );
}
