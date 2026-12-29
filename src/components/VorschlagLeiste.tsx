// VorschlagLeiste.tsx — Zeile über der Task-Liste: was den Bauablauf bremst und wie viele Tage es ausmacht (vorschlaege.ts). Rechnet nach
// einer Änderung kurz verzögert im Hintergrund. Es wird nichts geändert: Die Knöpfe öffnen die Vorschau von «Auslastung optimieren»,
// «Bauablauf erstellen» oder wählen den Task. «Ausblenden» gilt für genau diesen Vorschlag; ändert er sich, erscheint er wieder.
import { useEffect, useMemo, useRef, useState } from "react";
import type { SimProjekt, Task } from "../types";
import { lsGetJson, lsSet } from "../hooks/lokalSpeicher";
import { lageLueckenhaft } from "./tragfolge";
import type { Tragfolge } from "./tragfolge";
import type { OptimierReihenfolge } from "./auslastungOptimieren";
import { RICHTWERT_PERSONEN_PRO_KRAN } from "./kranHelpers";
import { fmtZahl } from "./zahlFormat";
import { REIHENFOLGE_LABEL, sofortVorschlaege, ueberRichtwert, zeitVorschlaege } from "./vorschlaege";
import type { PersonalVorschlag, ZeitVorschlaege } from "./vorschlaege";

const WARTEN_MS = 2500; // erst rechnen, wenn eine Weile nichts mehr geändert wurde
const LAGE_MS = 20000, LAGE_VERSUCHE = 3; // fehlt die Lage vieler Bauteile, lädt das Modell vielleicht noch: so oft nochmals fragen

interface Props {
  sim: SimProjekt;
  /** wechselt mit dem im Viewer geladenen Modell (Lage der Bauteile) */ modellStand?: number;
  /** Mengen fehlerfrei, Optimieren möglich */ bereit: boolean;
  /** Tab verdeckt oder ein Dialog offen: nicht rechnen */ pause: boolean;
  /** Simulation samt Vorgängern aus der Lage im Modell — dieselbe, mit der die Vorschau rechnet */
  mitTragfolge: (sim: SimProjekt) => Promise<{ basis: SimProjekt; tragfolge: Tragfolge | null }>;
  onReihenfolge: (r: OptimierReihenfolge) => void;
  onPersonal: (p: PersonalVorschlag) => void;
  onVorbereiten: () => void;
  /** Task wählen und die Bauteile im Modell markieren */ onTask: (id: string, guids: string[]) => void;
}
interface Stand { sim: SimProjekt; modellStand?: number; zeit: ZeitVorschlaege; tragfolge: Tragfolge | null; versuch: number }

const datum = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const tage = (n: number) => `${n} Tag${n === 1 ? "" : "e"}`;
const ausKey = (simId: string) => `bauablauf_vorschlaege_aus_${simId}`;

export default function VorschlagLeiste({ sim, modellStand, bereit, pause, mitTragfolge, onReihenfolge, onPersonal, onVorbereiten, onTask }: Props) {
  const [offen, setOffen] = useState(false);
  const [stand, setStand] = useState<Stand | null>(null);
  const [fehler, setFehler] = useState<SimProjekt | null>(null);
  const [trotzdem, setTrotzdem] = useState<SimProjekt | null>(null); // langsame Simulation, von Hand gestartet
  const [aus, setAus] = useState<string[]>(() => lsGetJson<string[]>(ausKey(sim.id), []));
  const grundlagen = useMemo(() => sofortVorschlaege(sim), [sim]);
  const aktuell = stand && stand.sim === sim && stand.modellStand === modellStand ? stand : null;
  const geduldig = trotzdem === sim;
  const noetig = bereit && !pause && fehler !== sim && (!aktuell || (!!aktuell.zeit.angehalten && geduldig));
  const tragfolgeRef = useRef(mitTragfolge);
  useEffect(() => { tragfolgeRef.current = mitTragfolge; });

  useEffect(() => {
    if (!noetig) return;
    const abbruch = new AbortController();
    const start = setTimeout(async () => {
      try {
        const { basis, tragfolge } = await tragfolgeRef.current(sim);
        if (abbruch.signal.aborted) return;
        const zeit = await zeitVorschlaege(sim, basis, abbruch.signal, !geduldig);
        if (zeit && !abbruch.signal.aborted) setStand({ sim, modellStand, zeit, tragfolge, versuch: 0 });
      } catch (e) {
        console.warn("[Vorschläge] nicht berechenbar", e);
        if (!abbruch.signal.aborted) setFehler(sim);
      }
    }, geduldig ? 0 : WARTEN_MS);
    return () => { clearTimeout(start); abbruch.abort(); };
  }, [noetig, sim, modellStand, geduldig]);

  const nachfragen = !!aktuell && !pause && !noetig && aktuell.versuch < LAGE_VERSUCHE && (!aktuell.tragfolge || lageLueckenhaft(aktuell.tragfolge));
  useEffect(() => {
    if (!nachfragen || !aktuell) return;
    const abbruch = new AbortController();
    const start = setTimeout(async () => {
      try {
        const { basis, tragfolge } = await tragfolgeRef.current(aktuell.sim);
        if (abbruch.signal.aborted) return;
        const neu = tragfolge && tragfolge !== aktuell.tragfolge ? await zeitVorschlaege(aktuell.sim, basis, abbruch.signal, !geduldig) : aktuell.zeit;
        if (neu && !abbruch.signal.aborted) setStand({ ...aktuell, zeit: neu, tragfolge, versuch: aktuell.versuch + 1 });
      } catch (e) { console.warn("[Vorschläge] Lage der Bauteile nicht lesbar", e); }
    }, LAGE_MS);
    return () => { clearTimeout(start); abbruch.abort(); };
  }, [nachfragen, aktuell, geduldig]);

  const zeit = aktuell?.zeit;
  const eintraege: { id: string; titel: string; wirkung?: string; tage?: number; text: React.ReactNode; knopf: React.ReactNode }[] = [];
  const knopf = (label: string, onClick: () => void) => <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 10px" }} onClick={onClick}>{label}</button>;
  if (zeit?.reihenfolge) {
    const r = zeit.reihenfolge;
    eintraege.push({ id: `reihenfolge|${r.reihenfolge}|${r.ende}`, titel: `Neu optimieren mit «${REIHENFOLGE_LABEL[r.reihenfolge]}»`, wirkung: `${tage(r.tage)} früher`, tage: r.tage,
      text: <>Bauende {datum(r.ende)} statt {datum(zeit.heute)}{r.auslastung == null ? "" : `, Auslastung ${fmtZahl(Math.round(r.auslastung * 100))} %`}.</>,
      knopf: knopf("Vorschau", () => onReihenfolge(r.reihenfolge)) });
  }
  if (zeit?.personal) {
    const p = zeit.personal;
    eintraege.push({ id: `personal|${p.unternehmer}|${p.mehr}|${p.ende}`, titel: `Engpass: ${p.unternehmer}`, wirkung: `${zeit.reihenfolge ? "nochmals " : ""}${tage(p.tage)} früher`, tage: p.tage,
      text: <>Mit {p.mehr} Person{p.mehr === 1 ? "" : "en"} mehr je Kran (eine Kolonne): Bauende {datum(p.ende)}, gerechnet mit «{REIHENFOLGE_LABEL[p.reihenfolge]}».
        {ueberRichtwert(p) && <> Achtung: {p.proKran} Personen unter einem Kran, der Richtwert ist {RICHTWERT_PERSONEN_PRO_KRAN}.</>}</>,
      knopf: knopf("Vorschau", () => onPersonal(p)) });
  }
  if (grundlagen.length) eintraege.push({ id: `grundlagen|${grundlagen.map(g => g.text).join("|")}`, titel: "Grundlagen", wirkung: "prüfen",
    text: <>{grundlagen.map(g => <div key={g.id}>{g.text}.</div>)}Termine und Kosten hängen davon ab.</>, knopf: knopf("Beheben …", onVorbereiten) });
  // Je Task die Decke, die am spätesten fertig wird
  const zuFrueh = new Map<string, { task: Task; decke: Task; guids: string[] }>();
  for (const p of aktuell?.tragfolge?.zuFrueh ?? []) {
    const task = sim.tasks.find(t => t.id === p.task), decke = sim.tasks.find(t => t.id === p.decke);
    if (task && decke && (zuFrueh.get(p.task)?.decke.end ?? "") < decke.end) zuFrueh.set(p.task, { task, decke, guids: p.guids ?? task.objektGuids });
  }
  const ohneDecke = [...zuFrueh.values()].sort((a, b) => a.task.start.localeCompare(b.task.start));
  if (ohneDecke.length) eintraege.push({ id: `ohneDecke|${ohneDecke.map(v => v.task.id).sort().join("|")}`, titel: "Beginnt vor der Decke darunter", wirkung: "prüfen",
    text: <>Diese Wände oder Stützen beginnen, bevor die Decke oder Bodenplatte fertig ist, auf der sie im Modell stehen. «Auslastung optimieren» lässt sie warten. «Zeigen» markiert sie und ihre Decke im Modell.
      {ohneDecke.slice(0, 5).map(({ task: t, decke, guids }) => <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
        <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.name}>{t.name}</span>
          <span style={{ color: "var(--tc-text-3)" }}>{guids.length} von {t.objektGuids.length} Bauteilen, ab {datum(t.start)}. «{decke.name}» ist erst am {datum(decke.end)} fertig.</span></span>
        {knopf("Zeigen", () => onTask(t.id, [...guids, ...decke.objektGuids]))}</div>)}
      {ohneDecke.length > 5 && <div style={{ marginTop: 3 }}>… und {ohneDecke.length - 5} weitere</div>}</>, knopf: null });
  const verstreut = (aktuell?.tragfolge?.verstreut ?? []).flatMap(v => { const task = sim.tasks.find(t => t.id === v.id); return task ? [{ task, ausserhalb: v.ausserhalb }] : []; });
  if (verstreut.length) eintraege.push({ id: `verstreut|${verstreut.map(v => v.task.id).sort().join("|")}`, titel: "Task über mehrere Geschosse", wirkung: "prüfen",
    text: <>Ein Teil der Bauteile liegt in einem anderen Geschoss als der Rest. Vermutlich steht im Modell das falsche Geschoss. Ist es Absicht (z.B. Treppenhaus), blende den Hinweis aus.
      {verstreut.slice(0, 5).map(({ task: t, ausserhalb }) => <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
        <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.name}>{t.name}</span>
          <span style={{ color: "var(--tc-text-3)" }}>{ausserhalb} von {t.objektGuids.length} Bauteilen</span></span>
        {knopf("Zeigen", () => onTask(t.id, t.objektGuids))}</div>)}
      {verstreut.length > 5 && <div style={{ marginTop: 3 }}>… und {verstreut.length - 5} weitere</div>}</>, knopf: null });

  if (aktuell && aktuell.versuch >= LAGE_VERSUCHE && (!aktuell.tragfolge || lageLueckenhaft(aktuell.tragfolge))) { const l = aktuell.tragfolge?.ohneLage;
    eintraege.push({ id: "lage", titel: "Lage im Modell", wirkung: "prüfen", knopf: null,
      text: <>{l ? `Bei ${l.fehlt} von ${l.von} Bauteilen` : "Bei allen Bauteilen"} ist die Lage nicht bekannt. Lade alle Modelle dieser Simulation im Viewer, sonst prüft die App nicht, ob Decken, Stützen und Wände in der richtigen Reihenfolge kommen.</> }); }

  const sichtbar = eintraege.filter(e => !aus.includes(e.id)), versteckt = eintraege.length - sichtbar.length;
  const setzeAus = (liste: string[]) => { setAus(liste); lsSet(ausKey(sim.id), JSON.stringify(liste)); };
  const frueher = sichtbar.reduce((s, e) => s + (e.tage ?? 0), 0);
  const rechnet = noetig;
  if (!eintraege.length && !zeit?.angehalten) return null; // nichts zu melden: kein Platz verbrauchen

  const orange = "#b45309", gruen = "#1e7a45";
  return (
    <div style={{ margin: "0 10px 6px", border: "1px solid var(--tc-border)", background: "#fff", fontSize: 12, fontFamily: "var(--tc-font)" }}>
      <button aria-expanded={offen} onClick={() => setOffen(o => !o)}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "0 8px", width: "100%", padding: "6px 10px", border: "none", background: "#f5f9ff", cursor: "pointer", textAlign: "left", fontFamily: "inherit", fontSize: 12 }}>
        <b style={{ color: "var(--tc-text)" }}>{sichtbar.length === 0 ? "Vorschläge" : `${sichtbar.length} ${sichtbar.length === 1 ? "Vorschlag" : "Vorschläge"}`}</b>
        <span role="status" style={{ flex: 1, color: frueher ? gruen : "var(--tc-text-3)" }}>
          {frueher ? `Bauende bis ${tage(frueher)} früher möglich` : rechnet ? "Zeitgewinn wird gerechnet …" : ""}</span>
        <span aria-hidden style={{ color: "var(--tc-text-3)" }}>{offen ? "▾" : "▸"}</span>
      </button>
      {offen && <>
        {sichtbar.map(e => (
          <div key={e.id} style={{ padding: "8px 10px", borderTop: "1px solid var(--tc-border-light)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
              <b style={{ color: "var(--tc-text)" }}>{e.titel}</b>
              <span style={{ flexShrink: 0, fontWeight: 600, color: e.tage ? gruen : orange }}>{e.wirkung}</span>
            </div>
            <div style={{ fontSize: 11, color: "var(--tc-text-2)", lineHeight: 1.5, margin: "2px 0 6px" }}>{e.text}</div>
            <div style={{ display: "flex", gap: 6 }}>{e.knopf}
              <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "2px 6px" }} onClick={() => setzeAus([...aus, e.id])}>Ausblenden</button></div>
          </div>
        ))}
        {zeit?.angehalten && <div style={{ padding: "8px 10px", borderTop: "1px solid var(--tc-border-light)", fontSize: 11, color: "var(--tc-text-2)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span style={{ flex: "1 1 180px" }}>Diese Simulation ist gross, das Rechnen dauert länger.</span>
          <button className="tc-btn-secondary" style={{ fontSize: 11, padding: "2px 10px" }} disabled={rechnet} onClick={() => setTrotzdem(sim)}>{rechnet ? "Wird gerechnet …" : "Zeitgewinn rechnen"}</button></div>}
        {versteckt > 0 && <div style={{ padding: "6px 10px", borderTop: "1px solid var(--tc-border-light)" }}>
          <button className="tc-btn-ghost" style={{ fontSize: 11, padding: "2px 6px" }} onClick={() => setzeAus(aus.filter(id => !eintraege.some(e => e.id === id)))}>{versteckt} ausgeblendet, wieder zeigen</button></div>}
      </>}
    </div>
  );
}
