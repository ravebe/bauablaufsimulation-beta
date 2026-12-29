// TabSollIst.tsx — Sind wir im Plan? Am Anfang zwei Schritte (Plan merken, Fertiges melden), danach oben eine Antwort zum Bauende,
// darunter die Tasks, bei denen Zeit verloren ging, und alles Weitere zugeklappt. Gerechnet wird in sollIst.ts und basisplan.ts.
// Bedienflächen mindestens 44 px hoch (Tablet).
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { ApiInstance } from "../hooks/useApi";
import type { SimProjekt } from "../types";
import { istGruppe, parseDateUniversal } from "../types";
import { useModellAuswahl } from "../hooks/useModellAuswahl";
import { BASISPLAN_FARBE, basisplanUebersicht, basisplanVergleich } from "./basisplan";
import { useEingeklappt, useMeasuredWidth } from "./cockpitCharts";
import GemerkterPlan from "./GemerkterPlan";
import { hatIst, kommentare } from "./istStand";
import { planMerken } from "./planMerken";
import type { ErtragsLinien, SollIstZeile } from "./sollIst";
import { sollIst } from "./sollIst";
import { KlappZeile } from "./WasFehltKarte";
import { fmtZahl } from "./zahlFormat";

interface Props { sim: SimProjekt | null; updateSim: (sim: SimProjekt) => void; readOnly: boolean; benutzer?: string; projectId: string | null; api: ApiInstance | null; sichtbar: boolean; onZuBaufortschritt: () => void }

const ROT = "#8f1d2f", GRUEN = "#1c6b36", GRAU = "#4b5a67", IST_FARBE = "#1f6aa5";
const heuteIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const lang = (iso: string) => `${iso.slice(8)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
/** 03.03. — mit Jahr, wenn es nicht das Jahr des Stichtags ist */
const kurz = (iso: string, stichtag: string) => (iso.slice(0, 4) === stichtag.slice(0, 4) ? lang(iso).slice(0, 6) : lang(iso));
const arbeitstage = (n: number) => `${n} Arbeitstag${n === 1 ? "" : "e"}`;
const chf = (v: number) => fmtZahl(Math.round(v));

/** «7 Arbeitstage später», «wie geplant» */
const versatz = (n: number, gleich = "wie geplant") => (n === 0 ? gleich : `${arbeitstage(Math.abs(n))} ${n > 0 ? "später" : "früher"}`);

/** Karte ganz oben mit der Antwort; gelb = später als gemerkt */
function Antwort({ frage, antwort, spaet, children, rechts }: { frage: string; antwort: string; spaet: boolean; children: ReactNode; rechts?: ReactNode }) {
  return (
    <section aria-label={frage} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px", marginBottom: 16, padding: "11px 14px", border: `1px solid ${spaet ? "#f0d08c" : "#bfe3c8"}`, background: spaet ? "#fff6e6" : "#eefaf1" }}>
      <div style={{ flex: "1 1 210px", minWidth: 0 }}>
        <div style={{ color: GRAU }}>{frage}</div>
        <div style={{ fontSize: 18, fontWeight: 700, margin: "2px 0 3px", color: spaet ? "var(--tc-text)" : GRUEN }}>{antwort}</div>
        <div style={{ fontSize: 13, lineHeight: 1.45 }}>{children}</div>
      </div>
      {rechts}
    </section>
  );
}

function Schritt({ nr, titel, text, stand, children }: { nr: number; titel: string; text: string; stand: "erledigt" | "jetzt" | "spaeter"; children?: ReactNode }) {
  const jetzt = stand === "jetzt";
  return (
    <div style={{ display: "flex", gap: 10, padding: "12px 14px", marginBottom: 10, border: `${jetzt ? 2 : 1}px solid ${jetzt ? "var(--tc-blue)" : "#d4dce4"}`, background: "#fff" }}>
      <span aria-hidden style={{ flex: "none", width: 24, height: 24, lineHeight: "24px", borderRadius: 12, textAlign: "center", fontWeight: 700, color: "#fff", background: stand === "erledigt" ? "#3c9a5f" : jetzt ? "var(--tc-blue)" : "#6f7d89" }}>{stand === "erledigt" ? "✓" : nr}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, lineHeight: "24px" }}>{titel}</div>
        <div style={{ color: GRAU, lineHeight: 1.5 }}>{text}</div>
        {children && <div style={{ marginTop: 10 }}>{children}</div>}
      </div>
    </div>
  );
}

const KNOPF: React.CSSProperties = { minHeight: 44, height: "auto", padding: "0 18px", fontSize: 13 };
const LISTE_KURZ = 5;

function grundText(z: SollIstZeile, stichtag: string): string {
  const stand = z.fertig ? "Fertig" : z.task.objektGuids.length ? `${z.fortschritt.fertig} von ${z.fortschritt.alle} fertig` : "Offen";
  const g = z.grund;
  if (!g) return z.abw < 0 ? `${stand} · ${arbeitstage(-z.abw)} früher` : stand;
  if (g.art === "geerbt") return `${stand} · verspätet wegen ${g.wegen}`;
  if (g.art === "plan") return `${stand} · im Plan nach hinten geschoben`;
  if (g.ueberfaellig && z.sollEnde <= stichtag) return `Noch nichts gemeldet · seit ${kurz(z.sollEnde, stichtag)} fällig`;
  return stand;
}

export default function TabSollIst({ sim, updateSim, readOnly, benutzer, projectId, api, sichtbar, onZuBaufortschritt }: Props) {
  const [stichtag, setStichtag] = useState(heuteIso);
  const [alleVerloren, setAlleVerloren] = useState(false);
  const { eingeklappt: offen, toggle } = useEingeklappt(projectId, "sollist-offen"); // true = aufgeklappt
  const [gewaehlt, setGewaehlt] = useState<string | null>(null);
  const [, setAuswahl] = useModellAuswahl(api, false); // nur setzen, nicht laufend lesen
  const gemeldet = useMemo(() => !!sim?.tasks.some(hatIst), [sim]);
  // versteckt nicht rechnen: der Tab bleibt nach dem ersten Öffnen geladen
  const u = useMemo(() => (sichtbar && sim && gemeldet ? sollIst(sim, stichtag) : undefined), [sichtbar, sim, gemeldet, stichtag]);
  // noch nichts gemeldet: nur den heutigen Plan mit dem gemerkten vergleichen
  const p = useMemo(() => (sichtbar && sim?.basisplan && !gemeldet ? basisplanUebersicht(basisplanVergleich(sim.tasks, sim.basisplan, sim.kalender), sim.kalender) : undefined), [sichtbar, sim, gemeldet]);

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;
  if (!sichtbar) return null;
  const plan = sim.basisplan;
  if (!plan && !sim.tasks.some((t, i) => !istGruppe(sim.tasks, i) && parseDateUniversal(t.start) && parseDateUniversal(t.end)))
    return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen.</div>;

  const merken = readOnly ? <div style={{ color: GRAU }}>Das kann, wer diese Simulation bearbeiten darf.</div>
    : <button type="button" className="tc-btn-primary" style={KNOPF} onClick={() => updateSim(planMerken(sim, undefined, benutzer))}>Plan merken</button>;
  const zeile = (key: string, titel: string, info: string, inhalt: () => ReactNode) => (
    <div style={{ marginBottom: 8 }}>
      <KlappZeile titel={titel} info={info} offen={!!offen[key]} onToggle={() => toggle(key)} style={{ minHeight: 44 }} />
      {offen[key] && inhalt()}
    </div>
  );
  const gemerkt = plan && zeile("plan", "Gemerkter Plan", kurzName(plan.name), () => <GemerkterPlan sim={{ ...sim, basisplan: plan }} updateSim={updateSim} readOnly={readOnly} benutzer={benutzer} />);

  if (!gemeldet) return (
    <div style={{ padding: 14, fontSize: 12 }}>
      {plan && p?.sollEnde && p.istEnde ? (
        <Antwort frage="Sind wir im Plan? Noch ist nichts fertig gemeldet" spaet={(p.abwEnde ?? 0) > 0}
          antwort={p.abwEnde ? `Im heutigen Plan ${versatz(p.abwEnde)}` : "Ja, Bauende wie gemerkt"}>
          Bauende <strong>{lang(p.istEnde)}</strong>{p.abwEnde ? <> statt {lang(p.sollEnde)}</> : ""}
          {p.spaeter + p.frueher > 0 && <>, {p.spaeter + p.frueher} {p.spaeter + p.frueher === 1 ? "Task" : "Tasks"} verschoben</>}
        </Antwort>
      ) : <>
        <div style={{ fontSize: 17, fontWeight: 700 }}>Sind wir im Plan?</div>
        <div style={{ fontSize: 13, color: GRAU, margin: "4px 0 12px" }}>Dafür braucht es zwei Dinge.</div>
      </>}
      <Schritt nr={1} titel={plan ? "Plan gemerkt" : "Heutigen Plan merken"} stand={plan ? "erledigt" : "jetzt"}
        text={plan ? "Du kannst frei weiterplanen, die Termine von damals bleiben." : "Die App merkt sich die Termine von heute, zum Beispiel beim Vertragsabschluss. Du kannst danach frei weiterplanen."}>{!plan && merken}</Schritt>
      <Schritt nr={2} titel="Fertige Bauteile melden" stand={plan ? "jetzt" : "spaeter"} text="Im Tab Baufortschritt, im Büro oder auf dem Tablet.">
        {plan && <button type="button" className="tc-btn-primary" style={KNOPF} onClick={onZuBaufortschritt}>Zum Baufortschritt</button>}</Schritt>
      {gemerkt ?? (
        <div style={{ padding: "11px 14px", border: "1px solid #dbeafe", background: "#f5f9ff", lineHeight: 1.5 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Das hast du davon</div>
          Du siehst jederzeit, wann der Bau endet und welche Tasks ihn verzögern. Das hilft bei Nachträgen und an der Bausitzung.
        </div>
      )}
    </div>
  );
  if (!u) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen.</div>;

  const spaet = u.abwEnde > 0;
  const antwort = u.allesFertig ? `Alles fertig, ${versatz(u.abwEnde)}` : u.abwEnde === 0 ? "Ja, Bauende wie geplant" : `${spaet ? "Nein" : "Ja"}, ${versatz(u.abwEnde)}`;
  const dTeile = u.ist.fertig - u.sollFertig, e = u.ertrag, dErtrag = e?.soll === undefined ? 0 : Math.round(e.ist) - Math.round(e.soll);
  const einheit = u.einheit === "bauteile" ? "Bauteilen" : "Tasks";
  const verloren = u.zeilen.filter(z => z.verloren > 0).sort((a, b) => b.verloren - a.verloren);
  const kurzeListe = alleVerloren || verloren.length <= LISTE_KURZ + 1 ? verloren : verloren.slice(0, LISTE_KURZ);
  const zeigen = (z: SollIstZeile) => {
    const an = gewaehlt !== z.task.id;
    setGewaehlt(an ? z.task.id : null);
    setAuswahl(an ? z.task.objektGuids : [], an);
  };
  const taskKnopf = (z: SollIstZeile) => (
    <button type="button" aria-pressed={gewaehlt === z.task.id} disabled={!z.task.objektGuids.length} onClick={() => zeigen(z)} title={z.task.objektGuids.length ? "Im 3D zeigen" : undefined}
      style={{ flex: 1, width: "100%", minWidth: 0, minHeight: 44, padding: "7px 8px", border: "none", background: "none", textAlign: "left", fontFamily: "inherit", fontSize: 12, color: "var(--tc-text)", cursor: z.task.objektGuids.length ? "pointer" : "default" }}>
      <span style={{ display: "block", fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{z.task.name}</span>
      <span style={{ display: "block", color: GRAU, overflowWrap: "anywhere" }}>{grundText(z, stichtag)}</span>
      {kommentare(z.task).slice(0, 2).map(k => <span key={k.text} style={{ display: "block", overflowWrap: "anywhere" }}>«{k.text}»</span>)}
    </button>
  );
  const farbe = (z: SollIstZeile) => (gewaehlt === z.task.id ? "#fff8df" : undefined);
  const inhalt: React.CSSProperties = { padding: "10px 12px 12px", fontSize: 13, lineHeight: 1.5 };
  const abstand = (gut: boolean, text: string) => <span style={{ fontWeight: 600, color: gut ? GRUEN : ROT }}>{text}</span>;
  const kopfZelle: React.CSSProperties = { padding: "6px 8px", fontSize: 11, fontWeight: 600, color: "#5b6b79", textAlign: "right", borderBottom: "1px solid var(--tc-border)" };

  return (
    <div style={{ padding: 14, fontSize: 12 }}>
      <Antwort frage="Sind wir im Plan?" antwort={antwort} spaet={spaet} rechts={
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>Stand am
          <input type="date" value={stichtag} onChange={ev => { if (ev.target.value) setStichtag(ev.target.value); }}
            style={{ minHeight: 44, padding: "0 10px", fontSize: 13, border: "1px solid var(--tc-border)", borderRadius: 3, background: "#fff", color: "var(--tc-text)", fontFamily: "inherit", boxSizing: "border-box" }} /></label>}>
        Bauende <strong>{lang(u.ende)}</strong>{u.abwEnde !== 0 && <> statt {lang(u.sollEnde)}</>}
      </Antwort>

      {!plan && (
        <Schritt nr={1} titel="Heutigen Plan merken" stand="jetzt" text="Noch ist kein Plan gemerkt. Darum vergleicht die App mit dem heutigen Plan, und was du umplanst, zählt nicht als Verspätung.">{merken}</Schritt>
      )}

      {verloren.length === 0 ? <div style={{ marginBottom: 16, color: GRAU }}>Bis zu diesem Tag ging nirgends Zeit verloren.</div> : (
        <section aria-label="Hier ging Zeit verloren" style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: "2px 10px", marginBottom: 4 }}>
            <span style={{ fontSize: 14, fontWeight: 700 }}>Hier ging Zeit verloren</span>
            <span style={{ color: "#5b6b79" }}>Task antippen zeigt ihn im 3D</span>
          </div>
          {kurzeListe.map(z => (
            <div key={z.task.id} style={{ display: "flex", alignItems: "center", borderTop: "1px solid var(--tc-border-light)", background: farbe(z) }}>
              {taskKnopf(z)}
              <span style={{ flex: "none", padding: "0 8px", fontSize: 13, fontWeight: 600, color: ROT }}>{z.verloren} {z.verloren === 1 ? "Tag" : "Tage"}</span>
            </div>
          ))}
          {kurzeListe.length < verloren.length && <button type="button" className="tc-btn-ghost" style={{ minHeight: 44, fontSize: 12, padding: "0 8px" }} onClick={() => setAlleVerloren(true)}>{verloren.length - kurzeListe.length} weitere anzeigen</button>}
        </section>
      )}

      {zeile("fertig", "Fertig gemeldet", `${fmtZahl(u.ist.fertig)} von ${fmtZahl(u.ist.alle)} ${einheit}`, () => (
        <div style={inhalt}>
          <div title="Laufende Tasks zählen im Soll anteilig nach Arbeitstagen">Bis zu diesem Tag geplant: {fmtZahl(u.sollFertig)} von {fmtZahl(u.ist.alle)} {einheit}. {abstand(dTeile >= 0, dTeile === 0 ? "Wie geplant." : `${fmtZahl(Math.abs(dTeile))} ${dTeile < 0 ? "weniger" : "mehr"} als geplant.`)}</div>
          <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, marginTop: 8 }} onClick={onZuBaufortschritt}>Zum Baufortschritt</button>
        </div>
      ))}
      {zeile("ertrag", "Ertrag", e ? `${chf(e.ist)} CHF` : "keine Einheitspreise", () => (
        <div style={inhalt}>
          {!e ? "Einheitspreise erfasst du im Tab Ressourcen." : <>
            <div style={{ marginBottom: 10 }} title="Ertrag der Tasks × Anteil fertiger Bauteile (nach Anzahl, nicht nach Menge)">{e.soll === undefined ? "Im gemerkten Plan fehlen die Preise."
              : <>Bis zu diesem Tag geplant: {chf(e.soll)} CHF. {abstand(dErtrag >= 0, dErtrag === 0 ? "Wie geplant." : `${chf(Math.abs(dErtrag))} CHF ${dErtrag < 0 ? "weniger" : "mehr"} als geplant.`)}</>}</div>
            <ErtragsDiagramm l={e.linien} />
          </>}
        </div>
      ))}
      {zeile("alle", "Alle Tasks vergleichen", `${fmtZahl(u.zeilen.length)} Tasks`, () => (
        <div style={{ padding: "4px 0 12px" }}>
          <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontVariantNumeric: "tabular-nums" }}>
            <thead><tr><th style={{ ...kopfZelle, textAlign: "left" }}>Task</th><th style={kopfZelle}>Ende Soll</th><th style={kopfZelle}>Ende Ist</th><th style={kopfZelle} title="Verschiebung des Endes in Arbeitstagen: später +, früher −">Abw.</th></tr></thead>
            <tbody>
              {u.zeilen.map(z => {
                const zelle: React.CSSProperties = { padding: "5px 8px", textAlign: "right", borderBottom: "1px solid var(--tc-border-light)", background: farbe(z) };
                return (
                  <tr key={z.task.id}>
                    <td style={{ ...zelle, padding: 0, textAlign: "left" }}>{taskKnopf(z)}</td>
                    <td style={zelle}>{kurz(z.sollEnde, stichtag)}</td>
                    <td style={zelle}>{kurz(z.ende, stichtag)}{z.fertig ? "\u00a0✓" : <span style={{ display: "block", color: "#5b6b79" }}>erwartet</span>}</td>
                    <td style={{ ...zelle, fontWeight: 600, color: z.abw > 0 ? ROT : z.abw < 0 ? GRUEN : GRAU }}>{z.abw > 0 ? `+${z.abw}` : z.abw < 0 ? `−${-z.abw}` : "0"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ marginTop: 10, color: "#5b6b79", lineHeight: 1.5 }}>Abweichung in Arbeitstagen. Erwartet: Offene Tasks beginnen frühestens am nächsten Arbeitstag und nach ihren Vorgängern, ihre Dauer bleibt. Am Terminplan ändert sich dadurch nichts.</div>
        </div>
      ))}
      {gemerkt}
    </div>
  );
}

/** Der Name steht rechts in der Zeile und darf den Titel nicht verdrängen */
const kurzName = (name: string) => (name.length > 34 ? `${name.slice(0, 33)}…` : name);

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
