// Pruebas de la encuesta de salida (lo que no depende de Next ni de la base).
// Corren con `pnpm test` (node --test, que entiende TypeScript desde Node 22.18).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  signSurveyToken,
  surveyWindow,
  verifySurveyToken,
  SURVEY_AFTER_DAYS,
  SURVEY_RETRY_DAYS,
  TOKEN_TTL_DAYS,
} from '../src/lib/exit-survey-token.ts';
import { EXIT_REASONS, exitReasonLabel, isExitReason } from '../src/lib/exit-reasons.ts';

const DAY = 86_400_000;
const SECRET = 'secreto-de-prueba';
const data = { userId: 'cmwoetzhj0000i308fbdu8y9w', expiredAt: new Date('2026-12-20T05:40:50.505Z'), plans: 'Shalom Plataforma y Olva Básico' };

test('el enlace firmado devuelve los mismos datos', () => {
  const now = new Date('2026-12-27T13:00:00Z');
  const token = signSurveyToken(data, SECRET, now);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'solo caracteres seguros en una URL');
  assert.deepEqual(verifySurveyToken(token, SECRET, now), data);
});

test('un enlace cambiado, de otra clave o mal formado no sirve', () => {
  const token = signSurveyToken(data, SECRET);
  const [body, sig] = token.split('.');
  const otherBody = Buffer.from(JSON.stringify({ u: 'otro', e: 0, p: 'x', x: Date.now() + DAY })).toString('base64url');
  assert.equal(verifySurveyToken(`${otherBody}.${sig}`, SECRET), null);
  assert.equal(verifySurveyToken(`${body}.${sig.slice(0, -2)}xx`, SECRET), null);
  assert.equal(verifySurveyToken(token, 'otra-clave'), null);
  for (const bad of ['', 'abc', `${token}.extra`, `.${sig}`, `${body}.`]) {
    assert.equal(verifySurveyToken(bad, SECRET), null, bad);
  }
});

test(`el enlace vence a los ${TOKEN_TTL_DAYS} días`, () => {
  const now = new Date('2026-12-27T13:00:00Z');
  const token = signSurveyToken(data, SECRET, now);
  assert.ok(verifySurveyToken(token, SECRET, new Date(now.getTime() + (TOKEN_TTL_DAYS - 1) * DAY)));
  assert.equal(verifySurveyToken(token, SECRET, new Date(now.getTime() + TOKEN_TTL_DAYS * DAY)), null);
});

test('el enlace no se parece a una sesión del portal', () => {
  const [body] = signSurveyToken(data, SECRET).split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  assert.equal(payload.userId, undefined, 'sin el campo que lee la sesión');
});

test(`la encuesta sale ${SURVEY_AFTER_DAYS} días después del vencimiento, con ${SURVEY_RETRY_DAYS} de margen`, () => {
  const inWindow = (expiredAt, now) => {
    const w = surveyWindow(now);
    return expiredAt > w.gt && expiredAt <= w.lte;
  };
  // Diego venció el 20 de diciembre a las 00:40 de Lima: el cron de las 8:00 del 27 le escribe.
  assert.equal(inWindow(data.expiredAt, new Date('2026-12-26T13:00:00Z')), false, 'el 26 todavía no');
  assert.equal(inWindow(data.expiredAt, new Date('2026-12-27T13:00:00Z')), true, 'el 27 sí');
  assert.equal(inWindow(data.expiredAt, new Date('2026-12-29T13:00:00Z')), true, 'si falló, se reintenta el 28 y el 29');
  assert.equal(inWindow(data.expiredAt, new Date('2026-12-30T13:00:00Z')), false, 'después ya no');
  // Al publicarla, a quien venció hace meses no le llega.
  assert.equal(inWindow(new Date('2026-09-01T05:00:00Z'), new Date('2026-12-27T13:00:00Z')), false);
});

test('los motivos tienen id único y etiqueta', () => {
  const ids = EXIT_REASONS.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const r of EXIT_REASONS) {
    assert.ok(isExitReason(r.id));
    assert.equal(exitReasonLabel(r.id), r.label);
    assert.match(r.id, /^[a-z-]+$/, 'el id va en la URL');
  }
  assert.equal(isExitReason('nada'), false);
  assert.equal(isExitReason(undefined), false);
});
