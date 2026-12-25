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
