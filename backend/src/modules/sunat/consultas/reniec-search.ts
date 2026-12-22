/**
 * Búsqueda difusa de personas por nombre sobre el padrón RENIEC. Tolera errores de
 * tipeo (una o dos letras) y nombres parecidos: normaliza (mayúsculas, sin tildes),
 * parte en palabras y puntúa cada palabra de la consulta contra la mejor del nombre.
 *
 * No hay índice por nombre (el padrón está ordenado por DNI), así que la búsqueda
 * recorre todos los nombres en streaming. Por eso vive solo en el panel de admin y
 * nunca en la API pública. Son funciones puras, fáciles de testear.
 */

export interface ReniecMatch {
  dni: string;
  nombre: string;
  /** 0..1: qué tan parecido es al texto buscado (1 = calce exacto de todas las palabras). */
  score: number;
}

const ACCENTS: Record<string, string> = {
  Á: 'A', À: 'A', Ä: 'A', Â: 'A', Ã: 'A',
  É: 'E', È: 'E', Ë: 'E', Ê: 'E',
  Í: 'I', Ì: 'I', Ï: 'I', Î: 'I',
  Ó: 'O', Ò: 'O', Ö: 'O', Ô: 'O', Õ: 'O',
  Ú: 'U', Ù: 'U', Ü: 'U', Û: 'U',
  Ñ: 'N', Ç: 'C',
};

/** Mayúsculas, sin tildes, solo letras A-Z y espacios simples (lo demás separa palabras). */
export function normalizeName(input: string): string {
  const up = input.toUpperCase();
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < up.length; i++) {
    const ch = ACCENTS[up[i]] ?? up[i];
    if (ch >= 'A' && ch <= 'Z') {
      if (pendingSpace && out) out += ' ';
      pendingSpace = false;
      out += ch;
    } else {
      pendingSpace = true;
    }
  }
  return out;
}

export function tokenizeName(input: string): string[] {
  const normalized = normalizeName(input);
  return normalized ? normalized.split(' ') : [];
}

/**
 * Distancia de edición (Levenshtein) con tope: corta en cuanto supera `max` y
 * devuelve `max + 1`. Dos filas rotando, sin asignaciones por celda.
 */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (la === 0) return lb <= max ? lb : max + 1;
  if (lb === 0) return la <= max ? la : max + 1;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = prev[j - 1] + cost;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      if (del < v) v = del;
      if (ins < v) v = ins;
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb] <= max ? prev[lb] : max + 1;
}

/** Parecido entre dos palabras (0..1). Prefijo y una o dos erratas puntúan alto. */
export function tokenSimilarity(q: string, t: string): number {
  if (q === t) return 1;
  const lq = q.length;
  const lt = t.length;
  // Prefijo: el usuario tecleó parte del apellido ("GARC" → "GARCIA").
  if (lq >= 3 && lt > lq && t.startsWith(q)) return 0.9;
  if (lt >= 3 && lq > lt && q.startsWith(t)) return 0.82;
  const longer = lq > lt ? lq : lt;
  const maxEdits = longer >= 7 ? 2 : 1;
  const d = boundedLevenshtein(q, t, maxEdits);
  if (d > maxEdits) return 0;
  return 1 - d / longer;
}

/**
 * Puntúa un nombre contra la consulta: promedio, por cada palabra buscada, de su
 * mejor parecido con alguna palabra del nombre. Así "juan perez" encuentra a
 * "PEREZ GARCIA JUAN" (el orden y los apellidos de más no penalizan), y una palabra
 * mal escrita baja el puntaje sin descartar el calce.
 */
export function scoreName(queryTokens: string[], nameTokens: string[]): number {
  if (!queryTokens.length || !nameTokens.length) return 0;
  let sum = 0;
  for (const q of queryTokens) {
    let best = 0;
    for (const t of nameTokens) {
      const s = tokenSimilarity(q, t);
      if (s > best) {
        best = s;
        if (best === 1) break;
      }
    }
    sum += best;
  }
  return sum / queryTokens.length;
}

/** Puntaje mínimo para considerar una fila una coincidencia (tolera ~1 errata). */
export const MIN_SCORE = 0.72;

/**
 * Para el prefiltro barato del buscador: por cada palabra buscada, sus dos mitades
 * solapadas (y la palabra entera si es muy corta). Una errata de una letra cae en una
 * sola mitad, así que la otra sigue siendo subcadena exacta del nombre.
 *
 * Para llegar al umbral, casi todas las palabras buscadas tienen que calzar (el puntaje
 * es un promedio), así que el buscador exige que CADA grupo tenga al menos una subcadena
 * en el nombre. Por eso se devuelven agrupadas por palabra: así se descarta muy rápido.
 */
export function probeGroups(tokens: string[]): string[][] {
  return tokens.map((t) => {
    const m = t.length;
    if (m <= 2) return [t];
    const h1 = t.slice(0, Math.ceil(m / 2));
    const h2 = t.slice(Math.floor(m / 2));
    return h1 === h2 ? [h1] : [h1, h2];
  });
}

/** Guarda las N mejores coincidencias sin acumular todo el padrón en memoria. */
export class TopMatches {
  private items: ReniecMatch[] = [];
  private minScore = -Infinity;

  constructor(private readonly limit: number) {}

  add(match: ReniecMatch): void {
    if (this.items.length < this.limit) {
      this.items.push(match);
      if (this.items.length === this.limit) this.recomputeMin();
      return;
    }
    if (match.score <= this.minScore) return;
    let worst = 0;
    for (let i = 1; i < this.items.length; i++) {
      if (this.items[i].score < this.items[worst].score) worst = i;
    }
    this.items[worst] = match;
    this.recomputeMin();
  }

  private recomputeMin(): void {
    let m = Infinity;
    for (const it of this.items) if (it.score < m) m = it.score;
    this.minScore = m;
  }

  results(): ReniecMatch[] {
    return [...this.items].sort((a, b) => b.score - a.score || a.dni.localeCompare(b.dni));
  }
}
