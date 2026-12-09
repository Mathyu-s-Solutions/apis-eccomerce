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
// Estrategia: carga el archivo completo en un Buffer (~6 GB) y lo recorre UNA sola vez,
// repartiendo cada fila en uno de 10 cubos según el primer dígito del DNI. Luego ordena y
// escribe cubo por cubo (0→9: orden global ascendente). El escaneo busca saltos de línea
// con indexOf sobre ventanas de 256 MB: los offsets quedan chicos, así que usa memchr
// nativo y evita la lentitud/desborde de 32 bits de indexOf sobre un buffer de +4 GB.
// Requiere ~8 GB de RAM libre.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BLOCK_ROWS = 512;
const INDEX_ENTRY = 20;
// Capacidad por cubo: máximo teórico 10M (d0000000-d9999999 por dígito) + margen.
const BUCKET_CAP = 11_000_000;
// Ventana para buscar saltos de línea: offsets < 256 MB → indexOf rápido y sin desbordes.
const SCAN_WINDOW = 256 << 20;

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
log(`Cargando ${(size / 1e9).toFixed(2)} GB… (necesitas ~8 GB de RAM libre)`);
const buf = Buffer.allocUnsafe(size);
{
  const fd = fs.openSync(input, 'r');
  let read = 0;
  while (read < size) read += fs.readSync(fd, buf, read, Math.min(64 << 20, size - read), read);
  fs.closeSync(fd);
}
log(`Leídos ${(size / 1e9).toFixed(2)} GB`);

// 2. Diez cubos (uno por primer dígito del DNI). Por cubo guardamos, de cada fila:
//    offset en el buffer (float64, puede pasar los 4 GB), DNI (uint32) y largo (uint32).
const starts = Array.from({ length: 10 }, () => new Float64Array(BUCKET_CAP));
const dnis = Array.from({ length: 10 }, () => new Uint32Array(BUCKET_CAP));
const lens = Array.from({ length: 10 }, () => new Uint32Array(BUCKET_CAP));
const counts = new Uint32Array(10);

function addLine(start, end) {
  const len = end - start;
  // Necesita 8 dígitos + '|' en la posición 8.
  if (len < 9 || buf[start + 8] !== 0x7c) return;
  let key = 0;
  for (let i = 0; i < 8; i++) {
    const d = buf[start + i] - 48;
    if (d < 0 || d > 9) return;
    key = key * 10 + d;
  }
  const b = buf[start] - 48; // primer dígito = cubo
  const n = counts[b];
  if (n === BUCKET_CAP) {
    console.error(`El cubo ${b} tiene más de ${BUCKET_CAP} filas: ajusta BUCKET_CAP.`);
    process.exit(1);
  }
  starts[b][n] = start;
  dnis[b][n] = key;
  lens[b][n] = len;
  counts[b] = n + 1;
}

// 3. Una sola pasada: recorre el buffer por ventanas y reparte cada línea en su cubo.
let base = 0;
let lineStart = 0;
while (lineStart < size) {
  const windowEnd = Math.min(base + SCAN_WINDOW, size);
  const view = buf.subarray(base, windowEnd);
  let from = lineStart - base;
  let rel;
  while ((rel = view.indexOf(0x0a, from)) !== -1) {
    const end = base + rel;
    addLine(lineStart, end);
    lineStart = end + 1;
    from = lineStart - base;
  }
  if (windowEnd === size) {
    if (lineStart < size) addLine(lineStart, size); // última fila sin salto final
    break;
  }
  base = lineStart; // la próxima ventana arranca donde empieza la fila a medio leer
}
const totalRows = Array.from(counts).reduce((a, b) => a + b, 0);
log(`Repartidas ${totalRows.toLocaleString('es')} filas en 10 cubos`);

// 4. Salida: ordenar cada cubo por DNI y escribir bloques gzip.
fs.mkdirSync(outDir, { recursive: true });
const dataPath = path.join(outDir, 'data.bin');
const dataFd = fs.openSync(dataPath, 'w');
const MAX_BLOCKS = 200_000; // 37M / 512 ≈ 72k; holgura de sobra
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

for (let b = 0; b < 10; b++) {
  const n = counts[b];
  const db = dnis[b];
  const sb = starts[b];
  const lb = lens[b];

  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((x, y) => db[x] - db[y]);

  let lastKey = -1;
  for (let i = 0; i < n; i++) {
    const r = order[i];
    const key = db[r];
    if (key === lastKey) continue; // DNIs repetidos: nos quedamos con el primero
    lastKey = key;
    const s = sb[r];
    const f = buf.subarray(s, s + lb[r]).toString('utf8').replace(/\r$/, '').split('|');
    const nombre = [f[1], f[2], f[3]].map(clean).filter(Boolean).join(' ');
    if (!lines.length) firstKey = key;
    lines.push(`${f[0]}|${nombre}\n`);
    totalWritten++;
    if (lines.length === BLOCK_ROWS) flush();
  }

  log(`Dígito ${b}: ${n.toLocaleString('es')} filas → ${blockCount.toLocaleString('es')} bloques acumulados`);
}
flush();
fs.closeSync(dataFd);
fs.writeFileSync(path.join(outDir, 'index.bin'), indexBuf.subarray(0, blockCount * INDEX_ENTRY));
fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ version, records: totalWritten, blocks: blockCount, blockRows: BLOCK_ROWS, dataBytes: dataOffset, data: 'data.bin', index: 'index.bin', builtAt: new Date().toISOString() }, null, 2)}\n`,
);
log(`Listo: ${totalWritten.toLocaleString('es')} DNI en ${blockCount.toLocaleString('es')} bloques — data.bin ${(dataOffset / 1e6).toFixed(0)} MB, index.bin ${((blockCount * INDEX_ENTRY) / 1e3).toFixed(0)} KB`);
