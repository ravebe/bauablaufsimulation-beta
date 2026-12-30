// ErstNachDialog.tsx — Tab Taskmanager → im Modell markierte Bauteile → «Erst nach …»: drei Schritte mit je einer Frage. 1. Welche Bauteile?
// 2. Wann kommen sie dran (nach anderen, vor anderen, dazwischen)? 3. Stimmt es so? Die anderen Bauteile klickt man im Modell an oder wählt
// eine Bauteilart, dann findet die App je Task den zugehörigen. Konflikte stehen in Schritt 2, das neue Bauende in Schritt 3, bevor etwas
// geändert wird. Rechenteil in erstNach.ts. Im Tab Bauablauf (neueRegel) fragt Schritt 1, für wen die Regel gilt: nur diese Bauteile, der ganze
// Task oder alle Bauteile dieser Art. Letzteres ergibt eine Ablaufregel (artRegel.ts).
// Im Modell ist dabei immer markiert, was die gewählte Antwort umfasst.
import { useEffect, useMemo, useRef, useState } from "react";
import type { AblaufRegel, SimProjekt, Task } from "../types";
import { berechneNummern } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { modellKlicks } from "../hooks/modellKlicks";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { begriffeVon } from "./begriffe";
import { guidsZuBatch } from "./modelHelpers";
import { ladeBoxen } from "./sammelAufteilen";
import type { Grundriss } from "./sammelAufteilen";
import { artNamen, auswahlTeile, erstNach, mengenAnteile, neuerName, spaetereTrennen, zielArten, zielFinden } from "./erstNach";
import type { Anteile } from "./erstNach";
import { regelOptionen, regelSatz, simRegelnAnwenden } from "./ablaufRegeln";
import { artenVon, artRegel, artRegelnPruefen, woAuswahl, woVorschlag, woWert } from "./artRegel";
import type { Wo } from "./artRegel";
import { bauablaufReihenfolge } from "./gruppenReihenfolge";
import { istKranfundament } from "./auslastungOptimierenKran";
import { simNachfuehren } from "./nachfuehren";
import { standHeute } from "./vorschlaege";

interface Props {
  api: ApiInstance | null; sim: SimProjekt;
  /** markierte Bauteile beim Öffnen ("modelId:::runtimeId") */ markiert: ReadonlySet<string>;
  /** «Auslastung optimieren» ist möglich */ optimierbar: boolean;
  /** Bestehende Reihenfolge ändern (Tab Bauablauf): Bauteile der Tasks, die vorher und nachher kommen */ bisher?: Record<Seite, ReadonlySet<string>>;
  /** Tab Bauablauf: im Tab statt als Fenster darüber */ imTab?: boolean;
  /** Tab offen; sonst gehören Klicks im Modell nicht hierher */ sichtbar?: boolean;
  /** neue Regel (Tab Bauablauf): auch für alle Bauteile dieser Art */ neueRegel?: boolean;
  onSchliessen: () => void; onUebernehmen: (sim: SimProjekt, optimieren: boolean) => void;
}

const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;
const auswahl: React.CSSProperties = { width: "100%", fontSize: 12, padding: "4px 6px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff", boxSizing: "border-box" };
const warnung: React.CSSProperties = { fontSize: 11, color: "#8a5a00", marginTop: 4, lineHeight: 1.4 };
const fehler: React.CSSProperties = { ...warnung, color: "#c0392b" };
const hinweis: React.CSSProperties = { marginTop: 10, padding: "8px 10px", background: "#fff8e1", border: "1px solid #f2c94c", borderRadius: 5, color: "var(--tc-text)" };
/** Werte der Auswahlfelder, die keine Bauteilart und kein Task sind */
const AUTO = "|auto", KEINS = "", MODELL = "|modell";
type Seite = "nach" | "vor";
type Richtung = Seite | "zwischen";
/** Für wen die neue Regel gilt */
type Umfang = "teil" | "task" | "art";
const SEITEN: Seite[] = ["nach", "vor"];
const LEER: ReadonlySet<string> = new Set();
const TAKT_MS = 200; // jeder Klick ersetzt die Auswahl im Viewer: Bei längerem Takt ging von zwei raschen Klicks der erste verloren

export default function ErstNachDialog({ api, sim, markiert: anfang, optimierbar, bisher, imTab = false, sichtbar = true, neueRegel = false, onSchliessen, onUebernehmen }: Props) {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, begriffe = useMemo(() => begriffeVon(sim), [sim]);
  const [markiert, setMarkiert] = useState(anfang); // im Dialog erweiterbar, z.B. um Bauteile anderer Geschosse
  const eigene = useMemo(() => auswahlTeile(sim.tasks, markiert), [sim.tasks, markiert]);
  const { arten, vorschlag } = useMemo(() => zielArten(sim.tasks, eigene, stammdaten, begriffe), [sim.tasks, eigene, stammdaten, begriffe]);
  const [schritt, setSchritt] = useState<1 | 2 | 3>(bisher ? 2 : 1);
  const [richtung, setRichtung] = useState<Richtung>(bisher?.nach.size && bisher.vor.size ? "zwischen" : bisher?.vor.size ? "vor" : "nach");
  const [artWahl, setArtWahl] = useState<Record<Seite, string>>(api ? { nach: MODELL, vor: MODELL } : { nach: vorschlag, vor: KEINS });
  const aktiv = SEITEN.filter(s => richtung === "zwischen" || richtung === s);
  const art = useMemo<Record<Seite, string>>(() => ({ nach: richtung === "vor" ? KEINS : artWahl.nach, vor: richtung === "nach" ? KEINS : artWahl.vor }), [richtung, artWahl]);
  const [picks, setPicks] = useState<Record<Seite, ReadonlySet<string>>>(bisher ?? { nach: LEER, vor: LEER }); // im Modell gewählt
  const [feldSeite, setFeldSeite] = useState<Seite>(richtung === "vor" ? "vor" : "nach");
  // Klicks im Modell gelten in Schritt 1 für die eigenen Bauteile, in Schritt 2 für das gelbe Feld
  const pickt: Seite | "eigene" | null = !api || !sichtbar || schritt === 3 ? null : schritt === 1 ? "eigene" : art[feldSeite] === MODELL ? feldSeite : null;
  const [optimieren, setOptimieren] = useState(false);
  const [wahl, setWahl] = useState<Record<string, string>>({}); // "nach|Task" → KEINS oder von Hand gewählter Task
  const [bleibt, setBleibt] = useState<ReadonlySet<string>>(LEER); // Tasks, die ganz verschoben werden, obwohl nur ein Teil markiert ist
  const [neueNamen, setNeueNamen] = useState<Record<string, string>>({}); // Task → Name für den neuen Task
  const [umfangWahl, setUmfang] = useState<Umfang>("teil");
  const eigeneArten = useMemo(() => artenVon(eigene.map(t => t.task)), [eigene]);
  const umfang: Umfang | null = !neueRegel ? null : umfangWahl === "art" && !eigeneArten.length || umfangWahl === "teil" && eigene.every(t => t.ganz) ? "task" : umfangWahl;
  const alleGleichen = umfang === "art";
  const [woWahl, setWoWahl] = useState<Partial<Record<Seite, string>>>({}); // von Hand gewählt, wo die Regel gilt
  const [regelNamen, setRegelNamen] = useState<Partial<Record<Seite, string>>>({});
  const [regelId] = useState(() => `regel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const [boxen, setBoxen] = useState<ReadonlyMap<string, Grundriss>>(new Map());
  const [anteile, setAnteile] = useState<{ eigene: Anteile; vor?: { guids: ReadonlySet<string>; je: Anteile } } | null>(null);

  const stand = useRef({ markiert, picks });
  useEffect(() => { stand.current = { markiert, picks }; }, [markiert, picks]);
  // Schritt 1 einer neuen Regel: Bauteile, für die sie mit der gewählten Antwort gilt. Sie sind im Modell markiert
  const markieren = useMemo<readonly string[] | null>(() => !umfang ? null : !eigene.length ? [...markiert]
    : umfang === "teil" ? eigene.flatMap(t => t.guids)
    : [...new Set((umfang === "task" ? eigene.map(t => t.task) : sim.tasks.filter(t => !t.isGroup && t.bauteilKuerzel && eigeneArten.includes(t.bauteilKuerzel))).flatMap(t => t.objektGuids))],
  [umfang, eigene, eigeneArten, markiert, sim.tasks]);
  const soll = useRef(markieren), klicks = useRef<ReturnType<typeof modellKlicks> | null>(null);
  // Klicks im Modell: Die bisherige Markierung wird gelöscht und zählt nicht, ausser es sind die eigenen Bauteile (Schritt 1). Jeder Klick kommt dazu, damit man zwischendurch Geschosse
  // ein- und ausblenden kann, ohne die Wahl zu verlieren. Entfernen geht im Dialog.
  useEffect(() => {
    if (!api || !pickt) return;
    const viewer = api.viewer as unknown as { getSelection: () => Promise<unknown>; setSelection: (s: { modelObjectIds: ReturnType<typeof guidsZuBatch> }, m: string) => Promise<void> };
    const k = klicks.current = modellKlicks({
      lesen: () => viewer.getSelection(), setzen: guids => viewer.setSelection({ modelObjectIds: guidsZuBatch(guids) }, "set"),
      soll: () => pickt === "eigene" ? soll.current : null,
      behalten: guids => pickt === "eigene" && guids.every(g => stand.current.markiert.has(g)),
      // ein Bauteil steht nur auf einer Seite: Auswahl oder «nach»/«vor»
      onKlick: guids => {
        if (pickt === "eigene") setMarkiert(m => new Set([...m, ...guids.filter(g => !stand.current.picks.nach.has(g) && !stand.current.picks.vor.has(g))]));
        else setPicks(p => ({ ...p, [pickt]: new Set([...p[pickt], ...guids.filter(g => !stand.current.markiert.has(g))]) }));
      } });
    void k.takt();
    const uhr = setInterval(k.takt, TAKT_MS);
    return () => { k.stop(); klicks.current = null; clearInterval(uhr); };
  }, [api, pickt]);
  useEffect(() => { soll.current = markieren; klicks.current?.sollGeaendert(); }, [markieren]);

  const vorGuids = art.vor === MODELL ? picks.vor : LEER;
  // Mengen der abzutrennenden Bauteile. Nicht lesbar: nach Anzahl geteilt
  useEffect(() => {
    let weg = false;
    const lesen = (teile: ReturnType<typeof auswahlTeile>) => (api ? mengenAnteile(api, sim, teile) : Promise.resolve<Anteile>(new Map()))
      .catch((e): Anteile => { console.warn("[Erst nach] Mengen der Bauteile nicht lesbar", e); return new Map(); });
    Promise.all([lesen(eigene), lesen(auswahlTeile(sim.tasks, vorGuids))]).then(([a, je]) => { if (!weg) setAnteile({ eigene: a, vor: { guids: vorGuids, je } }); });
    return () => { weg = true; };
  }, [api, sim, eigene, vorGuids]);
  const bereit = !!anteile && anteile.vor?.guids === vorGuids;

  // Zuerst die späteren Bauteile abtrennen, dann die Auswahl darin suchen (beide können im selben Task stecken)
  const getrennt = useMemo(() => spaetereTrennen(sim, vorGuids, anteile?.vor?.guids === vorGuids ? anteile.vor.je : undefined, begriffe), [sim, vorGuids, anteile, begriffe]);
  const basis = getrennt.sim.tasks;
  const teile = useMemo(() => auswahlTeile(basis, markiert), [basis, markiert]);
  const ausser = useMemo(() => new Set(teile.map(t => t.task.id)), [teile]);
  const istArt = (s: Seite) => art[s] !== KEINS && art[s] !== MODELL;
  const moeglich = (s: Seite): Task[] => istArt(s) ? basis.filter(t => t.bauteilKuerzel === art[s] && !ausser.has(t.id) && !t.erstNach?.length) : [];
  const gefunden = useMemo(() => {
    const suche = (k: string) => new Map(teile.map(t => [t.task.id, k !== KEINS && k !== MODELL ? zielFinden(basis, t, k, boxen, ausser) : null]));
    return { nach: suche(art.nach), vor: suche(art.vor) };
  }, [basis, teile, art, boxen, ausser]);
  const nachPicks = useMemo(() => art.nach === MODELL ? auswahlTeile(basis, picks.nach) : [], [basis, art.nach, picks.nach]);
  const beides = art.nach === MODELL && [...vorGuids].some(g => picks.nach.has(g));

  // Lage nur, wenn die Gruppen allein keinen Task ergeben
  const lageFuer = SEITEN.filter(s => istArt(s) && teile.some(t => !gefunden[s].get(t.task.id))).map(s => art[s]).join("|");
  useEffect(() => {
    if (!api || !lageFuer) return;
    let weg = false;
    const k = lageFuer.split("|");
    ladeBoxen(api, [...markiert, ...sim.tasks.filter(t => t.bauteilKuerzel && k.includes(t.bauteilKuerzel)).flatMap(t => t.objektGuids)])
      .then(b => { if (!weg && b.size) setBoxen(alt => new Map([...alt, ...b])); })
      .catch(e => console.warn("[Erst nach] Lage der Bauteile nicht lesbar", e));
    return () => { weg = true; };
  }, [api, lageFuer, markiert, sim.tasks]);

  const tasksFuer = (s: Seite, id: string): string[] => {
    if (art[s] === MODELL) return s === "vor" ? getrennt.ids : nachPicks.map(t => t.task.id);
    const w = wahl[`${s}|${id}`] ?? AUTO;
    return !istArt(s) || w === KEINS ? [] : w === AUTO ? gefunden[s].get(id)?.ids ?? [] : [w];
  };
  const auftraege = teile.map(t => ({ ...t, ganz: t.ganz || umfang === "task" || bleibt.has(t.task.id), name: neueNamen[t.task.id], ziele: tasksFuer("nach", t.task.id), vor: tasksFuer("vor", t.task.id) }));
  const gueltig = auftraege.filter(a => a.ziele.length || a.vor.length);
  const schluessel = JSON.stringify(gueltig.map(a => [a.task.id, a.ziele, a.vor, a.ganz, a.name]));
  const wartetAufKlick = aktiv.some(s => art[s] === MODELL ? !picks[s].size : art[s] === KEINS);
  const neu = useMemo(() => {
    if (alleGleichen || !bereit || !gueltig.length || wartetAufKlick || beides) return null;
    const erg = erstNach(getrennt.sim, gueltig, anteile!.eigene, begriffe);
    return { ...erg, ende: erg.konflikte.length ? "" : standHeute(simNachfuehren(simRegelnAnwenden(erg.sim))).ende };
  }, [getrennt, anteile, bereit, wartetAufKlick, beides, begriffe, schluessel, alleGleichen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Regel für alle Bauteile dieser Art: «dazwischen» ergibt zwei Regeln
  const artText = useMemo(() => artNamen(sim.tasks, stammdaten, begriffe), [sim.tasks, stammdaten, begriffe]);
  const optionen = useMemo(() => alleGleichen ? regelOptionen(sim.tasks, stammdaten, bauablaufReihenfolge(sim)) : null, [alleGleichen, sim, stammdaten]);
  const woMoeglich = useMemo(() => alleGleichen ? woAuswahl(sim, eigene[0]?.task) : [], [alleGleichen, sim, eigene]);
  const andere = (s: Seite) => art[s] === MODELL ? auswahlTeile(sim.tasks, picks[s]) : [];
  const andereArten = (s: Seite) => art[s] === MODELL ? artenVon(andere(s).map(t => t.task)) : art[s] === KEINS ? [] : [art[s]];
  const woFuer = (s: Seite): Wo => woMoeglich.find(w => woWert(w.wo) === woWahl[s])?.wo
    ?? (s === "nach" ? woVorschlag(sim, andere(s)[0]?.task, eigene[0]?.task) : woVorschlag(sim, eigene[0]?.task, andere(s)[0]?.task));
  const regeln: { s: Seite; r: AblaufRegel }[] = !alleGleichen || aktiv.some(s => !andereArten(s).length) ? [] : aktiv.map(s => ({ s,
    r: artRegel(`${regelId}-${s}`, s === "nach" ? andereArten(s) : eigeneArten, s === "nach" ? eigeneArten : andereArten(s), woFuer(s), artText, regelNamen[s]) }));
  const regelSchluessel = JSON.stringify(regeln);
  const geprueft = useMemo(() => {
    if (!regeln.length) return null;
    const p = artRegelnPruefen(sim, regeln.map(x => x.r));
    return { ...p, geht: p.vorgaenger > 0 || !p.stellen.length, ende: standHeute(simNachfuehren(simRegelnAnwenden(p.sim))).ende };
  }, [sim, regelSchluessel]); // eslint-disable-line react-hooks/exhaustive-deps
  const heute = useMemo(() => standHeute(sim).ende, [sim]);

  // Gleichnamige Tasks mit ihrer Nummer aus der Liste unterscheiden
  const nummern = useMemo(() => berechneNummern(sim.tasks), [sim.tasks]);
  const namen = useMemo(() => { const je = new Map<string, number>(); for (const t of sim.tasks) if (!t.isGroup) je.set(t.name, (je.get(t.name) ?? 0) + 1); return je; }, [sim.tasks]);
  const name = (id: string) => { const t = basis.find(x => x.id === id); return !t ? "" : (namen.get(t.name) ?? 0) > 1 && nummern.get(id) ? `${t.name} (Nr. ${nummern.get(id)})` : t.name; };

  const fremd = markiert.size - new Set(eigene.flatMap(t => t.guids)).size;
  const fertig = gueltig.reduce((s, z) => s + z.guids.filter(g => z.task.ist?.fertig?.[g]).length, 0);
  const waehlen = (s: Seite, wert: string) => {
    setArtWahl(a => ({ ...a, [s]: wert }));
    setWahl(w => Object.fromEntries(Object.entries(w).filter(([k]) => !k.startsWith(`${s}|`))));
    if (wert === MODELL) setFeldSeite(s);
  };
  const richtungWaehlen = (r: Richtung) => { setRichtung(r); setFeldSeite(r === "zwischen" ? (picks.nach.size ? "vor" : "nach") : r); };

  // Entfernt man ein Bauteil, das im Modell noch markiert ist, soll ein Klick darauf es wieder dazunehmen
  const abwaehlen = () => { if (api) void (api.viewer as unknown as { setSelection: (s: { modelObjectIds: [] }, m: string) => Promise<void> }).setSelection({ modelObjectIds: [] }, "set")?.catch(() => { /* bleibt markiert */ }); };
  const ohneGuids = (von: ReadonlySet<string>, weg: string[]) => { const w = new Set(weg); return new Set([...von].filter(g => !w.has(g))); };
  const entfernen = (titel: string, tun: () => void) => <button className="tc-btn-ghost" aria-label={`${titel} entfernen`} title="Entfernen" style={{ fontSize: 13, padding: "0 6px", flexShrink: 0, border: "none" }} onClick={() => { tun(); abwaehlen(); }}>×</button>;
  const karte = (key: string, titel: string, text: string, weg: (() => void) | null, dazu?: React.ReactNode) => <div key={key} data-karte={key} style={{ scrollMarginBottom: imTab ? 64 : 8, display: "flex", alignItems: "flex-start", gap: 4, border: "1px solid var(--tc-border)", borderRadius: 5, padding: "7px 10px", marginTop: 6 }}>
    <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}><b style={{ color: "var(--tc-text)" }}>{titel}</b><div style={{ fontSize: 11 }}>{text}</div>{dazu}</div>{weg && entfernen(titel, weg)}</div>;
  /** Nur ein Teil eines Tasks ist gewählt: den ganzen Task einordnen, sonst entsteht ein neuer */
  const ganzNehmen = (id: string, ganz: boolean) => setBleibt(b => { const s = new Set(b); if (ganz) s.add(id); else s.delete(id); return s; });
  const link = (text: string, tun: () => void) => <button type="button" onClick={tun} style={{ border: "none", background: "none", padding: "4px 0", fontSize: 11, fontWeight: 600, fontFamily: "inherit", color: "var(--tc-blue)", cursor: "pointer" }}>{text}</button>;

  /** Schritt 2: die anderen Bauteile auf einer Seite */
  const feld = (s: Seite) => {
    const frage = s === "nach" ? "Was muss zuerst fertig sein?" : "Was kommt erst danach?", guids = picks[s];
    const kopf = richtung === "zwischen" && <div style={{ fontWeight: 600, color: "var(--tc-text)", marginTop: 12 }}>{s === "nach" ? "Zuerst" : "Danach"}</div>;
    if (art[s] !== MODELL) return <div key={s}>{kopf}
      <select aria-label={frage} value={art[s]} style={{ ...auswahl, marginTop: richtung === "zwischen" ? 4 : 12 }} onChange={e => waehlen(s, e.target.value)}>
        <option value={KEINS}>{frage}</option>
        {arten.map(a => <option key={a.kuerzel} value={a.kuerzel}>{a.label}</option>)}
      </select>
      {istArt(s) && !alleGleichen && teile.map(z => <div key={z.task.id} style={{ marginTop: 6 }}>{teile.length > 1 && <div style={{ fontSize: 11, overflowWrap: "anywhere" }}>{name(z.task.id)}</div>}{zeile(s, z.task.id, z.task.name)}</div>)}
      {api && link("Lieber im Modell anklicken", () => waehlen(s, MODELL))}{woGilt(s)}</div>;
    const betroffen = s === "nach" ? nachPicks : auswahlTeile(sim.tasks, guids), ohne = guids.size - new Set(betroffen.flatMap(t => t.guids)).size;
    return <div key={s}>{kopf}
      {pickt === s ? <div role="status" style={hinweis}>{s === "nach" ? "Klicke im Modell an, was zuerst fertig sein muss." : "Klicke im Modell an, was erst danach kommt."}</div>
        : <button type="button" className="tc-btn-ghost" style={{ width: "100%", marginTop: 6, padding: "7px 10px", textAlign: "left", borderStyle: "dashed" }} onClick={() => setFeldSeite(s)}>{guids.size ? "+ Weitere anklicken" : "+ Bauteile anklicken"}</button>}
      {betroffen.map(t => karte(t.task.id, alleGleichen && t.task.bauteilKuerzel ? `Alle «${artText.get(t.task.bauteilKuerzel) ?? t.task.bauteilKuerzel}»` : name(t.task.id), alleGleichen ? t.task.bauteilKuerzel ? `angeklickt: ${name(t.task.id)}` : "ohne Bauteilart, zählt hier nicht" : t.ganz ? n(t.guids.length, "Bauteil", "Bauteile") : s === "nach" ? `wartet auf den ganzen Task (${t.task.objektGuids.length} Bauteile)` : `${t.guids.length} von ${t.task.objektGuids.length} Bauteilen, als eigener Task`,
        () => setPicks(p => ({ ...p, [s]: ohneGuids(p[s], t.guids) }))))}
      {ohne > 0 && <div style={warnung}>{n(ohne, "Bauteil gehört", "Bauteile gehören")} zu keinem Task.</div>}
      {arten.length > 0 && link("Lieber eine Bauteilart wählen", () => waehlen(s, s === "nach" ? vorschlag : KEINS))}{woGilt(s)}</div>;
  };
  const woGilt = (s: Seite) => alleGleichen && andereArten(s).length > 0 && woMoeglich.length > 1 && <label style={{ display: "block", marginTop: 8, fontWeight: 600, color: "var(--tc-text)" }}>Wo gilt das?
    <select value={woWert(woFuer(s))} style={{ ...auswahl, marginTop: 3 }} onChange={e => setWoWahl(w => ({ ...w, [s]: e.target.value }))}>
      {woMoeglich.map(w => <option key={woWert(w.wo)} value={woWert(w.wo)}>{w.label}</option>)}</select></label>;
  const zeile = (s: Seite, id: string, taskName: string) => {
    const g = gefunden[s].get(id), w = wahl[`${s}|${id}`] ?? AUTO;
    return istArt(s) && <div key={s} style={{ marginTop: 3 }}>
      <select aria-label={`${s === "nach" ? "Vorgänger" : "Nachfolger"} für ${taskName}`} style={auswahl} value={w} onChange={e => setWahl(x => ({ ...x, [`${s}|${id}`]: e.target.value }))}>
        <option value={AUTO}>{g ? `${s} ${g.ids.map(name).join(", ")}` : `${s} … bitte wählen`}</option>
        {moeglich(s).filter(t => !(g?.ids.length === 1 && g.ids[0] === t.id)).map(t => <option key={t.id} value={t.id}>{s} {name(t.id)}</option>)}
        <option value={KEINS}>kein «{s}»</option>
      </select>
      {w === AUTO && g?.wie === "lage" && <div style={warnung}>In derselben Gruppe gibt es keinen solchen Task. Das ist der nächste im Modell, bitte prüfen.</div>}
      {w === AUTO && !g && <div style={warnung}>Nicht erkannt. Ohne Wahl gilt hier kein «{s}».</div>}
    </div>;
  };

  /** Schritt 3: ein eingeordneter Task als Satz, bei einem Teil davon mit dem neuen Task */
  const satz = (a: typeof auftraege[number]) => {
    const { id } = a.task;
    const liste = (ids: string[]) => ids.map((x, i) => <span key={x}>{i > 0 && (i === ids.length - 1 ? " und " : ", ")}<b>{name(x)}</b></span>);
    return <div key={id} style={{ paddingBottom: 12, overflowWrap: "anywhere" }}>
      <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--tc-text)" }}>{a.ganz ? "Der ganze Task " : `${n(a.guids.length, "Bauteil", "Bauteile")} aus `}<b>{name(id)}</b> {a.ganz || a.guids.length === 1 ? "kommt" : "kommen"} {a.ziele.length > 0 && <>erst nach {liste(a.ziele)}</>}{a.ziele.length > 0 && a.vor.length > 0 && " und "}{a.vor.length > 0 && <>vor {liste(a.vor)}</>}.</div>
      {!a.ganz && <label style={{ display: "block", marginTop: 6, fontWeight: 600, color: "var(--tc-text)" }}>Name des neuen Tasks
        <input aria-label={`Name des neuen Tasks aus ${a.task.name}`} value={neueNamen[id] ?? neuerName(basis, a.task, a.ziele, a.vor, stammdaten, begriffe)} style={{ ...auswahl, padding: "6px 8px", marginTop: 3 }}
          onChange={e => { const wert = e.target.value; setNeueNamen(x => ({ ...x, [id]: wert })); }} /></label>}
      {istKranfundament(a.task, begriffe.kranfundament) && a.ziele.length > 0 && <div style={warnung}>Laut Name ist das ein Kranfundament. Mit «erst nach» zählt {a.ganz ? "der Task" : "der neue Task"} nicht mehr dazu, und kein Kran wartet darauf. Bitte prüfe, ob du das richtige Bauteil gewählt hast.</div>}
    </div>;
  };

  /** Schritt 1 einer neuen Regel: für wen sie gilt */
  const anzahl = eigene.reduce((s, t) => s + t.guids.length, 0), einer = eigene.length === 1 ? eigene[0].task : null;
  const fuerWen: [Umfang, string, string][] = !eigene.length ? [] : [
    ...(eigene.every(t => t.ganz) ? [] : [["teil", anzahl === 1 ? "Nur dieses Bauteil" : `Nur diese ${anzahl} Bauteile`, einer ? `aus «${name(einer.id)}», ${anzahl === 1 ? "wird" : "werden"} ein neuer Task` : `aus ${eigene.length} Tasks, je Task entsteht ein neuer`] as [Umfang, string, string]]),
    ["task", einer ? "Den ganzen Task" : `Die ganzen ${eigene.length} Tasks`, einer ? `«${name(einer.id)}», ${n(einer.objektGuids.length, "Bauteil", "Bauteile")}` : n(eigene.reduce((s, t) => s + t.task.objektGuids.length, 0), "Bauteil", "Bauteile")],
    ...(eigeneArten.length ? [["art", `Alle ${eigeneArten.map(k => `«${artText.get(k) ?? k}»`).join(" und ")}`, `${n(sim.tasks.filter(t => !t.isGroup && t.bauteilKuerzel && eigeneArten.includes(t.bauteilKuerzel)).length, "Task", "Tasks")} in allen Gruppen`] as [Umfang, string, string]] : [])];
  const optionStil = (an: boolean): React.CSSProperties => ({ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", marginTop: 6, borderRadius: 5, cursor: "pointer", border: `1px solid ${an ? "var(--tc-blue)" : "var(--tc-border)"}`, background: an ? "var(--tc-blue-bg)" : "#fff", color: "var(--tc-text)", fontWeight: an ? 600 : 400 });

  const konflikt = alleGleichen ? !!geprueft && !geprueft.geht : beides || !!neu?.konflikte.length;
  const weiter = schritt === 1 ? eigene.length > 0 : alleGleichen ? !!geprueft?.geht : !wartetAufKlick && gueltig.length > 0 && !konflikt;
  const neuesEnde = alleGleichen ? geprueft?.geht ? geprueft.ende : "" : neu?.ende ?? "";
  const tage = neuesEnde ? Math.round((Date.parse(neuesEnde.slice(0, 10)) - Date.parse(heute.slice(0, 10))) / 864e5) : 0;
  const rest = teile.length - gueltig.length;
  const uebernehmen = () => { if (neuesEnde) onUebernehmen(alleGleichen ? geprueft!.sim : neu!.sim, optimieren); };
  const titelRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titelRef.current?.focus(), [schritt]); // nur beim Wechsel, sonst verliert das Namensfeld beim Tippen den Fokus
  // Ein im Modell angeklicktes Bauteil soll man in der Liste sehen, auch in einem niedrigen Fenster
  const listeRef = useRef<HTMLDivElement>(null), gesehen = useRef<ReadonlySet<string>>(new Set([...markiert, ...picks.nach, ...picks.vor]));
  useEffect(() => {
    const alle = [...markiert, ...picks.nach, ...picks.vor], neuster = alle.filter(g => !gesehen.current.has(g)).pop();
    gesehen.current = new Set(alle);
    const id = neuster && [...eigene, ...nachPicks, ...auswahlTeile(sim.tasks, vorGuids)].find(t => t.guids.includes(neuster))?.task.id;
    if (id) [...listeRef.current?.querySelectorAll<HTMLElement>("[data-karte]") ?? []].find(e => e.dataset.karte === id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [markiert, picks]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // Beim Anklicken im Modell bleibt die Seite frei: In der Projekt-App liegt der 3D-Viewer im selben Fenster. Ein Klick daneben schliesst
    // nicht, sonst wären die Schritte davor verloren
    <div style={imTab ? { marginBottom: 14 } : { position: "fixed", inset: 0, background: pickt ? "none" : "rgba(0,0,0,.4)", pointerEvents: pickt ? "none" : undefined, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: pickt ? "flex-start" : "center", padding: 12 }}
      onKeyDown={e => { if (e.key === "Escape") onSchliessen(); }}>
      <div role="dialog" aria-modal={!imTab && !pickt} aria-label={neueRegel ? "Neue Regel" : "Bauteile einordnen"} style={{ pointerEvents: "auto", background: "#fff", borderRadius: 8, overflow: imTab ? undefined : "hidden", width: imTab ? undefined : "min(420px, 100%)", maxWidth: imTab ? 520 : undefined, maxHeight: imTab ? undefined : "100%", display: "flex", flexDirection: "column", ...(imTab ? { border: "2px solid var(--tc-blue)" } : { boxShadow: "0 8px 30px rgba(0,0,0,.25)" }), fontFamily: "var(--tc-font)", fontSize: 12, color: "var(--tc-text-2)" }}>
        <div style={{ padding: "10px 16px 0", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11 }}><span>{neueRegel && "Neue Regel · "}Schritt {schritt} von 3</span>
            <button className="tc-btn-ghost" aria-label="Abbrechen" title="Abbrechen, nichts wird geändert" style={{ border: "none", fontSize: 16, lineHeight: 1, padding: "2px 6px", marginRight: -6 }} onClick={onSchliessen}>×</button></div>
          <div aria-hidden style={{ display: "flex", gap: 4, marginTop: 6 }}>{[1, 2, 3].map(i => <i key={i} style={{ flex: 1, height: 4, borderRadius: 2, background: i <= schritt ? "var(--tc-blue)" : "var(--tc-border)" }} />)}</div>
        </div>
        <div ref={listeRef} style={{ overflowY: imTab ? undefined : "auto", padding: "12px 16px 10px", minHeight: 0 }}>
          <h2 key={schritt} tabIndex={-1} ref={titelRef} style={{ fontSize: 16, fontWeight: 700, color: "var(--tc-text)", margin: "0 0 8px", outline: "none" }}>{schritt === 1 ? neueRegel && eigene.length ? "Für wen gilt die Regel?" : "Welche Bauteile?" : schritt === 2 ? "Wann kommen sie dran?" : "Stimmt es so?"}</h2>
          {schritt === 1 && <>
            {umfang && <div role="radiogroup" aria-label="Für wen gilt die Regel?">{fuerWen.map(([wert, titel, text]) =>
              <label key={wert} style={{ ...optionStil(umfang === wert), alignItems: "flex-start" }}>
                <input type="radio" name="umfang" checked={umfang === wert} onChange={() => setUmfang(wert)} style={{ margin: "2px 0 0" }} />
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{titel}<span style={{ display: "block", fontSize: 11, fontWeight: 400, color: "var(--tc-text-2)" }}>{text}</span></span></label>)}</div>}
            {(!umfang || eigene.length > 1) && eigene.map(t => { const alle = t.task.objektGuids.length, ganz = t.ganz || bleibt.has(t.task.id);
              return karte(t.task.id, name(t.task.id), umfang ? n(t.guids.length, "Bauteil angeklickt", "Bauteile angeklickt") : ganz ? `Ganzer Task (${n(alle, "Bauteil", "Bauteile")})` : `${t.guids.length} von ${alle} Bauteilen, ${t.guids.length === 1 ? "wird" : "werden"} ein neuer Task`, api ? () => { ganzNehmen(t.task.id, false); setMarkiert(m => ohneGuids(m, t.guids)); } : null,
                !umfang && !t.ganz && <button type="button" className="tc-btn-secondary" style={{ fontSize: 11, fontWeight: 600, color: "var(--tc-blue)", borderColor: "var(--tc-blue)", padding: "3px 10px", marginTop: 5 }} onClick={() => ganzNehmen(t.task.id, !ganz)}>{ganz ? `Nur ${t.guids.length === 1 ? "das gewählte Bauteil" : `die ${t.guids.length} gewählten Bauteile`} übernehmen` : "Ganzen Task übernehmen"}</button>); })}
            {api && <div role="status" style={hinweis}>{eigene.length ? "Weitere Bauteile einfach im Modell anklicken." : "Klicke die Bauteile im Modell an."}</div>}
            {fremd > 0 && <div style={warnung}>{n(fremd, "gewähltes Bauteil gehört", "gewählte Bauteile gehören")} zu keinem Task{eigene.length > 0 && ` und ${fremd === 1 ? "bleibt" : "bleiben"} unverändert`}.</div>}
          </>}
          {schritt === 2 && <>
            <div role="radiogroup" aria-label="Wann kommen sie dran?">{([["nach", "Nach anderen Bauteilen"], ["vor", "Vor anderen Bauteilen"], ["zwischen", "Dazwischen"]] as [Richtung, string][]).map(([wert, text]) =>
              <label key={wert} style={optionStil(richtung === wert)}>
                <input type="radio" name="richtung" checked={richtung === wert} onChange={() => richtungWaehlen(wert)} style={{ margin: 0 }} />{text}</label>)}</div>
            {aktiv.map(feld)}
            {beides && <div role="alert" style={fehler}>Dasselbe Bauteil ist bei «Zuerst» und bei «Danach» gewählt.</div>}
            {neu?.konflikte.map((k, i) => <div key={i} role="alert" style={fehler}>{k.frueher === k.spaeter ? `Geht nicht: «${name(k.frueher)}» kann nicht zugleich davor und danach kommen.` : `Geht nicht: «${name(k.frueher)}» wartet heute schon auf «${name(k.spaeter)}».`}</div>)}
            {alleGleichen && konflikt && <div role="alert" style={fehler}>Geht nicht: «{name(geprueft!.stellen[0].b)}» kommt heute schon vor «{name(geprueft!.stellen[0].a)}».</div>}
          </>}
          {schritt === 3 && <>
            {!alleGleichen && gueltig.map(satz)}
            {alleGleichen && optionen && regeln.map(({ s, r }) => <div key={s} style={{ paddingBottom: 12, overflowWrap: "anywhere" }}>
              <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--tc-text)" }}>{regelSatz(r, optionen, artText)}.</div>
              <label style={{ display: "block", marginTop: 6, fontWeight: 600, color: "var(--tc-text)" }}>Name der Regel
                <input value={regelNamen[s] ?? r.name} style={{ ...auswahl, padding: "6px 8px", marginTop: 3 }} onChange={e => { const wert = e.target.value; setRegelNamen(x => ({ ...x, [s]: wert })); }} /></label></div>)}
            {alleGleichen && geprueft?.gleich && <div style={{ ...warnung, marginBottom: 8 }}>Dasselbe sagt schon die Regel «{geprueft.gleich.name}».</div>}
            {alleGleichen && geprueft && !geprueft.gleich && !geprueft.vorgaenger && <div style={{ ...warnung, marginBottom: 8 }}>Der heutige Ablauf hält das schon ein, oder es gibt keine passenden Tasks.</div>}
            {alleGleichen && geprueft?.geht && geprueft.stellen.length > 0 && <div style={{ ...warnung, marginBottom: 8 }}>{n(geprueft.stellen.length, "Task steht", "Tasks stehen")} schon anders herum, dort gilt die Regel nicht (z.B. «{name(geprueft.stellen[0].b)}» vor «{name(geprueft.stellen[0].a)}»).</div>}
            {!alleGleichen && rest > 0 && <div style={{ ...warnung, marginBottom: 8 }}>{n(rest, "Task bleibt", "Tasks bleiben")} unverändert, weil nichts Passendes gefunden oder gewählt wurde.</div>}
            {!alleGleichen && fertig > 0 && <div style={{ ...warnung, marginBottom: 8 }}>{n(fertig, "Bauteil ist", "Bauteile sind")} schon als fertig gemeldet.</div>}
            {neu?.konflikte.map((k, i) => <div key={i} role="alert" style={fehler}>Geht nicht: «{name(k.frueher)}» und «{name(k.spaeter)}» warten sonst aufeinander.</div>)}
            {!konflikt && <div role="status" style={{ background: tage > 0 ? "#fff8e1" : "#f1f7ed", borderRadius: 5, padding: "8px 10px", color: "var(--tc-text)" }}>{!neuesEnde ? "Bauende wird gerechnet …" : tage === 0 ? <>Bauende bleibt <b>{datum(neuesEnde)}</b></>
              : <>Bauende <b>{datum(neuesEnde)}</b> statt {datum(heute)}, {n(Math.abs(tage), "Tag", "Tage")} {tage > 0 ? "später" : "früher"}</>}</div>}
            {optimierbar && !sim.autoNachfuehren && <label title="Prüft auch, ob Personal und Kran dafür frei sind" style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 10, cursor: "pointer", color: "var(--tc-text)" }}>
              <input type="checkbox" checked={optimieren} onChange={e => setOptimieren(e.target.checked)} style={{ margin: 0 }} />Danach neu optimieren (mit Vorschau)</label>}
          </>}
        </div>
        {/* Im Tab bleibt die Leiste am unteren Rand stehen, damit «Weiter» ohne Scrollen erreichbar ist */}
        <div style={{ padding: "8px 16px 14px", display: "flex", gap: 8, flexShrink: 0, ...(imTab && { position: "sticky", bottom: 0, zIndex: 1, background: "#fff", borderRadius: 8, borderTop: "1px solid var(--tc-border)" }) }}>
          {schritt > 1 && <button className="tc-btn-secondary" onClick={() => setSchritt(schritt === 3 ? 2 : 1)}>Zurück</button>}
          {schritt < 3 ? <button className="tc-btn-primary" style={{ flex: 1 }} disabled={!weiter} onClick={() => setSchritt(schritt === 1 ? 2 : 3)}>Weiter</button>
            : <button className="tc-btn-primary" style={{ flex: 1 }} disabled={!neuesEnde} onClick={uebernehmen}>Übernehmen</button>}
        </div>
      </div>
    </div>
  );
}
