// sammelAufteilen.ts — «Bauablauf erstellen»: Bauteile ohne eigene Etappe («X», «Et. X») nach ihrer Lage im Modell auf die Etappen
// verteilen. Ohne das wartet jeder solche Task auf die Decken aller Etappen darunter und alle Decken des Geschosses auf ihn — der ganze
// Bau steht je Geschoss einmal still. Reine Funktionen, nur ladeBoxen() fragt den Viewer.
import type { Task } from "../types";
import { istGruppe, vorgaengerListe, mitVorgaengern, automatischeVorgaenger } from "../types";
import type { ApiInstance } from "../hooks/useApi";
import { mitTimeout } from "../hooks/mitTimeout";
import { gruppenJeTask } from "./gruppenReihenfolge";
import { istSammelgruppe, werteSortieren } from "./gruppieren";
import { STANDARD_BEGRIFFE } from "./begriffe";
import type { AlleBegriffe } from "./begriffe";
import { istJeBauteil } from "./istStand";

/** Umschliessender Quader eines Bauteils (Meter, Modellkoordinaten): Grundriss und Höhe z1 bis z2 */
export interface Grundriss { x1: number; y1: number; x2: number; y2: number; z1: number; z2: number }

/** Beginnt das Bauteil auf der Platte (oder bündig an ihrem Rand, z.B. eine Brüstung) und steht zur Hauptsache darüber hinaus? Grundriss mit
 *  etwas Spiel, weil Brüstungen auch aussen am Rand stehen. Hoher Quader = geneigte Decke oder Treppe: was an deren Fuss beginnt, steht nicht darauf */
export function stehtDarauf(s: Grundriss, platte: Grundriss): boolean {
  const SPIEL = 0.3, x = (s.x1 + s.x2) / 2, y = (s.y1 + s.y2) / 2;
  return s.z1 >= platte.z1 + (platte.z2 - platte.z1 > 0.6 ? 0.1 : -0.05) && s.z1 <= platte.z2 + SPIEL && s.z2 - platte.z2 >= (s.z2 - s.z1) / 3
    && x >= platte.x1 - SPIEL && x <= platte.x2 + SPIEL && y >= platte.y1 - SPIEL && y <= platte.y2 + SPIEL;
}

const blaetter = (tasks: Task[]) => tasks.filter((t, i) => !t.isGroup && !istGruppe(tasks, i));

/** Sammelgruppen auf Ebene 1 mit Bauteilen, die in einer Ebene 2 (Geschoss) liegen */
export function aufteilbareGruppen(tasks: Task[], b: AlleBegriffe = STANDARD_BEGRIFFE): string[] {
  const lage = gruppenJeTask(tasks), erg = new Set<string>();
  for (const t of blaetter(tasks)) {
    const g = lage.get(t.id), e = g?.get(1);
    if (e && g?.get(2) && t.objektGuids.length && istSammelgruppe(e, b)) erg.add(e);
  }
  return [...erg];
}

/** Quader der Bauteile aus dem Viewer ("modelId:::runtimeId" → Quader). Bauteile ohne Geometrie fehlen. */
export async function ladeBoxen(api: ApiInstance, guids: string[]): Promise<Map<string, Grundriss>> {
  const jeModell = new Map<string, number[]>();
  for (const g of new Set(guids)) {
    const [modell, id] = g.split(":::");
    if (!id || !Number.isFinite(Number(id))) continue;
    const liste = jeModell.get(modell);
    if (liste) liste.push(Number(id)); else jeModell.set(modell, [Number(id)]);
  }
  const erg = new Map<string, Grundriss>();
  for (const [modell, ids] of jeModell) for (let i = 0; i < ids.length; i += 500) {
    const boxen = await mitTimeout(api.viewer.getObjectBoundingBoxes(modell, ids.slice(i, i + 500)), 30000, "Lage der Bauteile");
    for (const { id, boundingBox: b } of boxen ?? []) {
      if (!b?.min || !b.max) continue;
      const r = { x1: b.min.x, y1: b.min.y, x2: b.max.x, y2: b.max.y, z1: b.min.z, z2: b.max.z };
      if (Object.values(r).every(Number.isFinite) && r.x1 <= r.x2 && r.y1 <= r.y2) erg.set(`${modell}:::${id}`, r);
    }
  }
  return erg;
}

const mitte = (r: Grundriss) => ({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 });

/** Etappe je Bauteil der Sammelgruppen: die Decke desselben Geschosses, sonst der nächsten darunter, über deren Grundriss es liegt. Bei
 *  schräg liegenden Gebäuden überlappen sich die Rechtecke — dann (und ohne Decke) entscheiden die nächsten Bauteile. */
export function etappeNachLage(tasks: Task[], gruppen: string[], platten: string[], boxen: Map<string, Grundriss>, b: AlleBegriffe = STANDARD_BEGRIFFE): Map<string, string> {
  const lage = gruppenJeTask(tasks), alle = blaetter(tasks);
  const geschosse = werteSortieren([...new Set(alle.map(t => lage.get(t.id)?.get(2)).filter((g): g is string => !!g))], b);
  const jeGeschoss = new Map<string, { etappe: string; platte: boolean; r: Grundriss }[]>();
  for (const t of alle) {
    const etappe = lage.get(t.id)?.get(1), geschoss = lage.get(t.id)?.get(2);
    if (!etappe || !geschoss || istSammelgruppe(etappe, b)) continue;
    const liste = jeGeschoss.get(geschoss) ?? [];
    for (const g of t.objektGuids) { const r = boxen.get(g); if (r) liste.push({ etappe, platte: platten.includes(t.bauteilKuerzel ?? ""), r }); }
    jeGeschoss.set(geschoss, liste);
  }
  const erg = new Map<string, string>();
  for (const t of alle) {
    const etappe = lage.get(t.id)?.get(1), geschoss = lage.get(t.id)?.get(2);
    if (!etappe || !geschoss || !gruppen.includes(etappe)) continue;
    // eigenes Geschoss, dann abwärts — nur solche mit Bauteilen bekannter Lage
    const stufen = geschosse.slice(0, geschosse.indexOf(geschoss) + 1).reverse().map(g => jeGeschoss.get(g) ?? []).filter(l => l.length);
    if (!stufen.length) continue;
    for (const guid of t.objektGuids) {
      const r = boxen.get(guid);
      if (!r) continue;
      const m = mitte(r);
      const naechste = (liste: { etappe: string; r: Grundriss }[]) => {
        const nah = liste.map(b => { const c = mitte(b.r); return { etappe: b.etappe, d: Math.hypot(c.x - m.x, c.y - m.y) }; }).sort((a, b) => a.d - b.d).slice(0, 5);
        const stimmen = new Map<string, number>();
        for (const n of nah) stimmen.set(n.etappe, (stimmen.get(n.etappe) ?? 0) + 1 / (n.d + 0.5));
        return [...stimmen].sort((a, b) => b[1] - a[1])[0][0];
      };
      let ziel: string | undefined;
      for (const liste of stufen.slice(0, 2)) {
        const ueber = new Set(liste.filter(b => b.platte && m.x >= b.r.x1 && m.x <= b.r.x2 && m.y >= b.r.y1 && m.y <= b.r.y2).map(b => b.etappe));
        if (!ueber.size) continue;
        const moeglich = liste.filter(b => ueber.has(b.etappe)), ohnePlatten = moeglich.filter(b => !b.platte);
        ziel = ueber.size === 1 ? [...ueber][0] : naechste(ohnePlatten.length ? ohnePlatten : moeglich);
        break;
      }
      erg.set(guid, ziel ?? naechste(stufen[0]));
    }
  }
  return erg;
}

/** Tasks der Sammelgruppen je Etappe aufteilen und in deren Geschoss einordnen (fehlt es dort, wird die Gruppe angelegt). Mengen nach
 *  Anzahl Bauteile, die Summe bleibt gleich. Bauteile ohne Zuteilung bleiben im bisherigen Task, leere Gruppen fallen weg. */
export function sammelAufteilen(tasks: Task[], gruppen: string[], zuteilung: Map<string, string>, b: AlleBegriffe = STANDARD_BEGRIFFE): Task[] {
  const lage = gruppenJeTask(tasks);
  const teile: { task: Task; etappe: string; geschoss: string }[] = [];
  const ersatz = new Map<string, string[]>(); // aufgeteilter Task → IDs aller Teile
  const bleibt = new Map<string, Task>();      // Task → Rest ohne Zuteilung
  for (const t of blaetter(tasks)) {
    const gruppe = lage.get(t.id)?.get(1), geschoss = lage.get(t.id)?.get(2);
    if (!gruppe || !geschoss || !gruppen.includes(gruppe)) continue;
    const je = new Map<string, string[]>();
    for (const g of t.objektGuids) { const e = zuteilung.get(g) ?? ""; je.set(e, [...(je.get(e) ?? []), g]); }
    if (![...je.keys()].some(Boolean)) continue;
    const etappen = [...je].sort((a, b) => Number(!!a[0]) - Number(!!b[0])); // Rest zuerst: er behält die ID
    const offen: Record<string, number> = { ...t.mengen };
    const ids: string[] = [];
    etappen.forEach(([etappe, guids], i) => {
      const anteil = guids.length / t.objektGuids.length, drin = new Set(guids);
      const mengen = t.mengen && Object.fromEntries(Object.entries(t.mengen).map(([k, m]) => {
        const wert = i === etappen.length - 1 ? Math.round(offen[k] * 1e6) / 1e6 : Math.round(m * anteil * 1000) / 1000;
        offen[k] -= wert;
        return [k, wert];
      }));
      const mengenObjekte = t.mengenObjekte && Object.fromEntries(Object.entries(t.mengenObjekte).map(([k, o]) => [k, Object.fromEntries(Object.entries(o).filter(([g]) => drin.has(g)))])
        .filter(([, o]) => Object.keys(o).length));
      const ist = t.ist && istJeBauteil(t.ist, werte => Object.fromEntries(Object.entries(werte).filter(([g]) => drin.has(g))));
      const neu: Task = { ...t, id: i === 0 ? t.id : crypto.randomUUID(), objektGuids: guids, mengen, mengenObjekte, ...(ist ? { ist } : {}), optimierung: undefined, tagesArbeit: undefined,
        ...(t.berechneteDauerManuell != null ? { berechneteDauerManuell: Math.max(Math.min(1, t.berechneteDauerManuell), Math.round(t.berechneteDauerManuell * anteil)) } : {}) };
      ids.push(neu.id);
      if (!etappe) { bleibt.set(t.id, neu); return; }
      const teileRoh = b.trenner ? t.name.split(b.trenner) : [t.name], mitName = teileRoh.some(s => s.trim() === gruppe);
      neu.name = mitName ? teileRoh.map(s => s.trim() === gruppe ? s.replace(gruppe, () => etappe) : s).join(b.trenner) : `${t.name} (${etappe})`;
      if (t.extraSpalten) neu.extraSpalten = Object.fromEntries(Object.entries(t.extraSpalten).map(([k, w]) => [k, w.trim() === gruppe ? etappe : w]));
      teile.push({ task: neu, etappe, geschoss });
    });
    ersatz.set(t.id, ids);
  }
  if (!ersatz.size) return tasks;

  const reihenfolge = werteSortieren([...new Set([...lage.values()].map(g => g.get(2)).filter((g): g is string => !!g))], b);
  let erg = tasks.filter(t => !ersatz.has(t.id) || bleibt.has(t.id)).map(t => bleibt.get(t.id) ?? t);
  /** erste Zeile nach dem Block der Gruppe in Zeile i */
  const blockEnde = (i: number) => { const l = erg[i].outlineLevel ?? 1; let j = i + 1; while (j < erg.length && (erg[j].outlineLevel ?? 1) > l) j++; return j; };
  for (const { task, etappe, geschoss } of teile) {
    const e = erg.findIndex(t => t.isGroup && (t.outlineLevel ?? 1) === 1 && t.name.trim() === etappe), ende = blockEnde(e);
    const zeilen = erg.slice(e + 1, ende).map((t, i) => ({ t, i: e + 1 + i })).filter(z => z.t.isGroup && z.t.outlineLevel === 2);
    const g = zeilen.find(z => z.t.name.trim() === geschoss);
    if (g) { erg.splice(blockEnde(g.i), 0, { ...task, outlineLevel: 3 }); continue; }
    const danach = zeilen.find(z => reihenfolge.indexOf(z.t.name.trim()) > reihenfolge.indexOf(geschoss));
    erg.splice(danach?.i ?? ende, 0, { id: crypto.randomUUID(), name: geschoss, typ: "neubau", objektGuids: [], isGroup: true, outlineLevel: 2, start: task.start, end: task.end },
      { ...task, outlineLevel: 3 });
  }
  // Gruppen, die dadurch leer wurden (von unten nach oben: erst Geschoss, dann Etappe)
  const vorher = new Set(tasks.filter((t, i) => t.isGroup && (tasks[i + 1]?.outlineLevel ?? 1) > (t.outlineLevel ?? 1)).map(t => t.id));
  for (let i = erg.length - 1; i >= 0; i--) if (vorher.has(erg[i].id) && blockEnde(i) === i + 1) erg.splice(i, 1);
  // Von Hand gesetzte Vorgänger auf einen aufgeteilten Task gelten für alle Teile
  const da = new Set(erg.map(t => t.id));
  erg = erg.map(t => {
    const v = vorgaengerListe(t);
    if (!v.some(x => ersatz.has(x.id) || !da.has(x.id))) return t;
    const auto = automatischeVorgaenger(t);
    return mitVorgaengern(t, v.flatMap(x => auto.has(x.id) ? [x] : (ersatz.get(x.id) ?? [x.id]).map(id => ({ ...x, id }))).filter(x => da.has(x.id)));
  });
  return erg;
}
