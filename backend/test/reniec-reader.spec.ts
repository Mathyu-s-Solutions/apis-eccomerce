import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { BlobSource } from '../src/modules/sunat/consultas/blob-source';
import { ReniecReader } from '../src/modules/sunat/consultas/reniec.reader';

const INDEX_ENTRY = 20;
const BLOCK_ROWS = 2; // chico, para ejercitar varios bloques y la búsqueda binaria

/** Arma data.bin / names.bin / index.bin como lo hace scripts/reniec-build.mjs. */
function buildFixture(rows: string[][]) {
  rows = [...rows].sort((a, b) => Number(a[0]) - Number(b[0]));
  const dataChunks: Buffer[] = [];
  const nameChunks: Buffer[] = [];
  const index = Buffer.alloc(Math.ceil(rows.length / BLOCK_ROWS) * INDEX_ENTRY);
  let offset = 0;
  let blocks = 0;
  for (let i = 0; i < rows.length; i += BLOCK_ROWS) {
    const block = rows.slice(i, i + BLOCK_ROWS);
    const dataGz = gzipSync(Buffer.from(block.map((r) => `${r.join('|')}\n`).join(''), 'utf8'));
    const nameGz = gzipSync(
      Buffer.from(block.map((r) => `${r[0]}|${[r[1], r[2], r[3]].filter(Boolean).join(' ')}\n`).join(''), 'utf8'),
    );
    dataChunks.push(dataGz);
    nameChunks.push(nameGz);
    index.writeDoubleLE(Number(block[0][0]), blocks * INDEX_ENTRY);
    index.writeDoubleLE(offset, blocks * INDEX_ENTRY + 8);
    index.writeUInt32LE(dataGz.length, blocks * INDEX_ENTRY + 16);
    offset += dataGz.length;
    blocks++;
  }
  return {
    data: Buffer.concat(dataChunks),
    names: Buffer.concat(nameChunks),
    index: index.subarray(0, blocks * INDEX_ENTRY),
    manifest: Buffer.from(
      JSON.stringify({ version: 'test', records: rows.length, blocks, data: 'data.bin', index: 'index.bin', names: 'names.bin', namesNormalized: true }),
    ),
  };
}

function fakeSource(rows: string[][], opts: { withNames?: boolean } = {}): BlobSource {
  const fx = buildFixture(rows);
  const manifest = opts.withNames === false
    ? Buffer.from(JSON.stringify({ version: 'test', records: rows.length, blocks: Math.ceil(rows.length / BLOCK_ROWS), data: 'data.bin', index: 'index.bin' }))
    : fx.manifest;
  return {
    async read(name, range) {
      if (name === 'current.json') throw new Error('no current.json'); // dir = ''
      if (name === 'manifest.json') return manifest;
      if (name === 'index.bin') return fx.index;
      if (name === 'data.bin') return range ? fx.data.subarray(range.start, range.end + 1) : fx.data;
      throw new Error(`unexpected read ${name}`);
    },
    async openStream(name) {
      const buf = name === 'names.bin' ? fx.names : name === 'data.bin' ? fx.data : null;
      if (!buf) throw new Error(`unexpected stream ${name}`);
      return Readable.from([buf]);
    },
  };
}

// dni, ap_pat, ap_mat, nombres, fecha_nac, ..., direccion, sexo, est_civil, dig_ruc, madre, padre
const ROWS = [
  ['00890434', 'SALAS', 'AMASIFUEN', 'ALEXANDER', '27/06/1968', '', '', '', '210311', 'SAN MARTIN', 'MELCHOR SANGAMA S/N', '1', 'SOLTERO', '6', 'ALICIA', 'MAXIMO'],
  ['10000001', 'PEREZ', 'GARCIA', 'JUAN CARLOS', '01/01/1990', '', '', '', '150101', 'LIMA', 'AV SIEMPRE VIVA 123', '1', 'CASADO', '2', 'ROSA', 'PEDRO'],
  ['10000002', 'PEREZ', 'QUISPE', 'MARIA', '02/02/1992', '', '', '', '150101', 'LIMA', 'JR LOS OLIVOS 45', '2', 'SOLTERO', '0', 'LUISA', 'JORGE'],
  ['20000003', 'RAMIREZ', 'TORRES', 'LUIS', '03/03/1985', '', '', '', '040101', 'AREQUIPA', 'CALLE REAL 9', '1', 'SOLTERO', '5', 'ANA', 'JOSE'],
];

describe('ReniecReader.find', () => {
  it('devuelve el nombre y todas las columnas de un DNI', async () => {
    const reader = new ReniecReader(fakeSource(ROWS));
    const rec = await reader.find('10000001');
    expect(rec).not.toBeNull();
    expect(rec!.nombre).toBe('PEREZ GARCIA JUAN CARLOS');
    expect(rec!.fields).toHaveLength(16);
    expect(rec!.fields[10]).toBe('AV SIEMPRE VIVA 123'); // dirección
    expect(rec!.fields[14]).toBe('ROSA'); // madre
    expect(rec!.fields[15]).toBe('PEDRO'); // padre
  });

  it('devuelve null para un DNI que no está', async () => {
    const reader = new ReniecReader(fakeSource(ROWS));
    expect(await reader.find('99999999')).toBeNull();
  });
});

describe('ReniecReader.search', () => {
  it('encuentra por apellido y nombre, sin importar el orden', async () => {
    const reader = new ReniecReader(fakeSource(ROWS));
    const res = await reader.search('juan perez', 10);
    expect(res[0].dni).toBe('10000001');
    expect(res[0].nombre).toBe('PEREZ GARCIA JUAN CARLOS');
  });

  it('tolera una errata en el apellido', async () => {
    const reader = new ReniecReader(fakeSource(ROWS));
    const res = await reader.search('peres', 10);
    expect(res.map((r) => r.dni)).toContain('10000001');
    expect(res.map((r) => r.dni)).toContain('10000002');
  });

  it('también funciona con índices viejos sin names.bin (recae en data.bin)', async () => {
    const reader = new ReniecReader(fakeSource(ROWS, { withNames: false }));
    const res = await reader.search('ramirez', 10);
    expect(res[0].dni).toBe('20000003');
  });
});
