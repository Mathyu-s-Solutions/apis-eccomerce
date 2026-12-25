// Pruebas del tipo de cambio de reserva (lo que no depende de Next ni de la base).
// Corren con `pnpm test` (node --test, que entiende TypeScript desde Node 22.18).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inRange, latestOf, pivotStored, shift, withFallback } from '../src/lib/exchange-rate-fallback.ts';

const day = (date, usd = 3.4) => ({ date, usdBuy: usd, usdSell: usd + 0.01, eurBuy: 4, eurSell: 4.1 });

test('con el BCRP respondiendo se usa su copia y no se lee la reserva', async () => {
  let readStored = false;
  const out = await withFallback(
    async () => [day('2026-12-24')],
    async () => {
      readStored = true;
      return [day('2026-12-23')];
    },
  );
  assert.deepEqual(out, { rates: [day('2026-12-24')], stored: false });
  assert.equal(readStored, false);
});

test('si el BCRP falla sin copia, se muestra lo que guardó la API', async () => {
  const out = await withFallback(
    async () => {
      throw new Error('el BCRP respondió HTML en vez de JSON');
    },
    async () => [day('2026-12-24')],
  );
  assert.deepEqual(out, { rates: [day('2026-12-24')], stored: true });
});

test('si tampoco hay nada guardado (o la base falla), sale el error del BCRP como antes', async () => {
  const bcrp = new Error('el BCRP respondió HTML en vez de JSON');
  await assert.rejects(
    withFallback(
      async () => {
        throw bcrp;
      },
      async () => [],
    ),
    bcrp,
  );
  await assert.rejects(
    withFallback(
      async () => {
        throw bcrp;
      },
      async () => {
        throw new Error('la base no responde');
      },
    ),
    bcrp,
  );
});

test('las filas guardadas se juntan por día de cotización, en orden', () => {
  const rows = [
    { quotedDate: '2026-12-24', currency: 'EUR', purchase: 3.9, sale: 4.2 },
    { quotedDate: '2026-12-23', currency: 'USD', purchase: 3.36, sale: 3.37 },
    { quotedDate: '2026-12-24', currency: 'USD', purchase: 3.35, sale: 3.36 },
    { quotedDate: '2026-12-22', currency: 'EUR', purchase: 3.9, sale: 4.1 }, // sin dólar: no es un día con cotización
    { quotedDate: '2026-12-21', currency: 'USD', purchase: null, sale: null },
    { quotedDate: 'basura', currency: 'USD', purchase: 1, sale: 1 },
  ];
  assert.deepEqual(pivotStored(rows), [
    { date: '2026-12-23', usdBuy: 3.36, usdSell: 3.37, eurBuy: null, eurSell: null },
    { date: '2026-12-24', usdBuy: 3.35, usdSell: 3.36, eurBuy: 3.9, eurSell: 4.2 },
  ]);
});

test('el mes sale de la ventana reciente, hasta hoy', () => {
  const rates = [day('2026-11-28'), day('2026-12-01'), day('2026-12-24'), day('2026-12-26')];
  assert.deepEqual(inRange(rates, '2026-12-01', '2026-12-25'), [day('2026-12-01'), day('2026-12-24')]);
});

test('los últimos días: 45 días hacia atrás, o lo último que haya si la copia es vieja', () => {
  const rates = [day('2026-10-01'), day('2026-11-15'), day('2026-12-24')];
  assert.deepEqual(latestOf(rates, '2026-12-25'), [day('2026-11-15'), day('2026-12-24')]);
  assert.deepEqual(latestOf(rates, '2027-03-01'), rates, 'copia de hace meses: igual muestra algo');
  assert.equal(shift('2026-12-25', -45), '2026-11-10');
  assert.equal(shift('2027-01-01', -1), '2026-12-31');
});

test('un mes cerrado sale del historial guardado si lo cubre', async () => {
  const { historyMonth } = await import('../src/lib/exchange-history.ts');
  const history = {
    from: '2015-01',
    until: '2026-11',
    days: [
      ['2021-03-31', 3.74, 3.75, 4.39, 4.6],
      ['2021-04-01', 3.75, 3.76, 4.4, 4.61],
      ['2021-04-30', 3.78, 3.79, 4.5, 4.7],
      ['2021-05-03', 3.8, 3.81, null, null],
    ],
  };
  assert.deepEqual(historyMonth(history, 2021, 4), [
    { date: '2021-04-01', usdBuy: 3.75, usdSell: 3.76, eurBuy: 4.4, eurSell: 4.61 },
    { date: '2021-04-30', usdBuy: 3.78, usdSell: 3.79, eurBuy: 4.5, eurSell: 4.7 },
  ]);
  assert.equal(historyMonth(history, 2026, 12), null, 'después de `until`: se pide al BCRP');
  assert.equal(historyMonth(history, 2014, 12), null, 'antes de `from`');
  assert.equal(historyMonth({ from: '', until: '', days: [] }, 2021, 4), null, 'archivo vacío: como antes');
});

test('el historial guardado está bien formado', async () => {
  const { readFile } = await import('node:fs/promises');
  const history = JSON.parse(await readFile(new URL('../src/data/exchange-history.json', import.meta.url), 'utf8'));
  if (!history.days.length) return; // aún no generado
  assert.match(history.from, /^\d{4}-\d{2}$/);
  assert.match(history.until, /^\d{4}-\d{2}$/);
  let prev = '';
  for (const [date, usdBuy, usdSell, eurBuy, eurSell] of history.days) {
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(date > prev, `${date} en orden y sin repetir`);
    prev = date;
    assert.ok(date.slice(0, 7) >= history.from && date.slice(0, 7) <= history.until, `${date} dentro de from..until`);
    assert.ok(usdBuy !== null || usdSell !== null, `${date} con dólar`);
    for (const v of [usdBuy, usdSell, eurBuy, eurSell]) assert.ok(v === null || (v > 1 && v < 10), `${date}: ${v}`);
  }
});
