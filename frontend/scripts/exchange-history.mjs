// Genera src/data/exchange-history.json: el tipo de cambio SBS (dólar y euro, compra y venta)
// de cada día hábil desde enero de 2015 hasta el último mes completo, tomado de la API de
// series del BCRP (la misma fuente que src/lib/exchange-rate.ts).
//
// Los meses cerrados ya no cambian: guardados en el repo, sus páginas /tipo-de-cambio/<mes>
// no dependen de que el BCRP responda. Correrlo desde una máquina a la que el BCRP responda
// (su firewall rechaza a ratos las IP de los proveedores de nube) y commitear el JSON:
//
//   node scripts/exchange-history.mjs            # hasta el último mes completo
//   node scripts/exchange-history.mjs 2026-11    # hasta ese mes
//
// Conviene volver a correrlo cada tanto (una vez al mes basta): los meses que aún no están en
// el archivo se siguen pidiendo al BCRP como antes.
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const SERIES = 'PD04639PD-PD04640PD-PD04647PD-PD04648PD'; // USD compra, USD venta, EUR compra, EUR venta
const BCRP = 'https://estadisticas.bcrp.gob.pe/estadisticas/series/api';
const FIRST = { year: 2015, month: 1 };
const MONTH_CODES = { ene: '01', jan: '01', feb: '02', mar: '03', abr: '04', apr: '04', may: '05', jun: '06', jul: '07', ago: '08', aug: '08', set: '09', sep: '09', oct: '10', nov: '11', dic: '12', dec: '12' };
const OUT = new URL('../src/data/exchange-history.json', import.meta.url);

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** "09.Oct.26" → "2026-10-09" */
function periodDate(name) {
  const m = /^(\d{2})\.([A-Za-z]{3})\.(\d{2})$/.exec(name.trim());
  const month = m && MONTH_CODES[m[2].toLowerCase()];
  return m && month ? `20${m[3]}-${month}-${m[1]}` : null;
}
const num = (v) => (v && /^\d/.test(v) ? Number(v) : null);

async function fetchRange(from, to) {
  const url = `${BCRP}/${SERIES}/json/${from}/${to}`;
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(3000 * attempt);
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; MathyuAPIs/1.0)' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const extra = text.search(/<[a-z!]/i);
      if (extra === 0) throw new Error('el BCRP respondió HTML en vez de JSON');
      const periods = JSON.parse(extra > 0 ? text.slice(0, extra) : text).periods;
      if (!Array.isArray(periods)) throw new Error('respuesta sin periodos');
      return periods
        .map((p) => [periodDate(p.name), num(p.values[0]), num(p.values[1]), num(p.values[2]), num(p.values[3])])
        .filter(([date, usdBuy, usdSell]) => date && (usdBuy !== null || usdSell !== null));
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`${from}..${to}: ${last}`);
}

function untilMonth() {
  const arg = process.argv[2];
  if (arg) {
    if (!/^\d{4}-\d{2}$/.test(arg)) throw new Error(`mes inválido: ${arg} (AAAA-MM)`);
    return arg;
  }
  // El último mes completo según la fecha de Lima.
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date()).split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

const until = untilMonth();
const [uy, um] = until.split('-').map(Number);
const days = [];
for (let year = FIRST.year; year <= uy; year++) {
  const to = year === uy ? `${year}-${pad(um)}-${pad(lastDay(year, um))}` : `${year}-12-31`;
  const rows = await fetchRange(`${year}-01-01`, to);
  // Un año completo tiene ~250 días hábiles: muchos menos es una respuesta cortada.
  const expected = year === uy ? Math.floor((um / 12) * 230) : 230;
  if (rows.length < expected) throw new Error(`${year}: solo ${rows.length} días (se esperaban al menos ${expected})`);
  for (const [date, ...values] of rows) {
    if (values.some((v) => v !== null && (v < 1 || v > 10))) throw new Error(`${date}: valor fuera de rango ${values}`);
  }
  console.log(`${year}: ${rows.length} días`);
  days.push(...rows);
  await sleep(1500); // el BCRP responde HTML a las consultas muy seguidas
}
days.sort((a, b) => a[0].localeCompare(b[0]));
if (new Set(days.map((d) => d[0])).size !== days.length) throw new Error('fechas repetidas');

const from = `${FIRST.year}-${pad(FIRST.month)}`;
// Un día por línea: los diffs al regenerarlo muestran solo lo nuevo.
const json = `{"from":"${from}","until":"${until}","days":[\n${days.map((d) => JSON.stringify(d)).join(',\n')}\n]}\n`;
writeFileSync(OUT, json);
console.log(`Listo: ${days.length} días de ${from} a ${until} en src/data/exchange-history.json`);
