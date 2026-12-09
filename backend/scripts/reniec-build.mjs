// Convierte el padrón de RENIEC (reniec.txt, ~5.8 GB, ~37 millones de filas,
// pipe-delimited UTF-8) en el mismo formato de índice que el padrón RUC:
//
//   data.bin       bloques gzip concatenados; cada bloque trae N filas ordenadas por DNI
//                  ("dni|nombre\n") donde nombre = "AP_PAT AP_MAT NOMBRES"
//   index.bin      por bloque: primer DNI (float64 LE), offset (float64 LE), largo (uint32 LE)
//   manifest.json  versión, totales y nombres de los archivos
//
//   node scripts/reniec-build.mjs <reniec.txt> <carpeta de salida> [--version AAAA-MM-DD]
//
// Requiere ~7 GB de RAM libre (carga el archivo en un Buffer fuera del heap de V8).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BLOCK_ROWS = 512;
const INDEX_ENTRY = 20;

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
log(`Cargando ${(size / 1e9).toFixed(2)} GB… (necesitas ~${((size + 800e6) / 1e9).toFixed(1)} GB de RAM libre)`);
const buf = Buffer.allocUnsafe(size);
{
  const fd = fs.openSync(input, 'r');
  let read = 0;
  while (read < size) read += fs.readSync(fd, buf, read, Math.min(64 << 20, size - read), read);
  fs.closeSync(fd);
}
log(`Leídos ${(size / 1e9).toFixed(2)} GB`);

// 2. Inicio de cada fila y su DNI como número (8 dígitos caben exactos en un double).
let capacity = 40_000_000;
let starts = new Float64Array(capacity);
let keys = new Float64Array(capacity);
let rows = 0;
let skipped = 0;
for (let pos = 0; pos < size; ) {
  let end = buf.indexOf(0x0a, pos);
  if (end === -1) end = size;
  // Fila válida: 8 dígitos seguidos de '|'
  let key = 0;
  let valid = end - pos >= 9 && buf[pos + 8] === 0x7c;
  for (let i = 0; valid && i < 8; i++) {
    const digit = buf[pos + i] - 48;
    if (digit < 0 || digit > 9) valid = false;
    else key = key * 10 + digit;
  }
  if (valid) {
    if (rows === capacity) {
      capacity = Math.ceil(capacity * 1.5);
      const s = new Float64Array(capacity); s.set(starts); starts = s;
      const k = new Float64Array(capacity); k.set(keys); keys = k;
    }
    starts[rows] = pos;
    keys[rows] = key;
    rows++;
  } else if (end > pos) {
    skipped++; // cabecera o fila malformada
  }
  pos = end + 1;
}
log(`${rows.toLocaleString('es')} filas (${skipped} descartadas)`);
if (rows < 5_000_000) {
  console.error('El archivo trae muy pocas filas: no parece el RENIEC completo. No se genera nada.');
  process.exit(1);
}

// 3. Orden por DNI.
const order = new Uint32Array(rows);
for (let i = 0; i < rows; i++) order[i] = i;
order.sort((a, b) => keys[a] - keys[b]);
log('Ordenado');

// 4. Bloques.
const EMPTY = new Set(['', '-']);
const clean = (v) => { const t = (v ?? '').trim().replace(/\s+/g, ' '); return EMPTY.has(t) ? '' : t; };

fs.mkdirSync(outDir, { recursive: true });
const dataPath = path.join(outDir, 'data.bin');
const dataFd = fs.openSync(dataPath, 'w');
const blocks = Math.ceil(rows / BLOCK_ROWS);
const index = Buffer.alloc(blocks * INDEX_ENTRY);
let offset = 0;
let written = 0;
let block = 0;
let lines = [];
let firstKey = 0;
let lastKey = -1;

function flush() {
  if (!lines.length) return;
  const gz = zlib.gzipSync(Buffer.from(lines.join(''), 'utf8'), { level: 9 });
  fs.writeSync(dataFd, gz);
  index.writeDoubleLE(firstKey, block * INDEX_ENTRY);
  index.writeDoubleLE(offset, block * INDEX_ENTRY + 8);
  index.writeUInt32LE(gz.length, block * INDEX_ENTRY + 16);
  offset += gz.length;
  block++;
  lines = [];
}

for (let i = 0; i < rows; i++) {
  const row = order[i];
  const key = keys[row];
  if (key === lastKey) continue; // DNI duplicado: queda la primera fila
  lastKey = key;
  const start = starts[row];
  let end = buf.indexOf(0x0a, start);
  if (end === -1) end = size;
  // El archivo es UTF-8.
  const f = buf.toString('utf8', start, end).replace(/\r$/, '').split('|');
  // Formato: DNI|AP_PAT|AP_MAT|NOMBRES|...
  const nombre = [f[1], f[2], f[3]].map(clean).filter(Boolean).join(' ');
  if (!lines.length) firstKey = key;
  lines.push(`${f[0]}|${nombre}\n`);
  written++;
  if (lines.length === BLOCK_ROWS) flush();
}
flush();
fs.closeSync(dataFd);
fs.writeFileSync(path.join(outDir, 'index.bin'), index.subarray(0, block * INDEX_ENTRY));
fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ version, records: written, blocks: block, blockRows: BLOCK_ROWS, dataBytes: offset, data: 'data.bin', index: 'index.bin', builtAt: new Date().toISOString() }, null, 2)}\n`,
);
log(`${written.toLocaleString('es')} DNI en ${block.toLocaleString('es')} bloques: data.bin ${(offset / 1e6).toFixed(0)} MB, index.bin ${((block * INDEX_ENTRY) / 1e3).toFixed(0)} KB`);
