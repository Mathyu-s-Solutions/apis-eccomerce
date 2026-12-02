import { describe, expect, it } from 'vitest';
import type { CaptchaProvider } from '../src/common/captcha/captcha.provider';
import { UpstreamError } from '../src/common/errors/upstream.error';
import type { AppConfig } from '../src/config/configuration';
import { ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import { ShalomAuthError, type ShalomWebClient } from '../src/modules/shalom/shalom-web.client';
import { ShalomService } from '../src/modules/shalom/shalom.service';
import type { ProTrack, ShalomProService } from '../src/modules/shalom/pro/shalom-pro.service';
import { findProItem, mapProTracking, proItems, proLastPage } from '../src/modules/shalom/pro/shalom-pro-tracking';
import type { PrismaService } from '../src/prisma/prisma.service';

describe('listas de envíos de Shalom Pro', () => {
  // Forma real de GET /service-orders/shipments/pending-approval (2-dic-2026), sin datos personales.
  const pendingBody = {
    success: true,
    message: 'Lista de envíos pendientes de aprobación.',
    data: {
      success: true,
      message: 'Lista de envíos pendientes de aprobación.',
      data: {
        items: [
          {
            id: 21097988,
            serviceOrderIdEmpresarial: 109753711,
            guideNumber: '106282442',
            series: 'V367',
            origin: { id: 190, ubigeo: 'Lima - Lima - Miraflores' },
            destination: { id: 162, name: 'MIRAFLORES', ubigeo: 'Arequipa - Arequipa - Miraflores' },
            status: null,
            packageDelivered: false,
            wasDeletedOfEmpresarial: false,
            wasDeniedOfEmpresarial: false,
            createdAt: '2026-12-01 23:39:25',
          },
        ],
        meta: { current_page: 1, last_page: 2, per_page: 20, total: 3, totalPending: 3 },
      },
    },
  };

  it('lee los envíos y la paginación de la respuesta anidada', () => {
    expect(proItems(pendingBody)).toHaveLength(1);
    expect(proLastPage(pendingBody)).toBe(2);
    expect(proItems({ success: true, data: [] })).toEqual([]);
    expect(proLastPage({ success: true })).toBe(1);
  });

  it('encuentra la guía por ose_id o por número de guía', () => {
    const items = proItems(pendingBody);
    expect(findProItem(items, { oseId: '109753711', orderNumber: '' })).toBe(items[0]);
    expect(findProItem(items, { oseId: '1', orderNumber: '106282442' })).toBe(items[0]);
    expect(findProItem(items, { oseId: '1', orderNumber: '2' })).toBeUndefined();
  });

  it('pendiente = registrada, con la fecha en que se creó', () => {
    const t = mapProTracking('106282442', 'pending', proItems(pendingBody)[0]);
    expect(t).toMatchObject({
      carrier: 'shalom',
      trackingNumber: '106282442',
      status: 'REGISTERED',
      delivered: false,
      destination: 'MIRAFLORES',
      source: 'shalom-pro',
      events: [{ status: 'REGISTERED', rawStatus: 'registrado', at: '2026-12-01 23:39:25' }],
    });
  });

  it('etapas de la lista en tránsito, entregadas y anuladas', () => {
    const stage = (status: string) => mapProTracking('1', 'transit', { status }).status;
    expect(stage('en_origen')).toBe('REGISTERED');
    expect(stage('en_transito')).toBe('IN_TRANSIT');
    expect(stage('en_destino')).toBe('AT_DESTINATION');
    expect(stage('en_reparto')).toBe('OUT_FOR_DELIVERY');
    expect(mapProTracking('1', 'transit', { shipping_status: 'en_transito' }).status).toBe('IN_TRANSIT');
    expect(mapProTracking('1', 'transit', { status: 'en_destino', packageDelivered: true })).toMatchObject({ status: 'DELIVERED', delivered: true });
    expect(mapProTracking('1', 'history', { deliveredAt: '2026-12-03 10:00:00' })).toMatchObject({ status: 'DELIVERED', deliveredAt: '2026-12-03 10:00:00' });
    expect(mapProTracking('1', 'pending', { wasDeletedOfEmpresarial: true }).status).toBe('INCIDENT');
    // En tránsito el evento no lleva hora: el aviso sale solo cuando cambia la etapa.
    expect(mapProTracking('1', 'transit', { status: 'en_transito', updatedAt: '2026-12-02 10:00:00' }).events[0].at).toBeUndefined();
  });
});

describe('rastreo con el rastreo público de Shalom bloqueado', () => {
  /** Shalom rechaza todo rastreo público (403); `found: false` = no tiene la guía. */
  function setup(proResult?: ProTrack, opts: { found?: boolean } = {}) {
    const asked: unknown[] = [];
    const web = {
      trackSlot: async () => {},
      isolated: async () => {
        if (opts.found === false) return null;
        throw new ShalomAuthError('/rastrea/buscar', 403, 'No pudimos validar tu conexion.');
      },
    } as unknown as ShalomWebClient;
    const captcha = { getToken: async () => 'tok' } as unknown as CaptchaProvider;
    const config = { shalom: { tracking: { login: false }, captcha: { poolSize: 1 } } } as unknown as AppConfig;
    const guides = new ShalomGuideCache({ enabled: false } as unknown as PrismaService);
    const pro = proResult
      ? ({
          trackOwn: async (userId: string, by: unknown) => {
            asked.push({ userId, by });
            return proResult;
          },
        } as unknown as ShalomProService)
      : undefined;
    return { asked, shalom: new ShalomService(web, captcha, config, guides, undefined, pro) };
  }
  const guide = { orderNumber: '87654321', orderCode: 'XK29' };
  const proTracking = mapProTracking('87654321', 'transit', { status: 'en_transito' });

  it('una guía creada con la API se responde con su cuenta de Shalom Pro', async () => {
    const { asked, shalom } = setup({ kind: 'found', oseId: '999001', tracking: proTracking });
    expect(await shalom.trackGuide(guide, { userId: 'u1' })).toEqual({ oseId: '999001', tracking: proTracking });
    // Ya pausado el rastreo público: igual responde, sin preguntarle a Shalom.
    expect(await shalom.track(guide, { userId: 'u1' })).toMatchObject({ status: 'IN_TRANSIT', source: 'shalom-pro' });
    expect(await shalom.statusByOseId('999001', '87654321', 'u1')).toMatchObject({ trackingNumber: '87654321', source: 'shalom-pro' });
    expect(asked).toEqual([
      { userId: 'u1', by: { orderNumber: '87654321' } },
      { userId: 'u1', by: { orderNumber: '87654321' } },
      { userId: 'u1', by: { oseId: '999001' } },
    ]);
  });

  /** El 503 que recibe el cliente: mensaje, `detail.reason` y Retry-After. */
  async function blocked(p: Promise<unknown>) {
    const err = await p.then(
      () => {
        throw new Error('debía fallar');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UpstreamError);
    const e = err as UpstreamError;
    const body = e.getResponse() as { message: string; detail: { reason: string; retryAfterSeconds: number } };
    expect(e.getStatus()).toBe(503);
    expect(body.detail.retryAfterSeconds).toBe(15 * 60);
    expect(body.message).toContain('rastreo público');
    return body;
  }

  it('una guía que no se creó con la API: 503 que lo explica', async () => {
    const body = await blocked(setup({ kind: 'not-own' }).shalom.track(guide, { userId: 'u1' }));
    expect(body.detail.reason).toBe('not_created_with_api');
    expect(body.message).toContain('POST /v1/shalom/shipments');
  });

  it('sin cuenta del panel (API key suelta): no pregunta a Shalom Pro', async () => {
    const { asked, shalom } = setup({ kind: 'found', oseId: '1', tracking: proTracking });
    const body = await blocked(shalom.track(guide));
    expect(body.detail.reason).toBe('not_created_with_api');
    expect(asked).toEqual([]);
  });

  it('creada con una cuenta que ya no está conectada: dice cuál y cómo reconectarla', async () => {
    const body = await blocked(setup({ kind: 'account-gone', ref: 'default', createdAt: new Date('2026-11-24T15:00:00Z') }).shalom.track(guide, { userId: 'u1' }));
    expect(body.detail.reason).toBe('pro_account_disconnected');
    expect(body.message).toContain('"default" el 2026-11-24');
    expect(body.message).toContain('PUT /v1/shalom/pro/accounts/{account}');
  });

  it('no aparece en la cuenta, o no se pudo consultar Shalom Pro', async () => {
    expect((await blocked(setup({ kind: 'not-listed', account: 'tienda-2' }).shalom.track(guide, { userId: 'u1' }))).detail.reason).toBe('pro_guide_not_listed');
    const body = await blocked(setup({ kind: 'unavailable', account: 'default', message: 'Shalom Pro respondió 500' }).shalom.track(guide, { userId: 'u1' }));
    expect(body.detail.reason).toBe('pro_unavailable');
    expect(body.message).toContain('Shalom Pro respondió 500.');
  });

  it('una guía ajena que Shalom dice que no existe es 404 (Shalom Pro primero dijo que no era del cliente)', async () => {
    const { asked, shalom } = setup({ kind: 'not-own' }, { found: false });
    expect(await shalom.track(guide, { userId: 'u1' })).toBeNull();
    // Se consultó Shalom Pro primero (no era del cliente) y luego el rastreo público, que no la tiene.
    expect(asked).toEqual([{ userId: 'u1', by: { orderNumber: '87654321' } }]);
  });

  it('una guía del cliente se rastrea con su cuenta aunque el rastreo público no la tenga', async () => {
    // Shalom Pro primero: ni siquiera se llega a consultar el rastreo público.
    const { shalom } = setup({ kind: 'found', oseId: '1', tracking: proTracking }, { found: false });
    expect(await shalom.track(guide, { userId: 'u1' })).toMatchObject({ source: 'shalom-pro' });
  });
});

describe('rastreo arbitrario en modo navegador (patchright)', () => {
  function setup() {
    let webUsed = false;
    const asked: unknown[] = [];
    const web = { trackSlot: async () => {}, isolated: async () => { webUsed = true; return null; } } as unknown as ShalomWebClient;
    const captcha = { getToken: async () => { webUsed = true; return 'tok'; } } as unknown as CaptchaProvider;
    const config = { shalom: { tracking: { login: false }, trackingMode: 'browser', captcha: { poolSize: 1 } } } as unknown as AppConfig;
    const guides = new ShalomGuideCache({ enabled: false } as unknown as PrismaService);
    const browser = {
      enabled: true,
      lookup: async (by: unknown) => { asked.push(by); return { oseId: '7001', search: { estado: 'EN TRANSITO' } as never, message: 'En tránsito', data: {} }; },
    };
    const shalom = new ShalomService(web, captcha, config, guides, undefined, undefined, browser as never);
    return { shalom, asked, webUsed: () => webUsed };
  }

  it('la guía arbitraria por número+clave se rastrea con el navegador, no con el captcha/web', async () => {
    const { shalom, asked, webUsed } = setup();
    const r = await shalom.track({ orderNumber: '12345678', orderCode: 'AB12' });
    expect(r).not.toBeNull();
    expect(asked).toEqual([{ orderNumber: '12345678', orderCode: 'AB12' }]);
    expect(webUsed()).toBe(false);
  });
});
