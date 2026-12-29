// TabBaufortschritt.tsx — Was steht heute an? Oben nur Tasks, die überfällig, heute oder bald dran sind, je mit einem Knopf zum Melden;
// Fertiges und alle Tasks sind zugeklappt. Ein Klick auf einen Task oder ein Bauteil im 3D öffnet das Meldefeld direkt beim Task.
// Rechnet nichts selbst: siehe istStand.ts. Bedienflächen mindestens 44 px hoch (Tablet).
import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiInstance } from "../hooks/useApi";
import type { SimProjekt, Task } from "../types";
import { useModellAuswahl } from "../hooks/useModellAuswahl";
import { useStatusFarben } from "../hooks/useStatusFarben";
import { useGanttOption } from "../hooks/useGanttOption";
import { useEingeklappt } from "./cockpitCharts";
import { ladeObjektAttribute } from "./modelHelpers";
import { KlappZeile } from "./WasFehltKarte";
import { fmtZahl } from "./zahlFormat";
import type { Dran, IstStatus, IstZeile, MeldeArt } from "./istStand";
import { arbeitSeit, BALD_TAGE, bauteileMelden, bauteilStatus, findeInListe, imVerzug, istBeginn, istEnde, istUebersicht, IST_REIHENFOLGE, IST_STATUS, kommentare, kommentieren, nachStart, nochZuMelden, prozent, sollTermine, taskMelden, wannDran, wasStehtAn } from "./istStand";

interface Props {
  sim: SimProjekt | null;
  updateSim: (sim: SimProjekt) => void;
  readOnly: boolean;
  benutzer?: string;
  projectId: string | null;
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

const umschalten = (set: ReadonlySet<string>, id: string) => { const n = new Set(set); if (!n.delete(id)) n.add(id); return n; };

const KNOPF: React.CSSProperties = { minHeight: 44, height: "auto", padding: "0 14px", fontSize: 13 };
const FELD: React.CSSProperties = { minHeight: 44, padding: "0 10px", fontSize: 13, border: "1px solid var(--tc-border)", borderRadius: 3, background: "#fff", color: "var(--tc-text)", fontFamily: "inherit", boxSizing: "border-box" };

function Zeichen({ s }: { s: IstStatus }) {
  const { symbol, farbe, text } = IST_STATUS[s];
  return <span aria-hidden style={{ flexShrink: 0, width: 20, height: 20, borderRadius: 10, background: farbe, color: text, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700 }}>{symbol}</span>;
}

/** Wo in der Seite das Meldefeld offen ist: ein Task kann oben und in «Alle Tasks» stehen */
type Ort = "dran" | "fertig" | "alle";
/** Task mit offenem Meldefeld; jedes neue Objekt rollt ihn in Sicht (mitte = aus dem 3D angeklickt) */
type Anker = { taskId: string; ort: Ort; mitte: boolean };
/** Eben gemeldet: bleibt an seinem Platz und lässt sich dort zurücknehmen */
type Gemeldet = { wo: Dran; vorher: Task["ist"]; nachher: string };
const istText = (t: Task) => JSON.stringify(t.ist ?? null);
const KURZ = 5, SCHRITT = 25; // so viele Tasks zeigt eine Gruppe zuerst, danach je Klick mehr
type Rueckfrage = { art: MeldeArt; guids: string[]; datum: string; tasks: Task[]; gewaehlt: string[] };

const LINK: React.CSSProperties = { minHeight: 44, padding: 0, border: "none", background: "none", fontFamily: "inherit", fontSize: 12, fontWeight: 600, color: "var(--tc-blue-dark)", textAlign: "left", cursor: "pointer" };

const FRAGE: Record<MeldeArt, string> = { fertig: "Welcher Task ist fertig?", arbeit: "Welcher Task ist in Arbeit?", offen: "Welcher Task ist wieder offen?" };
const MELDEN: Record<MeldeArt, string> = { fertig: "✓ Fertig", arbeit: "▸ In Arbeit", offen: "Wieder offen" };

export default function TabBaufortschritt({ sim, updateSim, readOnly, benutzer, projectId, api, modellStand, sichtbar }: Props) {
  const [stichtag, setStichtag] = useState(heuteIso);
  const [am, setAm] = useState<string | null>(null); // null = wie Stichtag
  const [filter, setFilter] = useState<IstStatus | null>(null);
  const [zu, setZu] = useState<ReadonlySet<string>>(new Set());       // eingeklappte Gruppen
  const [offen, setOffen] = useState<ReadonlySet<string>>(new Set()); // aufgeklappte Tasks
  const [wahl, setWahl] = useState<string | null>(null); // Task, der als Ganzes angeklickt wurde
  const [nachDatum, setNachDatum] = useGanttOption("4d-baufortschritt-nach-start", projectId);
  const [frage, setFrage] = useState<Rueckfrage | null>(null);
  const [anker, setAnker] = useState<Anker | null>(null);
  const [gemerkt, setEben] = useState<ReadonlyMap<string, Gemeldet>>(new Map());
  const [mehr, setMehr] = useState<Partial<Record<Dran, number>>>({});
  const { eingeklappt: auf, toggle } = useEingeklappt(projectId, "baufortschritt-offen"); // true = aufgeklappt
  const wurzel = useRef<HTMLDivElement>(null);
  // hier und nicht im Task: sonst spränge die Liste bei jedem Filtern oder Aufklappen nochmals
  useEffect(() => { if (anker) wurzel.current?.querySelector("[data-anker]")?.scrollIntoView({ block: anker.mitte ? "center" : "nearest" }); }, [anker]);
  // beim nächsten Öffnen steht Gemeldetes dort, wo es hingehört
  if (!sichtbar && gemerkt.size) setEben(new Map());
  const { tasks, basisplan } = sim ?? {};
  // versteckt nicht rechnen: der Tab bleibt nach dem ersten Öffnen geladen
  const u = useMemo(() => (sichtbar && tasks ? istUebersicht(tasks, stichtag, basisplan) : null), [sichtbar, tasks, stichtag, basisplan]);
  // seither anders gemeldet, rückgängig gemacht oder andere Simulation: gilt nicht mehr
  const eben = useMemo(() => new Map([...gemerkt].filter(([id, g]) => tasks?.some(t => t.id === id && istText(t) === g.nachher))), [gemerkt, tasks]);
  const an = useMemo(() => (u ? wasStehtAn(u.zeilen, stichtag, new Map([...eben].map(([id, g]) => [id, g.wo]))) : null), [u, stichtag, eben]);
  useStatusFarben(api, u?.bauteile, modellStand);

  const passt = (t: Task) => !filter || (t.objektGuids.length ? t.objektGuids.some(g => u?.bauteile.get(g) === filter) : !!u?.zeilen.some(z => z.task === t && z.status === filter));
  const wo = (t: Task): Dran => eben.get(t.id)?.wo ?? wannDran(t, stichtag);
  function zeigeInListe(guids: string[]) {
    const fund = u && findeInListe(u.zeilen, guids);
    if (!fund) return;
    const { zeile } = fund, d = wo(zeile.task);
    // schon beim richtigen Task: das Feld bleibt, wo es ist
    if (anker && u.zeilen.some(z => z.task.id === anker.taskId && z.task.objektGuids.some(g => guids.includes(g)))) { setAnker({ ...anker, mitte: false }); return; }
    if (d === "ueberfaellig" || d === "heute" || d === "bald") {
      const platz = an![d].findIndex(z => z.task.id === zeile.task.id) + 1;
      if (platz > (mehr[d] ?? KURZ)) setMehr({ ...mehr, [d]: platz });
      setAnker({ taskId: zeile.task.id, ort: "dran", mitte: true });
      return;
    }
    if (!auf.alle) toggle("alle");
    setZu(alt => (zeile.pfad.some(g => alt.has(g)) ? new Set([...alt].filter(g => !zeile.pfad.includes(g))) : alt));
    if (!passt(zeile.task)) setFilter(null);
    setAnker({ taskId: zeile.task.id, ort: "alle", mitte: true });
  }
  // Klick im 3D: das Meldefeld bei seinem Task öffnen und dorthin fahren
  const [auswahl, setAuswahl] = useModellAuswahl(api, sichtbar, neu => { setWahl(null); zeigeInListe(neu); });

  if (!sim) return <div style={{ padding: 14, fontSize: 12, color: "var(--tc-text-3)" }}>Kein aktives Projekt ausgewählt</div>;
  if (!u || !an) return null;
  if (u.zeilen.length === 0) return (
    <div className="tc-empty"><div className="tc-empty-title" style={{ fontSize: 15 }}>Noch keine Tasks</div>
      <div style={{ fontSize: 12, color: "var(--tc-text-2)" }}>Zuerst braucht die Simulation Tasks mit Terminen und Bauteilen.</div></div>
  );

  const heute = heuteIso(), datum = am ?? stichtag;
  const mitBauteilen = u.einheit === "bauteile";
  const markiert = [...auswahl].filter(g => u.bauteile.has(g));
  const markiertSet = new Set(markiert);
  const gewaehlt = u.zeilen.find(z => !z.gruppe && z.task.id === wahl)?.task;
  const ohneTeile = gewaehlt && !gewaehlt.objektGuids.length && !auswahl.size ? gewaehlt : undefined;
  const ganzer = ohneTeile ?? (gewaehlt && markiert.length && markiert.every(g => gewaehlt.objektGuids.includes(g)) ? gewaehlt : undefined);
  const betroffen = ganzer ? [ganzer] : markiert.length ? u.zeilen.filter(z => !z.gruppe && z.task.objektGuids.some(g => markiertSet.has(g))).map(z => z.task) : [];
  const fremd = auswahl.size - markiert.length;

  const nichtsDran = !an.ueberfaellig.length && !an.heute.length && !an.bald.length;
  /** so viele Zeilen zeigt eine Gruppe; eine einzelne überzählige gleich dazu */
  const bis = (d: Dran) => { const n = mehr[d] ?? (d === "fertig" ? SCHRITT : KURZ); return an[d].length === n + 1 ? n + 1 : n; };

  const treffer = u.zeilen.filter(z => !z.gruppe && passt(z.task));
  const gruppenMitTreffer = new Set(treffer.flatMap(z => z.pfad));
  const zeilen = u.zeilen.filter(z => (z.gruppe ? gruppenMitTreffer.has(z.task.id) : passt(z.task)) && !z.pfad.some(g => zu.has(g)));
  const namen = new Map(u.zeilen.filter(z => z.gruppe).map(z => [z.task.id, z.task.name]));

  // das Feld bleibt beim Task, solange davon etwas markiert ist; steht der Task gerade nirgends in Sicht, kommt es zuoberst
  const feldBei = betroffen.length ? betroffen.find(t => t.id === anker?.taskId) ?? betroffen[0] : undefined;
  const inGruppe = (ds: Dran[]) => ds.some(d => an[d].slice(0, bis(d)).some(z => z.task.id === feldBei?.id));
  const oberste: Dran[] = nichtsDran ? ["spaeter"] : ["ueberfaellig", "heute", "bald"];
  const orte: Ort[] = [...(anker && anker.taskId === feldBei?.id ? [anker.ort] : []), "dran", "alle", "fertig"];
  const feldOrt = feldBei && orte.find(o => (o === "dran" ? inGruppe(oberste) : o === "fertig" ? !!auf.fertig && inGruppe(["fertig"]) : !!auf.alle && zeilen.some(z => z.task.id === feldBei.id)));

  const aufheben = () => { setWahl(null); setAnker(null); setAuswahl([]); };
  /** ganzen Task wählen; markiert wird, was noch offen ist (oder alles, wenn nichts mehr offen ist) */
  const taskWaehlen = (t: Task, ort: Ort, alles = false) => {
    const guids = [...new Set(t.objektGuids)], rest = guids.filter(g => !(t.ist?.fertig?.[g] && t.ist.fertig[g] <= stichtag));
    const nimm = alles || !rest.length ? guids : rest;
    setWahl(t.id);
    setAnker({ taskId: t.id, ort, mitte: false });
    setAuswahl(nimm, nimm.length > 0);
  };
  const taskKlick = (t: Task, ort: Ort) => { if (feldBei?.id === t.id && feldOrt === ort) aufheben(); else taskWaehlen(t, ort); };
  /** Meldung speichern; die Tasks bleiben an ihrem Platz und lassen sich dort zurücknehmen */
  const speichern = (neu: SimProjekt) => {
    const plaetze = new Map(eben), alt = new Map(sim.tasks.map(t => [t.id, t]));
    for (const t of neu.tasks) {
      const v = alt.get(t.id);
      if (v && v !== t && istText(v) !== istText(t)) plaetze.set(t.id, { wo: wo(v), vorher: eben.has(t.id) ? eben.get(t.id)!.vorher : v.ist, nachher: istText(t) });
    }
    setEben(plaetze);
    updateSim(neu);
  };
  const zuruecknehmen = (t: Task) => {
    const g = eben.get(t.id);
    if (!g) return;
    updateSim({ ...sim, tasks: sim.tasks.map(x => { if (x.id !== t.id) return x; const neu = { ...x }; delete neu.ist; return g.vorher ? { ...neu, ist: g.vorher } : neu; }) });
    setEben(new Map([...eben].filter(([id]) => id !== t.id)));
  };
  const anwenden = (art: MeldeArt, ids: string[], guids: string[], d: string) => {
    speichern(ohneTeile ? taskMelden(sim, ohneTeile.id, art, d) : bauteileMelden(sim, ids, guids, art, d, stichtag));
    setFrage(null);
    aufheben(); // die Markierung würde die neue Farbe im 3D verdecken
  };
  /** Knopf in der Zeile: der ganze Task, ohne Umweg über das 3D */
  const schnell = (t: Task, art: MeldeArt) => { speichern(taskMelden(sim, t.id, art, stichtag, stichtag)); if (auswahl.size || wahl) aufheben(); };
  const melden = (art: MeldeArt) => {
    // nur Tasks, in denen sich etwas ändert; liegt ein Bauteil in mehreren davon, muss gewählt werden
    const neu = new Map(betroffen.map(t => [t, nochZuMelden(t, markiertSet, art, stichtag)] as const).filter(([, g]) => g.length)), ziel = [...neu.keys()];
    if (ziel.length === 0) { anwenden(art, betroffen.map(t => t.id), markiert, datum); return; } // alles schon gemeldet: das neue Datum gilt
    const je = [...neu.values()].flat();
    if (new Set(je).size === je.length) { anwenden(art, ziel.map(t => t.id), markiert, datum); return; }
    const faellig = ziel.filter(t => (sollTermine(t, basisplan).start ?? "") <= datum);
    setFrage({ art, guids: markiert, datum, tasks: ziel, gewaehlt: (art === "offen" ? ziel : faellig.length ? faellig : [ziel[0]]).map(t => t.id) });
  };
  const gemeldet = ohneTeile ? !!(ohneTeile.ist?.start || ohneTeile.ist?.fertigOhneBauteile) : betroffen.some(t => nochZuMelden(t, markiertSet, "offen").length > 0);
  // steht an allen markierten Bauteilen derselbe Kommentar, wird er zum Ändern vorgelegt
  const texte = new Set(ohneTeile ? [ohneTeile.ist?.kommentarOhneBauteile?.text ?? ""] : betroffen.flatMap(t => t.objektGuids.filter(g => markiertSet.has(g)).map(g => t.ist?.kommentar?.[g]?.text ?? "")));
  const spaet = ohneTeile ? imVerzug(ohneTeile, stichtag, basisplan) : betroffen.some(t => t.objektGuids.some(g => markiertSet.has(g) && imVerzug(t, stichtag, basisplan, g)));

  const meldefeld = (oben = false) => (
    <div style={{ margin: "0 0 10px", padding: "11px 12px", border: "2px solid #d9a900", background: "#fffdf3" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>
            {ohneTeile ? (oben ? ohneTeile.name : "Diesen Task melden") : `${anzahlText(markiert.length, "Bauteil ist", "Bauteile sind")} im Modell markiert${betroffen.length > 1 ? `, in ${betroffen.length} Tasks` : ""}`}</div>
          {!ohneTeile && (betroffen.length > 1 || oben || markiert.length > 1) && <div style={{ color: "#4b5a67", marginTop: 2, lineHeight: 1.45 }}>
            {betroffen.length > 1 || oben ? betroffen.slice(0, 3).map(t => t.name).join(", ") + (betroffen.length > 3 ? ` und ${betroffen.length - 3} weitere` : "") : "Nur ein Teil davon? Klick die Bauteile im Modell an."}</div>}
        </div>
        <button type="button" aria-label="Auswahl aufheben" title="Auswahl aufheben" onClick={aufheben} style={{ width: 44, height: 44, margin: "-8px -8px 0 0", flexShrink: 0, border: "none", background: "none", fontSize: 16, color: "#4b5a67", cursor: "pointer" }}>✕</button>
      </div>
      {!readOnly && (<>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          <button type="button" className="tc-btn-primary" style={{ ...KNOPF, flex: "1 1 110px", fontSize: 14 }} onClick={() => melden("fertig")}>{MELDEN.fertig}</button>
          {!ohneTeile?.meilenstein && <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, flex: "1 1 110px", fontSize: 14, color: "var(--tc-text)" }} onClick={() => melden("arbeit")}>{MELDEN.arbeit}</button>}
          {gemeldet && <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, color: "var(--tc-text-2)" }} onClick={() => melden("offen")}>{MELDEN.offen}</button>}
        </div>
        <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8, fontSize: 13 }}>Datum
          <input type="date" style={FELD} max={heute > stichtag ? heute : stichtag} value={datum} onChange={e => setAm(e.target.value || null)} /></label>
        {datum > stichtag && <div style={{ marginTop: 6, color: "#8a5a00" }}>Das Datum liegt nach «Stand am». Die Meldung zählt erst ab dem {kurz(datum, "")}.</div>}
        <Kommentarfeld key={[...betroffen.map(t => t.id), ...markiert].join()} text={texte.size === 1 ? [...texte][0] : ""} verschieden={texte.size > 1} spaet={spaet}
          onSpeichern={text => updateSim(kommentieren(sim, betroffen.map(t => t.id), markiert, { text, am: heute, ...(benutzer ? { von: benutzer } : {}) }))} />
      </>)}
      {feldBei && feldBei.objektGuids.length > 1 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0 14px", marginTop: 4 }}>
          <button type="button" aria-expanded={offen.has(feldBei.id)} style={LINK} onClick={() => setOffen(umschalten(offen, feldBei.id))}>{offen.has(feldBei.id) ? "Bauteile zuklappen" : "Bauteile einzeln zeigen"}</button>
          {new Set(feldBei.objektGuids).size > feldBei.objektGuids.filter(g => markiertSet.has(g)).length && <button type="button" style={LINK} onClick={() => taskWaehlen(feldBei, feldOrt ?? "dran", true)}>Alle {new Set(feldBei.objektGuids).size} Bauteile markieren</button>}
        </div>
      )}
    </div>
  );
  /** Meldefeld und Bauteile unter der Zeile eines Tasks */
  const darunter = (t: Task, ort: Ort) => {
    const hier = feldBei?.id === t.id && feldOrt === ort;
    return <>
      {hier && meldefeld()}
      {offen.has(t.id) && (hier || ort === "alle") && t.objektGuids.length > 0 && <Teile t={t} status={bauteilStatus(t, stichtag, basisplan)} verzug={imVerzug(t, stichtag, basisplan)} stichtag={stichtag} api={api} markiert={markiertSet}
        onKlick={g => { setWahl(null); setAnker({ taskId: t.id, ort, mitte: false }); if (markiertSet.has(g)) setAuswahl(markiert.filter(x => x !== g)); else setAuswahl([...markiert, g], true); }} />}
    </>;
  };
  const kommentarZeilen = (t: Task) => {
    const worte = kommentare(t);
    return <>
      {worte.slice(0, 2).map(k => <span key={k.text} style={{ display: "block", fontSize: 12, overflowWrap: "anywhere" }}>«{k.text}» <span style={{ color: "#5b6b79" }}>{kurz(k.am, stichtag)}{k.von ? `, ${k.von}` : ""}</span></span>)}
      {worte.length > 2 && <span style={{ display: "block", fontSize: 12, color: "#5b6b79" }}>{anzahlText(worte.length - 2, "weiterer Kommentar", "weitere Kommentare")}</span>}
    </>;
  };

  /** Zeile in den oberen Gruppen und in «Schon fertig» */
  const dranZeile = (z: IstZeile, d: Dran) => {
    const t = z.task, ort: Ort = d === "fertig" ? "fertig" : "dran", hier = feldBei?.id === t.id && feldOrt === ort;
    const plan = sollTermine(t), f = z.fortschritt, beginn = istBeginn(t, stichtag), ende = istEnde(t, stichtag), jetzt = eben.get(t.id), begonnen = !!beginn || f.fertig > 0;
    const teil = f.alle > 1 && f.fertig > 0 ? `${f.fertig} von ${f.alle} fertig` : "", seit = beginn ? `In Arbeit seit ${kurz(beginn, stichtag)}` : "";
    const stand = [seit, teil].filter(Boolean).join(", ");
    const faellig = !ende && d === "ueberfaellig", vertrag = !ende && !faellig && basisplan && imVerzug(t, stichtag, basisplan) ? `, laut gemerktem Plan seit ${kurz(sollTermine(t, basisplan).end, stichtag)} fällig` : "";
    const text = ende ? `Fertig am ${kurz(ende, stichtag)}` : faellig ? `${stand || "Noch nichts gemeldet"}, seit ${kurz(plan.end, stichtag)} fällig`
      : (stand ? stand + (plan.end ? `, geplant bis ${kurz(plan.end, stichtag)}` : "") : plan.start === stichtag ? "Beginnt laut Plan an diesem Tag" : plan.start && plan.start < stichtag ? `Laut Plan seit ${kurz(plan.start, stichtag)}, noch nichts gemeldet` : `Ab ${kurz(plan.start, stichtag)}`) + vertrag;
    const fertigMelden = faellig || begonnen || t.meilenstein || (!!plan.end && plan.end <= stichtag);
    return (
      <div key={t.id} data-anker={hier || undefined} style={{ borderTop: "1px solid var(--tc-border-light)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 8px", background: hier ? "#fff8df" : jetzt ? "#eefaf1" : undefined }}>
          <button type="button" aria-expanded={hier} title={t.objektGuids.length ? "Im Modell markieren und melden" : "Diesen Task melden"} onClick={() => taskKlick(t, ort)}
            style={{ flex: 1, minWidth: 0, minHeight: 48, padding: "4px 0", border: "none", background: "none", textAlign: "left", fontFamily: "inherit", color: "var(--tc-text)", cursor: "pointer" }}>
            <span style={{ display: "block", fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{t.name}</span>
            <span style={{ display: "block", fontSize: 12, color: faellig || vertrag ? "#8f1d2f" : ende && jetzt ? "#1c6b36" : "#4b5a67" }}>{jetzt && ende ? "✓ " : ""}{text}</span>
            {kommentarZeilen(t)}
          </button>
          {!readOnly && !hier && (jetzt ? <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, flexShrink: 0, color: "var(--tc-text-2)" }} onClick={() => zuruecknehmen(t)}>Rückgängig</button>
            : d === "fertig" ? null
            : fertigMelden ? <button type="button" className="tc-btn-primary" title={`Ganzen Task am ${kurz(stichtag, "")} fertig melden`} style={{ ...KNOPF, flexShrink: 0 }} onClick={() => schnell(t, "fertig")}>{MELDEN.fertig}</button>
            : <button type="button" className="tc-btn-secondary" title={`Ganzen Task ab ${kurz(stichtag, "")} in Arbeit melden`} style={{ ...KNOPF, flexShrink: 0, color: "var(--tc-text)" }} onClick={() => schnell(t, "arbeit")}>▸ Beginnt</button>)}
        </div>
        {darunter(t, ort)}
      </div>
    );
  };
  const liste = (d: Dran) => {
    const alle = an[d], grenze = bis(d);
    return <>
      {alle.slice(0, grenze).map(z => dranZeile(z, d))}
      {alle.length > grenze && <button type="button" style={{ ...LINK, padding: "0 8px" }} onClick={() => setMehr({ ...mehr, [d]: grenze + SCHRITT })}>{alle.length - grenze > SCHRITT ? `${SCHRITT} von ${fmtZahl(alle.length - grenze)} weiteren anzeigen` : `${alle.length - grenze} weitere anzeigen`}</button>}
    </>;
  };
  const gruppe = (d: Dran, titel: string) => an[d].length > 0 && (
    <section aria-label={titel} style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>{titel}</span><span style={{ color: "#5b6b79" }}>{anzahlText(an[d].length, "Task", "Tasks")}</span></div>
      {liste(d)}
    </section>
  );
  const anzahlTasks = u.zeilen.filter(z => !z.gruppe).length;

  const taskZeile = (z: IstZeile) => {
    const t = z.task, s = z.status!, soll = sollTermine(t, basisplan), ende = istEnde(t, stichtag), teileAuf = offen.has(t.id), hatTeile = t.objektGuids.length > 0;
    const sollText = `${soll.neu ? "neu, Plan" : "Soll"} ${soll.end && soll.start !== soll.end ? `${kurz(soll.start, stichtag)} – ${kurz(soll.end, stichtag)}` : kurz(soll.start, stichtag)}`;
    const beginn = istBeginn(t, stichtag), gelb = feldBei?.id === t.id && feldOrt === "alle", verzug = imVerzug(t, stichtag, basisplan);
    const statusText = !ende && beginn ? `In Arbeit seit ${kurz(beginn, stichtag)}${verzug ? ", verspätet" : ""}` : ende ? `${s === "voraus" ? "Voraus, fertig" : "Fertig"} am ${kurz(ende, stichtag)}` : IST_STATUS[s].label;
    const p = prozent(z.fortschritt);
    return (
      <div key={t.id} data-anker={gelb || undefined} style={{ borderBottom: "1px solid var(--tc-border-light)", paddingLeft: nachDatum ? 0 : (z.ebene - 1) * 10, background: gelb ? "#fff8df" : undefined }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0 8px", padding: "4px 0" }}>
          <button type="button" aria-expanded={teileAuf} aria-label={`Einzelne Bauteile von ${t.name}`} title={teileAuf ? "Bauteile zuklappen" : "Einzelne Bauteile zeigen"} onClick={() => setOffen(umschalten(offen, t.id))}
            style={{ width: 32, minHeight: 44, flexShrink: 0, padding: 0, border: "none", background: "none", fontSize: 8, color: "#5b6b79", cursor: "pointer", visibility: hatTeile ? "visible" : "hidden" }}>
            <span aria-hidden style={{ display: "inline-block", transform: `scaleX(1.6) rotate(${teileAuf ? 0 : -90}deg)` }}>▼</span></button>
          <button type="button" aria-expanded={gelb} title={hatTeile ? "Im Modell markieren und melden" : "Diesen Task melden"} onClick={() => taskKlick(t, "alle")}
            style={{ flex: "1 1 190px", minWidth: 0, minHeight: 44, display: "flex", alignItems: "center", gap: 8, background: "none", border: "none", padding: "2px 0", textAlign: "left", fontFamily: "inherit", color: "var(--tc-text)", cursor: "pointer" }}>
            <Zeichen s={s} />
            <span style={{ minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 13, fontWeight: 600, overflowWrap: "anywhere" }}>{t.name}</span>
              {nachDatum && z.pfad.length > 0 && <span style={{ display: "block", fontSize: 12, color: "#5b6b79", overflowWrap: "anywhere" }}>{z.pfad.map(id => namen.get(id)).join(" › ")}</span>}
              <span style={{ display: "block", fontSize: 12, color: verzug ? "#8f1d2f" : "#4b5a67" }}>{statusText} · {sollText}</span>
              {kommentarZeilen(t)}
            </span>
          </button>
          {hatTeile && (
            <span style={{ width: 82, fontSize: 12, color: "#4b5a67", fontVariantNumeric: "tabular-nums" }}>
              {z.fortschritt.fertig} von {z.fortschritt.alle}
              <span style={{ display: "block", height: 5, marginTop: 3, background: "#e4e9ed", borderRadius: 3, overflow: "hidden" }}><span style={{ display: "block", height: "100%", width: `${p}%`, background: "#2f6f3f" }} /></span>
            </span>
          )}
        </div>
        {darunter(t, "alle")}
      </div>
    );
  };

  return (
    <div ref={wurzel} style={{ padding: 14, fontSize: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", marginBottom: 10 }}>
        <div style={{ flex: "1 1 200px", minWidth: 0, fontSize: 16, fontWeight: 700 }}>{fmtZahl(u.gesamt.fertig)} von {fmtZahl(u.gesamt.alle)} {mitBauteilen ? "Bauteilen" : "Tasks"} fertig</div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>Stand am
          <input type="date" style={FELD} value={stichtag} onChange={e => { if (e.target.value) { setStichtag(e.target.value); setEben(new Map()); } }} /></label>
      </div>
      <div role="img" aria-label={IST_REIHENFOLGE.map(s => `${IST_STATUS[s].label} ${u.zaehler[s]}`).join(", ")} style={{ display: "flex", height: 10, borderRadius: 3, overflow: "hidden", background: "#e4e9ed", marginBottom: 6 }}>
        {IST_REIHENFOLGE.map(s => u.zaehler[s] > 0 && <span key={s} style={{ flex: `${u.zaehler[s]} 0 0`, background: IST_STATUS[s].farbe }} />)}
      </div>
      {/* dieselben Farben haben die Bauteile im 3D */}
      <div aria-hidden style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", marginBottom: 16, color: "#4b5a67" }}>
        {IST_REIHENFOLGE.map(s => u.zaehler[s] > 0 && <span key={s} style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 9, height: 9, borderRadius: 5, background: IST_STATUS[s].farbe }} />{IST_STATUS[s].label} {fmtZahl(u.zaehler[s])}</span>)}
      </div>
      {readOnly && <div style={{ marginBottom: 12, color: "var(--tc-text-2)" }}>Du kannst den Stand ansehen. Melden kann, wer diese Simulation bearbeiten darf.</div>}
      {auswahl.size > 0 && markiert.length === 0 && (
        <div role="status" style={{ marginBottom: 12, padding: "10px 12px", border: "1px solid #e6d48f", background: "#fffdf3" }}>{fremd === 1 ? "Das markierte Bauteil gehört" : `Die ${fremd} markierten Bauteile gehören`} zu keinem Task mit Fortschritt.</div>
      )}

      {feldBei && !feldOrt && meldefeld(true)}

      {gruppe("ueberfaellig", "Überfällig")}
      {gruppe("heute", stichtag === heute ? "Heute dran" : `Am ${kurz(stichtag, "")} dran`)}
      {gruppe("bald", `Nächste ${BALD_TAGE} Tage`)}
      {nichtsDran && (an.spaeter.length === 0 ? <div style={{ marginBottom: 16, fontSize: 14, fontWeight: 600, color: "#1c6b36" }}>✓ Alles ist fertig gemeldet.</div>
        : <>
          <div style={{ marginBottom: 12, color: "#4b5a67" }}>In den nächsten {BALD_TAGE} Tagen steht nichts an.</div>
          {gruppe("spaeter", "Danach")}
        </>)}

      {an.fertig.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <KlappZeile titel="Schon fertig" info={anzahlText(an.fertig.length, "Task", "Tasks")} offen={!!auf.fertig} onToggle={() => toggle("fertig")} style={{ minHeight: 44 }} />
          {auf.fertig && <div style={{ padding: "4px 0 10px" }}>{liste("fertig")}</div>}
        </div>
      )}
      <KlappZeile titel="Alle Tasks" info={anzahlText(anzahlTasks, "Task", "Tasks")} offen={!!auf.alle} onToggle={() => toggle("alle")} style={{ minHeight: 44 }} />
      {auf.alle && <div style={{ paddingTop: 10 }}>
      <div style={{ color: "#5b6b79", marginBottom: 8 }}>Verglichen mit {basisplan ? `dem gemerkten Plan «${basisplan.name}»` : "dem heutigen Plan"}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {IST_REIHENFOLGE.map(s => (
          <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(filter === s ? null : s)}
            title={filter === s ? "Wieder alle Tasks zeigen" : `Nur Tasks mit «${IST_STATUS[s].label}» zeigen`}
            style={{ minHeight: 44, padding: "0 12px 0 8px", display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontFamily: "inherit", cursor: "pointer", borderRadius: 22, border: `1px solid ${filter === s ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: filter === s ? "var(--tc-blue-light)" : "#fff", color: filter === s ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}><Zeichen s={s} />{IST_STATUS[s].label} {u.zaehler[s]}</button>
        ))}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8 }}>
        <span style={{ fontWeight: 600 }}>Sortieren nach</span>
        {([[false, "Gliederung"], [true, "Startdatum"]] as const).map(([wert, text]) => (
          <button key={text} type="button" aria-pressed={nachDatum === wert} onClick={() => setNachDatum(wert)} title={wert ? "Gemeldeter Beginn, sonst der geplante Start" : "Reihenfolge wie im Gantt"}
            style={{ minHeight: 44, padding: "0 14px", fontSize: 13, fontFamily: "inherit", cursor: "pointer", borderRadius: 22, border: `1px solid ${nachDatum === wert ? "var(--tc-blue)" : "var(--tc-border)"}`,
              background: nachDatum === wert ? "var(--tc-blue-light)" : "#fff", color: nachDatum === wert ? "var(--tc-blue-dark)" : "var(--tc-text-2)" }}>{text}</button>
        ))}
      </div>
      {nachDatum ? nachStart(treffer, stichtag).map(({ tag, zeilen }) => (
        <section key={tag ?? ""}>
          <div style={{ minHeight: 32, display: "flex", alignItems: "center", gap: 8, padding: "0 8px", background: "#f1f5f8", borderBottom: "1px solid var(--tc-border-light)", fontSize: 13, fontWeight: 600 }}>
            <span style={{ flex: 1 }}>{tag ? `Start ${kurz(tag, "")}` : "Ohne Termin"}</span>
            <span style={{ fontWeight: 400, fontSize: 12, color: "#4b5a67" }}>{anzahlText(zeilen.length, "Task", "Tasks")}</span>
          </div>
          {zeilen.map(taskZeile)}
        </section>
      )) : zeilen.map(z => z.gruppe ? (
        <button key={z.task.id} type="button" aria-expanded={!zu.has(z.task.id)} onClick={() => setZu(umschalten(zu, z.task.id))}
          style={{ width: "100%", minHeight: 44, display: "flex", alignItems: "center", gap: 8, padding: "0 8px", paddingLeft: 8 + (z.ebene - 1) * 10, border: "none", borderBottom: "1px solid var(--tc-border-light)", background: "#f1f5f8", fontFamily: "inherit", fontSize: 13, fontWeight: 600, color: "var(--tc-text)", textAlign: "left", cursor: "pointer" }}>
          <span aria-hidden style={{ fontSize: 9, display: "inline-block", transform: `scaleX(1.6) rotate(${zu.has(z.task.id) ? -90 : 0}deg)` }}>▼</span>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{z.task.name}</span>
          <span style={{ fontWeight: 400, fontSize: 12, color: "#4b5a67", whiteSpace: "nowrap" }}>{z.fortschritt.fertig} von {z.fortschritt.alle}</span>
        </button>
      ) : taskZeile(z))}
      {zeilen.length === 0 && <div style={{ padding: 12, color: "#5b6b79" }}>Keine Tasks in dieser Auswahl.</div>}
      </div>}

      {frage && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}
          onClick={() => setFrage(null)} onKeyDown={e => { if (e.key === "Escape") setFrage(null); }}>
          <div role="dialog" aria-modal aria-labelledby="ist-frage" style={{ background: "#fff", borderRadius: 8, width: "min(420px, 100%)", maxHeight: "100%", overflowY: "auto", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }} onClick={e => e.stopPropagation()}>
            <div id="ist-frage" style={{ padding: "14px 18px", fontSize: 16, fontWeight: 700, borderBottom: "1px solid var(--tc-border-light)" }}>{FRAGE[frage.art]}</div>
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
              <button type="button" className="tc-btn-primary" style={KNOPF} disabled={frage.gewaehlt.length === 0} onClick={() => anwenden(frage.art, frage.gewaehlt, frage.guids, frage.datum)}>{MELDEN[frage.art]}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Kommentar zu den markierten Bauteilen; öffnet sich erst auf Knopfdruck, damit die Leiste klein bleibt */
function Kommentarfeld({ text, verschieden, spaet, onSpeichern }: { text: string; verschieden: boolean; spaet: boolean; onSpeichern: (text: string) => void }) {
  const [entwurf, setEntwurf] = useState<string | null>(null);
  if (entwurf === null) return (
    <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, marginTop: 8, maxWidth: "100%", color: "var(--tc-text-2)", whiteSpace: "normal", textAlign: "left", overflowWrap: "anywhere" }} onClick={() => setEntwurf(text)}>
      {text ? `Kommentar ändern: «${text}»` : spaet ? "Grund der Verspätung …" : "Kommentar …"}</button>
  );
  const speichern = () => { onSpeichern(entwurf); setEntwurf(null); };
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
      <input autoFocus aria-label="Kommentar" maxLength={300} value={entwurf} style={{ ...FELD, flex: "1 1 200px", minWidth: 0 }} placeholder={verschieden ? "Ersetzt die bisherigen Kommentare" : spaet ? "Zum Beispiel: Schalung zu spät geliefert" : "Kommentar"}
        onChange={e => setEntwurf(e.target.value)} onKeyDown={e => { if (e.key === "Enter") speichern(); if (e.key === "Escape") setEntwurf(null); }} />
      <button type="button" className="tc-btn-primary" style={KNOPF} disabled={!entwurf.trim() && !text} onClick={speichern}>{entwurf.trim() || !text ? "Speichern" : "Löschen"}</button>
      <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, color: "var(--tc-text-2)" }} onClick={() => setEntwurf(null)}>Abbrechen</button>
    </div>
  );
}

/** Aufgeklappter Task: seine Bauteile als Knöpfe zum Markieren, Namen aus dem Modell */
function Teile({ t, status, verzug, stichtag, api, markiert, onKlick }: { t: Task; status: Map<string, IstStatus>; verzug: boolean; stichtag: string; api: ApiInstance | null; markiert: ReadonlySet<string>; onKlick: (guid: string) => void }) {
  const [anzahl, setAnzahl] = useState(TEILE_SCHRITT);
  const [namen, setNamen] = useState<Map<string, string>>(new Map());
  const guids = useMemo(() => [...new Set(t.objektGuids)], [t.objektGuids]);
  useEffect(() => {
    if (!api) return;
    let weg = false;
    ladeObjektAttribute(api, guids.slice(0, anzahl))
      .then(w => { if (!weg) setNamen(new Map([...w].flatMap(([g, x]) => x["Product||Product Name"] ? [[g, x["Product||Product Name"]]] : []))); })
      .catch(() => { /* dann bleiben die Nummern */ });
    return () => { weg = true; };
  }, [api, guids, anzahl]);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 6, padding: "2px 0 10px 8px" }}>
      {guids.slice(0, anzahl).map((g, i) => {
        const s = status.get(g) ?? "offen", an = markiert.has(g), d = t.ist?.fertig?.[g], seit = arbeitSeit(t, g, stichtag), k = t.ist?.kommentar?.[g];
        return (
          <button key={g} type="button" aria-pressed={an} onClick={() => onKlick(g)}
            style={{ minHeight: 44, display: "flex", alignItems: "center", gap: 8, padding: "4px 8px", textAlign: "left", fontFamily: "inherit", fontSize: 12, color: "var(--tc-text)", cursor: "pointer", borderRadius: 4, border: `1px solid ${an ? "#d9a900" : "var(--tc-border)"}`, background: an ? "#fff8df" : "#fff", boxShadow: an ? "inset 0 0 0 1px #d9a900" : undefined }}>
            <Zeichen s={s} />
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{namen.get(g) ?? "Bauteil"} <span style={{ color: "#5b6b79" }}>{i + 1}</span>
              <span style={{ display: "block", color: "#5b6b79" }}>{d ? `fertig am ${kurz(d, stichtag)}` : seit ? `in Arbeit seit ${kurz(seit, stichtag)}${verzug ? ", verspätet" : ""}` : IST_STATUS[s].label}</span>
              {k && <span style={{ display: "block" }}>«{k.text}»</span>}</span>
          </button>
        );
      })}
      {guids.length > anzahl && <button type="button" className="tc-btn-secondary" style={{ ...KNOPF, fontSize: 12, color: "var(--tc-text-2)" }} onClick={() => setAnzahl(anzahl + TEILE_SCHRITT)}>Weitere {Math.min(TEILE_SCHRITT, guids.length - anzahl)} von {guids.length} zeigen</button>}
    </div>
  );
}
