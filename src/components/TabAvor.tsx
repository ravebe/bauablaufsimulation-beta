// TabAvor.tsx — Reichen Leute und Kräne? Oben die Antwort (avorAntwort.ts), darunter wo es eng wird und wo noch Luft ist, je mit «Zeigen»
// zum passenden Tag. Die Diagramme (Personal, Kräne, Mengen) sind zugeklappt; abgeleitet aus Tab Kalkulation und den Stammdaten aus Ressourcen.
import { useState, useEffect, useMemo, useRef } from "react";
import type { SimProjekt, Zeitraster } from "../types";
import { parseDateUniversal, nsKey } from "../types";
import { LEERER_KALENDER } from "./kalenderHelpers";
import { LEERE_STAMMDATEN, hatKranpflichtigeRaten } from "./stammdatenHelpers";
import { personalauslastung, kolonnenJeTag, mengenProTag, optimaleTagesleistung } from "./avorHelpers";
import { tagesplan, aufwandCache, unternehmerLabel } from "./tagesplan";
import type { Tagesplan } from "./tagesplan";
import type { TagWert } from "./avorHelpers";
import { kranstundenProKranUndBucket, zeitraeumeUeberKapazitaet, kranPersonalMaxImBereich, RICHTWERT_PERSONEN_PRO_KRAN, eingeplantesPersonalJeTag, hatKranPersonal, durchschnittlicheAuslastung, kranLuecken, arbeitstageInBereich } from "./kranHelpers";
import { KranLueckenHinweis } from "./KranPersonalEditor";
import Tagesablauf from "./Tagesablauf";
import { letzteEinstellungen } from "./bauablaufAktualisieren";
import { optimiereImHintergrund } from "./optimierLauf";
import { begriffeVon } from "./begriffe";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { personenstundenProKranUndBucket, personalRichtwertJeBucket } from "./kapazitaetsCheckHelpers";
import { dreiDZustandAufTagSetzen, tagVonDatum } from "./dreiDHeuteHelper";
import type { ApiInstance } from "../hooks/useApi";
import { TimeSeriesChart, KranBalkenChart, useEingeklappt, useChartZoom, useChartHoehe, ChartResizeHandle, FARBEN } from "./cockpitCharts";
import PlausiHinweis from "./PlausiHinweis";
import { avorAntwort } from "./avorAntwort";
import type { AvorPunkt } from "./avorAntwort";
import { Antwort, KlappZeile } from "./WasFehltKarte";
import type { Serie, KategorieSerie, DetailSpalte, DetailZeile } from "./cockpitCharts";
import { fmtZahl } from "./zahlFormat";
import PunkteMenu from "./PunkteMenu";
import { personalbedarfAlsCsv, alsCsv, csvZahl, datumCh } from "./avorExportHelpers";

function csvHerunterladen(inhalt: string, dateiname: string) {
  const blob = new Blob([inhalt], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = dateiname; a.click();
  URL.revokeObjectURL(url);
}

interface Props { sim: SimProjekt | null; updateSim: (s: SimProjekt) => void; readOnly?: boolean; projectId?: string | null; api?: ApiInstance | null; sharedNadelTag?: React.MutableRefObject<number>;
  /** Knopf «Zur Kranplanung» im Hinweis «Kran fehlt» → Tab Ressourcen → Kräne & Personal */
  onZuKranplanung?: () => void;
  /** Sprung aus Tab Ressourcen («Zur Kranoptik»): bei jeder Erhöhung die Kranoptik aufklappen und dorthin scrollen */
  kranoptikSignal?: number; }

/** Zugeklapptes Diagramm: Zeile mit Zusammenfassung, offen darunter die Umschalter und das Diagramm */
function Diagramm({ titel, info, offen, onToggle, aktionen, oben, innenRef, children }: { titel: string; info: string; offen: boolean; onToggle: () => void; aktionen?: React.ReactNode; oben?: React.ReactNode; innenRef?: React.Ref<HTMLDivElement>; children: React.ReactNode }) {
  return (
    <div ref={innenRef} style={{ marginBottom: 8 }}>
      <KlappZeile titel={titel} info={info} offen={offen} onToggle={onToggle} />
      {offen && <div style={{ padding: "10px 0 12px" }}>
        {oben}
        {aktionen && <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8 }}>{aktionen}</div>}
        {children}
      </div>}
    </div>
  );
}

function gestapelteSerien(tagWerte: TagWert[], labelFuer: (k: string) => string): { tage: string[]; serien: Serie[] } {
  const tage = tagWerte.map(t => t.tag);
  const summeProKey = new Map<string, number>();
  for (const tw of tagWerte) for (const [k, v] of Object.entries(tw.werte)) summeProKey.set(k, (summeProKey.get(k) ?? 0) + v);
  const sortiert = [...summeProKey.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const top = sortiert.slice(0, 7);
  const rest = sortiert.slice(7);
  const serien: Serie[] = top.map((k, i) => ({
    key: k, label: labelFuer(k), color: FARBEN.kategorial[i],
    werte: tagWerte.map(tw => tw.werte[k] ?? 0),
  }));
  if (rest.length > 0) {
    serien.push({ key: "__andere", label: "Andere", color: FARBEN.andere,
      werte: tagWerte.map(tw => rest.reduce((s, k) => s + (tw.werte[k] ?? 0), 0)) });
  }
  return { tage, serien };
}

export default function TabAvor({ sim, updateSim, readOnly, projectId = null, api, sharedNadelTag, onZuKranplanung, kranoptikSignal = 0 }: Props) {
  const [mengenGewerkKey, setMengenGewerkKey] = useState<string>("beton");
  const [mengenKuerzel, setMengenKuerzel] = useState<string>(""); // "" = Total (alle Kürzel dieses Gewerks summiert), Default
  const [kranMetrik, setKranMetrik] = useState<"stunden" | "personal">("stunden");
  // Personalauslastung: «spitze» = Personen im Moment der grössten Besetzung (je Gewerk, wie sie sich dann verteilen), «tag» = jedes
  // Gewerk mit seiner Tagesarbeit als Personen-Äquivalent (Personenstunden ÷ Std./Tag) — zeigt alle Gewerke, die am Tag arbeiten
  const [personalAnsicht, setPersonalAnsicht] = useState<"spitze" | "tag">("spitze");
  const { eingeklappt, toggle: toggleEingeklappt } = useEingeklappt(projectId, "avor");
  const { eingeklappt: diagrammOffen, toggle: toggleDiagramm } = useEingeklappt(projectId, "avor-offen"); // true = aufgeklappt
  const personalRef = useRef<HTMLDivElement>(null), kranRef = useRef<HTMLDivElement>(null);
  // «Zeigen»: Punkt und der wievielte seiner Tage gerade im Diagramm markiert ist
  const [schritt, setSchritt] = useState<{ id: string; nr: number } | null>(null);
  function diagrammZeigen(key: AvorPunkt["diagramm"]) {
    if (!diagrammOffen[key]) toggleDiagramm(key);
    return setTimeout(() => (key === "kran" ? kranRef : personalRef).current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  }
  useEffect(() => {
    if (!kranoptikSignal) return;
    const id = diagrammZeigen("kran");
    return () => clearTimeout(id);
  }, [kranoptikSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  // ⋮ → Ansicht: arbeitsfreie Wochenenden in allen Diagrammen ausblenden (Standard), projektbezogen gemerkt
  const weKey = nsKey("4d-cockpit-ohne-we-avor", projectId ?? null);
  const [ohneWochenenden, setOhneWochenenden] = useState(() => {
    try { return localStorage.getItem(weKey) !== "0"; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem(weKey, ohneWochenenden ? "1" : "0"); } catch { /* ignore */ } }, [ohneWochenenden, weKey]);

  // Klick in eines der Diagramme setzt eine gemeinsame Datums-Markierung (Index, da alle Tagesreihen
  // dieses Tabs denselben Projektzeitraum abdecken) und springt im 3D-Modell auf diesen Tag — siehe
  // onChartTagKlick() weiter unten.
  const [ausgewaehlterTag, setAusgewaehlterTag] = useState<number | null>(null);
  const [klickErgebnis, setKlickErgebnis] = useState<string | null>(null);

  // Alle Daten mit sicheren Fallbacks berechnen (nicht erst nach einem frühen Return), damit die
  // untenstehenden Hooks (useChartZoom/useChartHoehe) in jedem Render in derselben Reihenfolge
  // aufgerufen werden — unabhängig davon, ob am Ende der "Kein Projekt"-Zweig gerendert wird.
  const stammdaten = sim?.stammdaten ?? LEERE_STAMMDATEN;
  const kalender = sim?.kalender ?? LEERER_KALENDER;
  const tasks = sim?.tasks ?? [];

  // Tage des Projekts (Zeitachse aller Diagramme dieses Tabs)
  const personal = personalauslastung(tasks, stammdaten, kalender);
  const alleTage = personal.map(t => t.tag);

  const kraene = sim?.kraene ?? [];
  const unternehmer = sim?.unternehmerPersonal ?? [];
  const kranById = new Map(kraene.map(k => [k.id, k]));
  const gemerkt = sim ? letzteEinstellungen(sim) : undefined;
  // Ø Auslastung des Gantts und nach "Auslastung optimieren" mit denselben Einstellungen wie im Dialog (Reihenfolge und Lücken füllen
  // des automatischen Nachführens, sonst «Nach Gruppen» mit gespeicherter Gruppen-Reihenfolge und Lücken füllen; aktuelle
  // Zeiteinheit) — nur Vorschau, übernommen wird in Tab Taskmanager
  const ganttAuslastung = useMemo(() => {
    const gantt = durchschnittlicheAuslastung(tasks, kraene, stammdaten, kalender, unternehmer);
    return gantt == null ? null : { gantt };
  }, [tasks, kraene, stammdaten, kalender, sim?.zeiteinheit, gemerkt, sim?.gruppenReihenfolge, sim?.baubeginn, sim?.maxUeberstundenMin, sim?.unternehmerPersonal, sim?.begriffe]); // eslint-disable-line react-hooks/exhaustive-deps
  // «→ optimiert» kommt aus dem Hintergrund nach (optimierLauf.ts); gilt nur für genau den Stand, für den es gerechnet wurde
  const [optimierteAuslastung, setOptimierteAuslastung] = useState<{ zu: object; wert: number | null } | null>(null);
  useEffect(() => {
    if (!ganttAuslastung) return;
    const abbruch = new AbortController();
    void (async () => {
      const e = await optimiereImHintergrund({ tasks, stammdaten, kalender, einheit: sim?.zeiteinheit ?? "tage", simEinheit: sim?.zeiteinheit, kraene,
        reihenfolge: gemerkt?.reihenfolge ?? "gruppen", luecken: gemerkt?.luecken ?? true,
        // nur Vorschau für die Kennzahl: kurzes Zeitlimit, bei Abbruch ohne «→ optimiert»
        optionen: { gruppen: sim ? bauablaufReihenfolge(sim) : undefined, abBeginn: gemerkt?.abBeginn !== false, baubeginn: sim?.baubeginn, maxUeberstundenMin: sim?.maxUeberstundenMin, unternehmer, kranfundament: begriffeVon(sim).kranfundament, zeitLimitMs: 2000 } }, abbruch.signal);
      if (!e || abbruch.signal.aborted) return;
      setOptimierteAuslastung({ zu: ganttAuslastung, wert: e.abgebrochen ? null : durchschnittlicheAuslastung(e.tasks, kraene, stammdaten, kalender, unternehmer) });
    })();
    return () => abbruch.abort();
  }, [ganttAuslastung]); // eslint-disable-line react-hooks/exhaustive-deps
  const auslastungKennzahl = ganttAuslastung && { ...ganttAuslastung, optimiert: optimierteAuslastung?.zu === ganttAuslastung ? optimierteAuslastung.wert : null };
  // Tagesplan (tagesplan.ts) für jeden Tag einmal: Spalte Dauer, Tagesablauf, rote Tage im Diagramm (Arbeit nach Arbeitsende) und
  // Überstunden je Unternehmer/Kran über das ganze Projekt
  const tageSchluessel = alleTage.join(",");
  const plaene = useMemo(() => {
    const aufwand = aufwandCache(stammdaten, kalender);
    return alleTage.map(iso => tagesplan(iso, tasks, stammdaten, kalender, kraene, aufwand, unternehmer));
  }, [tageSchluessel, sim?.tasks, sim?.stammdaten, sim?.kalender, sim?.kraene, sim?.unternehmerPersonal]); // eslint-disable-line react-hooks/exhaustive-deps
  // Personalauslastung = Personen im Einsatz laut Tagesablauf: die Fläche zeigt je Tag, wie sich die Leute zum Zeitpunkt der
  // grössten Besetzung auf die Gewerke verteilen — oben = Höchstzahl gleichzeitig arbeitender Personen. Jedes Gewerk mit Arbeit ist
  // dabei (0, wenn es in diesem Moment nicht arbeitet), damit es in den Tagesangaben eine Zeile hat.
  const personalSerien = gestapelteSerien(plaene.map((p, i) => {
    const werte: Record<string, number> = {};
    const stdTag = stammdaten.arbeitszeitStdProTag || 8;
    for (const [g, h] of p.arbeitJeGewerk) werte[g] = personalAnsicht === "tag" ? h / stdTag : p.imEinsatz.jeGewerkAnSpitze.get(g) ?? 0;
    return { tag: alleTage[i], werte };
  }), k => stammdaten.gewerke.find(g => g.key === k)?.label ?? k);
  const raster: Zeitraster = sim?.zeitraster ?? "monat";
  const { buckets: kranBuckets, serien: kranstundenSerien, ohneKran: kranstundenOhneKran } = kranstundenProKranUndBucket(tasks, kraene, stammdaten, kalender, raster);
  const kranHatBedarf = kranstundenSerien.some(s => s.bedarf.some(v => v > 0)) || kranstundenOhneKran.some(v => v > 0);
  // Kranarbeit an Tagen ohne verfügbaren Kran (oder Task ohne Kran): eigener oranger Balken "Ohne Kran" — Kapazität 0
  const ohneKranSerie = (werte: number[]): KategorieSerie[] => werte.some(v => v > 1e-9)
    ? [{ key: "__ohneKran", label: "Ohne Kran", color: FARBEN.status.warning, werte }] : [];
  const kranBarSerien: KategorieSerie[] = [...kranstundenSerien.map((s, i) => ({
    key: s.kranId, label: s.kranName, color: FARBEN.kategorial[i % FARBEN.kategorial.length], werte: s.bedarf, kapazitaet: s.kapazitaet,
  })), ...ohneKranSerie(kranstundenOhneKran)];
  const luecken = kranLuecken(tasks, kraene, stammdaten, kalender);
  // Personal-Pendant zur Kran-Stunden-Kapazität: je Kran und Zeitraster-Bucket ergibt sich aus den
  // Personenstunden kranpflichtiger Gewerke (nur Kürzel, die in Tab Ressourcen als kranpflichtig markiert
  // sind, und nur Tasks mit einer Kran-Zuweisung aus Tab Kalkulation) ein Personal-Richtwert — Engpass,
  // sobald der über dem je Kran in "Kräne & Verfügbarkeit" hinterlegten Max-Personen-Wert liegt.
  const { buckets: personalKranBuckets, serien: personalKranSerien, ohneKran: personalOhneKran } = personenstundenProKranUndBucket(tasks, kraene, stammdaten, kalender, raster);
  // Personal-Ansicht der Kranoptik (Umschalter neben Kranstunden): Balken = gerundeter Personal-
  // Richtwert je Kran und Zeitraster-Bucket, Kapazitätslinie = Personal unter dem Kran in diesem Zeitraum (Tab Ressourcen →
  // Kräne & Personal, grösster Tageswert; Kran ganz ohne erfasstes Personal: Richtwert 13; mit Personal-Zeilen, aber in diesem
  // Zeitraum ohne Personal: 0 → Engpass).
  const personalBarSerien: KategorieSerie[] = [...personalKranSerien.map((s, i) => {
    const kran = kranById.get(s.kranId);
    const mitPersonal = !!kran && hatKranPersonal([kran]);
    const kapazitaet = personalKranBuckets.map(b => mitPersonal ? kranPersonalMaxImBereich(kran!, b.start, b.end) : RICHTWERT_PERSONEN_PRO_KRAN);
    return {
      key: s.kranId, label: s.kranName, color: FARBEN.kategorial[i % FARBEN.kategorial.length],
      werte: personalKranBuckets.map((_, bi) => personalRichtwertJeBucket(s.personenstunden[bi], s.arbeitstageVerfuegbar[bi], stammdaten.arbeitszeitStdProTag, kapazitaet[bi]).richtwert ?? 0),
      kapazitaet,
    };
  }), ...ohneKranSerie(personalKranBuckets.map((b, bi) => {
    const tage = arbeitstageInBereich(b.start, b.end, kalender);
    return tage > 0 && stammdaten.arbeitszeitStdProTag > 0 ? personalOhneKran[bi] / (tage * stammdaten.arbeitszeitStdProTag) : 0;
  }))];
  const personalKranHatBedarf = personalKranSerien.some(s => s.personenstunden.some(v => v > 0)) || personalOhneKran.some(v => v > 0);

  const gewerkOptionen = stammdaten.gewerke;
  const aktivesGewerk = gewerkOptionen.find(g => g.key === mengenGewerkKey) ?? gewerkOptionen[0];
  const aktiveRate = mengenKuerzel ? aktivesGewerk?.raten.find(r => r.kuerzel === mengenKuerzel) : undefined;
  const mengen = aktivesGewerk ? mengenProTag(tasks, aktivesGewerk.key, kalender, aktiveRate?.kuerzel, stammdaten) : [];
  const optimal = aktiveRate ? optimaleTagesleistung(aktiveRate, stammdaten.arbeitszeitStdProTag) : null;

  // Gemeinsamer Zoom/Scroll aller Diagramme dieses Tabs (Mausrad zoomt zum Cursor, wie im Gantt —
  // Achse wechselt dabei automatisch zwischen Monaten/Wochen/Tagen) + je Diagramm frei per Slider
  // einstellbare Höhe, beides projektbezogen in localStorage gemerkt.
  const tageAnzahl = Math.max(personal.length, mengen.length);
  const zoom = useChartZoom(projectId, "avor", tageAnzahl);
  const [hoehePersonal, setHoehePersonal] = useChartHoehe(projectId, "avor-personal");
  const [hoeheKran, setHoeheKran] = useChartHoehe(projectId, "avor-kran");
  const [hoeheMengen, setHoeheMengen] = useChartHoehe(projectId, "avor-mengen");

  const allStarts = tasks.map(t => parseDateUniversal(t.start)).filter((d): d is Date => !!d);
  const minDate = allStarts.length > 0 ? new Date(Math.min(...allStarts.map(d => d.getTime()))) : null;
  const ausgewaehltesDatumIso = ausgewaehlterTag != null ? personalSerien.tage[ausgewaehlterTag] : null;
  const ausgewaehltesDatumLabel = ausgewaehltesDatumIso
    ? (parseDateUniversal(ausgewaehltesDatumIso)?.toLocaleDateString("de-CH") ?? ausgewaehltesDatumIso)
    : "Heute";

  // Klick in irgendeines der Diagramme: gemeinsame Markierung setzen, "geteilte Nadel" (siehe
  // App.tsx) für andere Tabs synchron halten, und — falls ein Modell verbunden ist — den 3D-Zustand
  // auf diesen Tag springen.
  async function onChartTagKlick(iso: string, idx: number) {
    setAusgewaehlterTag(idx);
    setSchritt(null);
    setKlickErgebnis(null);
    const datum = parseDateUniversal(iso);
    if (sharedNadelTag && datum) sharedNadelTag.current = datum.getTime();
    if (!api || !minDate) return;
    const tag = tagVonDatum(iso, minDate);
    const aktive = await dreiDZustandAufTagSetzen(api, tasks, minDate, tag, true, (sim?.ausgeschlossen ?? []).map(a => a.guid), !sim?.genauNachUhrzeit);
    setKlickErgebnis(aktive.length > 0 ? `${aktive.length} Task${aktive.length === 1 ? "" : "s"} aktiv` : "Keine aktiven Tasks");
  }

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;

  const hatKalkulation = sim.tasks.some(t => !t.isGroup && t.bauteilKuerzel && t.mengen && Object.keys(t.mengen).length > 0);
  if (stammdaten.gewerke.length === 0 || !hatKalkulation) {
    return (
      <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>
        Noch keine Auswertung möglich — zuerst in Tab Ressourcen Stammdaten anlegen und in Tab
        Kalkulation Leistungsposition + Mengen je Task erfassen.
      </div>
    );
  }

  const peakWert = Math.max(0, ...plaene.map(p => p.imEinsatz.anzahl)); // grösste Zahl gleichzeitig arbeitender Personen an einem Tag

  // Personen ↔ Personenstunden: 1 Person (Vollzeit) = Std./Tag aus Tab Ressourcen
  const std = stammdaten.arbeitszeitStdProTag;
  // Tagesangaben (fest über dem Diagramm nach Klick): Arbeit des Tages (Personenstunden) und wie lange das eingeplante
  // Personal dafür braucht — mit Auslastung gegenüber der vollen Arbeitszeit. Eingeplant: Total = Personal unter den Kränen (Tab
  // Ressourcen → Kräne & Personal) + Personen ohne Kran (eingeplantesPersonalJeTag). Je Gewerk so, dass die Zeilen das Total
  // ergeben: "unter Kran" (aus dem Personal des Krans) und/oder seine Kolonnen ohne Kran (je Unternehmer). Ohne
  // Kranpersonal je Gewerk seine Kolonnen (je Unternehmer, grösste Min. Personen des Tages, kolonnenJeTag).
  const mitKranPersonal = hatKranPersonal(kraene);
  const kolonnen = kolonnenJeTag(tasks, stammdaten, kalender);
  const eingeplantJeTag = eingeplantesPersonalJeTag(tasks, kraene, stammdaten, kalender, personalSerien.tage, unternehmer);
  const geplantesPersonal = (idx: number) => eingeplantJeTag.get(personalSerien.tage[idx])?.total ?? 0;
  const gewerkEingeplant = (key: string, idx: number) => eingeplantJeTag.get(personalSerien.tage[idx])?.jeGewerk[key];
  /** Personen, mit denen eine Zeile rechnet (null = Gewerk unter dem Kran: teilt sich das Personal des Krans, keine eigene Zahl) */
  const eingeplant = (z: DetailZeile, idx: number): number | null => {
    if (z.art === "total") return geplantesPersonal(idx);
    if (z.art !== "serie") return 0;
    if (!mitKranPersonal) return kolonnen.get(personalSerien.tage[idx])?.[z.key]?.personen ?? 0;
    const g = gewerkEingeplant(z.key, idx);
    return g?.unterKran ? null : g?.ohneKran ?? 0;
  };
  // Dauer: aus dem Tagesplan (tagesplan.ts) — wie die Arbeit des Tages mit dem Personal tatsächlich abläuft (Ablauf aus «Auslastung
  // optimieren» bzw. derselbe Rechenkern ablaufKern.ts), derselbe Ablauf wie im Tagesablauf darunter. Total = bis wann alles fertig ist, Gewerk = von seiner
  // ersten bis zur letzten Arbeit. Je Tag einmal gerechnet (plaene oben).
  const planFuer = (idx: number): Tagesplan => plaene[idx];
  const dauer = (z: DetailZeile, idx: number): number | null => {
    if (z.art === "total") { const d = planFuer(idx).dauer; return d > 0 ? d : null; }
    if (z.art !== "serie") return null;
    const g = planFuer(idx).jeGewerk.get(z.key);
    return g && g.bis > g.von ? g.bis - g.von : null;
  };
  /** Bis wann die Zeile an diesem Tag arbeitet (Total: alles fertig, Gewerk: seine letzte Arbeit) — über Std./Tag = Überzug */
  const fertigUm = (z: DetailZeile, idx: number): number => z.art === "total" ? planFuer(idx).dauer
    : z.art === "serie" ? planFuer(idx).jeGewerk.get(z.key)?.bis ?? 0 : 0;
  const ueberzug = (z: DetailZeile, idx: number) => fertigUm(z, idx) > std + 1e-6;
  // Überstunden über das ganze Projekt: Personenstunden nach Arbeitsende je Unternehmer, Kranstunden je Kran, mit Anzahl Tage
  // je Unternehmer: stunden = Personenstunden aller seiner Leute, jePerson = wie lange seine Leute nach Arbeitsende arbeiten (je Tag
  // die längste Arbeit, über alle Tage summiert); je Kran: stunden = Kranstunden
  type UeberstundenZeile = { stunden: number; jePerson: number; tage: number };
  const ueberstundenTotal = (() => {
    const u = new Map<string, UeberstundenZeile>(), k = new Map<string, UeberstundenZeile>();
    const add = (m: Map<string, UeberstundenZeile>, key: string, h: number, dauer: number) => {
      if (h <= 1e-6) return;
      const e = m.get(key) ?? { stunden: 0, jePerson: 0, tage: 0 };
      m.set(key, { stunden: e.stunden + h, jePerson: e.jePerson + dauer, tage: e.tage + 1 });
    };
    let tage = 0;
    for (const p of plaene) {
      if (p.dauer > std + 1e-6) tage++;
      for (const [key, h] of p.ueberstunden.jeUnternehmer) add(u, key, h, p.ueberstunden.jeUnternehmerDauer.get(key) ?? 0);
      for (const [key, h] of p.ueberstunden.jeKran) add(k, key, h, h);
    }
    const sortiert = (m: Map<string, UeberstundenZeile>) => [...m].sort((a, b) => b[1].stunden - a[1].stunden);
    const jeUnternehmer = sortiert(u);
    return { tage, jeUnternehmer, jeKran: sortiert(k), allePersonen: jeUnternehmer.reduce((s, [, e]) => s + e.stunden, 0) };
  })();
  /** Personenstunden einer Zeile (Total, Gewerk; «Andere» = alle Gewerke, die nicht einzeln gezeigt werden) */
  const einzeln = new Set(personalSerien.serien.map(s => s.key));
  const arbeitVon = (z: DetailZeile, idx: number): number | null => {
    const p = planFuer(idx);
    if (z.art === "total") return p.arbeit;
    if (z.art !== "serie") return null;
    if (z.key === "__andere") return [...p.arbeitJeGewerk].filter(([g]) => !einzeln.has(g)).reduce((s, [, h]) => s + h, 0);
    return p.arbeitJeGewerk.get(z.key) ?? 0;
  };
  /** Höchstzahl gleichzeitig im Einsatz (Total: des Tages; Gewerk: für sich, zu irgendeiner Zeit) */
  const maxImEinsatz = (z: DetailZeile, idx: number): number => z.art === "total" ? planFuer(idx).imEinsatz.anzahl
    : z.art === "serie" ? planFuer(idx).imEinsatz.maxJeGewerk.get(z.key) ?? z.wert : 0;
  /** Freie Personen = Eingeplant − höchstens gleichzeitig im Einsatz: so viele werden an diesem Tag zu keiner Zeit gebraucht (nur wo eine
   *  eigene Zahl eingeplant ist) */
  const frei = (z: DetailZeile, idx: number): number | null => {
    const e = eingeplant(z, idx);
    return e == null || (z.art !== "total" && z.art !== "serie") ? null : e - maxImEinsatz(z, idx);
  };
  const personalSpalten: DetailSpalte[] = [
    { titel: "Arbeit [h]",
      erklaerung: `Arbeit des Tages in Personenstunden = Menge × Leistungswert der an diesem Tag laufenden Tasks — nach «Auslastung optimieren» so, wie es die Arbeit auf die Tage verteilt hat, sonst gleichmässig über die Dauer des Tasks im Gantt.`,
      wert: (z, i) => { const a = arbeitVon(z, i); return a == null ? "" : fmtZahl(a); } },
    { titel: "Im Einsatz [Pers.]",
      erklaerung: "So viele Personen arbeiten laut Tagesablauf höchstens gleichzeitig — mit den Min. Personen jeder Arbeit und der Verstärkung durch freie Leute unter dem Kran.\nTotal = Höchstzahl des ganzen Tages (oberer Rand der Fläche im Diagramm).\nGewerk = seine eigene Höchstzahl. Die Gewerke haben ihre Spitze meist nicht zur selben Zeit — darum ergeben sie zusammen mehr als das Total. Die Farben im Diagramm zeigen, wie sich die Leute im Moment der grössten Besetzung auf die Gewerke verteilen (Tooltip der Zelle).\nLiegt die Fläche über der Linie Eingeplant, braucht der Tag mehr Leute gleichzeitig, als eingeplant sind.",
      wert: (z, i) => z.art === "linie" || z.art === "referenz" ? "" : fmtZahl(maxImEinsatz(z, i)),
      zellenTitel: (z, i) => {
        const p = planFuer(i).imEinsatz;
        if (p.anzahl <= 0) return undefined;
        if (z.art === "total") return `Höchstens ${fmtZahl(p.anzahl)} Personen gleichzeitig, ab ${fmtZahl(p.um)} h nach Arbeitsbeginn (Tagesablauf).`;
        if (z.art !== "serie") return undefined;
        return personalAnsicht === "tag"
          ? `Höchstens ${fmtZahl(maxImEinsatz(z, i))} Personen gleichzeitig in diesem Gewerk.\nAnsicht «Ø Tag je Gewerk»: seine Farbe im Diagramm = Personenstunden ÷ Std./Tag = ${fmtZahl(z.wert)} Pers.`
          : `Höchstens ${fmtZahl(maxImEinsatz(z, i))} Personen gleichzeitig in diesem Gewerk.\nIm Moment der grössten Besetzung des Tages (ab ${fmtZahl(p.um)} h): ${fmtZahl(z.wert)} — so hoch ist seine Farbe im Diagramm.`;
      } },
    { titel: "Eingeplant [Pers.]",
      erklaerung: mitKranPersonal
        ? "Total (= Linie Eingeplant): Personal unter den verfügbaren Kränen (Tab Ressourcen → Kräne & Personal) + Personen ohne Kran.\nGewerk: «unter Kran» = arbeitet mit dem Personal des Krans (Allrounder, teilen sich die Arbeit aller Gewerke unter dem Kran — darum keine eigene Zahl); eine Zahl = seine Kolonnen ohne Kran (nicht kranpflichtig, Task ohne Kran …): je Unternehmer eine Kolonne mit den grössten Min. Personen ihrer Arbeiten an diesem Tag.\nDie Zahlen der Gewerke ergeben zusammen den Teil «ohne» im Total."
        : "Gewerk: je Unternehmer eine Kolonne, die von Arbeit zu Arbeit geht — sie zählt pro Tag einmal mit den grössten Min. Personen (Tab Ressourcen) ihrer Arbeiten an diesem Tag.\nTotal (= Linie Eingeplant): Summe der Gewerke.",
      wert: (z, i) => {
        if (z.art === "linie") return fmtZahl(z.wert);
        if (z.art === "serie") {
          const e = eingeplant(z, i);
          if (e != null) return fmtZahl(e);
          const ohne = gewerkEingeplant(z.key, i)?.ohneKran ?? 0;
          return ohne > 0 ? `unter Kran + ${fmtZahl(ohne)}` : "unter Kran";
        }
        if (z.art !== "total") return "";
        const e = eingeplantJeTag.get(personalSerien.tage[i]);
        // mit Kranpersonal: Aufteilung Kran / ohne Kran direkt sichtbar
        return mitKranPersonal && e && e.kolonnen > 0 ? `${fmtZahl(e.total)} (${fmtZahl(e.kranPersonal)} unter Kran + ${fmtZahl(e.kolonnen)} ohne)` : fmtZahl(geplantesPersonal(i));
      },
      zellenTitel: (z, i) => {
        if (z.art !== "total" || !mitKranPersonal) return undefined;
        const e = eingeplantJeTag.get(personalSerien.tage[i]);
        if (!e) return undefined;
        const zeilen = [`Eingeplant ${fmtZahl(e.total)} Pers. = ${fmtZahl(e.kranPersonal)} unter den Kränen (je Kran sein Personal laut Tab Ressourcen — kranpflichtige Arbeiten ohne passenden Unternehmer zählen darin) + ${fmtZahl(e.kolonnen)} ohne Kran.`];
        if (e.ohnePool.length > 0) {
          zeilen.push("", "Nicht aus dem Personal unter dem Kran besetzt:");
          for (const o of e.ohnePool) zeilen.push(`• ${o.label}: Min. ${fmtZahl(o.kolonne)} Pers. — ${o.grund}${o.unterKran ? " (zählt zum Personal des Krans)" : ""}`);
        }
        return zeilen.join("\n");
      } },
    { titel: "Frei [Pers.]",
      erklaerung: "Eingeplant − höchstens gleichzeitig im Einsatz: so viele Personen werden an diesem Tag zu keiner Zeit gebraucht (negativ = zeitweise mehr Leute im Einsatz als eingeplant).\nGewerke unter dem Kran teilen sich dessen Personal — ihr freier Anteil steckt im Total.",
      wert: (z, i) => { const f = frei(z, i); return f == null ? "" : fmtZahl(f); } },
    { titel: "Dauer [h]",
      erklaerung: `Bis wann die Arbeit des Tages fertig ist, in Stunden ab Arbeitsbeginn — aus dem Tagesablauf unter der Tabelle (nach «Auslastung optimieren» genau dessen Ablauf): ${mitKranPersonal ? "das Team unter dem Kran verteilt sich auf die Arbeiten (je Arbeit mindestens Min. Personen, höchstens doppelt), " : ""}ohne Kran je Gewerk + Unternehmer eine Kolonne (eine Arbeit gleichzeitig), Schritte eines Tasks nacheinander, kranpflichtige Arbeiten nur so schnell, wie der Kran nachkommt (Kranzeit %).\nGewerk: von seiner ersten bis zu seiner letzten Arbeit an diesem Tag.\nÜber ${fmtZahl(std)} h = die Arbeit ist in der normalen Arbeitszeit nicht zu schaffen (rot).`,
      wert: (z, i) => { const d = dauer(z, i); return d != null ? fmtZahl(d) : ""; },
      zellenRot: ueberzug,
      zellenTitel: (z, i) => ueberzug(z, i)
        ? `Fertig erst nach ${fmtZahl(fertigUm(z, i))} h — ${fmtZahl(fertigUm(z, i) - std)} h nach Arbeitsende (${fmtZahl(std)} h). Gründe im Tagesablauf darunter → Erklärung & Optimierung.`
        : undefined },
    { titel: "Auslastung",
      erklaerung: `Wie viel der bezahlten Zeit des eingeplanten Personals gearbeitet wird = Arbeit [h] ÷ (Eingeplant × ${fmtZahl(std)} h).\nUnter 100 % = Leerzeit (Leute frei oder warten, z.B. auf den Kran), über 100 % = es fehlen Personen oder es braucht Überstunden.\nGewerke unter dem Kran: siehe Total.`,
      wert: (z, i) => { const e = eingeplant(z, i), a = arbeitVon(z, i); return e != null && e > 0 && a != null && std > 0 ? `${fmtZahl(a / (e * std) * 100)} %` : ""; } },
  ];
  const farbeJeGewerk = new Map(personalSerien.serien.map(s => [s.key, s.color]));
  const mengenSpalten: DetailSpalte[] = [
    { titel: `Tagesleistung [${aktivesGewerk?.einheit ?? ""}]`,
      erklaerung: "Durchschnittlich nötige Tagesleistung = Menge je Task ÷ Arbeitstage, an denen das Gewerk im Task arbeitet, summiert über alle an diesem Tag laufenden Tasks (gewähltes Gewerk/Leistungsposition).\nOptimal ausgelastete Tagesleistung = was die Min. Personen bei voller Arbeitszeit schaffen (Min. Personen × Std./Tag ÷ Leistungswert, Tab Ressourcen).",
      wert: z => fmtZahl(z.wert) },
    ...(optimal != null && optimal > 0 ? [{ titel: "Auslastung",
      erklaerung: "Nötige Tagesleistung ÷ optimal ausgelastete Tagesleistung.\nUnter 100 % = die Personen sind nicht voll ausgelastet, über 100 % = sie schaffen die Menge nicht in der normalen Arbeitszeit.",
      wert: (z: DetailZeile) => z.art === "serie" ? `${fmtZahl(z.wert / optimal * 100)} %` : "" }] : []),
  ];
  const kranSpalten = [
    { titel: kranMetrik === "stunden" ? "Bedarf [h]" : "Personal Ø [Pers.]",
      erklaerung: kranMetrik === "stunden"
        ? "Kranstunden-Bedarf im Monat/in der Woche = Personenstunden der kranpflichtigen Leistungspositionen ÷ Min. Personen × Kranzeit % (Tab Ressourcen, leer = 100), summiert über die diesem Kran zugewiesenen Tasks (Tab Kalkulation → Kräne; bei mehreren Kränen gleichmässig aufgeteilt)."
        : "Durchschnittliche Personen pro Arbeitstag = Personenstunden der kranpflichtigen Leistungspositionen dieses Krans im Monat/in der Woche ÷ verfügbare Arbeitstage ÷ Std./Tag, gerundet.",
      wert: (s: KategorieSerie, bi: number) => fmtZahl(s.werte[bi] ?? 0) },
    { titel: kranMetrik === "stunden" ? "Kapazität [h]" : "Pers. unter Kran",
      erklaerung: kranMetrik === "stunden"
        ? "Verfügbare Kranzeit = Arbeitstage, an denen der Kran im Monat/in der Woche verfügbar ist (Tab Ressourcen → Kräne & Personal, von/bis), × Std./Tag."
        : "Personal unter dem Kran im Monat/in der Woche (Tab Ressourcen → Kräne & Personal, grösster Tageswert; ohne Personal der Richtwert 13).",
      wert: (s: KategorieSerie, bi: number) => s.kapazitaet ? fmtZahl(s.kapazitaet[bi] ?? 0) : "" },
    { titel: "Auslastung",
      erklaerung: kranMetrik === "stunden" ? "Bedarf ÷ Kapazität. Über 100 % = Engpass (Balken rot)." : "Personal Ø ÷ Personal unter dem Kran. Über 100 % = Engpass (Balken rot).",
      wert: (s: KategorieSerie, bi: number) => {
      const kap = s.kapazitaet?.[bi] ?? 0;
      return kap > 0 ? `${fmtZahl((s.werte[bi] ?? 0) / kap * 100)} %${(s.werte[bi] ?? 0) > kap ? " ← Engpass" : ""}` : "";
    } },
  ];
  const markerEntfernen = () => { setAusgewaehlterTag(null); setSchritt(null); setKlickErgebnis(null); };
  // Linie "Eingeplant": eingeplantes Personal des Tages (Kranpersonal + Kolonnen ohne Kran) — liegt die Fläche (im Einsatz) darüber, braucht
  // der Tag zeitweise mehr Leute gleichzeitig, als eingeplant sind
  const perfekteAuslastung = personalSerien.tage.map((_, i) => geplantesPersonal(i));

  const ueberKapazitaet = zeitraeumeUeberKapazitaet(kranstundenSerien);
  const antwort = avorAntwort({
    tage: plaene.map((p, i) => ({ iso: alleTage[i], arbeit: p.arbeit, dauer: p.dauer, imEinsatz: p.imEinsatz.anzahl, eingeplant: geplantesPersonal(i) })),
    std, ueberstunden: ueberstundenTotal.allePersonen, kranZeitraeume: ueberKapazitaet.map(i => kranBuckets[i]), raster,
    ohneKran: luecken.ohneKran.tage, ohneKranPersonal: [...luecken.ohnePersonal.values()].flatMap(l => l.tage),
    auslastung: auslastungKennzahl?.gantt ?? null, optimiert: auslastungKennzahl?.optimiert ?? null,
  });
  /** «Zeigen» und die Pfeile daneben: Diagramm öffnen und den Tag darin markieren, auch im 3D */
  const punktZeigen = (p: AvorPunkt, nr: number) => {
    diagrammZeigen(p.diagramm);
    const idx = p.tage[nr];
    if (idx === undefined) return;
    zoom.zeige(alleTage, idx, ohneWochenenden, kalender);
    void onChartTagKlick(alleTage[idx], idx);
    setSchritt({ id: p.id, nr });
  };
  const punktZeile = (p: AvorPunkt) => (
    <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 4px", borderTop: "1px solid var(--tc-border-light)" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{p.titel}</div>
        <div style={{ color: "#4b5a67", marginTop: 1 }}>{p.text}</div>
      </div>
      <button type="button" className="tc-btn-secondary" style={{ minHeight: 36 }} aria-label={`${p.titel}: im Diagramm zeigen`} onClick={() => punktZeigen(p, 0)}>Zeigen</button>
    </div>
  );
  /** Über dem geöffneten Diagramm: was gerade gezeigt wird, mit ‹ › von Tag zu Tag */
  const schrittLeiste = (diagramm: AvorPunkt["diagramm"]) => {
    const p = schritt && [...antwort.eng, ...antwort.luft].find(e => e.id === schritt.id);
    if (!p || p.diagramm !== diagramm || schritt.nr >= p.tage.length) return null;
    const { nr } = schritt, pfeil = { minHeight: 36, minWidth: 36, padding: 0 };
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 10, padding: "4px 4px 4px 10px", background: "var(--tc-blue-bg)" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>{p.titel}</span>
        {p.tage.length > 1 && <>
          <button type="button" className="tc-btn-secondary" style={pfeil} aria-label="Vorheriger Tag" disabled={nr === 0} onClick={() => punktZeigen(p, nr - 1)}>‹</button>
          <span style={{ minWidth: 62, textAlign: "center" }}>{nr + 1} von {p.tage.length}</span>
          <button type="button" className="tc-btn-secondary" style={pfeil} aria-label="Nächster Tag" disabled={nr === p.tage.length - 1} onClick={() => punktZeigen(p, nr + 1)}>›</button>
        </>}
      </div>
    );
  };
  const punkte = (titel: string, liste: AvorPunkt[]) => liste.length > 0 && (
    <section aria-label={titel} style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 4 }}>{titel}</div>
      {liste.map(punktZeile)}
    </section>
  );

  // ⋮ → Export: jede Auswertung dieses Tabs als CSV (Excel)
  const exporte = [
    { label: "Personalbedarf je Tag und Leistungsposition", title: "Je Arbeitstag: Personen total, Personenstunden total, Personen je Gewerk und Stunden je Leistungsposition",
      onClick: () => csvHerunterladen(personalbedarfAlsCsv(tasks, stammdaten, kalender), `${sim!.name}_Personalbedarf.csv`) },
    { label: `Kranstunden je Kran (${raster === "monat" ? "Monat" : "Woche"})`, title: "Bedarf und Kapazität je Kran und Zeitraum, wie in der Kranoptik",
      onClick: () => csvHerunterladen(alsCsv([
        ["Zeitraum", "Von", "Bis", ...kranstundenSerien.flatMap(k => [`${k.kranName} Bedarf [h]`, `${k.kranName} Kapazität [h]`, `${k.kranName} Personal [Pers.]`])],
        ...kranBuckets.map((b, bi) => [b.label, datumCh(b.start), datumCh(b.end), ...kranstundenSerien.flatMap(k => {
          const pers = personalBarSerien.find(ps => ps.key === k.kranId)?.werte[bi] ?? 0;
          return [csvZahl(k.bedarf[bi]), csvZahl(k.kapazitaet[bi]), csvZahl(pers)];
        })]),
      ]), `${sim!.name}_Kranstunden.csv`) },
    ...(aktivesGewerk ? [{ label: `Mengen je Tag (${aktivesGewerk.label}${aktiveRate ? ` ${aktiveRate.kuerzel}` : ""})`, title: "Durchschnittlich nötige Tagesleistung wie im Mengen-Filter (aktuelle Auswahl)",
      onClick: () => csvHerunterladen(alsCsv([
        ["Datum", `Menge [${aktivesGewerk.einheit}]`, ...(optimal != null ? [`Optimal ausgelastete Tagesleistung [${aktivesGewerk.einheit}]`] : [])],
        ...mengen.map(m => [datumCh(m.tag), csvZahl(m.menge), ...(optimal != null ? [csvZahl(optimal)] : [])]),
      ]), `${sim!.name}_Mengen_${aktivesGewerk.label}.csv`) }] : []),
  ];

  return (
    <div style={{ padding: 14, fontSize: 12 }} ref={zoom.breitenRef}>
      <Antwort frage="Reichen Leute und Kräne?" antwort={antwort.antwort} gelb={!antwort.gut}>{antwort.text}</Antwort>
      <PlausiHinweis sim={sim} updateSim={readOnly ? undefined : updateSim} />
      {punkte("Hier wird es eng", antwort.eng)}
      {punkte("Hier ist noch Luft", antwort.luft)}
      <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Diagramme</span>
        <div style={{ marginLeft: "auto" }}>
          <PunkteMenu title="Ansicht und Export der Auswertungen" abschnitte={[
            { titel: "Ansicht", eintraege: [{
              label: ohneWochenenden ? "Wochenenden einblenden" : "Wochenenden ausblenden",
              title: "Arbeitsfreie Samstage/Sonntage in allen Diagrammen dieses Tabs aus der Zeitachse entfernen — die Wochen trennt dann eine feine graue Linie",
              onClick: () => setOhneWochenenden(v => !v) }] },
            { titel: "Export (CSV)", eintraege: exporte },
          ]} />
        </div>
      </div>
      {ausgewaehltesDatumIso && (!api || klickErgebnis) && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, fontSize: 11, color: "var(--tc-text-3)" }}>
          <span>{!api ? "Klick in ein Diagramm springt zu diesem Tag, aber es ist kein 3D-Modell verbunden" : klickErgebnis}</span>
        </div>
      )}

      <Diagramm titel="Personal je Tag" info={`höchstens ${fmtZahl(peakWert)} Personen`} innenRef={personalRef} oben={schrittLeiste("personal")} offen={!!diagrammOffen["personal"]} onToggle={() => toggleDiagramm("personal")}
        aktionen={
          <>
            {(["spitze", "tag"] as const).map(m => (
              <button key={m} onClick={() => setPersonalAnsicht(m)}
                title={m === "spitze"
                  ? "Höchstzahl gleichzeitig arbeitender Personen je Tag — die Farben zeigen, wie sich die Leute im Moment der grössten Besetzung auf die Gewerke verteilen (Gewerke, die zu einer anderen Tageszeit arbeiten, sind dann nicht sichtbar)"
                  : "Jedes Gewerk mit seiner Arbeit des Tages als Personen-Äquivalent = Personenstunden ÷ Std./Tag (Ø über den Tag) — zeigt alle Gewerke, die an diesem Tag arbeiten; kleiner als die Spitze, wenn die Leute nicht den ganzen Tag arbeiten"}
                style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", cursor: "pointer",
                  border: `1px solid ${personalAnsicht === m ? "var(--tc-blue)" : "var(--tc-border)"}`,
                  background: personalAnsicht === m ? "var(--tc-blue-bg)" : "#fff", color: personalAnsicht === m ? "var(--tc-blue)" : "var(--tc-text-2)" }}>
                {m === "spitze" ? "Im Einsatz (Spitze)" : "Ø Tag je Gewerk"}
              </button>
            ))}
          </>
        }>
        <TimeSeriesChart tage={personalSerien.tage} serien={personalSerien.serien} modus="flaeche-gestapelt" einheit="Pers." totalZeile
          weitereLinien={[{ key: "perfekt", label: mitKranPersonal ? "Eingeplant (Personal unter dem Kran + Personen ohne Kran)" : "Eingeplant (Kolonnen je Gewerk + Unternehmer)", werte: perfekteAuslastung, farbe: FARBEN.status.good }]}
          markierteTage={{ label: `Arbeit nach Arbeitsende (Dauer über ${fmtZahl(std)} h)`, farbe: FARBEN.status.critical,
            titel: i => plaene[i] && plaene[i].dauer > std + 1e-6 ? `Arbeit fertig erst nach ${fmtZahl(plaene[i].dauer)} h — ${fmtZahl(plaene[i].dauer - std)} h nach Arbeitsende` : null }}
          formatWert={fmtZahl} kalender={kalender} ohneWochenenden={ohneWochenenden} hoehe={hoehePersonal} detailSpalten={personalSpalten}
          // unter dem Diagramm: Tagesablauf, darunter Tagesangaben-Tabelle und Erklärung & Optimierung (beide standardmässig zu —
          // gemerkt wird «offen», damit ohne Einstellung «zu» gilt)
          detailUnterDiagramm={(i, tabelle) => <Tagesablauf iso={personalSerien.tage[i]} tasks={tasks} stammdaten={stammdaten} kalender={kalender} farbeJeGewerk={farbeJeGewerk}
            eingeplant={eingeplantJeTag.get(personalSerien.tage[i])} mitKranPersonal={mitKranPersonal} kraene={kraene} unternehmer={unternehmer} maxUeberstundenMin={sim?.maxUeberstundenMin} plan={planFuer(i)} tabelle={tabelle}
            zu={{ ablauf: !!eingeklappt["tagesablauf"], tabelle: !eingeklappt["tagesangabenOffen"], erklaerung: !eingeklappt["erklaerungOffen"] }}
            onToggle={w => toggleEingeklappt(w === "ablauf" ? "tagesablauf" : w === "tabelle" ? "tagesangabenOffen" : "erklaerungOffen")} />}
          markerIdx={ausgewaehlterTag} markerLabel={ausgewaehltesDatumLabel} onTagKlick={onChartTagKlick} onMarkerEntfernen={markerEntfernen}
          pxProTag={zoom.pxProTag} onPxProTagChange={zoom.setPxProTag} scrollTag={zoom.scrollTag} onScrollChange={zoom.setScrollTag}
          griff={<ChartResizeHandle hoehe={hoehePersonal} setHoehe={setHoehePersonal} />} />
        {ueberstundenTotal.tage > 0 && (
          <div style={{ marginTop: 8, padding: "8px 10px", background: "#eceef0", border: "1px solid #d6dade", fontSize: 11, color: FARBEN.textSekundaer, lineHeight: 1.6 }}>
            {/* standardmässig zu — gemerkt wird «offen» */}
            <div onClick={() => toggleEingeklappt("ueberstundenOffen")} style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 6, cursor: "pointer", userSelect: "none" }}>
              <span style={{ display: "inline-block", transform: `scaleX(1.4) rotate(${eingeklappt["ueberstundenOffen"] ? 0 : -90}deg)`, transition: "transform .15s", fontSize: 8, color: FARBEN.textMuted }}>▼</span>
              <span style={{ fontWeight: 600, color: FARBEN.status.critical }}>Überstunden total</span>
              <strong style={{ color: FARBEN.status.critical }}>{fmtZahl(ueberstundenTotal.allePersonen)} h</strong>
              <span>alle Personen — an {ueberstundenTotal.tage} Tag{ueberstundenTotal.tage === 1 ? "" : "en"} ist die Arbeit erst nach Arbeitsende fertig (rot im Diagramm)</span>
            </div>
            {eingeklappt["ueberstundenOffen"] && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 32px", marginTop: 4 }}>
                {ueberstundenTotal.jeUnternehmer.length > 0 && (
                  <table style={{ borderCollapse: "collapse", fontVariantNumeric: "tabular-nums" }}>
                    <thead><tr style={{ borderBottom: `1px solid ${FARBEN.gridline}`, color: FARBEN.textMuted }}>
                      <th style={{ textAlign: "left", padding: "1px 12px 1px 0", fontWeight: 600 }}>Unternehmer</th>
                      <th style={{ textAlign: "right", padding: "1px 12px", fontWeight: 600 }} title="Wie lange die Leute des Unternehmers nach Arbeitsende noch arbeiten — je Tag die längste Arbeit, über alle Tage summiert">je Person</th>
                      <th style={{ textAlign: "right", padding: "1px 12px", fontWeight: 600 }} title="Personenstunden nach Arbeitsende aller seiner Leute, summiert über alle Tage">alle Personen</th>
                      <th style={{ textAlign: "right", padding: "1px 0 1px 12px", fontWeight: 600 }}>Tage</th>
                    </tr></thead>
                    <tbody>{ueberstundenTotal.jeUnternehmer.map(([key, e]) => (
                      <tr key={key}>
                        <td style={{ padding: "1px 12px 1px 0", color: FARBEN.textPrimaer }}>{unternehmerLabel(key)}</td>
                        <td style={{ textAlign: "right", padding: "1px 12px" }}>{fmtZahl(e.jePerson)} h</td>
                        <td style={{ textAlign: "right", padding: "1px 12px", color: FARBEN.status.critical, fontWeight: 600 }}>{fmtZahl(e.stunden)} h</td>
                        <td style={{ textAlign: "right", padding: "1px 0 1px 12px" }}>{e.tage}</td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: `1px solid ${FARBEN.gridline}`, fontWeight: 700 }}>
                      <td style={{ padding: "1px 12px 1px 0", color: FARBEN.textPrimaer }}>Total</td>
                      <td />
                      <td style={{ textAlign: "right", padding: "1px 12px", color: FARBEN.status.critical }}>{fmtZahl(ueberstundenTotal.allePersonen)} h</td>
                      <td style={{ textAlign: "right", padding: "1px 0 1px 12px" }}>{ueberstundenTotal.tage}</td>
                    </tr></tbody>
                  </table>
                )}
                {ueberstundenTotal.jeKran.length > 0 && (
                  <table style={{ borderCollapse: "collapse", fontVariantNumeric: "tabular-nums" }}
                    title="Kranstunden nach Arbeitsende: so lange ist der Kran laut Tagesablauf nach Std./Tag noch belegt, summiert über alle Tage">
                    <thead><tr style={{ borderBottom: `1px solid ${FARBEN.gridline}`, color: FARBEN.textMuted }}>
                      <th style={{ textAlign: "left", padding: "1px 12px 1px 0", fontWeight: 600 }}>Kran</th>
                      <th style={{ textAlign: "right", padding: "1px 12px", fontWeight: 600 }}>Kranstunden</th>
                      <th style={{ textAlign: "right", padding: "1px 0 1px 12px", fontWeight: 600 }}>Tage</th>
                    </tr></thead>
                    <tbody>{ueberstundenTotal.jeKran.map(([key, e]) => (
                      <tr key={key}>
                        <td style={{ padding: "1px 12px 1px 0", color: FARBEN.textPrimaer }}>{kranById.get(key)?.name ?? "Kran"}</td>
                        <td style={{ textAlign: "right", padding: "1px 12px", color: FARBEN.status.critical, fontWeight: 600 }}>{fmtZahl(e.stunden)} h</td>
                        <td style={{ textAlign: "right", padding: "1px 0 1px 12px" }}>{e.tage}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        )}
      </Diagramm>

      <Diagramm titel={raster === "monat" ? "Kräne je Monat" : "Kräne je Woche"} info={kraene.length === 1 ? "1 Kran" : `${kraene.length} Kräne`} innenRef={kranRef} oben={schrittLeiste("kran")} offen={!!diagrammOffen["kran"]} onToggle={() => toggleDiagramm("kran")}
        aktionen={
          <>
            {(["stunden", "personal"] as const).map(m => (
              <button key={m} onClick={() => setKranMetrik(m)}
                title={m === "stunden" ? "Kranstunden-Bedarf vs. Verfügbarkeit" : "Durchschnittliche Personen pro Arbeitstag je Kran und Monat/Woche (kranpflichtige Gewerke) vs. Personal unter dem Kran — nicht mit den Tageswerten der Personalauslastung vergleichbar"}
                style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", cursor: "pointer",
                  border: `1px solid ${kranMetrik === m ? "var(--tc-blue)" : "var(--tc-border)"}`,
                  background: kranMetrik === m ? "var(--tc-blue-bg)" : "#fff", color: kranMetrik === m ? "var(--tc-blue)" : "var(--tc-text-2)" }}>
                {m === "stunden" ? "Kranstunden" : "Personal (Ø pro Tag)"}
              </button>
            ))}
            <span style={{ width: 1, alignSelf: "stretch", background: "var(--tc-border)" }} />
            {(["monat", "woche"] as const).map(r => (
              <button key={r} disabled={readOnly} onClick={() => updateSim({ ...sim, zeitraster: r })}
                style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", cursor: readOnly ? "default" : "pointer",
                  border: `1px solid ${raster === r ? "var(--tc-blue)" : "var(--tc-border)"}`,
                  background: raster === r ? "var(--tc-blue-bg)" : "#fff", color: raster === r ? "var(--tc-blue)" : "var(--tc-text-2)" }}>
                {r === "monat" ? "Monat" : "Woche"}
              </button>
            ))}
            <span title="Richtwerte zur Plausibilisierung, keine exakte Kalkulation" style={{ fontSize: 11, color: "var(--tc-text-3)", cursor: "help" }}>ⓘ</span>
          </>
        }>
        <KranLueckenHinweis luecken={luecken} kraene={kraene} onZuKranplanung={onZuKranplanung} />
        {kraene.length === 0 && luecken.ohneKran.tage.length === 0 ? (
          <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>
            Noch keine Kräne angelegt — Tab Ressourcen → Kräne & Personal.
          </div>
        ) : !hatKranpflichtigeRaten(stammdaten) ? (
          <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>
            Keine Leistungsposition als kranpflichtig markiert (Tab Ressourcen).
          </div>
        ) : kranMetrik === "stunden" ? (
          !kranHatBedarf ? (
            <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>
              Noch keinen Task einem Kran zugewiesen (Tab Kalkulation → Spalte "Kräne").
            </div>
          ) : (<>
            <KranBalkenChart tage={personalSerien.tage} buckets={kranBuckets} serien={kranBarSerien} einheit="h"
              formatWert={fmtZahl} kalender={kalender} ohneWochenenden={ohneWochenenden} hoehe={hoeheKran}
              markerIdx={ausgewaehlterTag} markerLabel={ausgewaehltesDatumLabel} onTagKlick={onChartTagKlick} onMarkerEntfernen={markerEntfernen} detailSpalten={kranSpalten}
              pxProTag={zoom.pxProTag} onPxProTagChange={zoom.setPxProTag} scrollTag={zoom.scrollTag} onScrollChange={zoom.setScrollTag} />
            <ChartResizeHandle hoehe={hoeheKran} setHoehe={setHoeheKran} />
          </>)
        ) : (
          !personalKranHatBedarf ? (
            <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>
              Noch keinen Task einem Kran zugewiesen (Tab Kalkulation → Spalte "Kräne").
            </div>
          ) : (<>
            <KranBalkenChart tage={personalSerien.tage} buckets={personalKranBuckets} serien={personalBarSerien} einheit="Pers. (Ø pro Arbeitstag)"
              formatWert={fmtZahl} kalender={kalender} ohneWochenenden={ohneWochenenden} hoehe={hoeheKran}
              markerIdx={ausgewaehlterTag} markerLabel={ausgewaehltesDatumLabel} onTagKlick={onChartTagKlick} onMarkerEntfernen={markerEntfernen} detailSpalten={kranSpalten}
              pxProTag={zoom.pxProTag} onPxProTagChange={zoom.setPxProTag} scrollTag={zoom.scrollTag} onScrollChange={zoom.setScrollTag} />
            <ChartResizeHandle hoehe={hoeheKran} setHoehe={setHoeheKran} />
          </>)
        )}
      </Diagramm>

      <Diagramm titel="Mengen je Tag" info={aktiveRate ? `${aktivesGewerk?.label} ${aktiveRate.kuerzel}` : aktivesGewerk?.label ?? ""} offen={!!diagrammOffen["mengen"]} onToggle={() => toggleDiagramm("mengen")}
        aktionen={
          <>
            <select value={aktivesGewerk?.key ?? ""} onChange={e => { setMengenGewerkKey(e.target.value); setMengenKuerzel(""); }}
              style={{ fontSize: 11, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit", maxWidth: "100%" }}>
              {gewerkOptionen.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
            </select>
            {aktivesGewerk && aktivesGewerk.raten.length > 0 && (
              <select value={mengenKuerzel} onChange={e => setMengenKuerzel(e.target.value)}
                title="Leistungsposition — bestimmt die Optimal-Tagesleistung (Leistungswert × Personen × Arbeitszeit dieser Leistungsposition). Total summiert alle Leistungspositionen dieser Kategorie, ohne Optimal-Referenzlinie."
                style={{ fontSize: 11, padding: "3px 5px", border: "1px solid #d4dce4", fontFamily: "inherit", maxWidth: "100%" }}>
                <option value="">Total {aktivesGewerk.label}</option>
                {aktivesGewerk.raten.map(r => <option key={r.kuerzel} value={r.kuerzel}>{r.kuerzel} — {r.bezeichnung}</option>)}
              </select>
            )}
          </>
        }>
        <TimeSeriesChart tage={mengen.map(m => m.tag)} einheit={aktivesGewerk?.einheit ?? ""}
          serien={[{ key: "menge", label: `Durchschnittlich nötige Tagesleistung${aktiveRate ? ` (${aktiveRate.kuerzel})` : " (Total)"}`, color: FARBEN.kategorial[0], werte: mengen.map(m => m.menge) }]}
          referenzlinie={optimal != null ? { wert: optimal, label: "Optimal ausgelastete Tagesleistung" } : undefined}
          modus="linie" formatWert={fmtZahl}
          kalender={kalender} ohneWochenenden={ohneWochenenden} hoehe={hoeheMengen} detailSpalten={mengenSpalten}
          markerIdx={ausgewaehlterTag} markerLabel={ausgewaehltesDatumLabel} onTagKlick={onChartTagKlick} onMarkerEntfernen={markerEntfernen}
          pxProTag={zoom.pxProTag} onPxProTagChange={zoom.setPxProTag} scrollTag={zoom.scrollTag} onScrollChange={zoom.setScrollTag} />
        <ChartResizeHandle hoehe={hoeheMengen} setHoehe={setHoeheMengen} />
      </Diagramm>
    </div>
  );
}
