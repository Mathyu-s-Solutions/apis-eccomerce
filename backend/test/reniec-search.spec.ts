import { describe, expect, it } from 'vitest';
import {
  boundedLevenshtein,
  MIN_SCORE,
  normalizeName,
  scoreName,
  tokenizeName,
  tokenSimilarity,
  TopMatches,
} from '../src/modules/sunat/consultas/reniec-search';

describe('normalizeName', () => {
  it('pone en mayúsculas, quita tildes y la ñ, y colapsa separadores', () => {
    expect(normalizeName('José  Núñez-García')).toBe('JOSE NUNEZ GARCIA');
    expect(normalizeName("  María d'Angelo  ")).toBe('MARIA D ANGELO');
    expect(normalizeName('ríos')).toBe('RIOS');
  });
});

describe('tokenizeName', () => {
  it('parte en palabras y descarta vacíos', () => {
    expect(tokenizeName('PEREZ  GARCIA, Juan')).toEqual(['PEREZ', 'GARCIA', 'JUAN']);
    expect(tokenizeName('   ')).toEqual([]);
  });
});

describe('boundedLevenshtein', () => {
  it('cuenta las ediciones y corta al superar el tope', () => {
    expect(boundedLevenshtein('PEREZ', 'PEREZ', 2)).toBe(0);
    expect(boundedLevenshtein('PEREZ', 'PERES', 2)).toBe(1);
    expect(boundedLevenshtein('PEREZ', 'PERE', 2)).toBe(1);
    expect(boundedLevenshtein('PEREZ', 'XYZAB', 2)).toBe(3); // max + 1
  });
});

describe('tokenSimilarity', () => {
  it('da 1 al calce exacto', () => {
    expect(tokenSimilarity('GARCIA', 'GARCIA')).toBe(1);
  });
  it('tolera una errata', () => {
    expect(tokenSimilarity('PERES', 'PEREZ')).toBeGreaterThanOrEqual(0.75);
  });
  it('premia el prefijo (apellido a medio escribir)', () => {
    expect(tokenSimilarity('GARC', 'GARCIA')).toBeGreaterThanOrEqual(0.85);
  });
  it('da 0 a palabras distintas', () => {
    expect(tokenSimilarity('JUAN', 'PEDRO')).toBe(0);
  });
});

describe('scoreName', () => {
  const name = tokenizeName('PEREZ GARCIA JUAN CARLOS');

  it('calce exacto, sin importar el orden ni los apellidos de más', () => {
    expect(scoreName(tokenizeName('juan perez'), name)).toBe(1);
  });

  it('una errata sigue por encima del umbral', () => {
    expect(scoreName(tokenizeName('juan peres'), name)).toBeGreaterThanOrEqual(MIN_SCORE);
  });

  it('un nombre totalmente distinto queda muy por debajo', () => {
    expect(scoreName(tokenizeName('rosa quispe'), name)).toBeLessThan(MIN_SCORE);
  });

  it('un apellido a medio escribir calza por prefijo', () => {
    expect(scoreName(tokenizeName('garc'), name)).toBeGreaterThanOrEqual(0.85);
  });
});

describe('TopMatches', () => {
  it('guarda las N mejores, ordenadas por puntaje', () => {
    const top = new TopMatches(2);
    top.add({ dni: '1', nombre: 'A', score: 0.8 });
    top.add({ dni: '2', nombre: 'B', score: 0.95 });
    top.add({ dni: '3', nombre: 'C', score: 0.9 });
    top.add({ dni: '4', nombre: 'D', score: 0.5 });
    const res = top.results();
    expect(res.map((r) => r.dni)).toEqual(['2', '3']);
  });

  it('desempata por DNI para ser determinista', () => {
    const top = new TopMatches(3);
    top.add({ dni: '30', nombre: 'A', score: 1 });
    top.add({ dni: '10', nombre: 'B', score: 1 });
    top.add({ dni: '20', nombre: 'C', score: 1 });
    expect(top.results().map((r) => r.dni)).toEqual(['10', '20', '30']);
  });
});
