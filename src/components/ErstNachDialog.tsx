// ErstNachDialog.tsx — Tab Taskmanager → im Modell markierte Bauteile → «Erst nach …»: ein Satz, «erst nach» (Decke) und freiwillig «aber vor»
// (Wand). Beides ist eine Bauteilart, dann findet die App je Task den zugehörigen, oder wird im Modell angeklickt. Konflikte und das neue
// Bauende stehen da, bevor etwas geändert wird. Rechenteil in erstNach.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt, Task } from "../types";
import { berechneNummern } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { auswahlZuGuids } from "../hooks/useModellAuswahl";
import { LEERE_STAMMDATEN } from "./stammdatenHelpers";
import { begriffeVon } from "./begriffe";
import { ladeBoxen } from "./sammelAufteilen";
import type { Grundriss } from "./sammelAufteilen";
import { auswahlTeile, erstNach, mengenAnteile, neuerName, spaetereTrennen, zielArten, zielFinden } from "./erstNach";
import type { Anteile } from "./erstNach";
import { simRegelnAnwenden } from "./ablaufRegeln";
import { istKranfundament } from "./auslastungOptimierenKran";
import { simNachfuehren } from "./nachfuehren";
import { standHeute } from "./vorschlaege";

interface Props {
  api: ApiInstance | null; sim: SimProjekt;
  /** markierte Bauteile beim Öffnen ("modelId:::runtimeId") */ markiert: ReadonlySet<string>;
  /** «Auslastung optimieren» ist möglich */ optimierbar: boolean;
  /** Bestehende Reihenfolge ändern (Tab Bauablauf): Bauteile der Tasks, die vorher und nachher kommen */ bisher?: Record<Seite, ReadonlySet<string>>;
  onSchliessen: () => void; onUebernehmen: (sim: SimProjekt, optimieren: boolean) => void;
}

const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;
const auswahl: React.CSSProperties = { width: "100%", fontSize: 12, padding: "4px 6px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff", boxSizing: "border-box" };
const warnung: React.CSSProperties = { fontSize: 11, color: "#8a5a00", marginTop: 4, lineHeight: 1.4 };
/** Werte der Auswahlfelder, die keine Bauteilart und kein Task sind */
const AUTO = "|auto", KEINS = "", MODELL = "|modell";
type Seite = "nach" | "vor";
const SEITEN: Seite[] = ["nach", "vor"];
const LEER: ReadonlySet<string> = new Set();
const TAKT_MS = 200; // jeder Klick ersetzt die Auswahl im Viewer: Bei längerem Takt ging von zwei raschen Klicks der erste verloren

export default function ErstNachDialog({ api, sim, markiert: anfang, optimierbar, bisher, onSchliessen, onUebernehmen }: Props) {
  const stammdaten = sim.stammdaten ?? LEERE_STAMMDATEN, begriffe = useMemo(() => begriffeVon(sim), [sim]);
  const [markiert, setMarkiert] = useState(anfang); // im Dialog erweiterbar, z.B. um Bauteile anderer Geschosse
  const eigene = useMemo(() => auswahlTeile(sim.tasks, markiert), [sim.tasks, markiert]);
  const { arten, vorschlag } = useMemo(() => zielArten(sim.tasks, eigene, stammdaten, begriffe), [sim.tasks, eigene, stammdaten, begriffe]);
  const [art, setArt] = useState<Record<Seite, string>>(bisher ? { nach: bisher.nach.size ? MODELL : KEINS, vor: bisher.vor.size ? MODELL : KEINS } : { nach: vorschlag, vor: KEINS });
  const [picks, setPicks] = useState<Record<Seite, ReadonlySet<string>>>(bisher ?? { nach: LEER, vor: LEER }); // im Modell gewählt
  const [pickt, setPickt] = useState<Seite | "eigene" | null>(anfang.size ? null : "eigene"); // Klicks im Modell gelten für dieses Feld
  const [wahl, setWahl] = useState<Record<string, string>>({}); // "nach|Task" → KEINS oder von Hand gewählter Task
  const [bleibt, setBleibt] = useState<ReadonlySet<string>>(LEER); // Tasks, die ganz verschoben werden, obwohl nur ein Teil markiert ist
  const [neueNamen, setNeueNamen] = useState<Record<string, string>>({}); // Task → Name für den neuen Task
  const [boxen, setBoxen] = useState<ReadonlyMap<string, Grundriss>>(new Map());
  const [anteile, setAnteile] = useState<{ eigene: Anteile; vor?: { guids: ReadonlySet<string>; je: Anteile } } | null>(null);

  const stand = useRef({ markiert, picks });
  useEffect(() => { stand.current = { markiert, picks }; }, [markiert, picks]);
  // Klicks im Modell: Die bisherige Markierung wird gelöscht und zählt nicht. Jeder Klick kommt dazu, damit man zwischendurch Geschosse
  // ein- und ausblenden kann, ohne die Wahl zu verlieren. Entfernen geht im Dialog.
  useEffect(() => {
    if (!api || !pickt) return;
    const viewer = api.viewer as unknown as { getSelection: () => Promise<unknown>; setSelection: (s: { modelObjectIds: [] }, m: string) => Promise<void> };
    let weg = false, alt: string | null = null, laeuft = false;
    const lesen = async () => {
      if (laeuft) return;
      laeuft = true;
      try {
        const guids = auswahlZuGuids(await viewer.getSelection()), jetzt = [...guids].sort().join(" ");
        if (weg) return;
        if (alt === null) { alt = jetzt; if (jetzt) await viewer.setSelection({ modelObjectIds: [] }, "set"); return; }
        if (jetzt === alt) return;
        alt = jetzt;
        if (!guids.length) return;
        // ein Bauteil steht nur auf einer Seite: Auswahl oder «nach»/«vor»
        if (pickt === "eigene") setMarkiert(m => new Set([...m, ...guids.filter(g => !stand.current.picks.nach.has(g) && !stand.current.picks.vor.has(g))]));
        else setPicks(p => ({ ...p, [pickt]: new Set([...p[pickt], ...guids.filter(g => !stand.current.markiert.has(g))]) }));
      } catch { /* Viewer nicht bereit: nächster Takt */ } finally { laeuft = false; }
    };
    void lesen();
    const uhr = setInterval(lesen, TAKT_MS);
    return () => { weg = true; clearInterval(uhr); };
  }, [api, pickt]);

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
  const auftraege = teile.map(t => ({ ...t, ganz: t.ganz || bleibt.has(t.task.id), name: neueNamen[t.task.id], ziele: tasksFuer("nach", t.task.id), vor: tasksFuer("vor", t.task.id) }));
  const gueltig = auftraege.filter(a => a.ziele.length || a.vor.length);
  const schluessel = JSON.stringify(gueltig.map(a => [a.task.id, a.ziele, a.vor, a.ganz, a.name]));
  const wartetAufKlick = SEITEN.some(s => art[s] === MODELL && !picks[s].size);
  const neu = useMemo(() => {
    if (!bereit || !gueltig.length || wartetAufKlick || beides) return null;
    const erg = erstNach(getrennt.sim, gueltig, anteile!.eigene, begriffe);
    return { ...erg, ende: erg.konflikte.length ? "" : standHeute(simNachfuehren(simRegelnAnwenden(erg.sim))).ende };
  }, [getrennt, anteile, bereit, wartetAufKlick, beides, begriffe, schluessel]); // eslint-disable-line react-hooks/exhaustive-deps
  const heute = useMemo(() => standHeute(sim).ende, [sim]);

  // Gleichnamige Tasks mit ihrer Nummer aus der Liste unterscheiden
  const nummern = useMemo(() => berechneNummern(sim.tasks), [sim.tasks]);
  const namen = useMemo(() => { const je = new Map<string, number>(); for (const t of sim.tasks) if (!t.isGroup) je.set(t.name, (je.get(t.name) ?? 0) + 1); return je; }, [sim.tasks]);
  const name = (id: string) => { const t = basis.find(x => x.id === id); return !t ? "" : (namen.get(t.name) ?? 0) > 1 && nummern.get(id) ? `${t.name} (Nr. ${nummern.get(id)})` : t.name; };

  const bauteile = eigene.reduce((s, t) => s + t.guids.length, 0), fremd = markiert.size - new Set(eigene.flatMap(t => t.guids)).size;
  const fertig = gueltig.reduce((s, z) => s + z.guids.filter(g => z.task.ist?.fertig?.[g]).length, 0);
  const waehlen = (s: Seite, wert: string) => {
    setArt(a => ({ ...a, [s]: wert }));
    setWahl(w => Object.fromEntries(Object.entries(w).filter(([k]) => !k.startsWith(`${s}|`))));
    if (wert === MODELL) setPicks(p => ({ ...p, [s]: LEER }));
    setPickt(p => wert === MODELL ? s : p === s ? null : p);
  };

  const ohneGuids = (von: ReadonlySet<string>, weg: string[]) => { const w = new Set(weg); return new Set([...von].filter(g => !w.has(g))); };
  const entfernen = (titel: string, tun: () => void) => <button className="tc-btn-ghost" aria-label={`${titel} entfernen`} title="Entfernen" style={{ fontSize: 12, padding: "0 6px", flexShrink: 0 }} onClick={tun}>×</button>;
  const klickHinweis = "Jetzt im Modell anklicken. Jeder Klick kommt dazu, auch aus anderen Etappen und Geschossen.";
  const gewaehlt = (s: Seite) => {
    const guids = picks[s], betroffen = s === "nach" ? nachPicks : auswahlTeile(sim.tasks, guids), ohne = guids.size - new Set(betroffen.flatMap(t => t.guids)).size;
    return (
      <div style={{ marginTop: 4, padding: "6px 8px", background: pickt === s ? "#fff8e1" : "#f7f9fb", border: `1px solid ${pickt === s ? "#f2c94c" : "#e4e8ec"}`, fontSize: 11, fontWeight: 400, lineHeight: 1.45 }}>
        {pickt === s && <div style={{ color: "var(--tc-text)" }}>{klickHinweis}</div>}
        {betroffen.map(t => <div key={t.task.id} style={{ display: "flex", gap: 4 }}><span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}><b>{name(t.task.id)}</b>{!t.ganz && (s === "nach" ? `: wartet auf den ganzen Task (${t.task.objektGuids.length} Bauteile)` : `: ${t.guids.length} von ${t.task.objektGuids.length} Bauteilen, als eigener Task`)}</span>
          {entfernen(t.task.name, () => setPicks(p => ({ ...p, [s]: ohneGuids(p[s], t.guids) })))}</div>)}
        {ohne > 0 && <div style={{ color: "#8a5a00" }}>{n(ohne, "Bauteil gehört", "Bauteile gehören")} zu keinem Task.</div>}
        {pickt !== s && <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "1px 6px", marginTop: 3 }} onClick={() => setPickt(s)}>Weitere anklicken</button>}
      </div>);
  };
  const feld = (s: Seite, label: string, egal: string) => (
    <div style={{ marginTop: 8 }}>
      <label style={{ display: "block", fontWeight: 600, color: "var(--tc-text)" }}>{label}
        <select autoFocus={s === "nach"} value={art[s]} style={{ ...auswahl, marginTop: 2 }} onChange={e => waehlen(s, e.target.value)}>
          <option value={KEINS}>{egal}</option>
          {api && <option value={MODELL}>Im Modell anklicken …</option>}
          {arten.map(a => <option key={a.kuerzel} value={a.kuerzel}>{a.label}</option>)}
        </select></label>
      {art[s] === MODELL && gewaehlt(s)}
    </div>);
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

  /** Nur ein Teil eines Tasks ist markiert: neuer Task oder den ganzen verschieben? */
  const alsTask = (z: typeof teile[number]) => {
    const { id, name: bisher, objektGuids } = z.task, ganzer = bleibt.has(id), a = auftraege.find(x => x.task.id === id)!;
    const setze = (ganz: boolean) => setBleibt(b => { const s = new Set(b); if (ganz) s.add(id); else s.delete(id); return s; });
    const wahlZeile: React.CSSProperties = { display: "flex", alignItems: "baseline", gap: 6, cursor: "pointer" };
    return <fieldset style={{ border: "none", margin: "4px 0 0", padding: 0, fontSize: 11, lineHeight: 1.6 }}>
      <legend style={{ padding: 0 }}>{z.guids.length} von {objektGuids.length} Bauteilen {z.guids.length === 1 ? "ist" : "sind"} markiert. In einen neuen Task?</legend>
      <label style={wahlZeile}><input type="radio" name={`neu-${id}`} checked={!ganzer} onChange={() => setze(false)} />Ja, neuer Task</label>
      {!ganzer && <input aria-label={`Name des neuen Tasks aus ${bisher}`} value={neueNamen[id] ?? neuerName(basis, z.task, a.ziele, a.vor, stammdaten, begriffe)}
        style={{ ...auswahl, margin: "2px 0" }} onChange={e => { const wert = e.target.value; setNeueNamen(x => ({ ...x, [id]: wert })); }} />}
      <label style={wahlZeile}><input type="radio" name={`neu-${id}`} checked={ganzer} onChange={() => setze(true)} />Nein, den ganzen Task mit allen {objektGuids.length} Bauteilen einordnen</label>
    </fieldset>;
  };

  return (
    // Beim Anklicken im Modell bleibt die Seite frei: In der Projekt-App liegt der 3D-Viewer im selben Fenster
    <div style={{ position: "fixed", inset: 0, background: pickt ? "none" : "rgba(0,0,0,.4)", pointerEvents: pickt ? "none" : undefined, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: pickt ? "flex-start" : "center", padding: 12 }}
      onClick={onSchliessen} onKeyDown={e => { if (e.key === "Escape") onSchliessen(); }}>
      <div role="dialog" aria-modal={!pickt} aria-label="Bauteile einordnen" style={{ pointerEvents: "auto", background: "#fff", borderRadius: 8, overflow: "hidden", width: "min(460px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)", fontSize: 12, color: "var(--tc-text-2)" }}
        onClick={e => e.stopPropagation()}>
        <div style={{ overflowY: "auto", padding: "12px 16px 8px", minHeight: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "var(--tc-text)" }}>{bauteile ? n(bauteile, "Bauteil", "Bauteile") : "Bauteile"} einordnen</div>
          {feld("nach", "Erst nach", "egal")}
          {feld("vor", "Aber vor (freiwillig)", "egal")}
          <div style={{ marginTop: 10 }}>{teile.map(z => (
            <div key={z.task.id} style={{ padding: "8px 0", borderTop: "1px solid var(--tc-border-light)" }}>
              <div style={{ display: "flex", gap: 4, color: "var(--tc-text)", fontWeight: 600 }}><span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{name(z.task.id)}</span>
                {teile.length > 1 && entfernen(z.task.name, () => setMarkiert(m => ohneGuids(m, z.guids)))}</div>
              {z.ganz ? <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>{z.guids.length === 1 ? "Sein einziges Bauteil ist markiert" : `Alle ${z.guids.length} Bauteile sind markiert`}, es braucht keinen neuen Task.</div> : alsTask(z)}
              {istKranfundament(z.task, begriffe.kranfundament) && tasksFuer("nach", z.task.id).length > 0 && <div style={warnung}>Laut Name ist das ein Kranfundament. Mit «Erst nach» zählt {z.ganz || bleibt.has(z.task.id) ? "der Task" : "der neue Task"} nicht mehr dazu, und kein Kran wartet darauf. Bitte prüfe, ob du das richtige Bauteil markiert hast.</div>}
              {SEITEN.map(s => zeile(s, z.task.id, z.task.name))}
              {neu?.konflikte.filter(k => k.task === z.task.id).map((k, i) => <div key={i} role="alert" style={{ ...warnung, color: "#c0392b" }}>
                {k.frueher === k.spaeter ? `Geht nicht: «${name(k.frueher)}» kann nicht zugleich davor und danach kommen.` : `Geht nicht: «${name(k.frueher)}» wartet heute schon auf «${name(k.spaeter)}».`}</div>)}
            </div>))}</div>
          {api && (pickt === "eigene"
            ? <div style={{ padding: "6px 8px", background: "#fff8e1", border: "1px solid #f2c94c", fontSize: 11, color: "var(--tc-text)" }}>{klickHinweis} <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "1px 6px" }} onClick={() => setPickt(null)}>Fertig</button></div>
            : <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "2px 6px" }} onClick={() => setPickt("eigene")}>+ Weitere Bauteile einordnen</button>)}
          {beides && <div role="alert" style={{ ...warnung, color: "#c0392b" }}>Dasselbe Bauteil ist bei «erst nach» und bei «aber vor» gewählt.</div>}
          {fremd > 0 && <div style={warnung}>{n(fremd, "markiertes Bauteil gehört", "markierte Bauteile gehören")} zu keinem Task und {fremd === 1 ? "bleibt" : "bleiben"} unverändert.</div>}
          {fertig > 0 && <div style={warnung}>{n(fertig, "Bauteil ist", "Bauteile sind")} schon als fertig gemeldet.</div>}
        </div>
        <div style={{ borderTop: "1px solid var(--tc-border-light)", padding: "10px 16px 12px", background: "#f5f9ff" }}>
          <div role="status" style={{ marginBottom: 8, lineHeight: 1.5 }}>{wartetAufKlick ? "Noch kein Bauteil im Modell gewählt." : !gueltig.length ? "Noch nichts gewählt." : beides || neu?.konflikte.length ? "So nicht möglich, bitte die Wahl ändern." : !neu ? "Mengen der Bauteile werden gelesen …" : <>
            Bauende {datum(heute)} → <b style={{ color: "var(--tc-text)" }}>{datum(neu.ende)}</b>
            {!sim.autoNachfuehren && <span style={{ display: "block", fontSize: 11, color: "var(--tc-text-3)" }}>Ob Personal und Kran dafür frei sind, prüft erst «Auslastung optimieren».</span>}</>}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <button className="tc-btn-primary" style={{ flex: "1 1 120px" }} disabled={!neu?.ende} onClick={() => neu?.ende && onUebernehmen(neu.sim, false)}>Übernehmen</button>
            {optimierbar && !sim.autoNachfuehren && <button className="tc-btn-secondary" disabled={!neu?.ende} onClick={() => neu?.ende && onUebernehmen(neu.sim, true)}>Übernehmen und optimieren</button>}
            <button className="tc-btn-secondary" onClick={onSchliessen}>Abbrechen</button>
          </div>
          <div style={{ marginTop: 6, fontSize: 10, color: "var(--tc-text-3)" }}>Rückgängig oben in der Kopfzeile (letzte 15 Schritte).</div>
        </div>
      </div>
    </div>
  );
}
