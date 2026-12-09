// Convierte el padrón de RENIEC (reniec.txt, ~6 GB, ~37 millones de filas,
// pipe-delimited UTF-8) en el mismo formato de índice que el padrón RUC:
//
//   data.bin       bloques gzip concatenados; cada bloque trae N filas ordenadas por DNI
//                  ("dni|nombre\n") donde nombre = "AP_PAT AP_MAT NOMBRES"
//   index.bin      por bloque: primer DNI (float64 LE), offset (float64 LE), largo (uint32 LE)
//   manifest.json  versión, totales y nombres de los archivos
//
//   node scripts/reniec-build.mjs <reniec.txt> <carpeta de salida> [--version AAAA-MM-DD]
//
// Estrategia: carga el archivo completo en un Buffer (~6 GB), luego lo recorre 10 veces
// (una por dígito inicial del DNI) procesando cada décima en memoria baja (<100 MB/pasada).
// Requiere ~6.5 GB de RAM libre.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BLOCK_ROWS = 512;
const INDEX_ENTRY = 20;
// Capacidad por cubo: máximo teórico 10M (00000000-09999999 por dígito) + margen
const BUCKET_CAP = 11_000_000;

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) {
  console.error('Uso: node scripts/reniec-build.mjs <reniec.txt> <carpeta de salida> [--version AAAA-MM-DD]');
  process.exit(1);
}
const versionArg = process.argv.indexOf('--version');
const version = versionArg > -1 ? process.argv[versionArg + 1] : new Date().toISOString().slice(0, 10);

const t0 = Date.now();
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// 1. Todo el archivo a memoria (Buffer fuera del heap de V8).
const size = fs.statSync(input).size;
log(`Cargando ${(size / 1e9).toFixed(2)} GB… (necesitas ~6.5 GB de RAM libre)`);
const buf = Buffer.allocUnsafe(size);
{
  const fd = fs.openSync(input, 'r');
  let read = 0;
  while (read < size) read += fs.readSync(fd, buf, read, Math.min(64 << 20, size - read), read);
  fs.closeSync(fd);
}
log(`Leídos ${(size / 1e9).toFixed(2)} GB`);

fs.mkdirSync(outDir, { recursive: true });
const dataPath = path.join(outDir, 'data.bin');
const dataFd = fs.openSync(dataPath, 'w');

// Pre-reservamos el índice para ~37M / 512 bloques + margen
const MAX_BLOCKS = 100_000;
const indexBuf = Buffer.alloc(MAX_BLOCKS * INDEX_ENTRY);

const EMPTY = new Set(['', '-']);
const clean = (v) => { const t = (v ?? '').trim().replace(/\s+/g, ' '); return EMPTY.has(t) ? '' : t; };

let dataOffset = 0;
let blockCount = 0;
let totalWritten = 0;
let lines = [];
let firstKey = 0;

function flush() {
  if (!lines.length) return;
  const gz = zlib.gzipSync(Buffer.from(lines.join(''), 'utf8'), { level: 9 });
  fs.writeSync(dataFd, gz);
  indexBuf.writeDoubleLE(firstKey, blockCount * INDEX_ENTRY);
  indexBuf.writeDoubleLE(dataOffset, blockCount * INDEX_ENTRY + 8);
  indexBuf.writeUInt32LE(gz.length, blockCount * INDEX_ENTRY + 16);
  dataOffset += gz.length;
  blockCount++;
  lines = [];
}

// 2. Diez pasadas sobre el buffer, una por cada dígito inicial del DNI (0-9).
//    Por pasada: ~3.7M filas → Float64Array(starts) + Uint32Array(dnis) + Uint32Array(order)
//    = ~6 × BUCKET_CAP bytes = ~96 MB pico (frente a los ~600 MB del enfoque original).
for (let digit = 0; digit < 10; digit++) {
  const targetByte = 48 + digit; // '0'..'9'

  let bCount = 0;
  let bStarts = new Float64Array(BUCKET_CAP);
  let bDnis   = new Uint32Array(BUCKET_CAP);
  let bLens   = new Uint32Array(BUCKET_CAP);

  for (let pos = 0; pos < size; ) {
    let end = buf.indexOf(0x0a, pos);
    if (end === -1) end = size;
    if (buf[pos] === targetByte && end - pos >= 9 && buf[pos + 8] === 0x7c) {
      let key = 0;
      let valid = true;
      for (let i = 0; i < 8; i++) {
        const d = buf[pos + i] - 48;
        if (d < 0 || d > 9) { valid = false; break; }
        key = key * 10 + d;
      }
      if (valid) {
        if (bCount === BUCKET_CAP) {
          console.error(`El cubo ${digit} tiene más de ${BUCKET_CAP} filas: ajusta BUCKET_CAP.`);
          process.exit(1);
        }
        bStarts[bCount] = pos;
        bDnis[bCount]   = key;
        bLens[bCount]   = end - pos;
        bCount++;
      }
    }
    pos = end + 1;
  }

  // Ordenar por DNI dentro del cubo.
  const bOrder = new Uint32Array(bCount);
  for (let i = 0; i < bCount; i++) bOrder[i] = i;
  bOrder.sort((a, b) => bDnis[a] - bDnis[b]);

  // Escribir bloques.
  let lastKey = -1;
  for (let i = 0; i < bCount; i++) {
    const row = bOrder[i];
    const key = bDnis[row];
    if (key === lastKey) continue;
    lastKey = key;
    const start = bStarts[row];
    const f = buf.toString('utf8', start, start + bLens[row]).replace(/\r$/, '').split('|');
    const nombre = [f[1], f[2], f[3]].map(clean).filter(Boolean).join(' ');
    if (!lines.length) firstKey = key;
    lines.push(`${f[0]}|${nombre}\n`);
    totalWritten++;
    if (lines.length === BLOCK_ROWS) flush();
  }

  log(`Dígito ${digit}: ${bCount.toLocaleString('es')} filas → ${blockCount.toLocaleString('es')} bloques acumulados`);
}
flush();
fs.closeSync(dataFd);
fs.writeFileSync(path.join(outDir, 'index.bin'), indexBuf.subarray(0, blockCount * INDEX_ENTRY));
fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ version, records: totalWritten, blocks: blockCount, blockRows: BLOCK_ROWS, dataBytes: dataOffset, data: 'data.bin', index: 'index.bin', builtAt: new Date().toISOString() }, null, 2)}\n`,
);
log(`Listo: ${totalWritten.toLocaleString('es')} DNI en ${blockCount.toLocaleString('es')} bloques — data.bin ${(dataOffset / 1e6).toFixed(0)} MB, index.bin ${((blockCount * INDEX_ENTRY) / 1e3).toFixed(0)} KB`);
