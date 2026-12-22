// Convierte el padrón de RENIEC (reniec.txt, ~6 GB, ~37 millones de filas,
// pipe-delimited UTF-8) en un índice por DNI. Columnas del txt (con cabecera):
//   DNI|AP_PAT|AP_MAT|NOMBRES|FECHA_NAC|FCH_INSCRIPCION|FCH_EMISION|FCH_CADUCIDAD|
//   UBIGEO_NAC|UBIGEO_DIR|DIRECCION|SEXO|EST_CIVIL|DIG_RUC|MADRE|PADRE
// Guarda TODOS los campos (la consulta por DNI del admin los muestra). La dirección
// a veces trae "|" interno y descuadra las columnas, así que las 5 últimas se toman
// desde la derecha y lo del medio se vuelve a juntar como dirección.
//
//   data.bin       bloques gzip concatenados; cada bloque trae N filas ordenadas por
//                  DNI, con las 16 columnas limpias separadas por "|"
//   names.bin      bloques gzip concatenados, mismas filas en el mismo orden pero solo
//                  "dni|AP_PAT AP_MAT NOMBRES\n": liviano, para la búsqueda por nombre
//   index.bin      por bloque de data.bin: primer DNI (float64 LE), offset (float64 LE),
//                  largo (uint32 LE)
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
const namesPath = path.join(outDir, 'names.bin');
const dataFd = fs.openSync(dataPath, 'w');
const namesFd = fs.openSync(namesPath, 'w');
const MAX_BLOCKS = 200_000; // 37M / 512 ≈ 72k; holgura de sobra
const indexBuf = Buffer.alloc(MAX_BLOCKS * INDEX_ENTRY);

const EMPTY = new Set(['', '-']);
const clean = (v) => { const t = (v ?? '').trim().replace(/\s+/g, ' '); return EMPTY.has(t) ? '' : t; };

// Normaliza para la búsqueda por nombre: mayúsculas, sin tildes, solo A-Z y espacios.
// DEBE coincidir carácter por carácter con normalizeName() de reniec-search.ts, porque
// names.bin se guarda ya normalizado y el buscador normaliza la consulta igual.
const ACCENTS = { Á: 'A', À: 'A', Ä: 'A', Â: 'A', Ã: 'A', É: 'E', È: 'E', Ë: 'E', Ê: 'E', Í: 'I', Ì: 'I', Ï: 'I', Î: 'I', Ó: 'O', Ò: 'O', Ö: 'O', Ô: 'O', Õ: 'O', Ú: 'U', Ù: 'U', Ü: 'U', Û: 'U', Ñ: 'N', Ç: 'C' };
function normSearch(input) {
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

// Parte una fila en las 16 columnas, limpias. Las 5 últimas (SEXO, EST_CIVIL, DIG_RUC,
// MADRE, PADRE) se cuentan desde la derecha: si la dirección trae "|" interno sobran
// campos en el medio, y eso se vuelve a juntar como una sola dirección.
function parseRow(rawLine) {
  const a = rawLine.split('|');
  const n = a.length;
  let direccion;
  let sexo, estCivil, digRuc, madre, padre;
  if (n >= 15) {
    direccion = a.slice(10, n - 5).join(' ');
    sexo = a[n - 5]; estCivil = a[n - 4]; digRuc = a[n - 3]; madre = a[n - 2]; padre = a[n - 1];
  } else {
    direccion = a[10]; sexo = a[11]; estCivil = a[12]; digRuc = a[13]; madre = a[14]; padre = a[15];
  }
  return [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], direccion, sexo, estCivil, digRuc, madre, padre].map(clean);
}

let dataOffset = 0;
let namesBytes = 0;
let blockCount = 0;
let totalWritten = 0;
let dataLines = [];
let nameLines = [];
let firstKey = 0;

function flush() {
  if (!dataLines.length) return;
  const gz = zlib.gzipSync(Buffer.from(dataLines.join(''), 'utf8'), { level: 9 });
  fs.writeSync(dataFd, gz);
  indexBuf.writeDoubleLE(firstKey, blockCount * INDEX_ENTRY);
  indexBuf.writeDoubleLE(dataOffset, blockCount * INDEX_ENTRY + 8);
  indexBuf.writeUInt32LE(gz.length, blockCount * INDEX_ENTRY + 16);
  dataOffset += gz.length;
  // Mismas filas, mismo orden, pero solo dni|nombre: el buscador recorre este archivo.
  const ngz = zlib.gzipSync(Buffer.from(nameLines.join(''), 'utf8'), { level: 9 });
  fs.writeSync(namesFd, ngz);
  namesBytes += ngz.length;
  blockCount++;
  dataLines = [];
  nameLines = [];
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
    const out = parseRow(buf.subarray(s, s + lb[r]).toString('utf8').replace(/\r$/, ''));
    const nombre = [out[1], out[2], out[3]].filter(Boolean).join(' ');
    if (!dataLines.length) firstKey = key;
    dataLines.push(`${out.join('|')}\n`);
    // Guardado ya normalizado: el buscador recorre 37M filas y así no normaliza cada una.
    nameLines.push(`${out[0]}|${normSearch(nombre)}\n`);
    totalWritten++;
    if (dataLines.length === BLOCK_ROWS) flush();
  }

  log(`Dígito ${b}: ${n.toLocaleString('es')} filas → ${blockCount.toLocaleString('es')} bloques acumulados`);
}
flush();
fs.closeSync(dataFd);
fs.closeSync(namesFd);
fs.writeFileSync(path.join(outDir, 'index.bin'), indexBuf.subarray(0, blockCount * INDEX_ENTRY));
fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify({ version, records: totalWritten, blocks: blockCount, blockRows: BLOCK_ROWS, dataBytes: dataOffset, namesBytes, fields: ['dni', 'ap_pat', 'ap_mat', 'nombres', 'fecha_nac', 'fch_inscripcion', 'fch_emision', 'fch_caducidad', 'ubigeo_nac', 'ubigeo_dir', 'direccion', 'sexo', 'est_civil', 'dig_ruc', 'madre', 'padre'], data: 'data.bin', index: 'index.bin', names: 'names.bin', namesNormalized: true, builtAt: new Date().toISOString() }, null, 2)}\n`,
);
log(`Listo: ${totalWritten.toLocaleString('es')} DNI en ${blockCount.toLocaleString('es')} bloques — data.bin ${(dataOffset / 1e6).toFixed(0)} MB, names.bin ${(namesBytes / 1e6).toFixed(0)} MB, index.bin ${((blockCount * INDEX_ENTRY) / 1e3).toFixed(0)} KB`);
