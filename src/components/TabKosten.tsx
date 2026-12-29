// TabKosten.tsx — Was bleibt übrig? Oben die Marge, darunter die Marge je Gewerk (Klick zeigt die Leistungspositionen); Verlauf über die
// Zeit und Tabelle mit allen Beträgen sind zugeklappt. Aus Mengen × Stammdaten-Raten je Task, gruppiert nach Gewerk und
// Bauteil-Kürzel. Keine Eingabe (Mengen/Kürzel werden im Tab Kalkulation gepflegt), einzig der Hinweis korrigiert falsche Mengen.
//  - Ertrag     = Menge × Einheitspreis (Tab Ressourcen "Einheitspreis [CHF/Einh.]")
//  - Lohnkosten = Menge × Leistungswert × Lohnansatz (Tab Ressourcen "Lohnansatz [CHF/h]")
//  - Marge      = Ertrag − Lohnkosten
// Siehe ertragUndLohnJeGewerk() in stammdatenHelpers.ts und ertragsoptik() in avorHelpers.ts (Verlauf über die Zeit).
import { useState } from "react";
import type { SimProjekt } from "../types";
import { istGruppe, parseDateUniversal } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { LEERE_STAMMDATEN, ertragUndLohnJeGewerk } from "./stammdatenHelpers";
import { ertragsoptik } from "./avorHelpers";
import { BASISPLAN_FARBE, verlaufAufGemeinsamerAchse } from "./basisplan";
import { dreiDZustandAufTagSetzen, tagVonDatum } from "./dreiDHeuteHelper";
import { TimeSeriesChart, useEingeklappt, FARBEN } from "./cockpitCharts";
import PlausiHinweis from "./PlausiHinweis";
import { Antwort, KlappZeile } from "./WasFehltKarte";

interface Props { sim: SimProjekt | null; /** fehlt ohne Schreibrecht */ updateSim?: (s: SimProjekt) => void; projectId?: string | null; api?: ApiInstance | null; sharedNadelTag?: React.MutableRefObject<number>; }

import { fmtBetragKurz, fmtZahlFix2 } from "./zahlFormat";
// Tab Kosten: Beträge und Prozente immer mit genau 2 Nachkommastellen
const fmtChf = fmtZahlFix2;
const LOHN_FARBE = "#e8a06a", MARGE_FARBE = "#5bb974", VERLUST_FARBE = "#b3261e";

type Summe = { ertrag: number; lohnkosten: number };
const LEER: Summe = { ertrag: 0, lohnkosten: 0 };
const plus = (a: Summe, b: Summe): Summe => ({ ertrag: a.ertrag + b.ertrag, lohnkosten: a.lohnkosten + b.lohnkosten });

function heuteIsoUndDatum(): { iso: string; datum: Date } {
  const datum = new Date();
  datum.setHours(0, 0, 0, 0);
  const iso = `${datum.getFullYear()}-${String(datum.getMonth() + 1).padStart(2, "0")}-${String(datum.getDate()).padStart(2, "0")}`;
  return { iso, datum };
}

export default function TabKosten({ sim, updateSim, projectId = null, api, sharedNadelTag }: Props) {
  const { eingeklappt: offen, toggle } = useEingeklappt(projectId, "kosten-offen"); // true = aufgeklappt; je Gewerk "g:<key>"
  // null = Stammdaten-Reihenfolge (wie Tab Ressourcen), sonst höchster/niedrigster Ertrag zuoberst —
  // sortiert sowohl die Gewerk-Gruppen (nach Gesamtsumme) als auch die Kürzel-Zeilen darin.
  const [kostenSortRichtung, setKostenSortRichtung] = useState<"desc" | "asc" | null>(null);
  // Klick ins kumulierte Diagramm setzt eine Tages-Markierung und springt — wie in Tab AVOR —
  // im 3D-Modell auf diesen Tag. Ohne Auswahl markiert das Diagramm weiterhin "Heute".
  const [ausgewaehlterTag, setAusgewaehlterTag] = useState<number | null>(null);
  const [klickErgebnis, setKlickErgebnis] = useState<string | null>(null);

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const kalender = sim.kalender ?? LEERER_KALENDER;

  // Summen je Gewerk und je (Gewerk, Kürzel) — anzahl = Tasks mit Menge in diesem Gewerk
  const jeGewerk = new Map<string, Summe>();
  const jeGewerkKuerzel = new Map<string, Summe & { anzahl: number }>();
  let gesamt: Summe = LEER;
  sim.tasks.forEach((t, i) => {
    if (t.isGroup || istGruppe(sim.tasks, i) || !t.bauteilKuerzel) return;
    for (const [gewerkKey, w] of ertragUndLohnJeGewerk(t, stammdaten)) {
      gesamt = plus(gesamt, w);
      jeGewerk.set(gewerkKey, plus(jeGewerk.get(gewerkKey) ?? LEER, w));
      const key = `${gewerkKey}::${t.bauteilKuerzel}`;
      const bisher = jeGewerkKuerzel.get(key) ?? { ...LEER, anzahl: 0 };
      jeGewerkKuerzel.set(key, { ...plus(bisher, w), anzahl: bisher.anzahl + 1 });
    }
  });
  const marge = gesamt.ertrag - gesamt.lohnkosten;
  const margeProzent = gesamt.ertrag > 0 ? (marge / gesamt.ertrag) * 100 : 0;
  // Mit Basisplan liegen beide Verläufe auf derselben Tagesachse (beginnt oder endet das Soll ausserhalb, reicht sie weiter)
  const { aktuell: ertrag, basis: ertragBasis } = verlaufAufGemeinsamerAchse(ertragsoptik(sim.tasks, stammdaten, kalender), sim.basisplan?.verlauf ?? []);

  // Gruppierte Liste unten — wie Tab Ressourcen: jede Kategorie mit Titel + Summen, darunter JEDES dort konfigurierte
  // Kürzel, auch wenn (noch) keine Menge erfasst ist. Ein Kürzel mit Raten in mehreren Gewerken (z.B. "WB" in Schalung
  // UND Beton) erscheint bewusst mehrfach — je Gewerk mit dem dortigen Teilbetrag.
  const gewerkeGruppiert = stammdaten.gewerke.filter(g => g.raten.length > 0).map(g => ({
    g,
    summe: jeGewerk.get(g.key) ?? LEER,
    raten: g.raten.map(r => ({ r, ...(jeGewerkKuerzel.get(`${g.key}::${r.kuerzel}`) ?? { ...LEER, anzahl: 0 }) })),
  }));
  // Marge je Gewerk: höchste zuoberst, nur Gewerke mit Beträgen
  const margen = gewerkeGruppiert.filter(e => e.summe.ertrag > 0 || e.summe.lohnkosten > 0)
    .sort((a, b) => (b.summe.ertrag - b.summe.lohnkosten) - (a.summe.ertrag - a.summe.lohnkosten));
  const groesster = Math.max(1, ...margen.map(e => Math.max(e.summe.ertrag, e.summe.lohnkosten)));
  const gewerkeAnzeige = !kostenSortRichtung ? gewerkeGruppiert : (() => {
    const richt = kostenSortRichtung === "desc" ? -1 : 1;
    return [...gewerkeGruppiert]
      .map(e => ({ ...e, raten: [...e.raten].sort((a, b) => (a.ertrag - b.ertrag) * richt) }))
      .sort((a, b) => (a.summe.ertrag - b.summe.ertrag) * richt);
  })();

  // "Heute"-Bezug: Position im kumulierten Verlauf + 3D-Baufortschritt von heute.
  const { iso: heuteIso, datum: heute } = heuteIsoUndDatum();
  const heuteIdxRoh = ertrag.findIndex(e => e.tag === heuteIso);
  const vorProjektstart = ertrag.length > 0 && heuteIso < ertrag[0].tag;
  const heuteIdx = heuteIdxRoh >= 0 ? heuteIdxRoh : (vorProjektstart ? -1 : ertrag.length - 1);
  const ertragHeute = heuteIdx >= 0 ? ertrag[heuteIdx].ertragKum : 0;
  const ertragBasisGesamt = ertragBasis.length ? ertragBasis[ertragBasis.length - 1].ertragKum : null;
  const vorsprungHeute = heuteIdx >= 0 && ertragBasis.length ? ertragHeute - ertragBasis[heuteIdx].ertragKum : null;
  const lohnHeute = heuteIdx >= 0 ? ertrag[heuteIdx].kostenKum : 0;

  const allStarts = sim.tasks.map(t => parseDateUniversal(t.start)).filter((d): d is Date => !!d);
  const minDate = allStarts.length > 0 ? new Date(Math.min(...allStarts.map(d => d.getTime()))) : null;

  const aktiverMarkerIdx = ausgewaehlterTag ?? (heuteIdx >= 0 ? heuteIdx : null);
  const ausgewaehltesDatumIso = ausgewaehlterTag != null ? ertrag[ausgewaehlterTag]?.tag ?? null : null;
  const aktivesMarkerLabel = ausgewaehltesDatumIso
    ? (parseDateUniversal(ausgewaehltesDatumIso)?.toLocaleDateString("de-CH") ?? ausgewaehltesDatumIso)
    : "Heute";

  // Klick ins kumulierte Diagramm: Markierung setzen, "geteilte Nadel" (siehe App.tsx) für
  // andere Tabs synchron halten und — falls ein Modell verbunden ist — den 3D-Zustand auf diesen Tag
  // springen, genau wie onChartTagKlick in Tab AVOR.
  async function onChartTagKlick(iso: string, idx: number) {
    setAusgewaehlterTag(idx);
    setKlickErgebnis(null);
    const datum = parseDateUniversal(iso);
    if (sharedNadelTag && datum) sharedNadelTag.current = datum.getTime();
    if (!api || !minDate) return;
    const tag = tagVonDatum(iso, minDate);
    const aktive = await dreiDZustandAufTagSetzen(api, sim!.tasks, minDate, tag, true, (sim!.ausgeschlossen ?? []).map(a => a.guid), !sim!.genauNachUhrzeit);
    setKlickErgebnis(aktive.length > 0 ? `${aktive.length} Task${aktive.length === 1 ? "" : "s"} aktiv` : "Keine aktiven Tasks");
  }

  if (stammdaten.gewerke.length === 0) {
    return (
      <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>
        Noch keine Werte — im Tab Ressourcen zuerst Kategorien/Leistungspositionen mit Einheitspreis und Leistungswert anlegen, dann in Tab Kalkulation Leistungsposition und Mengen erfassen.
      </div>
    );
  }

  const spalte = (breite: number): React.CSSProperties => ({ width: breite, textAlign: "right", flexShrink: 0 });
  const anzahlRaten = gewerkeGruppiert.reduce((n, e) => n + e.raten.length, 0);
  const margeFarbe = (m: number) => m < 0 ? "var(--tc-red)" : undefined;

  return (
    <div style={{ padding: 14, fontSize: 12 }}>
      {margen.length === 0 ? (
        <Antwort frage="Was bleibt übrig?" antwort="Noch keine Beträge" gelb>Es fehlen Einheitspreise (Tab Ressourcen) oder Mengen (Tab Kalkulation).</Antwort>
      ) : (
        <Antwort frage="Was bleibt übrig?" antwort={marge < 0 ? `${fmtBetragKurz(-marge)} CHF Verlust` : `${fmtBetragKurz(marge)} CHF Marge`} gelb={marge < 0}>
          {marge >= 0 && gesamt.ertrag > 0 && <>{Math.round(margeProzent)} % vom Ertrag: </>}{fmtBetragKurz(gesamt.ertrag)} Ertrag, {fmtBetragKurz(gesamt.lohnkosten)} Lohnkosten
        </Antwort>
      )}
      <PlausiHinweis sim={sim} updateSim={updateSim} preise />

      {margen.length > 0 && (
        <section aria-label="Marge je Gewerk" style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 12px", marginBottom: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 700, marginRight: "auto" }}>Marge je Gewerk</span>
            {([["Lohnkosten", LOHN_FARBE], ["Marge", MARGE_FARBE], ...(margen.some(e => e.summe.lohnkosten > e.summe.ertrag) ? [["Verlust", VERLUST_FARBE]] : [])]).map(([text, farbe]) => (
              <span key={text} style={{ display: "flex", alignItems: "center", gap: 5, color: "#4b5a67" }}><span style={{ width: 9, height: 9, background: farbe }} />{text}</span>
            ))}
          </div>
          {margen.map(({ g, summe, raten }) => {
            const m = summe.ertrag - summe.lohnkosten, auf = !!offen[`g:${g.key}`], breite = (v: number) => `${v / groesster * 100}%`;
            return (
              <div key={g.key} style={{ borderTop: "1px solid var(--tc-border-light)" }}>
                <button type="button" aria-expanded={auf} title={`Ertrag ${fmtChf(summe.ertrag)} CHF, Lohnkosten ${fmtChf(summe.lohnkosten)} CHF, Marge ${fmtChf(m)} CHF`} onClick={() => toggle(`g:${g.key}`)}
                  style={{ display: "block", width: "100%", minHeight: 44, padding: "8px 4px", border: "none", background: "none", textAlign: "left", fontFamily: "inherit", fontSize: 13, color: "var(--tc-text)", cursor: "pointer" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span aria-hidden style={{ fontSize: 9, transform: auf ? "rotate(90deg)" : undefined }}>▶</span>
                    <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{g.label || "(ohne Namen)"}</span>
                    <span style={{ fontWeight: 600, whiteSpace: "nowrap", color: margeFarbe(m) }}>{fmtBetragKurz(m)}</span>
                  </span>
                  <span aria-hidden style={{ display: "flex", height: 8, marginTop: 6, marginLeft: 17 }}>
                    <span style={{ width: breite(Math.min(summe.ertrag, summe.lohnkosten)), background: LOHN_FARBE }} />
                    <span style={{ width: breite(Math.abs(m)), minWidth: 2, background: m < 0 ? VERLUST_FARBE : MARGE_FARBE }} />
                  </span>
                </button>
                {auf && <div style={{ padding: "0 4px 8px 21px" }}>
                  {raten.filter(r => r.anzahl > 0).map(({ r, ertrag: e, lohnkosten: l }) => (
                    <div key={r.kuerzel} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderTop: "1px solid var(--tc-border-light)" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ overflowWrap: "anywhere" }}>{r.bezeichnung || r.kuerzel}</div>
                        <div style={{ fontSize: 11, color: "#4b5a67" }}>Ertrag {fmtBetragKurz(e)}, Lohnkosten {fmtBetragKurz(l)}</div>
                      </div>
                      <span style={{ fontWeight: 600, whiteSpace: "nowrap", color: margeFarbe(e - l) }}>{fmtBetragKurz(e - l)}</span>
                    </div>
                  ))}
                </div>}
              </div>
            );
          })}
        </section>
      )}

      {ertrag.length > 0 && margen.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <KlappZeile titel="Verlauf über die Zeit" info="Diagramm" offen={!!offen["verlauf"]} onToggle={() => toggle("verlauf")} />
          {offen["verlauf"] && <div style={{ padding: "10px 0 12px" }}>
            <TimeSeriesChart tage={ertrag.map(e => e.tag)} einheit="CHF" formatWert={fmtBetragKurz} modus="linie"
              markerIdx={aktiverMarkerIdx} markerLabel={aktivesMarkerLabel} onTagKlick={onChartTagKlick}
              serien={[
                { key: "ertrag", label: "Ertrag", color: FARBEN.kategorial[0], werte: ertrag.map(e => e.ertragKum) },
                { key: "lohn", label: "Lohnkosten", color: FARBEN.kategorial[1], werte: ertrag.map(e => e.kostenKum) },
                { key: "marge", label: "Marge", color: FARBEN.kategorial[2], werte: ertrag.map(e => e.ertragKum - e.kostenKum) },
              ]}
              weitereLinien={ertragBasis.length ? [{ key: "basisplan", label: "Ertrag gemerkter Plan", farbe: BASISPLAN_FARBE, werte: ertragBasis.map(e => e.ertragKum) }] : undefined} />
            {ausgewaehltesDatumIso && (
              <div style={{ marginTop: 6, color: "var(--tc-text-3)" }}>📍 {aktivesMarkerLabel}{!api && ", kein 3D-Modell verbunden"}{klickErgebnis && api ? `, ${klickErgebnis}` : ""}</div>
            )}
            <div style={{ marginTop: 6, lineHeight: 1.5, color: "var(--tc-text-2)" }}>
              Geplant bis heute ({heute.toLocaleDateString("de-CH")}): <strong>{fmtChf(ertragHeute - lohnHeute)} CHF Marge</strong>, Ertrag {fmtChf(ertragHeute)} CHF, Lohnkosten {fmtChf(lohnHeute)} CHF.
              {vorsprungHeute !== null && Math.abs(vorsprungHeute) >= 0.01 && <> Das ist <strong>{fmtChf(Math.abs(vorsprungHeute))} CHF {vorsprungHeute < 0 ? "weniger" : "mehr"} Ertrag</strong> als im gemerkten Plan «{sim.basisplan?.name}».</>}
              {ertragBasisGesamt !== null && Math.abs(ertragBasisGesamt - gesamt.ertrag) >= 0.01 && <> Ganzer Ertrag im gemerkten Plan: {fmtChf(ertragBasisGesamt)} CHF.</>}
            </div>
          </div>}
        </div>
      )}

      <KlappZeile titel="Tabelle mit allen Beträgen" info={anzahlRaten === 1 ? "1 Position" : `${anzahlRaten} Positionen`} offen={!!offen["tabelle"]} onToggle={() => toggle("tabelle")} />
      {offen["tabelle"] && <div style={{ overflowX: "auto", paddingTop: 6 }}><div style={{ minWidth: 560 }}>
      <div style={{ display: "flex", gap: 6, fontSize: 11, color: "var(--tc-text-3)", padding: "4px 0", fontWeight: 600 }}>
        <span style={{ width: 110, flexShrink: 0 }}>Leistungsposition</span>
        <span style={{ flex: 1, minWidth: 0 }}>Bezeichnung</span>
        <span style={{ ...spalte(100), display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 3, cursor: "pointer", userSelect: "none" }}
          onClick={() => setKostenSortRichtung(r => r === "desc" ? "asc" : r === "asc" ? null : "desc")}
          title="Nach Ertrag sortieren (höchster zuoberst)">
          Ertrag CHF
          {kostenSortRichtung && <span style={{ fontSize: 8 }}>{kostenSortRichtung === "desc" ? "▼" : "▲"}</span>}
        </span>
        <span style={spalte(100)}>Lohnkosten CHF</span>
        <span style={spalte(100)}>Marge CHF</span>
      </div>
      {gewerkeAnzeige.map(({ g, summe, raten }) => (
        <div key={g.key} style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 0 3px", fontWeight: 700, fontSize: 12, borderBottom: "1px solid var(--tc-border)" }}>
            <span style={{ flex: 1, minWidth: 0 }}>{g.label || "(ohne Namen)"}</span>
            <span style={spalte(100)}>{fmtChf(summe.ertrag)}</span>
            <span style={spalte(100)}>{fmtChf(summe.lohnkosten)}</span>
            <span style={{ ...spalte(100), color: margeFarbe(summe.ertrag - summe.lohnkosten) }}>{fmtChf(summe.ertrag - summe.lohnkosten)}</span>
          </div>
          {raten.map(({ r, ertrag: e, lohnkosten: l, anzahl }) => {
            const leer = anzahl === 0;
            return (
              <div key={r.kuerzel} style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 0", borderBottom: "1px solid var(--tc-border-light)", color: leer ? "#aaa" : undefined }}>
                <span style={{ width: 110, flexShrink: 0, fontWeight: 600 }}>{r.kuerzel}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: r.npk || r.ebkp ? 1.3 : undefined }}>
                  {r.bezeichnung}
                  {(r.npk || r.ebkp) && <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", fontSize: 10, lineHeight: 1.3, color: "var(--tc-text-3)" }}>
                    {[r.npk && `NPK ${r.npk}`, r.ebkp && `eBKP ${r.ebkp}`].filter(Boolean).join(" · ")}
                  </span>}
                </span>
                <span style={spalte(100)}>{fmtChf(e)}</span>
                <span style={spalte(100)}>{fmtChf(l)}</span>
                <span style={{ ...spalte(100), color: leer ? undefined : margeFarbe(e - l) }}>{fmtChf(e - l)}</span>
              </div>
            );
          })}
        </div>
      ))}
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 0 0", fontWeight: 700 }}>
        <span style={{ flex: 1, textAlign: "right" }}>Gesamt</span>
        <span style={spalte(100)}>{fmtChf(gesamt.ertrag)}</span>
        <span style={spalte(100)}>{fmtChf(gesamt.lohnkosten)}</span>
        <span style={{ ...spalte(100), color: margeFarbe(marge) }}>{fmtChf(marge)}</span>
      </div>
      </div></div>}
    </div>
  );
}
