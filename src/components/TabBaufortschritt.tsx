// TabBaufortschritt.tsx — Bauteile auf der Baustelle oder im Büro als fertig melden und den Stand gegen das Soll zeigen.
// Rechnet nichts selbst: siehe istStand.ts. Bedienflächen mindestens 44 px hoch (Tablet).
import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiInstance } from "../hooks/useApi";
import type { SimProjekt, Task } from "../types";
import { useModellAuswahl } from "../hooks/useModellAuswahl";
import { useStatusFarben } from "../hooks/useStatusFarben";
import { ladeObjektAttribute } from "./modelHelpers";
import type { IstStatus, IstZeile } from "./istStand";
import { bauteileFertigSetzen, bauteileOffenSetzen, bauteilStatus, istEnde, istUebersicht, IST_REIHENFOLGE, IST_STATUS, prozent, sollTermine, findeInListe, taskFertigSetzen, taskOffenSetzen } from "./istStand";

interface Props {
  sim: SimProjekt | null;
  updateSim: (sim: SimProjekt) => void;
  readOnly: boolean;
  api: ApiInstance | null;
  /** steigt, wenn der Viewer eine andere Modellversion geladen hat */
  modellStand: number;
  sichtbar: boolean;
}

const TEILE_SCHRITT = 100; // so viele Bauteile eines Tasks werden auf einmal gezeigt
const heuteIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** 03.03. — mit Jahr, wenn es nicht das Jahr des Stichtags ist */
const kurz = (iso: string | undefined, stichtag: string) => iso ? `${iso.slice(8)}.${iso.slice(5, 7)}.${iso.slice(0, 4) === stichtag.slice(0, 4) ? "" : iso.slice(0, 4)}` : "–";
const anzahlText = (n: number, einzahl: string, mehrzahl: string) => `${n} ${n === 1 ? einzahl : mehrzahl}`;

const KNOPF: React.CSSProperties = { minHeight: 44, height: "auto", padding: "0 14px", fontSize: 13 };
const FELD: React.CSSProperties = { minHeight: 44, padding: "0 10px", fontSize: 13, border: "1px solid var(--tc-border)", borderRadius: 3, background: "#fff", color: "var(--tc-text)", fontFamily: "inherit", boxSizing: "border-box" };

function Zeichen({ s }: { s: IstStatus }) {
  const { symbol, farbe, text } = IST_STATUS[s];
  return <span aria-hidden style={{ flexShrink: 0, width: 20, height: 20, borderRadius: 10, background: farbe, color: text, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700 }}>{symbol}</span>;
}

/** Bauteil, das in der Liste gezeigt werden soll; jedes neue Objekt löst einen Sprung aus */
type Ziel = { taskId: string; guid: string };
type Rueckfrage = { art: "fertig" | "offen"; guids: string[]; datum: string; tasks: Task[]; gewaehlt: string[] };

export default function TabBaufortschritt({ sim, updateSim, readOnly, api, modellStand, sichtbar }: Props) {
  const [stichtag, setStichtag] = useState(heuteIso);
  const [am, setAm] = useState<string | null>(null); // null = wie Stichtag
  const [filter, setFilter] = useState<IstStatus | null>(null);
  const [zu, setZu] = useState<ReadonlySet<string>>(new Set());       // eingeklappte Gruppen
  const [offen, setOffen] = useState<ReadonlySet<string>>(new Set()); // aufgeklappte Tasks
  const [frage, setFrage] = useState<Rueckfrage | null>(null);
  const [ziel, setZiel] = useState<Ziel | null>(null);
  // Klick im 3D: das Bauteil in der Liste aufklappen und dorthin fahren
  const [auswahl, setAuswahl] = useModellAuswahl(api, sichtbar, neu => zeigeInListe(neu));
  const wurzel = useRef<HTMLDivElement>(null);
  // hier und nicht im Task: sonst spränge die Liste bei jedem Filtern oder Aufklappen nochmals
  useEffect(() => { if (ziel) wurzel.current?.querySelector("[data-ziel]")?.scrollIntoView({ block: "center" }); }, [ziel]);
  const { tasks, basisplan } = sim ?? {};
  // versteckt nicht rechnen: der Tab bleibt nach dem ersten Öffnen geladen
  const u = useMemo(() => (sichtbar && tasks ? istUebersicht(tasks, stichtag, basisplan) : null), [sichtbar, tasks, stichtag, basisplan]);
  useStatusFarben(api, u?.bauteile, modellStand);

  const passt = (t: Task) => !filter || (t.objektGuids.length ? t.objektGuids.some(g => u?.bauteile.get(g) === filter) : !!u?.zeilen.some(z => z.task === t && z.status === filter));
  function zeigeInListe(guids: string[]) {
    const fund = u && findeInListe(u.zeilen, guids);
    if (!fund) return;
    const { zeile, guid } = fund;
    setZu(alt => (zeile.pfad.some(g => alt.has(g)) ? new Set([...alt].filter(g => !zeile.pfad.includes(g))) : alt));
    setOffen(alt => (alt.has(zeile.task.id) ? alt : new Set(alt).add(zeile.task.id)));
    if (!passt(zeile.task)) setFilter(null);
    setZiel({ taskId: zeile.task.id, guid });
  }

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;
  if (!u) return null;
  if (u.zeilen.length === 0) return (
    <div className="tc-empty"><div className="tc-empty-title" style={{ fontSize: 15 }}>Noch keine Tasks</div>
      <div style={{ fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen und Bauteilen.</div></div>
  );

  const heute = heuteIso(), datum = am ?? stichtag;
  const mitBauteilen = u.einheit === "bauteile";
  const markiert = [...auswahl].filter(g => u.bauteile.has(g));
  const markiertSet = new Set(markiert);
  const betroffen = markiert.length ? u.zeilen.filter(z => !z.gruppe && z.task.objektGuids.some(g => markiertSet.has(g))).map(z => z.task) : [];
  const fremd = auswahl.size - markiert.length;

  const anwenden = (art: Rueckfrage["art"], ids: string[], guids: string[], d: string) => {
    updateSim(art === "fertig" ? bauteileFertigSetzen(sim, ids, guids, d) : bauteileOffenSetzen(sim, ids, guids));
    setFrage(null);
    setAuswahl([]); // die Markierung würde die neue Farbe im 3D verdecken
  };
  const melden = (art: Rueckfrage["art"]) => {
    // nur Tasks, in denen sich etwas ändert; liegt ein Bauteil in mehreren davon, muss gewählt werden
    const ziel = betroffen.filter(t => t.objektGuids.some(g => markiertSet.has(g) && (art === "fertig" ? !t.ist?.fertig?.[g] : t.ist?.fertig?.[g])));
    if (ziel.length === 0) { // alles schon gemeldet: «Fertig» setzt das neue Datum
      if (art === "fertig") anwenden(art, betroffen.map(t => t.id), markiert, datum);
      return;
    }
    const mehrfach = markiert.some(g => ziel.filter(t => t.objektGuids.includes(g)).length > 1);
    if (!mehrfach) { anwenden(art, ziel.map(t => t.id), markiert, datum); return; }
    const faellig = ziel.filter(t => (sollTermine(t, basisplan).start ?? "") <= datum);
    setFrage({ art, guids: markiert, datum, tasks: ziel, gewaehlt: art === "fertig" && faellig.length ? faellig.map(t => t.id) : art === "fertig" ? [ziel[0].id] : ziel.map(t => t.id) });
  };

  const treffer = u.zeilen.filter(z => !z.gruppe && passt(z.task));
  const gruppenMitTreffer = new Set(treffer.flatMap(z => z.pfad));
  const zeilen = u.zeilen.filter(z => (z.gruppe ? gruppenMitTreffer.has(z.task.id) : passt(z.task)) && !z.pfad.some(g => zu.has(g)));
  const umschalten = (set: ReadonlySet<string>, id: string) => { const n = new Set(set); if (!n.delete(id)) n.add(id); return n; };

  const taskZeile = (z: IstZeile) => {
    const t = z.task, s = z.status!, soll = sollTermine(t, basisplan), ende = istEnde(t, stichtag), auf = offen.has(t.id), hatTeile = t.objektGuids.length > 0;
    const sollText = `${soll.neu ? "neu, Plan" : "Soll"} ${soll.end && soll.start !== soll.end ? `${kurz(soll.start, stichtag)} – ${kurz(soll.end, stichtag)}` : kurz(soll.start, stichtag)}`;
    const statusText = ende ? `${s === "voraus" ? "Voraus, fertig" : "Fertig"} am ${kurz(ende, stichtag)}` : IST_STATUS[s].label;
    const p = prozent(z.fortschritt);
    return (
      <div key={t.id} style={{ borderBottom: "1px solid var(--tc-border-light)", paddingLeft: (z.ebene - 1) * 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0 8px", padding: "4px 0" }}>
          <button type="button" aria-expanded={hatTeile ? auf : undefined} disabled={!hatTeile} onClick={() => setOffen(umschalten(offen, t.id))}
            style={{ flex: "1 1 190px", minWidth: 0, minHeight: 44, display: "flex", alignItems: "center", gap: 8, background: "none", border: "none", padding: "2px 0", textAlign: "left", fontFamily: "inherit", color: "var(--tc-text)", cursor: hatTeile ? "pointer" : "default" }}>
            <span aria-hidden style={{ width: 10, flexShrink: 0, fontSize: 8, color: "#5b6b79", textAlign: "center", visibility: hatTeile ? "visible" : "hidden", transform: `scaleX(1.6) rotate(${auf ? 0 : -90}deg)` }}>▼</span>
            <Zeichen s={s} />
            <span style={{ minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{t.name}</span>
              <span style={{ display: "block", fontSize: 12, color: s === "spaet" ? "#8f1d2f" : "#4b5a67" }}>{statusText} · {sollText}</span>
            </span>
          </button>
          {hatTeile && (
            <span style={{ width: 82, fontSize: 12, color: "#4b5a67", fontVariantNumeric: "tabular-nums" }}>
              {z.fortschritt.fertig} von {z.fortschritt.alle}
              <span style={{ display: "block", height: 5, marginTop: 3, background: "#e4e9ed", borderRadius: 3, overflow: "hidden" }}><span style={{ display: "block", height: "100%", width: `${p}%`, background: "#2f6f3f" }} /></span>
            </span>
          )}
          {!readOnly && (z.fortschritt.fertig < z.fortschritt.alle
            ? <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, fontSize: 12, color: "var(--tc-text-2)" }} disabled={!datum}
                title={`${hatTeile ? "Alles, was in diesem Task noch offen ist," : "Diesen Task"} am ${kurz(datum, "")} als fertig melden`} onClick={() => updateSim(taskFertigSetzen(sim, t.id, datum, stichtag))}>{hatTeile ? "Ganzer Task fertig" : "✓ Fertig"}</button>
            : !hatTeile && <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, fontSize: 12, color: "var(--tc-text-2)" }} onClick={() => updateSim(taskOffenSetzen(sim, t.id))}>Wieder offen</button>)}
        </div>
        {auf && hatTeile && <Teile t={t} status={bauteilStatus(t, stichtag, basisplan)} stichtag={stichtag} api={api} markiert={markiertSet} ziel={ziel?.taskId === t.id ? ziel : null}
          onKlick={g => (markiertSet.has(g) ? setAuswahl(markiert.filter(x => x !== g)) : setAuswahl([...markiert, g], true))} />}
      </div>
    );
  };

  return (
    <div ref={wurzel} style={{ padding: 14, paddingBottom: auswahl.size ? 180 : 14, fontSize: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", marginBottom: 10 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{u.gesamt.fertig} von {u.gesamt.alle} {mitBauteilen ? "Bauteilen" : "Tasks"} fertig, {prozent(u.gesamt)} %</div>
          <div style={{ fontSize: 12, color: "#5b6b79" }}>Verglichen mit {basisplan ? `Basisplan «${basisplan.name}»` : "dem aktuellen Terminplan"}</div>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>Stand am
          <input type="date" style={FELD} value={stichtag} onChange={e => { if (e.target.value) setStichtag(e.target.value); }} /></label>
      </div>
      <div role="img" aria-label={IST_REIHENFOLGE.map(s => `${IST_STATUS[s].label} ${u.zaehler[s]}`).join(", ")} style={{ display: "flex", height: 12, borderRadius: 3, overflow: "hidden", background: "#e4e9ed", marginBottom: 8 }}>
        {IST_REIHENFOLGE.map(s => u.zaehler[s] > 0 && <span key={s} style={{ flex: `${u.zaehler[s]} 0 0`, background: IST_STATUS[s].farbe }} />)}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {IST_REIHENFOLGE.map(s => (
          <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(filter === s ? null : s)}
            title={filter === s ? "Wieder alle Tasks zeigen" : `Nur Tasks mit «${IST_STATUS[s].label}» zeigen`}
            style={{ minHeight: 44, padding: "0 12px 0 8px", display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontFamily: "inherit", cursor: "pointer", borderRadius: 22, border: `1px solid ${filter === s ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: filter === s ? "var(--tc-blue-light)" : "#fff", color: filter === s ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}><Zeichen s={s} />{IST_STATUS[s].label} {u.zaehler[s]}</button>
        ))}
      </div>

      {/* bleibt auch beim Markieren stehen, sonst springt die Liste unter dem Finger weg */}
      {mitBauteilen && (
        <div style={{ padding: "10px 12px", marginBottom: 10, borderRadius: 4, border: "1px solid var(--tc-border)", background: "#f7f9fb", color: "var(--tc-text-2)", lineHeight: 1.5 }}>
          {readOnly ? "Du kannst den Stand ansehen. Melden kann, wer diese Simulation bearbeiten darf." : "Bauteile im 3D anklicken oder in der Liste antippen, um sie fertig zu melden. Die Liste springt zum Bauteil, das du im 3D anklickst."}
        </div>
      )}
      {/* fest am unteren Rand statt sticky: im Viewer scrollt die ganze Seite, sticky würde in langen Listen mitlaufen */}
      {auswahl.size > 0 && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 20, padding: "10px 14px", borderTop: "2px solid #d9a900", background: "#fff8df", boxShadow: "0 -4px 12px rgba(0,0,0,.12)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {markiert.length === 0
              ? <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{fremd === 1 ? "Dieses Bauteil gehört" : `Diese ${fremd} Bauteile gehören`} zu keinem Task mit Fortschritt.</div>
              : <button type="button" title="In der Liste zeigen" onClick={() => zeigeInListe(markiert)}
                  style={{ flex: 1, minWidth: 0, minHeight: 44, padding: 0, border: "none", background: "none", fontFamily: "inherit", fontSize: 13, color: "var(--tc-text)", textAlign: "left", overflowWrap: "anywhere", cursor: "pointer" }}>
                  <strong>{anzahlText(markiert.length, "Bauteil", "Bauteile")} markiert:</strong> <span style={{ textDecoration: "underline" }}>{betroffen.slice(0, 2).map(t => t.name).join(", ")}</span>{betroffen.length > 2 ? ` und ${betroffen.length - 2} weitere` : ""}</button>}
            <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, fontSize: 12, color: "var(--tc-text-2)" }} onClick={() => setAuswahl([])}>Auswahl aufheben</button>
          </div>
          {!readOnly && markiert.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>Betoniert am
                <input type="date" style={FELD} max={heute > stichtag ? heute : stichtag} value={datum} onChange={e => setAm(e.target.value || null)} /></label>
              <button type="button" className="tc-btn-primary" style={{ ...KNOPF, flex: "1 1 130px", fontSize: 14 }} onClick={() => melden("fertig")}>✓ Fertig</button>
              <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, color: "var(--tc-text-2)" }} disabled={!betroffen.some(t => markiert.some(g => t.ist?.fertig?.[g]))} onClick={() => melden("offen")}>Wieder offen</button>
            </div>
          )}
        </div>
      )}
      {!readOnly && datum > stichtag && <div style={{ marginBottom: 10, color: "#8a5a00" }}>Das Fertig-Datum liegt nach «Stand am». Die Meldung zählt erst ab dem {kurz(datum, "")}.</div>}

      {zeilen.map(z => z.gruppe ? (
        <button key={z.task.id} type="button" aria-expanded={!zu.has(z.task.id)} onClick={() => setZu(umschalten(zu, z.task.id))}
          style={{ width: "100%", minHeight: 44, display: "flex", alignItems: "center", gap: 8, padding: "0 8px", paddingLeft: 8 + (z.ebene - 1) * 10, border: "none", borderBottom: "1px solid var(--tc-border-light)", background: "#f1f5f8", fontFamily: "inherit", fontSize: 13, fontWeight: 600, color: "var(--tc-text)", textAlign: "left", cursor: "pointer" }}>
          <span aria-hidden style={{ fontSize: 9, display: "inline-block", transform: `scaleX(1.6) rotate(${zu.has(z.task.id) ? -90 : 0}deg)` }}>▼</span>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{z.task.name}</span>
          <span style={{ fontWeight: 400, fontSize: 12, color: "#4b5a67", whiteSpace: "nowrap" }}>{z.fortschritt.fertig} von {z.fortschritt.alle}</span>
        </button>
      ) : taskZeile(z))}
      {zeilen.length === 0 && <div style={{ padding: 12, color: "#5b6b79" }}>Keine Tasks in dieser Auswahl.</div>}

      {frage && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}
          onClick={() => setFrage(null)} onKeyDown={e => { if (e.key === "Escape") setFrage(null); }}>
          <div role="dialog" aria-modal aria-labelledby="ist-frage" style={{ background: "#fff", borderRadius: 8, width: "min(420px, 100%)", maxHeight: "100%", overflowY: "auto", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }} onClick={e => e.stopPropagation()}>
            <div id="ist-frage" style={{ padding: "14px 18px", fontSize: 16, fontWeight: 700, borderBottom: "1px solid var(--tc-border-light)" }}>{frage.art === "fertig" ? "Welcher Task ist fertig?" : "Welcher Task ist wieder offen?"}</div>
            <div style={{ padding: "12px 18px", fontSize: 13, lineHeight: 1.5 }}>
              <div style={{ marginBottom: 6, color: "var(--tc-text-2)" }}>Markierte Bauteile liegen in mehreren Tasks. Der Stand gilt je Task einzeln.</div>
              {frage.tasks.map((t, i) => {
                const soll = sollTermine(t, basisplan);
                return (
                  <label key={t.id} style={{ minHeight: 44, display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
                    <input type="checkbox" autoFocus={i === 0} style={{ width: 20, height: 20, flexShrink: 0 }} checked={frage.gewaehlt.includes(t.id)}
                      onChange={() => setFrage({ ...frage, gewaehlt: [...umschalten(new Set(frage.gewaehlt), t.id)] })} />
                    <span>{t.name}<span style={{ display: "block", fontSize: 12, color: "#5b6b79" }}>Soll {kurz(soll.start, stichtag)} – {kurz(soll.end, stichtag)}</span></span>
                  </label>
                );
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "0 18px 16px" }}>
              <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, color: "var(--tc-text-2)" }} onClick={() => setFrage(null)}>Abbrechen</button>
              <button type="button" className="tc-btn-primary" style={KNOPF} disabled={frage.gewaehlt.length === 0} onClick={() => anwenden(frage.art, frage.gewaehlt, frage.guids, frage.datum)}>{frage.art === "fertig" ? "✓ Fertig" : "Wieder offen"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Aufgeklappter Task: seine Bauteile als Knöpfe zum Markieren, Namen aus dem Modell */
function Teile({ t, status, stichtag, api, markiert, ziel, onKlick }: { t: Task; status: Map<string, IstStatus>; stichtag: string; api: ApiInstance | null; markiert: ReadonlySet<string>; ziel: Ziel | null; onKlick: (guid: string) => void }) {
  const [gewuenscht, setAnzahl] = useState(TEILE_SCHRITT);
  const [namen, setNamen] = useState<Map<string, string>>(new Map());
  const guids = useMemo(() => [...new Set(t.objektGuids)], [t.objektGuids]);
  // liegt das gesuchte Bauteil weiter hinten, so viele Schritte zeigen, bis es dabei ist
  const anzahl = Math.max(gewuenscht, ziel ? Math.ceil((guids.indexOf(ziel.guid) + 1) / TEILE_SCHRITT) * TEILE_SCHRITT : 0);
  useEffect(() => {
    if (!api) return;
    let weg = false;
    ladeObjektAttribute(api, guids.slice(0, anzahl))
      .then(w => { if (!weg) setNamen(new Map([...w].flatMap(([g, x]) => x["Product||Product Name"] ? [[g, x["Product||Product Name"]]] : []))); })
      .catch(() => { /* dann bleiben die Nummern */ });
    return () => { weg = true; };
  }, [api, guids, anzahl]);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 6, padding: "2px 0 10px 46px" }}>
      {guids.slice(0, anzahl).map((g, i) => {
        const s = status.get(g) ?? "offen", an = markiert.has(g), d = t.ist?.fertig?.[g];
        return (
          <button key={g} data-ziel={g === ziel?.guid || undefined} type="button" aria-pressed={an} onClick={() => onKlick(g)}
            style={{ minHeight: 44, display: "flex", alignItems: "center", gap: 8, padding: "4px 8px", textAlign: "left", fontFamily: "inherit", fontSize: 12, color: "var(--tc-text)", cursor: "pointer", borderRadius: 4, border: `1px solid ${an ? "#d9a900" : "var(--tc-border)"}`, background: an ? "#fff8df" : "#fff", boxShadow: an ? "inset 0 0 0 1px #d9a900" : undefined }}>
            <Zeichen s={s} />
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{namen.get(g) ?? "Bauteil"} <span style={{ color: "#5b6b79" }}>{i + 1}</span>
              <span style={{ display: "block", color: "#5b6b79" }}>{d ? `fertig am ${kurz(d, stichtag)}` : IST_STATUS[s].label}</span></span>
          </button>
        );
      })}
      {guids.length > anzahl && <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, fontSize: 12, color: "var(--tc-text-2)" }} onClick={() => setAnzahl(anzahl + TEILE_SCHRITT)}>Weitere {Math.min(TEILE_SCHRITT, guids.length - anzahl)} von {guids.length} zeigen</button>}
    </div>
  );
}
