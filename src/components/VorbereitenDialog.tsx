// VorbereitenDialog.tsx — «Optimieren» → «Bauablauf ganz neu erstellen»: schlägt Gliederung, Korrekturen und Ablaufregeln vor und setzt die gewählten in
// einem Schritt um (vorbereiten.ts, gruppieren.ts). Zuerst eine kurze Liste zum Abwählen, alle Einstellungen unter «Einzeln anpassen».
// Danach öffnet sich «Auslastung optimieren» mit der schnellsten Reihenfolge.
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt, Begriffe } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { LEERE_STAMMDATEN, alleKuerzel } from "./stammdatenHelpers";
import { nameTeile, gruppenQuellen, quellenVorschlag, gruppiere, istSammelgruppe, etappeUnbekannt, unbekannteWerte, simGruppieren, werteSortieren } from "./gruppieren";
import { vorbereiten, mengenBefunde, kranBefund, leereTasks, fehlendeKuerzel, fragwuerdigePreise, geschossRegel, fundamentRegel, bodenplatteRegel, wandNachBodenplatteRegel, deckeRegel, deckeUeberWaenden, kranaussparungRegel, ueberholteTasks, tasksOhneAufwand, ersatzVorschlag, plattenKuerzel } from "./vorbereiten";
import type { Grundriss } from "./sammelAufteilen";
import { aufteilbareGruppen, etappeNachLage, ladeBoxen } from "./sammelAufteilen";
import { bauablaufReihenfolge, gruppenJeTask } from "./gruppenReihenfolge";
import { begriffeVon, reihenfolgeFestlegen } from "./begriffe";
import BegriffeEditor from "./BegriffeEditor";
import { fmtZahl } from "./zahlFormat";
import { REIHENFOLGE_LABEL, standHeute } from "./vorschlaege";
import type { Wirkung } from "./vorschlaege";

interface Props { api: ApiInstance | null; sim: SimProjekt; onSchliessen: () => void; onUebernehmen: (sim: SimProjekt, optimieren: boolean) => void;
  /** rechnet, was die gewählten Punkte samt Optimieren bringen, ohne etwas zu ändern — null, wenn nicht berechenbar */
  wirkung?: (neu: SimProjekt, signal: AbortSignal) => Promise<Wirkung | null> }
const WIRKUNG_MS = 800; // erst rechnen, wenn kurz nichts mehr an- oder abgewählt wurde

const feld: React.CSSProperties = { fontSize: 11, padding: "2px 4px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff", maxWidth: "100%" };
const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const prozent = (x: number) => `${fmtZahl(Math.round(x * 1000) / 10)}\u00a0%`;
const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;

function Abschnitt({ titel, erledigt, children }: { titel: string; erledigt?: string; children?: React.ReactNode }) {
  return (
    <div style={{ padding: "8px 0", borderTop: "1px solid var(--tc-border-light)" }}>
      <div style={{ fontWeight: 600, color: "var(--tc-text)", marginBottom: erledigt ? 0 : 4 }}>{titel}
        {erledigt && <span style={{ fontWeight: 400, color: "#2e8b57" }}> — ✓ {erledigt}</span>}</div>
      {!erledigt && <div style={{ display: "grid", gap: 4 }}>{children}</div>}
    </div>
  );
}
function Haken({ an, setAn, children }: { an: boolean; setAn: (b: boolean) => void; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", gap: 6, alignItems: "flex-start", cursor: "pointer" }}>
      <input type="checkbox" checked={an} style={{ margin: "2px 0 0" }} onChange={e => setAn(e.target.checked)} />
      <span style={{ minWidth: 0 }}>{children}</span>
    </label>
  );
}

/** Reihenfolge der Gruppen einer Ebene. Kennt die App den Platz einer Gruppe nicht, wird gewarnt; mit den Pfeilen ordnen, dann bestätigen. */
function EbenenReihenfolge({ ebene, werte, fremd, festgelegt, onFestlegen }: { ebene: number; werte: string[]; fremd: string[]; festgelegt: boolean; onFestlegen: (w: string[]) => void }) {
  const [offen, setOffen] = useState(false);
  const schieben = (i: number, um: number) => { const w = [...werte]; [w[i], w[i + um]] = [w[i + um], w[i]]; setOffen(true); onFestlegen(w); };
  const klein: React.CSSProperties = { fontSize: 11, padding: "0 6px", height: 20 };
  return (
    <div style={{ gridColumn: "1 / -1", fontSize: 11, color: "var(--tc-text-3)" }}>
      Ebene {ebene}: {werte.join(" → ") || "keine Werte"}
      {werte.length > 1 && !fremd.length && !offen && <button className="tc-btn-ghost" style={{ ...klein, marginLeft: 6 }} onClick={() => setOffen(true)}>{festgelegt ? "von Hand geordnet, ändern" : "ändern"}</button>}
      {fremd.length > 0 && <div role="alert" style={{ marginTop: 4, padding: "6px 10px", background: "#fff7e6", border: "1px solid #f5d9a8", color: "#8a5a00" }}>
        Den Platz von {fremd.slice(0, 5).map(w => `«${w}»`).join(", ")}{fremd.length > 5 ? " …" : ""} kennt die App nicht, {fremd.length === 1 ? "sie steht" : "sie stehen"} wie im Gantt. Bitte prüfen: Geschosse von unten nach
        oben, Etappen in der Baureihenfolge. Sonst wirken Regeln mit «Geschoss darunter» falsch.</div>}
      {(offen || fremd.length > 0) && werte.length > 1 && <div style={{ marginTop: 4, display: "grid", gap: 2, maxHeight: 200, overflowY: "auto" }}>
        {werte.map((w, i) => <div key={w} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button className="tc-btn-ghost" style={klein} disabled={i === 0} aria-label={`${w} nach vorne`} onClick={() => schieben(i, -1)}>↑</button>
          <button className="tc-btn-ghost" style={klein} disabled={i === werte.length - 1} aria-label={`${w} nach hinten`} onClick={() => schieben(i, 1)}>↓</button>
          <span style={{ color: fremd.includes(w) ? "#8a5a00" : "var(--tc-text-2)" }}>{i + 1}. {w}</span></div>)}
      </div>}
      {fremd.length > 0 ? <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 8px", marginTop: 4 }} onClick={() => onFestlegen(werte)}>Reihenfolge stimmt</button>
        : offen && <button className="tc-btn-ghost" style={{ ...klein, marginTop: 4 }} onClick={() => setOffen(false)}>Liste schliessen</button>}
    </div>
  );
}

/** Hält die Begriffe des Projekts, solange der Dialog offen ist (gespeichert beim Übernehmen). Ändern sie sich, beginnen die Vorschläge
 *  neu — ausser bei der Reihenfolge der Gruppen, die nur sortiert. */
export default function VorbereitenDialog({ sim, ...rest }: Props) {
  const [begriffe, setBegriffe] = useState(sim.begriffe);
  const [begriffeOffen, setBegriffeOffen] = useState(false);
  const mitBegriffen = useMemo(() => begriffe === sim.begriffe ? sim : { ...sim, begriffe }, [sim, begriffe]);
  return <Inhalt key={JSON.stringify({ ...begriffe, reihenfolge: undefined })} {...rest} sim={mitBegriffen} setBegriffe={setBegriffe} begriffeOffen={begriffeOffen} setBegriffeOffen={setBegriffeOffen} />;
}

interface InhaltProps extends Props { setBegriffe: (b: Begriffe | undefined) => void; begriffeOffen: boolean; setBegriffeOffen: (b: boolean) => void }
function Inhalt({ api, sim, onSchliessen, onUebernehmen, wirkung, setBegriffe, begriffeOffen, setBegriffeOffen }: InhaltProps) {
  const begriffe = useMemo(() => begriffeVon(sim), [sim]);
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN;
  const quellen = useMemo(() => gruppenQuellen(sim.tasks, begriffe.trenner), [sim.tasks, begriffe]);
  const vorschlag = useMemo(() => quellenVorschlag(sim.tasks, begriffe), [sim.tasks, begriffe]);
  const ebenenJetzt = useMemo(() => bauablaufReihenfolge(sim).stufen.filter(s => s.quelle === "gruppe").length, [sim]);
  const kran = useMemo(() => kranBefund(sim.tasks, sim.kraene ?? [], stammdaten), [sim.tasks, sim.kraene, stammdaten]);
  const leer = useMemo(() => leereTasks(sim.tasks), [sim.tasks]);
  const fehlend = useMemo(() => fehlendeKuerzel(sim.tasks, stammdaten), [sim.tasks, stammdaten]);
  const befunde = useMemo(() => mengenBefunde(sim.tasks, stammdaten), [sim.tasks, stammdaten]);
  const preise = useMemo(() => fragwuerdigePreise(sim.tasks, stammdaten, begriffe.preisFraglich), [sim.tasks, stammdaten, begriffe]);
  const fruehester = useMemo(() => sim.tasks.filter(t => !t.isGroup && t.start && !leer.includes(t)).map(t => t.start).sort()[0] ?? "", [sim.tasks, leer]);

  const [gruppieren, setGruppieren] = useState(ebenenJetzt === 0 && !!vorschlag[0]);
  const [ebene1, setEbene1] = useState(vorschlag[0]);
  const [ebene2, setEbene2] = useState(vorschlag[1]);
  const [mengenAus, setMengenAus] = useState<string[]>([]); // abgewählte Befunde
  const [kraene, setKraene] = useState(true);
  const [unbenutzte, setUnbenutzte] = useState(true);
  const [leerBehalten, setLeerBehalten] = useState<string[]>(() => { const weg = ueberholteTasks(sim.tasks, begriffe.trenner); return leer.filter(t => !weg.has(t.id)).map(t => t.id); });
  const ueberholt = useMemo(() => ueberholteTasks(sim.tasks, begriffe.trenner), [sim.tasks, begriffe]);
  const [ersatz, setErsatz] = useState<Record<string, string>>(() => Object.fromEntries([...fehlend.keys()].map(k => [k, ersatzVorschlag(sim.tasks, stammdaten, k, begriffe.trenner)])));
  const [sammelAus, setSammelAus] = useState<string[]>([]); // abgewählte Sammelgruppen
  const [festeDauer, setFesteDauer] = useState(true);
  const ohneAufwand = useMemo(() => tasksOhneAufwand(sim.tasks), [sim.tasks]);
  const [baubeginn, setBaubeginn] = useState(fruehester);
  const [regel, setRegel] = useState(true);
  const [fundRegel, setFundRegel] = useState(true);
  const [kranRegel, setKranRegel] = useState(true);
  const kranRegelNoetig = useMemo(() => !!kranaussparungRegel(sim, sim.tasks), [sim]);
  const [bodenRegel, setBodenRegel] = useState(true);
  const [wandRegel, setWandRegel] = useState(true);
  const [deckeWahl, setDeckeWahl] = useState<boolean | null>(null); // null = Vorgabe: ein, ausser im Modell liegt die Decke unter den Wänden
  const [altVorgaenger, setAltVorgaenger] = useState(true);
  const [einzeln, setEinzeln] = useState(false); // kurze Liste oder alle Einstellungen

  const wahl = useMemo(() => gruppieren ? [ebene1, ebene2 === ebene1 ? "" : ebene2].filter(Boolean) : [], [gruppieren, ebene1, ebene2]);
  const gruppen = useMemo(() => gruppiere(sim.tasks, wahl, begriffe), [sim.tasks, wahl, begriffe]);
  const sammel = useMemo(() => gruppen.ebenen.length > 1 ? gruppen.ebenen[0].filter(w => istSammelgruppe(w, begriffe)) : [], [gruppen, begriffe]);
  const ebenenDanach = wahl.length ? gruppen.ebenen.filter(e => e.length).length : ebenenJetzt;
  const regelNoetig = useMemo(() => !!geschossRegel(sim, sim.tasks, ebenenDanach), [sim, ebenenDanach]);
  // Fundamente in mehreren Geschossen erst nach dem Gliedern sichtbar
  const fundamentNoetig = useMemo(() => { const g = wahl.length ? simGruppieren(sim, gruppen, []) : sim; return !!fundamentRegel(g, g.tasks, ebenenDanach); }, [sim, wahl, gruppen, ebenenDanach]);
  // Bauteile ohne Etappe: Lage aus dem Modell laden, sobald es solche gibt
  const gegliedert = wahl.length ? gruppen.tasks : sim.tasks;
  const aufteilbar = useMemo(() => aufteilbareGruppen(gegliedert, begriffe), [gegliedert, begriffe]);
  const [lageUm, setLageUm] = useState<string[]>([]); // von der Vorgabe (etappeUnbekannt) abweichend angeklickt
  const [boxen, setBoxen] = useState<Map<string, Grundriss> | null>(null);
  const [boxFehler, setBoxFehler] = useState("");
  const gegliedertSim = useMemo(() => wahl.length ? simGruppieren(sim, gruppen, []) : sim, [sim, wahl, gruppen]);
  const bodenplatteNoetig = useMemo(() => !!bodenplatteRegel(gegliedertSim, gegliedertSim.tasks, ebenenDanach), [gegliedertSim, ebenenDanach]);
  const wandNoetig = useMemo(() => !!wandNachBodenplatteRegel(gegliedertSim, gegliedertSim.tasks, ebenenDanach), [gegliedertSim, ebenenDanach]);
  const decke = useMemo(() => deckeRegel(gegliedertSim, gegliedertSim.tasks, ebenenDanach), [gegliedertSim, ebenenDanach]);
  const lageNoetig = aufteilbar.length > 0 || !!decke;
  useEffect(() => {
    if (!api || !lageNoetig) return;
    let aktiv = true;
    ladeBoxen(api, sim.tasks.flatMap(t => t.objektGuids)).then(b => { if (aktiv) { setBoxen(b); setBoxFehler(""); } },
      e => { if (aktiv) setBoxFehler(e instanceof Error ? e.message : String(e)); });
    return () => { aktiv = false; };
  }, [api, lageNoetig, sim.tasks]);
  const deckeOben = useMemo(() => decke && boxen ? deckeUeberWaenden(decke, gegliedertSim.tasks, boxen) : undefined, [decke, boxen, gegliedertSim]);
  const deckeAn = deckeWahl ?? deckeOben !== false;
  const zuteilung = useMemo(() => boxen && lageNoetig ? etappeNachLage(gegliedert, aufteilbar, plattenKuerzel(gegliedert, stammdaten, begriffe), boxen, begriffe) : null, [boxen, lageNoetig, gegliedert, aufteilbar, stammdaten, begriffe]);
  const verteilt = useMemo(() => {
    const lage = gruppenJeTask(gegliedert);
    return new Map(aufteilbar.map(s => {
      const guids = gegliedert.filter(t => !t.isGroup && lage.get(t.id)?.get(1) === s && lage.get(t.id)?.get(2)).flatMap(t => t.objektGuids), je = new Map<string, number>();
      for (const g of guids) { const e = zuteilung?.get(g); if (e) je.set(e, (je.get(e) ?? 0) + 1); }
      return [s, { total: guids.length, treffer: [...je.values()].reduce((a, b) => a + b, 0), je: werteSortieren([...je.keys()], begriffe).map(e => `${e}: ${je.get(e)}`) }];
    }));
  }, [gegliedert, aufteilbar, zuteilung, begriffe]);
  const aufteilenAn = (s: string) => !!verteilt.get(s)?.treffer && etappeUnbekannt(s, begriffe) !== lageUm.includes(s);
  const aufteilenListe = aufteilbar.filter(aufteilenAn).join("|");
  const aufteilen = useMemo(() => boxen && aufteilenListe ? { gruppen: aufteilenListe.split("|"), boxen } : undefined, [boxen, aufteilenListe]);
  const optionen = useMemo(() => ({ aufteilen, gruppen: wahl, sammel: sammel.filter(s => !sammelAus.includes(s)), festeDauer, mengen: befunde.map(b => b.id).filter(id => !mengenAus.includes(id)), kraene, unbenutzteKraene: kraene && unbenutzte,
    loeschen: leer.map(t => t.id).filter(id => !leerBehalten.includes(id)), kuerzelErsatz: ersatz, baubeginn: sim.baubeginn ? undefined : baubeginn || undefined,
    geschossRegel: regel && regelNoetig, fundamentRegel: fundRegel && fundamentNoetig, bodenplatteRegel: bodenRegel && bodenplatteNoetig, wandRegel: wandRegel && wandNoetig, deckeRegel: deckeAn && !!decke, kranaussparungRegel: kranRegel && kranRegelNoetig, altVorgaenger }), [bodenRegel, bodenplatteNoetig, wandRegel, wandNoetig, deckeAn, decke, aufteilen, wahl, sammel, sammelAus, festeDauer, befunde, mengenAus, kraene, unbenutzte, leer, leerBehalten, ersatz, sim.baubeginn, baubeginn, regel, regelNoetig, fundRegel, fundamentNoetig, kranRegel, kranRegelNoetig, altVorgaenger]);
  const ergebnis = useMemo(() => vorbereiten(sim, optionen), [sim, optionen]);
  const heute = useMemo(() => standHeute(sim), [sim]);
  const [gerechnet, setGerechnet] = useState<{ sim: SimProjekt; w: Wirkung | null } | null>(null);
  const wirkungRef = useRef(wirkung);
  useEffect(() => { wirkungRef.current = wirkung; });
  useEffect(() => {
    if (!wirkungRef.current) return;
    const abbruch = new AbortController(), neu = ergebnis.sim;
    const start = setTimeout(async () => {
      let w: Wirkung | null = null;
      try { w = await wirkungRef.current!(neu, abbruch.signal); } catch (e) { console.warn("[Bauablauf erstellen] Wirkung nicht berechenbar", e); }
      if (!abbruch.signal.aborted) setGerechnet({ sim: neu, w });
    }, WIRKUNG_MS);
    return () => { clearTimeout(start); abbruch.abort(); };
  }, [ergebnis]);
  const wirkungJetzt = gerechnet?.sim === ergebnis.sim ? gerechnet : null;
  const umschalten = (liste: string[], id: string) => liste.includes(id) ? liste.filter(x => x !== id) : [...liste, id];
  const quellenWahl = (wert: string, setzen: (s: string) => void, leerText: string) => (
    <select value={wert} style={feld} onChange={e => setzen(e.target.value)}>
      <option value="">{leerText}</option>
      {quellen.map(q => <option key={q.id} value={q.id}>{q.label} (z.B. {q.beispiele.join(", ")})</option>)}
    </select>
  );
  const regelHaken = <>
    {bodenplatteNoetig && <Haken an={bodenRegel} setAn={setBodenRegel}>Bodenplatte erst nach den Fundamenten</Haken>}
    {wandNoetig && <Haken an={wandRegel} setAn={setWandRegel}>Wände und Stützen erst nach der Bodenplatte ihres Geschosses</Haken>}
    {decke && <Haken an={deckeAn} setAn={setDeckeWahl}>Decke erst nach den Wänden und Stützen ihres Geschosses
      {deckeOben === false && <div style={{ fontSize: 11, color: "#8a5a00" }}>Nicht angehakt: Im Modell liegt die Decke unter den Wänden ihres Geschosses.</div>}
      {deckeOben === undefined && (boxen || boxFehler) && <div style={{ fontSize: 11, color: "#8a5a00" }}>Nicht am Modell geprüft, die Lage dieser Bauteile ist nicht bekannt.</div>}</Haken>}
  </>;
  // Kurze Liste: jeder Punkt in einem Satz, dieselben Haken wie unter «Einzeln anpassen»
  const werteKurz = (id: string, i: number) => { const w = gruppen.ebenen[i]?.length ? gruppen.ebenen[i] : quellen.find(q => q.id === id)?.beispiele ?? []; return w.slice(0, 4).join(", ") + (w.length > 4 ? " …" : ""); };
  const fremde = gruppieren ? gruppen.ebenen.map(e => unbekannteWerte(e, begriffe)) : [];
  const ohneErsatz = [...fehlend.keys()].filter(k => !ersatz[k]), mitErsatz = [...fehlend.keys()].filter(k => ersatz[k]);
  const verteilbar = aufteilbar.filter(s => verteilt.get(s)!.treffer > 0);
  const kurz = <div style={{ display: "grid", gap: 8, padding: "4px 0 8px" }}>
    {ebenenJetzt === 0 && !!vorschlag[0] && <Haken an={gruppieren} setAn={setGruppieren}>Tasks gliedern: {[...new Set([ebene1, ebene2].filter(Boolean))].map(werteKurz).join(", darin je ")}</Haken>}
    {gruppieren && gruppen.ebenen.map((e, i) => fremde[i].length > 0 && <EbenenReihenfolge key={i} ebene={i + 1} werte={e} fremd={fremde[i]} festgelegt={false}
      onFestlegen={w => setBegriffe(reihenfolgeFestlegen(sim.begriffe, w))} />)}
    {ebenenJetzt === 0 && !vorschlag[0] && <div style={{ color: "#8a5a00" }}>Die App erkennt keine Etappen oder Geschosse. Ohne Gliederung kann sie keine Regeln je Geschoss anlegen. Unter «Einzeln anpassen» kannst du sie wählen.</div>}
    {verteilbar.map(s => <Haken key={s} an={aufteilenAn(s)} setAn={() => setLageUm(l => umschalten(l, s))}>Bauteile in «{s}» nach ihrer Lage auf die Etappen verteilen</Haken>)}
    {befunde.length > 0 && <Haken an={mengenAus.length < befunde.length} setAn={an => setMengenAus(an ? [] : befunde.map(b => b.id))}>Mengen korrigieren: {befunde.map(b => `${b.bezeichnung} ${fmtZahl(b.neu)} statt ${fmtZahl(b.alt)} ${b.einheit}`).join(", ")}</Haken>}
    {kran.ohne.length > 0 && <Haken an={kraene} setAn={setKraene}>{n(kran.ohne.length, "Task", "Tasks")} ohne Kran einem Kran zuteilen</Haken>}
    {kran.unbenutzt.length > 0 && <Haken an={unbenutzte} setAn={b => { setUnbenutzte(b); if (b) setKraene(true); }}>{kran.unbenutzt.map(k => k.name).join(", ")} für alle Arbeiten mit Kran freigeben</Haken>}
    {leer.length > 0 && ueberholt.size > 0 && <Haken an={leerBehalten.length < leer.length} setAn={an => setLeerBehalten(leer.filter(t => !an || !ueberholt.has(t.id)).map(t => t.id))}>{n(leer.length - leerBehalten.length || ueberholt.size, "leeren Task", "leere Tasks")} löschen</Haken>}
    {ohneAufwand.length > 0 && <Haken an={festeDauer} setAn={setFesteDauer}>{n(ohneAufwand.length, "Task", "Tasks")} ohne Leistungsposition mit bisheriger Dauer einplanen</Haken>}
    {mitErsatz.map(k => <div key={k}>«{k}» fehlt in Tab Ressourcen und wird wie «{ersatz[k]}» gerechnet.</div>)}
    {ohneErsatz.length > 0 && <div style={{ color: "#8a5a00" }}>Fehlt in Tab Ressourcen: {ohneErsatz.join(", ")}. Unter «Einzeln anpassen» eine andere Leistungsposition wählen.</div>}
    {regelHaken}
    {regelNoetig && <Haken an={regel} setAn={setRegel}>Jedes Geschoss erst nach der Decke darunter</Haken>}
    {fundamentNoetig && <Haken an={fundRegel} setAn={setFundRegel}>Obere Fundamente erst nach den unteren derselben Etappe</Haken>}
    {kranRegelNoetig && <Haken an={kranRegel} setAn={setKranRegel}>Kranaussparungen erst nach dem Kranabbau schliessen</Haken>}
    {!sim.baubeginn && <label>Baubeginn <input type="date" value={baubeginn} style={feld} onChange={e => setBaubeginn(e.target.value)} /></label>}
    {(!altVorgaenger || ergebnis.widersprueche.length > 0) && <Haken an={altVorgaenger} setAn={setAltVorgaenger}>Vorgänger von Hand entfernen, die den Regeln widersprechen
      {ergebnis.widersprueche.slice(0, 3).map((w, i) => <div key={i} style={{ fontSize: 11, color: "var(--tc-text-3)" }}>«{w.task}» wartete auf «{w.vorgaenger}»</div>)}
      {ergebnis.widersprueche.length > 3 && <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>… und {ergebnis.widersprueche.length - 3} weitere</div>}</Haken>}
    {ergebnis.ohneHalt.length > 0 && <div style={{ color: "#8a5a00" }}>{n(ergebnis.ohneHalt.length, "Task", "Tasks")} über dem untersten Geschoss {ergebnis.ohneHalt.length === 1 ? "wartet" : "warten"} danach auf nichts. Welche, steht unter «Einzeln anpassen».</div>}
  </div>;
  const kraeneOk = !kran.ohne.length && !kran.unbenutzt.length;

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }} onClick={onSchliessen}>
      <div role="dialog" aria-label="Bauablauf erstellen" onClick={e => e.stopPropagation()}
        style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: "min(640px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}>
        <div style={{ padding: "12px 16px 8px", display: "flex", alignItems: "flex-start", gap: 8 }}>
          <div style={{ flex: 1, fontSize: 16, fontWeight: 700, color: "var(--tc-text)" }}>Bauablauf erstellen</div>
          <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} onClick={onSchliessen} title="Schliessen">✕</button>
        </div>
        <div style={{ padding: "0 16px 8px", fontSize: 12, color: "var(--tc-text-2)", lineHeight: 1.5, overflowY: "auto" }}>
          <div style={{ marginBottom: 6 }}>Nimm weg, was nicht stimmt. Danach rechnet die App alle Reihenfolgen und zeigt die schnellste als Vorschau.</div>
          {!einzeln && kurz}
          <button className="tc-btn-ghost" aria-expanded={einzeln} style={{ fontSize: 11, padding: "2px 6px", marginBottom: 6 }} onClick={() => setEinzeln(!einzeln)}>{einzeln ? "▾ Kurze Liste" : "▸ Einzeln anpassen"}</button>
          {einzeln && <>
          <Abschnitt titel="1. Gliederung">
            {ebenenJetzt > 0 && <div>Das Gantt hat schon {n(ebenenJetzt, "Gruppenebene", "Gruppenebenen")}.</div>}
            {quellen.length === 0 ? <div>Die Task-Namen enthalten keine Teile mit «{begriffe.trenner}» und keine Spalten oder Attribute, nach denen gegliedert werden kann.</div> : <>
              <Haken an={gruppieren} setAn={setGruppieren}>{ebenenJetzt > 0 ? "Neu gliedern (ersetzt die bisherigen Gruppen)" : "Tasks in Gruppen gliedern — ohne Gruppen wirken Regeln wie «in derselben Gruppe» nicht"}</Haken>
              {gruppieren && <div style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "4px 8px", paddingLeft: 20, alignItems: "center" }}>
                <span>Ebene 1</span>{quellenWahl(ebene1, setEbene1, "wählen …")}
                <span>Ebene 2</span>{quellenWahl(ebene2, setEbene2, "keine")}
                {gruppen.ebenen.map((e, i) => <EbenenReihenfolge key={i} ebene={i + 1} werte={e} fremd={unbekannteWerte(e, begriffe)} festgelegt={e.some(w => begriffe.reihenfolge.includes(w))}
                  onFestlegen={w => setBegriffe(reihenfolgeFestlegen(sim.begriffe, w))} />)}
                {wahl.length > 0 && gruppen.ohne.length > 0 && <div style={{ gridColumn: "1 / -1", fontSize: 11, color: "var(--tc-text-3)" }}>
                  {n(gruppen.ohne.length, "Task", "Tasks")} ohne Gruppe, zuoberst: {gruppen.ohne.slice(0, 5).map(t => t.name).join(", ")}{gruppen.ohne.length > 5 ? " …" : ""}</div>}
                {sammel.filter(s => !aufteilenAn(s) || verteilt.get(s)!.treffer < verteilt.get(s)!.total).map(s => <div key={s} style={{ gridColumn: "1 / -1" }}><Haken an={!sammelAus.includes(s)} setAn={() => setSammelAus(l => umschalten(l, s))}>
                  «{s}» gehört zu allen Etappen: verbindet z.B. die Stützen mit den Decken aller Etappen</Haken></div>)}
                {gruppen.vorgaengerWeg > 0 && <div style={{ gridColumn: "1 / -1", color: "#d9622b" }}>{n(gruppen.vorgaengerWeg, "Vorgänger", "Vorgänger")} von/zu aufgelösten Gruppen {gruppen.vorgaengerWeg === 1 ? "entfällt" : "entfallen"}.</div>}
              </div>}
            </>}
            {aufteilbar.map(s => { const v = verteilt.get(s)!; return (
              <div key={s}>
                {v.treffer > 0 ? <Haken an={aufteilenAn(s)} setAn={() => setLageUm(l => umschalten(l, s))}>
                  Bauteile in «{s}» nach ihrer Lage im Modell auf die Etappen verteilen — sonst wartet in jedem Geschoss der ganze Bau auf sie
                  <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>{v.treffer} von {n(v.total, "Bauteil", "Bauteilen")} ({v.je.join(", ")})</div></Haken>
                  : <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>«{s}» ({n(v.total, "Bauteil", "Bauteile")}): {boxFehler ? `Lage im Modell nicht lesbar (${boxFehler})` : !api || boxen ? "Lage im Modell nicht bekannt — ist das Modell im Viewer geladen?" : "Lage im Modell wird geladen …"}</div>}
              </div>); })}
          </Abschnitt>

          <details open={begriffeOffen} style={{ padding: "0 0 8px" }}>
            <summary style={{ cursor: "pointer" }} onClick={e => { e.preventDefault(); setBegriffeOffen(!begriffeOffen); }}>Begriffe im Modell anpassen{sim.begriffe ? " (angepasst)" : ""}</summary>
            {begriffeOffen && <BegriffeEditor wert={sim.begriffe} onChange={setBegriffe} />}
          </details>

          <Abschnitt titel="2. Mengen" erledigt={befunde.length ? undefined : "keine Auffälligkeiten"}>
            {befunde.map(b => (
              <Haken key={b.id} an={!mengenAus.includes(b.id)} setAn={() => setMengenAus(l => umschalten(l, b.id))}>
                <b>{b.bezeichnung}</b>: {fmtZahl(b.alt)} → <b>{fmtZahl(b.neu)} {b.einheit}</b>
                <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>{b.grund} ({n(b.korrektur.size, "Task", "Tasks")}{b.manuell ? `, davon ${b.manuell} von Hand gesetzt` : ""})</div>
              </Haken>
            ))}
          </Abschnitt>

          <Abschnitt titel="3. Kräne" erledigt={kraeneOk ? (sim.kraene?.length ?? 0) > 0 ? "alle Tasks zugeteilt" : "keine Kräne erfasst" : undefined}>
            {kran.ohne.length > 0 && <Haken an={kraene} setAn={setKraene}>{n(kran.ohne.length, "Task", "Tasks")} mit Kranarbeit ohne Kran: gleiche Kräne wie die übrigen Tasks der Gruppe zuteilen</Haken>}
            {kran.unbenutzt.length > 0 && <Haken an={unbenutzte} setAn={b => { setUnbenutzte(b); if (b) setKraene(true); }}>
              {kran.unbenutzt.map(k => k.name).join(", ")} {kran.unbenutzt.length === 1 ? "hat" : "haben"} noch keinen Task: für alle Tasks mit Kranarbeit freigeben (gilt nur in {kran.unbenutzt.length === 1 ? "seinem" : "ihrem"} Zeitraum)</Haken>}
          </Abschnitt>

          <Abschnitt titel="4. Bereinigen" erledigt={!leer.length && !ohneAufwand.length && !fehlend.size && !preise.length && sim.baubeginn ? "nichts zu tun" : undefined}>
            {leer.length > 0 && <Haken an={leerBehalten.length < leer.length} setAn={b => setLeerBehalten(b ? [] : leer.map(t => t.id))}>
              {leer.length - leerBehalten.length} von {n(leer.length, "leeren Task", "leeren Tasks")} löschen (ohne Bauteile, Leistungsposition und Verknüpfung)</Haken>}
            {leer.length > 0 && <details style={{ paddingLeft: 20, fontSize: 11 }}><summary>Einzeln wählen — nicht angehakt sind Tasks, die noch gebraucht werden könnten</summary>
              {leer.map(t => <Haken key={t.id} an={!leerBehalten.includes(t.id)} setAn={() => setLeerBehalten(l => umschalten(l, t.id))}>{t.name}</Haken>)}</details>}
            {ohneAufwand.length > 0 && <Haken an={festeDauer} setAn={setFesteDauer}>{n(ohneAufwand.length, "Task", "Tasks")} mit Bauteilen, aber ohne Leistungsposition: bisherige Dauer fest
              eintragen — sonst bleiben sie beim Optimieren stehen und erscheinen im Modell zu früh ({[...new Set(ohneAufwand.map(t => nameTeile(t.name, begriffe.trenner)[0] ?? t.name))].slice(0, 5).join(", ")})</Haken>}
            {[...fehlend].map(([k, anzahl]) => (
              <div key={k}>{k} fehlt in Tab Ressourcen ({n(anzahl, "Task", "Tasks")}), rechnen wie{" "}
                <select style={feld} value={ersatz[k] ?? ""} onChange={e => setErsatz(x => ({ ...x, [k]: e.target.value }))}>
                  <option value="">nichts ändern</option>{alleKuerzel(stammdaten).map(x => <option key={x} value={x}>{x}</option>)}
                </select></div>
            ))}
            {!sim.baubeginn && <label>Baubeginn <input type="date" value={baubeginn} style={feld} onChange={e => setBaubeginn(e.target.value)} /></label>}
            {preise.length > 0 && <div style={{ color: "#d9622b" }}>Einheitspreis prüfen (Tab Ressourcen): {preise.map(p => `${p.bezeichnung || p.kuerzel} ${p.preis === null ? "leer" : `${p.preis} CHF`}`).join(", ")}</div>}
          </Abschnitt>

          <Abschnitt titel="5. Reihenfolge">
            {regelNoetig && <Haken an={regel} setAn={setRegel}>Regel «Geschoss nach Platte darunter» anlegen: Arbeiten beginnen erst, wenn Decke bzw. Bodenplatte darunter fertig ist</Haken>}
            {fundamentNoetig && <Haken an={fundRegel} setAn={setFundRegel}>Regel «Fundamente nach Fundamenten darunter» anlegen: z.B. Frostriegel im UG erst nach den Fundamenten derselben Etappe</Haken>}
            {regelHaken}
            {kranRegelNoetig && <Haken an={kranRegel} setAn={setKranRegel}>Regel «Kranaussparung nach dem Kranabbau» anlegen: Decken in den Kranaussparungen erst schliessen, wenn alle Arbeiten mit Kran fertig sind (+ {begriffe.kranabbauTage} Tage Abbau)</Haken>}
            <Haken an={altVorgaenger} setAn={setAltVorgaenger}>Automatische Vorgänger neu bestimmen und Vorgänger von Hand entfernen, die einer Regel widersprechen</Haken>
            {ergebnis.widersprueche.length > 0 && <details style={{ paddingLeft: 20, fontSize: 11 }}><summary>{n(ergebnis.widersprueche.length, "Vorgänger", "Vorgänger")} von Hand {ergebnis.widersprueche.length === 1 ? "entfällt" : "entfallen"}</summary>
              {ergebnis.widersprueche.map((w, i) => <div key={i}>«{w.task}» wartete auf «{w.vorgaenger}»</div>)}</details>}
            <div>Die Ablaufregeln setzen danach <b>{ergebnis.vorgaenger}</b> Vorgänger{ergebnis.zirkel > 0 && <span style={{ color: "#d9622b" }}>, {n(ergebnis.zirkel, "Verknüpfung bleibt", "Verknüpfungen bleiben")} wegen Zirkelbezug weg</span>}.</div>
            {ergebnis.ohneHalt.length > 0 && <details style={{ color: "#d9622b" }}><summary>{n(ergebnis.ohneHalt.length, "Task", "Tasks")} über dem untersten Geschoss {ergebnis.ohneHalt.length === 1 ? "wartet" : "warten"} auf nichts</summary>
              <div style={{ fontSize: 11 }}>{ergebnis.ohneHalt.join(", ")}</div></details>}
          </Abschnitt>
          </>}
        </div>
        <div style={{ borderTop: "1px solid var(--tc-border-light)", padding: "10px 16px 12px", background: "#f5f9ff" }}>
          {wirkung && <div role="status" style={{ fontSize: 12, color: "var(--tc-text-2)", marginBottom: 8, lineHeight: 1.5 }}>
            {!wirkungJetzt ? "Bauende wird gerechnet …" : !wirkungJetzt.w ? "Das neue Bauende lässt sich noch nicht rechnen." : <>
              Bauende {datum(heute.ende)} → <b style={{ color: "var(--tc-text)" }}>{datum(wirkungJetzt.w.ende)}</b>
              {wirkungJetzt.w.auslastung != null && <>, Auslastung {heute.auslastung != null && `${prozent(heute.auslastung)} → `}<b style={{ color: "var(--tc-text)" }}>{prozent(wirkungJetzt.w.auslastung)}</b></>} mit «{REIHENFOLGE_LABEL[wirkungJetzt.w.reihenfolge]}»
              {wirkungJetzt.w.offen && <span style={{ display: "block", fontSize: 11, color: "#8a5a00" }}>Das Rechnen dauerte zu lange für {wirkungJetzt.w.offen.map(r => `«${REIHENFOLGE_LABEL[r]}»`).join(", ")}. Dort könnte das Bauende früher sein.</span>}</>}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button className="tc-btn-primary" style={{ flex: "1 1 220px" }} onClick={() => onUebernehmen(ergebnis.sim, true)}>Bauablauf erstellen</button>
            <button className="tc-btn-secondary" onClick={() => onUebernehmen(ergebnis.sim, false)}>Ohne Optimieren übernehmen</button>
            <button className="tc-btn-secondary" onClick={onSchliessen}>Abbrechen</button>
          </div>
          <div style={{ marginTop: 6, fontSize: 10, color: "var(--tc-text-3)" }}>Rückgängig oben in der Kopfzeile (letzte 15 Schritte).</div>
        </div>
      </div>
    </div>
  );
}
