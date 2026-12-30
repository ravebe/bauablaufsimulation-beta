// AblaufAusModellDialog.tsx — «Bauablauf aus Modell erstellen» (Tab Taskmanager, bei leerer Liste oder im ⋮): drei Schritte ohne Gantt.
// 1. was die App im Modell erkannt hat, 2. Baubeginn und Kräne, 3. Ergebnis samt Bauende. Geändert wird erst mit «Übernehmen».
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import type { MitTragfolge } from "../hooks/useTragfolge";
import { ablaufErstellen, anzahlTasks, einordnen, gemeinsameEtappen, etappenJeKran, ladeBauteile, KG_JE_M3 } from "./ablaufAusModell";
import type { AblaufBericht, KranWahl } from "./ablaufAusModell";
import { heisstEtappe, modellErkennen } from "./modellErkennung";
import type { AttributAngebot, AttributWahl, Bauteil } from "./modellErkennung";
import { aktualisierenRechnen } from "./bauablaufAktualisieren";
import type { AktualisierVorschau } from "./bauablaufAktualisieren";
import { bezeichnungFuerKuerzel } from "./stammdatenHelpers";
import { ersterArbeitstagAb, schweizerFeiertage, toIso } from "./kalenderHelpers";
import { begriffeVon } from "./begriffe";
import { anzahlGemeldet } from "./istStand";

interface Props { api: ApiInstance; sim: SimProjekt; mitTragfolge: MitTragfolge; onSchliessen: () => void; onUebernehmen: (sim: SimProjekt) => void }

const feld: React.CSSProperties = { fontSize: 12, padding: "3px 6px", border: "1px solid #d4dce4", fontFamily: "inherit", background: "#fff", maxWidth: "100%" };
const datum = (iso: string) => iso ? iso.slice(0, 10).split("-").reverse().join(".") : "–";
const n = (anzahl: number, einzahl: string, mehrzahl: string) => `${anzahl} ${anzahl === 1 ? einzahl : mehrzahl}`;
/** Mehr Gruppen gliedern keinen Bauablauf: das Attribut ist eine Nummer, ein Mass oder ein Name je Bauteil */
const MAX_GRUPPEN = 80;
const kurz = (l: string[], max = 12) => l.length > max ? `${l.slice(0, max).join(", ")} … (${l.length})` : l.join(", ");
const optionText = (a: AttributAngebot) => `${a.label} (${a.werte.slice(0, 3).map(w => w.length > 24 ? `${w.slice(0, 23)}…` : w).join(", ")}${a.werte.length > 3 ? " …" : ""})`;
const psetVon = (key: string) => key.includes("||") ? key.slice(0, key.indexOf("||")) : "Weitere";
const gelb: React.CSSProperties = { padding: "8px 10px", background: "#fff7e6", border: "1px solid #f5d9a8", color: "#6b4a00" };

export default function AblaufAusModellDialog({ api, sim, mitTragfolge, onSchliessen, onUebernehmen }: Props) {
  const begriffe = useMemo(() => begriffeVon(sim), [sim]);
  const [bauteile, setBauteile] = useState<Bauteil[] | null>(null);
  const [leere, setLeere] = useState<string[]>([]); // Attribute, die an Bauteilen stehen, aber ohne Wert
  const [anteil, setAnteil] = useState(0);
  const [fehler, setFehler] = useState("");
  const [schritt, setSchritt] = useState<1 | 2 | 3>(1);
  const [attribute, setAttribute] = useState<AttributWahl | null>(null); // null = wie erkannt
  const [anpassen, setAnpassen] = useState(false);
  const [folge, setFolge] = useState<string[] | null>(null); // Baureihenfolge der Etappen, null = natürlich
  const [baubeginn, setBaubeginn] = useState(() => sim.baubeginn ?? toIso(new Date()));
  const [kranWahl, setKranWahl] = useState<KranWahl[] | null>(null); // null = Kräne der Simulation, sonst ein Kran
  const [nacheinander, setNacheinander] = useState(true);
  const [mitteZuletzt, setMitteZuletzt] = useState(true);
  const [jeEinheit, setJeEinheit] = useState(false);
  const [ergebnis, setErgebnis] = useState<{ bericht: AblaufBericht; vorschau: AktualisierVorschau } | null>(null);
  const abbruch = useRef<AbortController | null>(null);

  // einmal laden: die Simulation ändert sich nicht, solange der Dialog offen ist
  const start = useRef({ api, sim });
  useEffect(() => {
    let aktiv = true;
    const ohneWert = new Set<string>();
    ladeBauteile(start.current.api, start.current.sim, a => { if (aktiv) setAnteil(a); }, ohneWert).then(b => { if (aktiv) { setLeere([...ohneWert]); setBauteile(b); } }, e => { if (aktiv) setFehler(e instanceof Error ? e.message : String(e)); });
    return () => { aktiv = false; abbruch.current?.abort(); };
  }, []);

  const erkannt = useMemo(() => bauteile ? modellErkennen(bauteile, begriffe) : null, [bauteile, begriffe]);
  // alle Attribute je Pset; solche, die im ganzen Modell leer sind, stehen gesperrt dabei, damit man sieht, warum sie nicht gehen
  const psets = useMemo(() => {
    const m = new Map<string, { key: string; text: string; leer: boolean }[]>(), mitWert = new Set(erkannt?.alle.map(a => a.key));
    const dazu = (key: string, text: string, leer: boolean) => m.set(psetVon(key), [...(m.get(psetVon(key)) ?? []), { key, text, leer }]);
    for (const a of erkannt?.alle ?? []) dazu(a.key, optionText(a), false);
    for (const k of [...leere].sort((a, b) => a.localeCompare(b, "de"))) if (!mitWert.has(k)) dazu(k, `${k.replace("||", " › ")} (im Modell leer)`, true);
    return [...m].sort((a, b) => a[0].localeCompare(b[0], "de"));
  }, [erkannt, leere]);
  const wahl = attribute ?? erkannt?.wahl;
  const teile = useMemo(() => bauteile && wahl ? einordnen(bauteile, wahl, sim) : null, [bauteile, wahl, sim]);
  const etappen = folge && teile && folge.length === teile.etappen.length && folge.every(e => teile.etappen.includes(e)) ? folge : teile?.etappen ?? [];
  // beim Neuerstellen so viele Kräne wie bisher, mit demselben Abstand zum Baubeginn
  const bisher = sim.kraene?.length ? sim.kraene.slice(0, 4) : null, beginnBisher = sim.baubeginn ?? sim.tasks.reduce((m, t) => t.start && (!m || t.start < m) ? t.start : m, "");
  const vorgabe = etappenJeKran(etappen, bisher?.length ?? 1).map((e, i): KranWahl => {
    const von = bisher?.[i].verfuegbarVon, wochen = von && beginnBisher ? Math.floor((Date.parse(von.slice(0, 10)) - Date.parse(beginnBisher.slice(0, 10))) / 604800000) : 0;
    return { wochen: Number.isFinite(wochen) ? Math.max(0, wochen) : 0, etappen: e };
  });
  // «Etappe» gibt es, aber niemand hat sie ausgefüllt: das soll man sehen, ohne in der Liste zu suchen
  const etappeLeer = wahl?.etappe ? undefined : leere.find(k => heisstEtappe(k.split("||").pop()!, begriffe) && !erkannt?.alle.some(a => a.key === k));
  const einheiten = useMemo(() => new Set((teile?.teile ?? []).map(x => x.einheit).filter(Boolean)).size, [teile]);
  const zuViele = !teile ? "" : teile.etappen.length > MAX_GRUPPEN ? "Etappe" : teile.geschosse.length > MAX_GRUPPEN ? "Geschoss" : "";
  const kraene = kranWahl ?? vorgabe;
  const arten = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of teile?.teile ?? []) m.set(x.art, (m.get(x.art) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [teile]);
  const jahr = Number(baubeginn.slice(0, 4)), beginnGueltig = /^\d{4}-\d\d-\d\d$/.test(baubeginn) && jahr > 1999 && jahr < 2100;
  const ersterTag = beginnGueltig ? ersterArbeitstagAb(baubeginn, sim.kalender?.feiertage.length ? sim.kalender : { ...sim.kalender, feiertage: [0, 1].flatMap(i => schweizerFeiertage(jahr + i)) }) : "";
  const gemeinsam = teile?.geschosse.length ? gemeinsameEtappen(etappen, kraene) : [];
  const ohneKran = kraene.length ? etappen.filter(e => !kraene.some(k => k.etappen.includes(e))) : [];

  const neuVerteilen = (anzahl: number, folgeNeu = etappen) => setKranWahl(etappenJeKran(folgeNeu, anzahl).map((e, i) => ({ wochen: kraene[i]?.wochen ?? 0, etappen: folgeNeu.length ? e : [] })));
  const schieben = (i: number, um: number) => { const f = [...etappen]; [f[i], f[i + um]] = [f[i + um], f[i]]; setFolge(f); neuVerteilen(kraene.length, f); };
  const attributSetzen = (a: Partial<AttributWahl>) => { setAttribute({ ...wahl!, ...a }); setFolge(null); setKranWahl(null); };
  const kranSetzen = (i: number, k: Partial<KranWahl>) => setKranWahl(kraene.map((x, j) => j === i ? { ...x, ...k } : x));

  async function rechnen() {
    if (!teile) return;
    const c = abbruch.current = new AbortController();
    setErgebnis(null); setFehler(""); setSchritt(3);
    try {
      const { sim: neu, bericht } = ablaufErstellen(sim, teile, { baubeginn, kraene, etappen, nacheinander, mitteZuletzt, jeEinheit });
      // ohne Vorgabe rechnet die App alle Reihenfolgen und nimmt die mit dem frühesten Bauende; die Etappen halten die Ablaufregeln in der Folge
      const vorschau = await aktualisierenRechnen(neu, mitTragfolge, c.signal);
      if (vorschau && !c.signal.aborted) setErgebnis({ bericht, vorschau });
    } catch (e) { if (!c.signal.aborted) setFehler(e instanceof Error ? e.message : String(e)); }
  }
  const zurueck = () => { abbruch.current?.abort(); setFehler(""); setSchritt(schritt === 3 ? 2 : 1); };

  const attributZeile = (titel: string, art: keyof AttributWahl, leer: string) => (<>
    <span>{titel}</span>
    <select aria-label={titel} value={wahl![art]} style={feld} onChange={e => attributSetzen({ [art]: e.target.value })}>
      <option value="">{leer}</option>
      {erkannt!.angebot[art].length > 0 && <optgroup label="Vorschlag">{erkannt!.angebot[art].map(a => <option key={a.key} value={a.key}>{optionText(a)}</option>)}</optgroup>}
      {psets.map(([pset, l]) => <optgroup key={pset} label={pset}>{l.map(a => <option key={a.key} value={a.key} disabled={a.leer}>{a.text}</option>)}</optgroup>)}
    </select></>);

  const geschaetzt = (zweck: string) => ergebnis ? [...new Set(ergebnis.bericht.geschaetzt.filter(g => g.zweck === zweck).map(g => g.kuerzel))] : [];
  const bewehrung = geschaetzt("bewehrung"), flaechen = [...new Set([...geschaetzt("schalung"), ...geschaetzt("flaeche")])];
  const bez = (k: string) => (ergebnis && bezeichnungFuerKuerzel(ergebnis.vorschau.neu.stammdaten!, k)) || k;

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div role="dialog" aria-label="Bauablauf aus Modell erstellen" style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: "min(560px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}>
        <div style={{ padding: "12px 16px 8px", display: "flex", alignItems: "flex-start", gap: 8 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "var(--tc-text)" }}>Bauablauf aus Modell erstellen</div>
            <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>Schritt {schritt} von 3: {["Das steht im Modell", "Baubeginn und Kräne", "Ergebnis"][schritt - 1]}</div>
          </div>
          <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} onClick={onSchliessen} title="Schliessen">✕</button>
        </div>
        <div style={{ padding: "4px 16px 12px", fontSize: 12, color: "var(--tc-text-2)", lineHeight: 1.5, overflowY: "auto", display: "grid", gap: 10 }}>
          {fehler && <div role="alert" style={gelb}>Das hat nicht geklappt: {fehler}</div>}

          {schritt === 1 && !bauteile && !fehler && <div role="status">Bauteile werden gelesen … {Math.round(anteil * 100)} %</div>}
          {schritt === 1 && bauteile?.length === 0 && <div role="alert" style={gelb}>Im 3D-Viewer sind keine Bauteile dieser Modelle geladen. Warte, bis das Modell sichtbar ist, und öffne das Fenster nochmals.</div>}
          {schritt === 1 && teile && !!bauteile?.length && <>
            <div style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 12px" }}>
              <b>{n(bauteile.length, "Bauteil", "Bauteile")}</b><span>{arten.map(([k, x]) => `${x} ${k ? bezKurz[k] ?? k : "nicht erkannt"}`).join(", ")}</span>
              <b>{n(etappen.length, "Etappe", "Etappen")}</b><span>{kurz(etappen) || `${etappeLeer ? `«${etappeLeer.replace("||", " › ")}» ist im Modell leer.` : "Keine gefunden."} Der Ablauf wird nur nach Geschossen gegliedert.`}</span>
              <b>{n(teile.geschosse.length, "Geschoss", "Geschosse")}</b><span>{kurz(teile.geschosse) || "Keine gefunden. Ohne Geschosse weiss die App nicht, was zuerst kommt."}</span>
            </div>
            {einheiten > 0 && <div role="radiogroup" aria-label="Ein Task je" style={{ display: "grid", gap: 4 }}><b>Ein Task je</b>
              {([[false, [etappen.length && "Etappe", teile.geschosse.length && "Geschoss", "Bauteilart"].filter(Boolean).join(", ").replace(/, (?=[^,]*$)/, " und "), "Übersichtlich, für die Planung über alles"],
                [true, "Betonageeinheit", "Jeder Guss mit eigenen Terminen, für die Wochenplanung"]] as const).map(([w, titel, wozu]) => <label key={titel} style={{ display: "flex", gap: 6, alignItems: "flex-start", cursor: "pointer" }}>
                <input type="radio" name="taskJe" checked={jeEinheit === w} style={{ margin: "2px 0 0" }} onChange={() => setJeEinheit(w)} />
                <span>{titel} <span style={{ color: "var(--tc-text-3)" }}>({n(anzahlTasks(teile, w), "Task", "Tasks")}). {wozu}.</span></span></label>)}</div>}
            {teile.nachLage > 0 && <div style={{ fontSize: 11, color: "var(--tc-text-3)" }}>{n(teile.nachLage, "fehlende Angabe", "fehlende Angaben")} zu Etappe oder Geschoss hat die App aus der Lage im Modell ergänzt.</div>}
            {zuViele && <div role="alert" style={gelb}>Das Attribut für {zuViele} hat {zuViele === "Etappe" ? teile.etappen.length : teile.geschosse.length} verschiedene Werte und gliedert den Ablauf nicht. Wähle unter «Anpassen» ein anderes.</div>}
            {arten.some(([k]) => !k) && <div style={gelb}>Bauteile ohne erkannte Art bekommen eine feste Dauer. Wähle unter «Anpassen» das Attribut, das die Bauteilart nennt.</div>}
            <div>
              <button className="tc-btn-ghost" aria-expanded={anpassen} style={{ fontSize: 11, padding: "2px 6px" }} onClick={() => setAnpassen(!anpassen)}>{anpassen ? "▾" : "▸"} Stimmt nicht? Anpassen</button>
              {anpassen && <div style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 12px", alignItems: "center", paddingTop: 6 }}>
                {attributZeile("Etappe steht in", "etappe", "keine Etappen")}
                {attributZeile("Geschoss steht in", "geschoss", "aus der Höhe der Decken")}
                {attributZeile("Bauteilart steht in", "art", "aus Name und IFC-Klasse")}
                {attributZeile("Betonageeinheit steht in", "einheit", "keine Betonageeinheiten")}
              </div>}
            </div>
          </>}

          {schritt === 2 && <>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}><b>Baubeginn</b>
              <input type="date" value={baubeginn} style={feld} onChange={e => setBaubeginn(e.target.value)} />
              {ersterTag && ersterTag !== baubeginn && <span style={{ fontSize: 11, color: "var(--tc-text-3)" }}>erster Arbeitstag {datum(ersterTag)}</span>}</label>
            {etappen.length > 1 && <div>
              <b>Reihenfolge der Etappen</b>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                {etappen.map((e, i) => <span key={e} style={{ display: "inline-flex", alignItems: "center", gap: 2, border: "1px solid var(--tc-border-light)", padding: "2px 4px 2px 8px" }}>{i + 1}. {e}
                  <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "0 4px" }} disabled={i === 0} aria-label={`${e} früher`} onClick={() => schieben(i, -1)}>←</button>
                  <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "0 4px" }} disabled={i === etappen.length - 1} aria-label={`${e} später`} onClick={() => schieben(i, 1)}>→</button></span>)}
              </div>
              <label style={{ display: "flex", gap: 6, alignItems: "flex-start", marginTop: 6, cursor: "pointer" }}><input type="checkbox" checked={nacheinander} style={{ margin: "2px 0 0" }} onChange={e => setNacheinander(e.target.checked)} />
                <span>Unter demselben Kran beginnt die nächste Etappe erst, wenn die Bodenplatte der vorherigen fertig ist</span></label>
            </div>}
            <div>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}><b>Anzahl Kräne</b>
                <select value={kraene.length} style={feld} onChange={e => neuVerteilen(Number(e.target.value))}>{[0, 1, 2, 3, 4].map(x => <option key={x} value={x}>{x}</option>)}</select></label>
              {kraene.map((k, i) => <div key={i} style={{ border: "1px solid var(--tc-border-light)", padding: "8px 10px", marginTop: 6, display: "grid", gap: 6 }}>
                <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}><b>Kran {i + 1}</b> steht
                  <input type="number" min={0} max={200} value={k.wochen} aria-label={`Kran ${i + 1}: Wochen nach Baubeginn`} style={{ ...feld, width: 56 }} onChange={e => kranSetzen(i, { wochen: Math.min(200, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
                  Wochen nach Baubeginn</label>
                {etappen.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px" }}>baut {etappen.map(e => <label key={e} style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                  <input type="checkbox" checked={k.etappen.includes(e)} onChange={() => kranSetzen(i, { etappen: k.etappen.includes(e) ? k.etappen.filter(x => x !== e) : etappen.filter(x => x === e || k.etappen.includes(x)) })} />{e}</label>)}</div>}
              </div>)}
              {kraene.length > 1 && etappen.some(e => kraene.filter(k => k.etappen.includes(e)).length > 1) && <div style={{ fontSize: 11, color: "var(--tc-text-3)", marginTop: 6 }}>
                Gemeinsam gebaut: {etappen.filter(e => kraene.filter(k => k.etappen.includes(e)).length > 1).join(", ")}</div>}
              {gemeinsam.length > 0 && <label style={{ display: "flex", gap: 6, alignItems: "flex-start", marginTop: 6, cursor: "pointer" }}><input type="checkbox" checked={mitteZuletzt} style={{ margin: "2px 0 0" }} onChange={e => setMitteZuletzt(e.target.checked)} />
                <span>Je Geschoss die Decke von {gemeinsam.map(g => g.etappe).join(", ")} erst, wenn die Decken links und rechts davon fertig sind</span></label>}
              {ohneKran.length > 0 && <div style={{ ...gelb, marginTop: 6 }}>Ohne Kran: {ohneKran.join(", ")}. Hake die Etappe bei einem Kran an.</div>}
            </div>
          </>}

          {schritt === 3 && !ergebnis && !fehler && <div role="status">Der Bauablauf wird gerechnet …</div>}
          {schritt === 3 && ergebnis && (() => { const { bericht, vorschau } = ergebnis; return <>
            <div style={{ fontSize: 14, color: "var(--tc-text)" }}><b>{datum(bericht.start)} bis {datum(vorschau.nachher)}</b>, {n(bericht.tasks, "Task", "Tasks")} mit {n(bericht.bauteile, "Bauteil", "Bauteilen")}</div>
            {sim.tasks.length > 0 && (() => { const g = anzahlGemeldet(sim.tasks); return <div role="alert" style={gelb}>«Übernehmen» ersetzt die bisherigen {n(sim.tasks.length, "Zeile", "Zeilen")} im Gantt samt Kränen, Personal und Regeln{g.bauteile + g.tasks > 0 ? ". Auch der gemeldete Baufortschritt geht verloren" : ""}. «Rückgängig» holt alles zurück.</div>; })()}
            {vorschau.ohne && <div role="alert" style={gelb}>{vorschau.ohne === "zeit" ? "Das Rechnen dauerte zu lange. Die Tasks werden erstellt, starte danach «Optimieren»." : "Die Termine lassen sich noch nicht rechnen. Prüfe nach dem Übernehmen den Tab Kalkulation."}</div>}
            <div><b>Angenommen, bitte prüfen</b>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {bewehrung.length > 0 && <li>Bewehrung steht nicht im Modell: {bewehrung.map(k => `${bezKurz[k] ?? k} ${KG_JE_M3[k] ?? 100}`).join(", ")} kg/m³ (Tab Ressourcen)</li>}
                {flaechen.length > 0 && <li>Schalung oder Fläche aus dem Volumen geschätzt: {flaechen.map(bez).join(", ")}</li>}
                {(vorschau.neu.kraene ?? []).some(k => k.personal?.length) && <li>Personal je Kran: {vorschau.neu.kraene![0].personal!.map(p => `${p.personen} ${p.unternehmer}`).join(", ")} (Tab Ressourcen)</li>}
                {!sim.kalender?.feiertage.length && <li>Schweizer Feiertage im Kalender eingetragen</li>}
                {!sim.stammdaten?.gewerke.length && <li>Leistungswerte aus der Vorlage «Rohbau» (Tab Ressourcen)</li>}
                {bericht.ohneMenge > 0 && <li>{n(bericht.ohneMenge, "Bauteil", "Bauteile")} ohne Volumen im Modell zählen mit 0 m³</li>}
              </ul></div>
          </>; })()}
        </div>
        <div style={{ borderTop: "1px solid var(--tc-border-light)", padding: "10px 16px 12px", background: "#f5f9ff", display: "flex", gap: 6, justifyContent: "flex-end" }}>
          {schritt > 1 && <button className="tc-btn-secondary" style={{ marginRight: "auto" }} onClick={zurueck}>Zurück</button>}
          <button className="tc-btn-secondary" onClick={onSchliessen}>Abbrechen</button>
          {schritt === 1 && <button className="tc-btn-primary" disabled={!teile?.teile.length || !!zuViele} onClick={() => setSchritt(2)}>Weiter</button>}
          {schritt === 2 && <button className="tc-btn-primary" disabled={!beginnGueltig || ohneKran.length > 0} onClick={rechnen}>Berechnen</button>}
          {schritt === 3 && <button className="tc-btn-primary" disabled={!ergebnis} onClick={() => onUebernehmen(ergebnis!.vorschau.neu)}>Übernehmen</button>}
        </div>
      </div>
    </div>
  );
}

/** Bauteilarten in einem Wort */
const bezKurz: Record<string, string> = { ERD: "Aushub", KANAL: "Kanalisation", MB: "Magerbeton", FU: "Fundamente", FOL: "Folien", BPL: "Bodenplatten", WB: "Wände", SB: "Stützen", ES: "Elementstützen", EM: "Elemente", MW: "Mauerwerk",
  BR: "Brüstungen", UZ: "Unterzüge", LS: "Lichtschächte", "DÄMV": "Dämmung Wände", "DÄMH": "Dämmung", DB: "Decken" };
