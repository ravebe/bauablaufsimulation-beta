import { useState, useEffect, useRef } from "react";
import type { SimModell, SimProjekt, Task } from "../types";
import { normalisiereAufArbeitstage } from "../types";
import type { Zeiteinheit } from "./zeitHelpers";
import { benoetigteZeiteinheit, feinerAls, rundeZeitenAufEinheit, ZEITEINHEIT_LABEL } from "./zeitHelpers";
import { darfBearbeiten as darfSimBearbeiten, type Person } from "../zugriff";
import type { ApiInstance } from "../hooks/useApi";
import GanttImport from "./GanttImport";
import AutoVerknuepfung from "./AutoVerknuepfung";
import AttributTaskErzeugung from "./AttributTaskErzeugung";
import SimKebabMenu from "./SimKebabMenu";
import ModellVersionen from "./ModellVersionen";
import type { VersionsWechsel } from "./ModellVersionen";
import ModellwechselDialog from "./ModellwechselDialog";
import { useModellwechsel } from "../hooks/useModellwechsel";
import { stelleVersionUm, wendeUmstellungAn } from "./modellVersionHelpers";
import { mitAusschlussTask, ausschluesseUmstellen } from "./ausschlussHelpers";
import { gleicheGanttAb } from "./ganttAbgleich";
import IfcImportDialog from "./IfcImportDialog";
import type { IfcImportUebernahme } from "./IfcImportDialog";
import { enthaeltBauablauf } from "./ifcImport";
import { ladeTcDateiEnde, tcExplorer } from "../hooks/tcDateien";
import { mitTimeout } from "../hooks/mitTimeout";
import { auswahlAusBaum } from "./modellAuswahlListe";
import { zeigeNurModelle, ladbareModelle } from "./modelleAnzeigen";
import type { TcExplorerEintrag } from "../hooks/tcDateien";
import ModellOrdnerBaum from "./ModellOrdnerBaum";

interface Props {
  api: ApiInstance | null;
  ready: boolean;
  /** Cloud-Daten noch nicht da — leere Liste heisst dann "wird geladen", nicht "keine Simulationen" */
  laedt?: boolean;
  // Dialoge in App.tsx, geöffnet aus dem ⋮ der Simulationskarte
  onKalender?: (simId: string) => void;
  onIfcExport?: (simId: string) => void;
  onVerlauf?: (simId: string) => void;
  /** zum Tab Taskmanager, dort «Bauablauf aus Modell erstellen» */ onZuTaskmanager?: () => void;
  sims: SimProjekt[];
  setSims: React.Dispatch<React.SetStateAction<SimProjekt[]>>;
  aktivId: string | null;
  setAktivId: (id: string) => void;
  /** Viewer zeigt nach einem Modellwechsel (oder dessen Rückgängig) eine andere Version */
  onModellGeladen?: () => void;
  /** Klick auf die Karte der aktiven Simulation → entfernte Bauteile erneut ausblenden */
  onAktiveAuffrischen?: () => void;
  geladeneModelle: { id: string; name: string }[];
  person: Person | null;
  /** Tab "Projekte" ist gerade sichtbar — beim Wechsel wird der Verknüpfungs-Bereich zugeklappt */
  sichtbar?: boolean;
}

export default function TabProjekte({ api, laedt, sims, setSims, aktivId, setAktivId, onAktiveAuffrischen, person, sichtbar = true, onKalender, onIfcExport, onVerlauf, onZuTaskmanager, onModellGeladen }: Props) {
  const [aufgeklappt, setAufgeklappt] = useState<string | null>(aktivId);
  // Sim-ID, deren Verknüpfungs-Aktion (Auto-Verknüpfung / Attribut-Tasks) nach Klick auf den Umschalter
  // eingeblendet ist — Klick ausserhalb oder Tab-Wechsel blendet sie wieder aus (Komponente bleibt gemountet,
  // damit Eingaben und ein laufender Vorgang erhalten bleiben).
  const [verknuepfOffen, setVerknuepfOffen] = useState<string | null>(null);
  // Sim-ID, deren "x Tasks geladen" + Auto-Verknüpfung/Attribut-Tasks per Klick auf den geladenen Gantt aufgeklappt sind
  const [ganttDetails, setGanttDetails] = useState<string | null>(null);
  const verknuepfRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!verknuepfOffen) return;
    const handler = (e: MouseEvent) => {
      if (verknuepfRef.current && !verknuepfRef.current.contains(e.target as Node)) setVerknuepfOffen(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [verknuepfOffen]);
  if (!sichtbar && verknuepfOffen) setVerknuepfOffen(null);

  // Zeiteinheit einer Simulation (⋮ der Simulationskarte): Tage / Halbtage / Uhrzeit. Beim Wechsel auf eine gröbere Einheit werden
  // vorhandene Uhrzeiten nach Rückfrage gerundet (Uhrzeit → Halbtage: auf 08/12/13/17 Uhr; → Tage: ganze Tage).
  function zeiteinheitSetzen(simId: string, neu: Zeiteinheit) {
    const s = simsRef.current.find(x => x.id === simId);
    if (!s) return;
    const alt: Zeiteinheit = s.zeiteinheit ?? "tage";
    if (neu === alt) return;
    let tasks = s.tasks;
    if (feinerAls(alt, neu)) {
      const gerundet = tasks.map(t => rundeZeitenAufEinheit(t, neu));
      const betroffen = gerundet.filter((t, i) => t.startZeit !== tasks[i].startZeit || t.endZeit !== tasks[i].endZeit).length;
      if (betroffen > 0 && !confirm(`Zeiteinheit auf «${ZEITEINHEIT_LABEL[neu]}» stellen?\n\n${betroffen} Task(s) mit Uhrzeit werden auf ${neu === "tage" ? "ganze Tage" : "halbe Tage (08/12/13/17 Uhr)"} gerundet.`)) return;
      tasks = gerundet;
    }
    setSims(prev => prev.map(x => x.id === simId ? { ...x, zeiteinheit: neu === "tage" ? undefined : neu, tasks } : x));
  }
  const [neuName, setNeuName] = useState("");
  const [zeigeNeu, setZeigeNeu] = useState(false);
  const [modellLaden, setModellLaden] = useState(false);
  const [modellMsg, setModellMsg] = useState<{ simId: string; typ: "ok" | "err"; text: string } | null>(null);
  const [modellPicker, setModellPicker] = useState<{
    simId: string;
    alle: SimModell[];
    ausgewaehlt: Set<string>;
    // Ordnerbaum aus dem TC-Explorer; null = nicht erhalten → flache Liste aus viewer.getModels()
    baum: { rootId: string; eintraege: TcExplorerEintrag[]; unvollstaendig: boolean } | null;
    hinweis?: string;
  } | null>(null);
  const [kopierDialog, setKopierDialog] = useState<{
    simId: string; name: string; tasks: boolean; kalkulation: boolean; mengenWerte: boolean; kraene: boolean; modelle: boolean; stammdaten: boolean; kalender: boolean; basisplan: boolean; ist: boolean;
  } | null>(null);
  // modelId → in TC verfügbare, aber noch nicht geladene Versions-ID (neue Revision abgelegt)
  const [neueVersionen, setNeueVersionen] = useState<Record<string, string>>({});
  const [updateDialog, setUpdateDialog] = useState<{ simId: string; modellId: string; modellName: string; neueVersionId: string; bezeichnung: VersionsWechsel } | null>(null);
  const [reparaturLaeuft, setReparaturLaeuft] = useState(false);
  const [importAngebot, setImportAngebot] = useState<{ simId: string; modell: SimModell } | null>(null);
  // Immer aktueller Stand für das Polling-Interval unten — verhindert, dass dessen Closure einen
  // veralteten sims-Stand aus dem Render beim Effekt-Setup festhält (Intervall wird bewusst NICHT
  // bei jeder sims-Änderung neu gestartet, siehe exhaustive-deps-Kommentar dort).
  const simsRef = useRef(sims);
  useEffect(() => { simsRef.current = sims; }, [sims]);

  // Vergleicht die in TC aktuell verfügbare Versions-ID jedes zugewiesenen Modells mit der
  // gepinnten Version in der Simulation — bei Abweichung (neue Revision abgelegt) wird das
  // NICHT automatisch geladen, sondern nur für den "Aktualisieren"-Button vorgemerkt.
  async function pruefeNeueVersionen(sim: SimProjekt) {
    if (!api || sim.modelle.length === 0) return;
    try {
      const alle = await api.viewer.getModels();
      const byId = new Map(alle.map(m => [m.id, m]));
      setNeueVersionen(prev => {
        const next = { ...prev };
        for (const m of sim.modelle) {
          const aktuell = byId.get(m.id);
          if (aktuell?.versionId && m.versionId && aktuell.versionId !== m.versionId) {
            next[m.id] = aktuell.versionId;
          } else {
            delete next[m.id];
          }
        }
        return next;
      });
    } catch { /* ignore */ }
  }

  // Solange eine Simulationskarte offen ist, regelmäßig auf neue Modell-Revisionen prüfen
  useEffect(() => {
    if (!aufgeklappt || !api) return;
    const iv = setInterval(() => {
      const sim = simsRef.current.find(s => s.id === aufgeklappt);
      if (sim) pruefeNeueVersionen(sim);
    }, 60000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aufgeklappt, api]);

  async function modellAktualisieren() {
    if (!updateDialog) return;
    const { simId, modellId, neueVersionId, bezeichnung } = updateDialog;
    setUpdateDialog(null);
    await modellwechsel.starten({ simId, modellId, zielVersionId: neueVersionId, ...bezeichnung });
  }

  // Wechsel der Modellversion: rechnen, Bericht zeigen, übernehmen (ModellwechselDialog.tsx)
  const modellwechsel = useModellwechsel({
    api, sims, setSims, onModellGeladen, sichtbareSimIds: [aktivId, aufgeklappt],
    melden: (simId, typ, text) => setModellMsg({ simId, typ, text }),
    onUebernommen: z => setNeueVersionen(prev => { const next = { ...prev }; delete next[z.modellId]; return next; }),
  });

  /** Reparatur nach einem früheren Wechsel ohne Übertragung: die Zuordnungen stammen aus quelleVersionId, die Simulation bleibt auf
   *  ihrer aktiven Version. Nicht gefundene Bauteile bleiben hier stehen, damit man es mit einer anderen Version nochmals versuchen kann. */
  async function zuordnungenReparieren(simId: string, modellId: string, quelleVersionId: string) {
    const sim = simsRef.current.find(s => s.id === simId);
    const zielVersionId = sim?.modelle.find(m => m.id === modellId)?.versionId;
    if (!api || !sim || !zielVersionId) return;
    setReparaturLaeuft(true);
    try {
      const u = await stelleVersionUm(api, modellId, quelleVersionId, zielVersionId, mitAusschlussTask(sim), text => setModellMsg({ simId, typ: "ok", text: `⟳ ${text}` }));
      setSims(prev => prev.map(s => s.id === simId ? {
        ...s,
        tasks: wendeUmstellungAn(s.tasks, u.mapping),
        ausgeschlossen: ausschluesseUmstellen(s.ausgeschlossen, u.mapping),
      } : s));
      setModellMsg({ simId, typ: "ok", text: `Zuordnungen repariert — ${u.umgestellt} Bauteil-Zuordnung(en) übertragen`
        + (u.nichtGefunden ? `, ${u.nichtGefunden} in dieser Version nicht vorhanden (unverändert gelassen)` : "") });
    } catch (e) {
      // Viewer wieder auf die gepinnte Version zurück
      try { await api.viewer.toggleModelVersion({ id: modellId, versionId: zielVersionId }, true, false); } catch { /* ignore */ }
      setModellMsg({ simId, typ: "err", text: `Reparatur fehlgeschlagen: ${e instanceof Error ? e.message : String(e)} — die Simulation ist unverändert.` });
    } finally {
      setReparaturLaeuft(false);
    }
  }

  async function toggleAufgeklappt(id: string) {
    const warOffen = aufgeklappt === id;
    const neuerStatus = warOffen ? null : id;
    setAufgeklappt(neuerStatus);

    // Nur laden wenn Sim NEU geöffnet wird (nicht beim Schließen)
    if (!warOffen && neuerStatus && api) {
      const sim = sims.find(s => s.id === id);
      if (sim && sim.modelle.length > 0) {
        pruefeNeueVersionen(sim);
        if (id === aktivId) { await modelleZeigen(id, sim.modelle); return; }
        const valid = sim.modelle.filter(m =>
          m.id && !m.id.startsWith('model-') && m.id !== 'undefined'
        );
        if (valid.length === 0) return;
        setModellMsg({ simId: id, typ: "ok", text: `⟳ ${valid.length} Modelle werden geladen…` });
        for (const m of valid) {
          try {
            await api.viewer.toggleModelVersion({ id: m.id, versionId: m.versionId }, true, false);
          } catch (e) {
            setModellMsg({ simId: id, typ: "err", text: `Fehler: ${e instanceof Error ? e.message : String(e)}` });
            return;
          }
        }
        setModellMsg(prev => prev?.text.startsWith("⟳") ? null : prev);
      }
    }
  }

  function neuErstellen() {
    if (!neuName.trim()) return;
    const sim: SimProjekt = {
      id: crypto.randomUUID(),
      name: neuName.trim(),
      erstelltAm: new Date().toISOString(),
      erstellerId: person?.ids[0],
      erstellerEmail: person?.email ?? undefined,
      tasks: [],
      modelle: [],
    };
    setSims(prev => [sim, ...prev]);
    setAktivId(sim.id);
    setAufgeklappt(sim.id);
    setNeuName("");
    setZeigeNeu(false);
  }

  // Modellauswahl öffnen: sofort die Liste aus dem Viewer, die Ordnerstruktur aus dem Explorer kommt nach (bei Projekten mit
  // vielen Ordnern dauert das). Hat der Benutzer dann schon etwas angehakt, bleibt die Liste, damit nichts unter der Maus wegspringt.
  const auswahlNr = useRef(0);
  async function modelleUebernehmen(simId: string) {
    setModellMsg(null);
    if (!api) { setModellMsg({ simId, typ: "err", text: "TC API nicht verbunden" }); return; }
    setModellLaden(true);
    const nr = ++auswahlNr.current;
    const simModelle = sims.find(s => s.id === simId)?.modelle ?? [];
    const vorauswahl = new Set<string>(simModelle.map(m => m.id));
    // zugewiesene Modelle, die nicht (mehr) vorkommen, bleiben abwählbar
    const mitZugewiesenen = (alle: SimModell[]) => [...alle, ...simModelle.filter(m => !alle.some(a => a.id === m.id))];

    const viewerListe = mitTimeout(api.viewer.getModels(), 15000, "Modell-Liste").then(alle => alle.map((m, i): SimModell => ({
      id: m.id || (m as { modelId?: string }).modelId || `model-${i}`,
      name: m.name || (m as { fileName?: string }).fileName || m.id || `Modell ${i + 1}`,
      versionId: m.versionId,
    }))).catch((e): SimModell[] => { console.warn("[Modelle] Liste aus dem Viewer nicht geladen:", e instanceof Error ? e.message : e); return []; });
    const explorer = tcExplorer(api).catch(e => { console.warn("[Modelle] Explorer nicht geladen:", e instanceof Error ? e.message : e); return null; });

    let listeGezeigt = false, fertig = false;
    void viewerListe.then(alle => {
      if (!alle.length || fertig || nr !== auswahlNr.current) return;
      listeGezeigt = true;
      setModellPicker({ simId, alle: mitZugewiesenen(alle), ausgewaehlt: vorauswahl, baum: null, hinweis: "Ordnerstruktur wird geladen…" });
      setModellLaden(false);
    });

    const baum = await explorer;
    const ausViewer = baum && !baum.unvollstaendig ? [] : await viewerListe;
    if (nr !== auswahlNr.current) return;
    fertig = true;
    setModellLaden(false);
    if (!baum) {
      if (listeGezeigt) setModellPicker(prev => prev?.simId === simId ? { ...prev, hinweis: "Ordnerstruktur nicht verfügbar. Liste der Modelle aus dem Viewer." } : prev);
      else setModellMsg({ simId, typ: "err", text: "Modelle konnten nicht geladen werden. Bitte nochmals versuchen." });
      return;
    }
    const { alle, eintraege } = auswahlAusBaum(baum, ausViewer, simModelle);
    const neu = { simId, alle, ausgewaehlt: vorauswahl, baum: { ...baum, eintraege },
      hinweis: baum.unvollstaendig ? "Nicht alle Ordner konnten gelesen werden. Modelle ohne bekannten Ordner stehen zuunterst." : undefined };
    if (!listeGezeigt) { setModellPicker(neu); return; }
    // geschlossen → nicht wieder öffnen; schon etwas angehakt → Liste behalten, nur Ordnerpfade ergänzen
    setModellPicker(prev => prev?.simId !== simId ? prev
      : prev.ausgewaehlt === vorauswahl ? neu
      : { ...prev, alle: prev.alle.map(m => ({ ...m, pfad: alle.find(a => a.id === m.id)?.pfad ?? m.pfad })), hinweis: undefined });
  }

  // Ausgewählte Modelle aus Picker speichern
  async function modellPickerSpeichern() {
    if (!modellPicker) return;
    const bisherModelle = new Map((sims.find(s => s.id === modellPicker.simId)?.modelle ?? []).map(m => [m.id, m]));
    // bereits zugewiesene Modelle behalten gepinnte Version, GUID-Map und 4D-Stand — nur Name/Pfad aktualisieren
    const ausgewaehlt = modellPicker.alle.filter(m => modellPicker.ausgewaehlt.has(m.id)).map(m => {
      const alt = bisherModelle.get(m.id);
      return alt ? { ...alt, name: m.name, pfad: m.pfad ?? alt.pfad } : m;
    });
    if (ausgewaehlt.length === 0) {
      setModellMsg({ simId: modellPicker.simId, typ: "err", text: "Mindestens 1 Modell auswählen" });
      return;
    }
    const bisher = new Set(bisherModelle.keys());
    setSims(prev => prev.map(s =>
      s.id === modellPicker.simId ? { ...s, modelle: ausgewaehlt } : s
    ));
    const { simId } = modellPicker;
    setModellMsg({ simId, typ: "ok", text: `${ausgewaehlt.length} Modelle gespeichert` });
    setModellPicker(null);
    // Der Viewer gehört der aktiven Simulation: dort sofort nur noch ihre Modelle zeigen
    if (simId === aktivId) await modelleZeigen(simId, ausgewaehlt, true);
    await pruefeAufBauablauf(simId, ausgewaehlt.filter(m => !bisher.has(m.id)));
  }

  /** Im 3D-Viewer nur die Modelle dieser Simulation zeigen, alle anderen entladen */
  async function modelleZeigen(simId: string, modelle: SimModell[], zoomen = false) {
    if (!api || ladbareModelle(modelle).length === 0) return;
    setModellMsg({ simId, typ: "ok", text: "⟳ Modelle werden geladen…" });
    try {
      await zeigeNurModelle(api, modelle, { zoomen });
      setModellMsg(prev => prev?.text.startsWith("⟳") ? null : prev);
    } catch (e) {
      setModellMsg({ simId, typ: "err", text: `Modelle im 3D-Viewer: ${e instanceof Error ? e.message : String(e)}` });
    }
    onModellGeladen?.();
  }

  /** Neu hinzugefügte IFC-Modelle auf einen hinterlegten Bauablauf prüfen (nur das Dateiende laden —
   *  dort liegen die vom IFC-4D-Export angehängten Daten) und ggf. die Übernahme anbieten. */
  async function pruefeAufBauablauf(simId: string, neu: SimModell[]) {
    if (!api) return;
    for (const m of neu.filter(x => /\.ifc$/i.test(x.name))) {
      try {
        setModellMsg(prev => prev?.typ === "err" ? prev : { simId, typ: "ok", text: `⟳ Prüfe ${m.name} auf hinterlegten Bauablauf…` });
        if (enthaeltBauablauf(await ladeTcDateiEnde(api, m.id, m.versionId))) { setImportAngebot({ simId, modell: m }); break; }
      } catch { /* Prüfung ist optional — ohne Zugriff einfach kein Angebot */ }
    }
    setModellMsg(prev => prev?.text.startsWith("⟳ Prüfe") ? { simId, typ: "ok", text: `${neu.length} Modell(e) hinzugefügt` } : prev);
  }

  function bauablaufUebernehmen(simId: string, modellName: string, u: IfcImportUebernahme) {
    setSims(prev => prev.map(s => {
      if (s.id !== simId) return s;
      // Kräne über den Namen mit bestehenden zusammenführen
      const kraene = [...(s.kraene ?? [])];
      const kranMap = new Map<string, string>();
      for (const k of u.kraene) {
        const vorhanden = kraene.find(x => x.name === k.name);
        if (vorhanden) kranMap.set(k.id, vorhanden.id); else { kraene.push(k); kranMap.set(k.id, k.id); }
      }
      const tasks = u.tasks.map(t => t.kraene ? { ...t, kraene: t.kraene.map(id => kranMap.get(id) ?? id) } : t);
      const kalenderLeer = !s.kalender || (s.kalender.feiertage.length === 0 && (s.kalender.ferien ?? []).length === 0);
      return {
        ...s, tasks, kraene,
        // IFC mit Halbtagen/Uhrzeiten → Zeiteinheit feiner stellen
        ...(feinerAls(benoetigteZeiteinheit(tasks), s.zeiteinheit ?? "tage") ? { zeiteinheit: benoetigteZeiteinheit(tasks) } : {}),
        kalender: kalenderLeer && u.kalender ? u.kalender : s.kalender,
        ganttImport: { dateiname: `${modellName} (IFC)`, version: (s.ganttImport?.version ?? 0) + 1 },
        autoVerknuepft: true,
      };
    }));
    setModellMsg({ simId, typ: "ok", text: `Bauablauf übernommen — ${u.bericht.tasks} Tasks, ${u.bericht.bauteile} Bauteile zugeordnet`
      + (u.bericht.nichtGefunden ? `, ${u.bericht.nichtGefunden} Bauteile im Modell nicht gefunden` : "") });
    setImportAngebot(null);
  }

  function modellToggle(id: string) {
    if (!modellPicker) return;
    const neu = new Set(modellPicker.ausgewaehlt);
    if (neu.has(id)) neu.delete(id); else neu.add(id);
    setModellPicker({ ...modellPicker, ausgewaehlt: neu });
  }

  function simKopieren() {
    if (!kopierDialog) return;
    const orig = sims.find(s => s.id === kopierDialog.simId);
    if (!orig) return;

    let tasks: Task[] = [];
    if (kopierDialog.tasks) {
      tasks = structuredClone(orig.tasks);
      if (!kopierDialog.kalkulation) {
        for (const t of tasks) {
          delete t.bauteilKuerzel; delete t.kranbereich;
          delete t.mengen; delete t.mengenQuelle; delete t.mengenInfo; delete t.mengenObjekte;
        }
      } else if (!kopierDialog.mengenWerte) {
        // Bauteil-Kürzel/Kranbereich bleiben erhalten, aber Mengen-Werte (berechnet + manuell
        // gesetzt) NICHT — die Kopie berechnet sie über "Mengen aus Bauteilen berechnen" neu.
        for (const t of tasks) {
          delete t.mengen; delete t.mengenQuelle; delete t.mengenInfo; delete t.mengenObjekte;
        }
      }
      // Kräne unabhängig von der Kalkulation-Zuordnung: ohne mitkopierte Kran-Stammdaten (unten)
      // wären Task.kraene-IDs Verweise ins Leere, darum hier separat entfernt.
      if (!kopierDialog.kraene) {
        for (const t of tasks) delete t.kraene;
      }
      if (!kopierDialog.ist) for (const t of tasks) delete t.ist;
    }

    const kopie: SimProjekt = {
      id: crypto.randomUUID(),
      name: kopierDialog.name.trim() || `${orig.name} (Kopie)`,
      erstelltAm: new Date().toISOString(),
      erstellerId: person?.ids[0],
      erstellerEmail: person?.email ?? undefined,
      tasks,
      ganttImport: kopierDialog.tasks ? orig.ganttImport : undefined,
      modelle: kopierDialog.modelle ? structuredClone(orig.modelle) : [],
      kalender: kopierDialog.kalender && orig.kalender ? structuredClone(orig.kalender) : undefined,
      stammdaten: kopierDialog.stammdaten && orig.stammdaten ? structuredClone(orig.stammdaten) : undefined,
      mengenModellStand: kopierDialog.tasks && kopierDialog.kalkulation && kopierDialog.mengenWerte && kopierDialog.modelle ? orig.mengenModellStand : undefined,
      kraene: kopierDialog.kraene && orig.kraene ? structuredClone(orig.kraene) : undefined,
      zeitraster: kopierDialog.kraene ? orig.zeitraster : undefined,
      basisplan: kopierDialog.tasks && kopierDialog.basisplan && orig.basisplan ? structuredClone(orig.basisplan) : undefined,
    };
    setSims(prev => [kopie, ...prev]);
    setAktivId(kopie.id);
    void modelleZeigen(kopie.id, kopie.modelle);
    setAufgeklappt(kopie.id);
    setKopierDialog(null);
  }

  function loeschen(simId: string) {
    if (!confirm("Simulation wirklich löschen?")) return;
    setSims(prev => prev.filter(s => s.id !== simId));
    if (aktivId === simId) {
      const rest = sims.filter(s => s.id !== simId);
      if (rest.length > 0) {
        setAktivId(rest[0].id);
        void modelleZeigen(rest[0].id, rest[0].modelle);
      }
    }
  }

  const fmt = (iso: string) => {
    try { return new Date(iso).toLocaleDateString("de-DE"); } catch { return iso; }
  };

  // Aktive Simulation zuoberst, Reihenfolge der übrigen bleibt erhalten
  const angezeigteSims = [...sims].sort((a, b) => {
    if (a.id === aktivId) return -1;
    if (b.id === aktivId) return 1;
    return 0;
  });

  return (
    <div className="tc-setup-content">

      {/* Header */}
      <div style={{ display: "flex", justifyContent: "flex-start", alignItems: "center", margin: "0 10px 10px" }}>
        <button className="tc-btn-primary" style={{ padding: "4px 12px", fontSize: 10 }}
          onClick={() => setZeigeNeu(v => !v)}>
          + Neu
        </button>
      </div>

      {/* Neue Simulation */}
      {zeigeNeu && (
        <div className="sim-neu-form">
          <input
            className="tc-input"
            placeholder="Name der Simulation…"
            value={neuName}
            onChange={e => setNeuName(e.target.value)}
            onKeyDown={e => e.key === "Enter" && neuErstellen()}
            autoFocus
          />
          <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
            <button className="tc-btn-primary" style={{ flex: 1 }} onClick={neuErstellen}>Erstellen</button>
            <button className="tc-btn-secondary" onClick={() => { setZeigeNeu(false); setNeuName(""); }}>Abbrechen</button>
          </div>
        </div>
      )}

      {/* Leer */}
      {sims.length === 0 && !zeigeNeu && laedt && (
        <div className="tc-empty">
          <div className="tc-empty-title">⟳ Simulationen werden geladen…</div>
        </div>
      )}
      {sims.length === 0 && !zeigeNeu && !laedt && (
        <div className="tc-empty">
          <div className="tc-empty-icon">📊</div>
          <div className="tc-empty-title">Keine Simulationen</div>
          <div className="tc-empty-sub">Klicke + Neu um zu starten</div>
        </div>
      )}

      {/* Sim Liste */}
      {angezeigteSims.map(sim => {
        const offen = aufgeklappt === sim.id;
        const istAktiv = aktivId === sim.id;
        // Personen mit "edit" haben dieselben Rechte wie der Ersteller — Regeln in zugriff.ts
        const darfBearbeiten = darfSimBearbeiten(sim, person);

        return (
          <div key={sim.id} className={`sim-card ${istAktiv ? "aktiv" : ""}`}>

            {/* Sim Header */}
            <div className="sim-card-header" onClick={() => { toggleAufgeklappt(sim.id); if (istAktiv) onAktiveAuffrischen?.(); }}
              title={istAktiv ? "Klicken: auf-/zuklappen und aus der Simulation entfernte Bauteile erneut ausblenden" : undefined}>
              <div className="sim-card-left">
                <span style={{ flexShrink: 0 }}>
                  {/* Gantt-Symbol */}
                  <svg viewBox="0 0 20 20" width="20" height="20" fill="#2d7dbd">
                    <rect x="1" y="3" width="2.5" height="2.5" rx="0.4"/><rect x="5" y="3" width="8" height="2.5" rx="0.4"/>
                    <rect x="1" y="7.5" width="2.5" height="2.5" rx="0.4"/><rect x="8" y="7.5" width="9" height="2.5" rx="0.4"/>
                    <rect x="1" y="12" width="2.5" height="2.5" rx="0.4"/><rect x="6" y="12" width="6" height="2.5" rx="0.4"/>
                    <rect x="1" y="16.5" width="2.5" height="2.5" rx="0.4"/><rect x="11" y="16.5" width="8" height="2.5" rx="0.4"/>
                  </svg>
                </span>
                <div className="sim-card-name-wrap">
                  <div className="sim-card-name">{sim.name}</div>
                  <div className="sim-card-meta">
                    {fmt(sim.erstelltAm)} · {sim.tasks.length} Tasks
                    {sim.modelle.length > 0 && ` · ${sim.modelle.length} Modell${sim.modelle.length > 1 ? "e" : ""}`}
                  </div>
                </div>
              </div>
              <div className="sim-card-right">
                {istAktiv && <span className="sim-aktiv-badge">Aktiv</span>}
                {offen && (
                  <SimKebabMenu
                    sim={sim}
                    api={api}
                    darfBearbeiten={darfBearbeiten}
                    onKopieren={() => setKopierDialog({ simId: sim.id, name: `${sim.name} (Kopie)`, tasks: true, kalkulation: true, mengenWerte: true, kraene: true, modelle: true, stammdaten: true, kalender: true, basisplan: false, ist: false })}
                    onUmbenennen={(neuerName: string) => setSims(prev => prev.map(s => s.id === sim.id ? { ...s, name: neuerName } : s))}
                    onLoeschen={() => loeschen(sim.id)}
                    onKalender={onKalender && (() => onKalender(sim.id))}
                    onZeiteinheit={darfBearbeiten ? (e => zeiteinheitSetzen(sim.id, e)) : undefined}
                    onIfcExport={onIfcExport && (() => onIfcExport(sim.id))}
                    onVerlauf={onVerlauf && (() => onVerlauf(sim.id))}
                  />
                )}
                <span className="sim-chevron">{offen ? "▲" : "▼"}</span>
              </div>
            </div>

            {/* Sim Body */}
            {offen && (() => {
              return (
              <div className="sim-card-body">
                {!istAktiv && (
                  <button className="tc-btn-primary" style={{ width: "100%", marginBottom: 8 }}
                    onClick={async () => {
                      setAktivId(sim.id);
                      await modelleZeigen(sim.id, sim.modelle);
                      if (sim.modelle.length > 0) pruefeNeueVersionen(sim);
                    }}>
                    ✓ Als aktive Simulation setzen
                  </button>
                )}

                {/* Gantt — Ersteller oder Personen mit Bearbeitungs-Zugriff können importieren; Gantt-Vorlage/Export liegen im ⋮-Menü der Karte */}
                {darfBearbeiten && (
                <>
                <div className="tc-section-label" style={{ marginBottom: 4 }}>Gantt</div>
                <GanttImport
                  onImport={(neueTasks, dateiname, extras) => {
                    // Bisherige Tasks zuordnen: Bauteil-Verknüpfungen, IDs und Kalkulationsdaten bleiben erhalten
                    // Importierte Termine auf Arbeitstage bringen (Start auf Arbeitstag, Wochenenden/Feiertage/Ferien aus der Dauer geschnitten)
                    const bisher = simsRef.current.find(s => s.id === sim.id);
                    // Feiertage/Ferien aus der Datei (MS Project): leerer Kalender → übernehmen, sonst nach Rückfrage ergänzen
                    let kalender = bisher?.kalender;
                    const dateiKal = extras?.kalender;
                    let kalenderMeldung = "";
                    if (dateiKal && (dateiKal.feiertage.length || (dateiKal.ferien ?? []).length)) {
                      const leer = !kalender || (kalender.feiertage.length === 0 && (kalender.ferien ?? []).length === 0);
                      const n = `${dateiKal.feiertage.length} Feiertag(e) und ${(dateiKal.ferien ?? []).length} Ferienzeitraum/-zeiträume`;
                      if (leer) { kalender = { ...(kalender ?? { feiertage: [] }), feiertage: dateiKal.feiertage, ferien: dateiKal.ferien }; kalenderMeldung = `${n} aus der Datei in den Kalender übernommen.`; }
                      else if (confirm(`Die Datei enthält ${n}.\n\nOK = zum bestehenden Kalender der Simulation hinzufügen (gleiche Tage werden nicht doppelt eingetragen)\nAbbrechen = bisherigen Kalender unverändert lassen`)) {
                        const k = kalender!;
                        const tage = new Set(k.feiertage.map(f => f.datum));
                        const zeitr = new Set((k.ferien ?? []).map(f => `${f.von}|${f.bis}`));
                        kalender = { ...k,
                          feiertage: [...k.feiertage, ...dateiKal.feiertage.filter(f => !tage.has(f.datum))].sort((a, b) => a.datum.localeCompare(b.datum)),
                          ferien: [...(k.ferien ?? []), ...(dateiKal.ferien ?? []).filter(f => !zeitr.has(`${f.von}|${f.bis}`))].sort((a, b) => a.von.localeCompare(b.von)) };
                        kalenderMeldung = `${n} aus der Datei zum Kalender hinzugefügt.`;
                      }
                    }
                    const norm = normalisiereAufArbeitstage(neueTasks, kalender);
                    const ab = gleicheGanttAb(bisher?.tasks ?? [], norm.tasks);
                    // Halbtage/Uhrzeiten in der Datei → Zeiteinheit automatisch feiner stellen (wie MS Project)
                    const alteEinheit: Zeiteinheit = bisher?.zeiteinheit ?? "tage";
                    const noetig = benoetigteZeiteinheit(norm.tasks);
                    const neueEinheit = feinerAls(noetig, alteEinheit) ? noetig : null;
                    const meldungen: string[] = [];
                    if (ab.bauteileUebernommen > 0 || ab.wegfallend.bauteile > 0) {
                      meldungen.push(`${ab.bauteileUebernommen} Bauteil-Verknüpfungen übernommen (${ab.zugeordnet} Tasks wiedererkannt)`
                        + (ab.wegfallend.bauteile > 0 ? ` — ${ab.wegfallend.tasks} bisherige Task(s) nicht mehr in der Datei, deren ${ab.wegfallend.bauteile} Bauteile stehen jetzt unter „Noch nicht verknüpft“` : ""));
                    }
                    if (norm.geaendert > 0) meldungen.push(`${norm.geaendert} Task(s) lagen ganz oder teilweise auf Wochenenden, Feiertagen oder Ferien und wurden auf Arbeitstage verschoben (Start auf den nächsten Arbeitstag, freie Tage zählen nicht zur Dauer). Für Wochenendarbeit im Kalender-Dialog den Schalter ausschalten.`);
                    if (kalenderMeldung) meldungen.push(kalenderMeldung);
                    if (neueEinheit) meldungen.push(`Die Datei enthält ${neueEinheit === "halbtage" ? "halbe Tage" : "Uhrzeiten"} — Zeiteinheit automatisch auf «${ZEITEINHEIT_LABEL[neueEinheit]}» gestellt (⋮ der Simulationskarte).`);
                    if (meldungen.length) setModellMsg({ simId: sim.id, typ: ab.wegfallend.bauteile > 0 ? "err" : "ok", text: meldungen.join(" · ") });
                    setSims(prev => prev.map(s => s.id === sim.id ? {
                      ...s, tasks: ab.tasks,
                      ...(neueEinheit ? { zeiteinheit: neueEinheit } : {}),
                      ...(kalender !== s.kalender ? { kalender } : {}),
                      autoVerknuepft: ab.bauteileUebernommen > 0 ? s.autoVerknuepft : false,
                      ganttImport: { dateiname, version: (s.ganttImport?.version ?? 0) + 1 },
                    } : s));
                  }}
                  taskCount={sim.tasks.length}
                  ganttInfo={sim.ganttImport}
                  detailsOffen={ganttDetails === sim.id}
                  onInfoKlick={() => setGanttDetails(g => g === sim.id ? null : sim.id)}
                />

                {istAktiv && onZuTaskmanager && sim.modelle.length > 0 && sim.tasks.length === 0 && (
                  <button className="tc-btn-primary" style={{ width: "100%", marginTop: 6 }} title="Ohne Gantt: Tasks, Mengen, Kräne und Regeln aus dem Modell, im Tab Taskmanager" onClick={onZuTaskmanager}>Kein Gantt? Aus Modell erstellen</button>
                )}
                {sim.modelle.length > 0 && (() => {
                  const offen = verknuepfOffen === sim.id;
                  return (
                // ohne importierten Gantt immer sichtbar (Attribut-Tasks), sonst nur nach Klick auf den Gantt — nur
                // ausgeblendet, damit Eingaben und laufende Vorgänge erhalten bleiben
                <div ref={offen ? verknuepfRef : undefined} style={{ display: !sim.ganttImport || ganttDetails === sim.id ? undefined : "none" }}>
                  <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                    {([
                      { modus: "auto" as const, label: "🔗 Auto-Verknüpfung", disabled: !sim.ganttImport,
                        hinweis: sim.autoVerknuepft
                          ? "Die Auto-Verknüpfung wurde bereits ausgeführt. Erneutes Ausführen kann bestehende Bauteil-Zuweisungen überschreiben."
                          : null },
                      { modus: "attribut" as const, label: "🏷️ Attribut-Tasks", disabled: false,
                        hinweis: sim.attributTasksErzeugt
                          ? "Attribut-Tasks wurden bereits erzeugt. Erneutes Erzeugen aktualisiert diese Tasks; nicht mehr vorkommende Kombinationen werden entfernt."
                          : null },
                    ]).map(({ modus, label, disabled, hinweis }) => {
                      const aktiv = offen && (sim.verknuepfungsModus ?? "auto") === modus;
                      return (
                        <button key={modus} disabled={disabled} title={hinweis ?? undefined}
                          onClick={() => {
                            if (aktiv) { setVerknuepfOffen(null); return; }
                            setSims(prev => prev.map(s => s.id === sim.id && (s.verknuepfungsModus ?? "auto") !== modus ? { ...s, verknuepfungsModus: modus } : s)); // unverändert → kein Rückgängig-Schritt
                            setVerknuepfOffen(sim.id);
                          }}
                          style={{
                            flex: 1, padding: "3px 6px", fontSize: 10, fontFamily: "inherit",
                            cursor: disabled ? "not-allowed" : "pointer",
                            background: disabled ? "#f3f4f6" : aktiv ? "#e3f0fb" : "#fff",
                            color: disabled ? "#aaa" : aktiv ? "#1f639c" : "#555",
                            border: `1px solid ${disabled ? "#e4e7ea" : aktiv ? "#8fc0e8" : "#d4dce4"}`, borderRadius: 3,
                            display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                          }}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {offen && (() => {
                    const hinweis = (sim.verknuepfungsModus ?? "auto") === "auto"
                      ? (sim.autoVerknuepft ? "Die Auto-Verknüpfung wurde bereits ausgeführt — erneutes Ausführen kann bestehende Bauteil-Zuweisungen überschreiben." : null)
                      : (sim.attributTasksErzeugt ? "Attribut-Tasks wurden bereits erzeugt — erneutes Erzeugen aktualisiert diese Tasks." : null);
                    return hinweis ? (
                      <div style={{ marginTop: 6, fontSize: 10, color: "#9A3412", background: "#FFE8CC", border: "1px solid #F8C58C", padding: "4px 6px" }}>
                        {hinweis}
                      </div>
                    ) : null;
                  })()}
                  <div style={{ display: offen ? "block" : "none" }}>

                {(sim.verknuepfungsModus ?? "auto") === "auto" && !sim.ganttImport && sim.modelle.length > 0 && (
                  <div className="alert info" style={{ marginTop: 6 }}>
                    ℹ Bitte zuerst einen Gantt-Zeitplan importieren, oder mit "Attribut-Tasks" weiterarbeiten.
                  </div>
                )}

                {(sim.verknuepfungsModus ?? "auto") === "auto" && !!sim.ganttImport && sim.tasks.length > 0 && sim.modelle.length > 0 && (
                  <AutoVerknuepfung
                    api={api}
                    sim={sim}
                    onUpdate={tasks => setSims(prev =>
                      prev.map(s => s.id === sim.id ? { ...s, tasks, autoVerknuepft: true } : s)
                    )}
                    done={sim.autoVerknuepft}
                  />
                )}

                {sim.verknuepfungsModus === "attribut" && sim.modelle.length > 0 && (
                  <AttributTaskErzeugung
                    api={api}
                    sim={sim}
                    onUpdate={(tasks, konfig) => setSims(prev =>
                      prev.map(s => s.id === sim.id ? { ...s, tasks, attributTasksErzeugt: true, attributKonfig: konfig } : s)
                    )}
                    done={sim.attributTasksErzeugt}
                  />
                )}
                  </div>
                </div>
                  );
                })()}

                <div className="tc-divider" />
                </>
                )}

                {/* Modelle — Liste immer sichtbar, Auswahl nur für Ersteller */}
                <div className="tc-section-label" style={{ marginBottom: 6 }}>
                  Modelle{sim.modelle.length > 0 ? ` (${sim.modelle.length})` : ""}
                </div>

                {sim.modelle.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    {sim.modelle.map(m => {
                      const neueVersion = neueVersionen[m.id];
                      return (
                      <div key={m.id} className="modell-row">
                        <svg viewBox="0 0 24 24" width="18" height="18" style={{ flexShrink: 0 }}>
                          <path d="M12 2L2 7v10l10 5 10-5V7L12 2z" fill="none" stroke="#2d7dbd" strokeWidth="1.5"/>
                          <path d="M12 22V12M2 7l10 5 10-5" fill="none" stroke="#2d7dbd" strokeWidth="1.2"/>
                        </svg>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="modell-name" title={m.pfad?.length ? `${m.pfad.join(" › ")} › ${m.name}` : m.name}>{m.name}</div>
                        </div>
                        {/* neueVersion (aus dem 60-s-Abgleich mit dem Viewer) lädt die Versionsliste neu */}
                        <ModellVersionen api={api} modell={m} darfBearbeiten={darfBearbeiten} beschaeftigt={reparaturLaeuft || !!modellwechsel.wechsel}
                          neuLadenBei={neueVersion}
                          onAktualisieren={(ziel, bezeichnung) => setUpdateDialog({ simId: sim.id, modellId: m.id, modellName: m.name, neueVersionId: ziel, bezeichnung })}
                          onWechseln={(ziel, bezeichnung) => modellwechsel.starten({ simId: sim.id, modellId: m.id, zielVersionId: ziel, ...bezeichnung })}
                          onReparieren={quelle => zuordnungenReparieren(sim.id, m.id, quelle)} />
                      </div>
                      );
                    })}
                  </div>
                )}

                {darfBearbeiten && (
                <>
                <button
                  className="tc-btn-secondary"
                  style={{ width: "100%" }}
                  disabled={modellLaden}
                  onClick={e => { e.stopPropagation(); modelleUebernehmen(sim.id); }}
                >
                  {modellLaden ? "⟳ Lade Modelle…" : "⟳ Modelle auswählen…"}
                </button>

                {modellPicker?.simId === sim.id && (
                  <div style={{ marginTop: 8, border: "1px solid var(--tc-border)", borderRadius: 6, overflow: "hidden" }} onClick={e => e.stopPropagation()}>
                    <div style={{ padding: "6px 8px", background: "var(--tc-bg-2)", borderBottom: "1px solid var(--tc-border)", fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between" }}>
                      <span>{modellPicker.ausgewaehlt.size > 0 ? `Modelle (${modellPicker.ausgewaehlt.size})` : "Modelle auswählen"}</span>
                      <button style={{ background: "none", border: "none", cursor: "pointer", fontSize: 12, color: "var(--tc-text-3)" }} onClick={() => setModellPicker(null)}>✕</button>
                    </div>
                    {modellPicker.hinweis && (
                      <div style={{ padding: "4px 8px", fontSize: 11, color: "var(--tc-text-3)", borderBottom: "0.5px solid var(--tc-border)" }}>{modellPicker.hinweis}</div>
                    )}
                    <div style={{ maxHeight: 280, overflowY: "auto" }}>
                      {modellPicker.baum ? (
                        modellPicker.alle.length === 0
                          ? <div style={{ padding: 8, fontSize: 12, color: "var(--tc-text-3)" }}>Keine Modelle im Projekt gefunden.</div>
                          : <ModellOrdnerBaum rootId={modellPicker.baum.rootId} eintraege={modellPicker.baum.eintraege}
                              ausgewaehlt={modellPicker.ausgewaehlt} onToggle={modellToggle} />
                      ) : modellPicker.alle.map(m => (
                        <label key={m.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", cursor: "pointer", fontSize: 12, borderBottom: "0.5px solid var(--tc-border)" }}>
                          <input type="checkbox" className="modell-check"
                            checked={modellPicker.ausgewaehlt.has(m.id)}
                            onChange={() => modellToggle(m.id)}
                          />
                          <span style={{ color: "var(--tc-text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                        </label>
                      ))}
                    </div>
                    <div style={{ padding: 6, display: "flex", gap: 4 }}>
                      {/* blau nur, wenn die Auswahl von den zugewiesenen Modellen abweicht */}
                      <button className={modellPicker.ausgewaehlt.size !== sim.modelle.length || sim.modelle.some(m => !modellPicker.ausgewaehlt.has(m.id)) ? "tc-btn-primary" : "tc-btn-secondary"} style={{ flex: 1 }} onClick={modellPickerSpeichern}>
                        Speichern ({modellPicker.ausgewaehlt.size})
                      </button>
                      <button className="tc-btn-secondary" onClick={() => setModellPicker(null)}>Abbrechen</button>
                    </div>
                  </div>
                )}
                </>
                )}

                {modellMsg?.simId === sim.id && (
                  <div className={`alert ${modellMsg.typ}`} style={{ marginTop: 6 }}>
                    {modellMsg.typ === "err" && "! "}{modellMsg.text}
                  </div>
                )}
              </div>
              );
            })()}
          </div>
        );
      })}

      {kopierDialog && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setKopierDialog(null)}>
          <div style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: 420, maxWidth: "92vw", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--tc-border-light)" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--tc-text)" }}>Simulation kopieren</div>
              <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} onClick={() => setKopierDialog(null)}>✕</button>
            </div>
            <div style={{ padding: "16px 18px" }}>
              <div style={{ fontSize: 9, fontWeight: 600, color: "var(--tc-text-3)", letterSpacing: ".5px", marginBottom: 6 }}>NAME DER KOPIE</div>
              <input className="tc-input" style={{ width: "100%", marginBottom: 16, boxSizing: "border-box" }}
                value={kopierDialog.name} autoFocus
                onChange={e => setKopierDialog({ ...kopierDialog, name: e.target.value })}
                onKeyDown={e => e.key === "Enter" && simKopieren()} />

              <div style={{ fontSize: 9, fontWeight: 600, color: "var(--tc-text-3)", letterSpacing: ".5px", marginBottom: 8 }}>ZU KOPIERENDE INHALTE</div>
              {([
                { key: "tasks", label: "Bauablauf (Tasks, Termine, Struktur)", indent: 0, disabled: false },
                { key: "kalkulation", label: "Leistungsposition & Kranbereich (Kalkulation-Zuordnung)", indent: 1, disabled: !kopierDialog.tasks },
                { key: "mengenWerte", label: "Berechnete & manuelle Mengen-Werte je Task", indent: 2, disabled: !kopierDialog.tasks || !kopierDialog.kalkulation },
                ...(sims.find(s => s.id === kopierDialog.simId)?.basisplan ? [{ key: "basisplan", label: "Gemerkter Plan", indent: 1, disabled: !kopierDialog.tasks } as const] : []),
                ...(sims.find(s => s.id === kopierDialog.simId)?.tasks.some(t => t.ist) ? [{ key: "ist", label: "Baufortschritt (Fertigmeldungen)", indent: 1, disabled: !kopierDialog.tasks } as const] : []),
                { key: "kraene", label: "Kräne (Stammdaten, Verfügbarkeit & Zuweisung je Task)", indent: 0, disabled: false },
                { key: "modelle", label: "Zugewiesene Modelle", indent: 0, disabled: false },
                { key: "stammdaten", label: "Stammdaten (Ressourcen)", indent: 0, disabled: false },
                { key: "kalender", label: "Kalender (Arbeitstage/Feiertage/Ferien)", indent: 0, disabled: false },
              ] as const).map(opt => (
                <label key={opt.key} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 0",
                  paddingLeft: opt.indent * 20, fontSize: 12,
                  cursor: opt.disabled ? "default" : "pointer", opacity: opt.disabled ? 0.4 : 1 }}>
                  <input type="checkbox" disabled={opt.disabled}
                    checked={opt.disabled ? false : kopierDialog[opt.key]}
                    onChange={e => setKopierDialog({ ...kopierDialog, [opt.key]: e.target.checked })} />
                  {opt.label}
                </label>
              ))}

              <div style={{ display: "flex", gap: 6, marginTop: 18 }}>
                <button className="tc-btn-primary" style={{ flex: 1 }} onClick={simKopieren}>Kopieren</button>
                <button className="tc-btn-secondary" onClick={() => setKopierDialog(null)}>Abbrechen</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {importAngebot && (() => {
        const sim = sims.find(s => s.id === importAngebot.simId);
        return sim ? (
          <IfcImportDialog api={api} sim={sim} modell={importAngebot.modell}
            onUebernehmen={u => bauablaufUebernehmen(sim.id, importAngebot.modell.name, u)}
            onClose={() => setImportAngebot(null)} />
        ) : null;
      })()}

      {modellwechsel.wechsel && <ModellwechselDialog w={modellwechsel.wechsel} onAbbrechen={modellwechsel.abbrechen} onNochmals={modellwechsel.nochmals}
        onWeiter={modellwechsel.weiter} onUebernehmen={modellwechsel.uebernehmen} onZeigen={modellwechsel.zeigen} />}

      {updateDialog && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setUpdateDialog(null)}>
          <div style={{ background: "#fff", borderRadius: 8, overflow: "hidden", width: 420, maxWidth: "92vw", boxShadow: "0 8px 30px rgba(0,0,0,.25)", fontFamily: "var(--tc-font)" }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", borderBottom: "1px solid var(--tc-border-light)" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--tc-text)" }}>Neue Modellversion verfügbar</div>
              <button className="tc-btn-ghost" style={{ fontSize: 14, padding: "2px 8px" }} onClick={() => setUpdateDialog(null)}>✕</button>
            </div>
            <div style={{ padding: "16px 18px" }}>
              <div style={{ fontSize: 12, color: "var(--tc-text-2)", lineHeight: 1.5, marginBottom: 16 }}>
                Für <strong>{updateDialog.modellName}</strong> wurde in Trimble Connect eine neue Revision abgelegt.
                Die App lädt sie, findet die Bauteile der Tasks über die IFC-GUIDs wieder und zeigt zuerst einen Bericht:
                neue und entfallene Bauteile, geänderte Mengen und Kosten. Erst mit «Übernehmen» ändert sich die Simulation.
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button className="tc-btn-primary" style={{ flex: 1 }} onClick={modellAktualisieren}>Fortfahren</button>
                <button className="tc-btn-secondary" onClick={() => setUpdateDialog(null)}>Abbrechen</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
