// balkenSkala.ts — Skala der Balkendiagramme (CategoryBarChart): ein einzelner sehr grosser Wert drückt sonst alle andern Balken
// auf wenige Pixel. Dann endet die Achse knapp über dem grössten der übrigen Werte und der Ausreisser wird abgeschnitten gezeichnet.

/** So viel grösser als der nächste Wert muss ein Ausreisser sein */
const AUSREISSER_FAKTOR = 3;

/** Oberes Ende der Achse, wenn höchstens ein Viertel der Kategorien alle andern weit überragt — sonst null (volle Skala).
 *  maxima = grösster Wert je Kategorie. */
export function skalaGrenze(maxima: number[]): number | null {
  const w = maxima.filter(v => v > 0).sort((a, b) => b - a);
  for (let k = Math.floor(w.length / 4); k >= 1; k--) if (w[k - 1] >= AUSREISSER_FAKTOR * w[k]) return w[k] * 1.15;
  return null;
}
