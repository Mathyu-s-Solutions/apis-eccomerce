import { describe, expect, it } from 'vitest';
import type { CaptchaProvider } from '../src/common/captcha/captcha.provider';
import type { SecretBox } from '../src/common/crypto/secret-box';
import { UpstreamError } from '../src/common/errors/upstream.error';
import type { AppConfig } from '../src/config/configuration';
import { guideKey, ShalomGuideCache } from '../src/modules/shalom/shalom-guide-cache';
import { PLATFORM, ShalomTrackingAuth } from '../src/modules/shalom/shalom-tracking-auth';
import { ShalomAuthError, type ShalomPost, type ShalomWebClient } from '../src/modules/shalom/shalom-web.client';
import { ShalomService } from '../src/modules/shalom/shalom.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/** Shalom simulado: cuentas que entran, logins y lo que llega a rastrea/*. */
function setup(opts: { platform?: boolean; accounts?: Record<string, Array<{ ref: string; email: string; password: string }>> } = {}) {
  const good = new Map([
    ['diego@tienda.pe', 'clave-diego'],
    ['plataforma@mathyu.pe', 'clave-plataforma'],
  ]);
  const logins: string[] = [];
  const dbReads: string[] = [];
  let captchas = 0;
  let n = 0;
  const web = {
    post: async (route: string, body: Record<string, string>) => {
      expect(route).toBe('pro/login');
      expect(body.recaptcha_token).toMatch(/^captcha-rastrea_login/);
      logins.push(body.email);
      if (good.get(body.email) !== body.password) throw new UpstreamError('shalom', 'Credenciales incorrectas.', { status: 400 });
      return { success: true, data: { token: { access_token: `tok-${body.email}-${++n}`, expires_in: 3600 } } };
    },
  } as unknown as ShalomWebClient;
  const captcha = { getToken: async (action: string) => `captcha-${action}-${++captchas}` } as unknown as CaptchaProvider;
  const prisma = {
    enabled: true,
    shalomProAccount: {
      findMany: async ({ where }: { where?: { userId: string } }) => {
        if (!where) {
          dbReads.push('todas');
          return Object.entries(opts.accounts ?? {}).flatMap(([userId, list]) =>
            list.map((a, i) => ({ userId, ...a, password: `sealed:${a.password}`, createdAt: new Date(i) })),
          );
        }
        dbReads.push(where.userId);
        return (opts.accounts?.[where.userId] ?? []).map((a, i) => ({ ...a, password: `sealed:${a.password}`, createdAt: new Date(i) }));
      },
    },
  } as unknown as PrismaService;
  const secrets = { available: true, open: (s: string) => s.replace('sealed:', '') } as unknown as SecretBox;
  const config = {
    shalom: { tracking: opts.platform === false ? { login: true } : { login: true, email: 'plataforma@mathyu.pe', password: 'clave-plataforma' }, captcha: { poolSize: 1 } },
  } as unknown as AppConfig;
  const auth = new ShalomTrackingAuth(config, web, captcha, prisma, secrets);
  return { auth, logins, dbReads, config, captcha, web };
}

describe('sesión de Shalom Pro para rastrear (Shalom la exige desde el 30-nov-2026)', () => {
  it('con las cuentas cargadas en el tick, una sesión nueva no lee la base', async () => {
    const { auth, logins, dbReads } = setup({ accounts: { u1: [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }] } });
    await auth.loadAccounts();
    expect(dbReads).toEqual(['todas']);
    expect((await auth.token('u1')).key).toBe('user:u1');
    expect((await auth.token('u9')).key).toBe(PLATFORM); // sin cuenta: la de la plataforma
    expect(dbReads).toEqual(['todas']);
    expect(logins).toEqual(['diego@tienda.pe', 'plataforma@mathyu.pe']);
  });

  it('si el cliente conecta o quita su cuenta después de la carga, esa se mira en la base', async () => {
    const accounts: Record<string, Array<{ ref: string; email: string; password: string }>> = {};
    const { auth, dbReads } = setup({ accounts });
    await auth.loadAccounts();
    accounts.u1 = [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }];
    auth.forget('u1');
    expect((await auth.token('u1')).key).toBe('user:u1');
    expect(dbReads).toEqual(['todas', 'u1']);
  });

  it('una carga de hace más de una hora ya no vale: vuelve a la base', async () => {
    const { auth, dbReads } = setup({ accounts: { u1: [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }] } });
    await auth.loadAccounts(Date.now() - 2 * 3_600_000);
    expect((await auth.token('u1')).key).toBe('user:u1');
    expect(dbReads).toEqual(['todas', 'u1']);
  });

  it('el cliente rastrea con su cuenta de Shalom Pro; el token queda en memoria', async () => {
    const { auth, logins, dbReads } = setup({ accounts: { u1: [{ ref: 'tienda-2', email: 'otra@tienda.pe', password: 'x' }, { ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }] } });
    expect(await auth.token('u1')).toEqual({ key: 'user:u1', token: 'tok-diego@tienda.pe-1', fresh: true });
    expect(await auth.token('u1')).toEqual({ key: 'user:u1', token: 'tok-diego@tienda.pe-1', fresh: false });
    expect(logins).toEqual(['diego@tienda.pe']);
    expect(dbReads).toEqual(['u1']);
  });

  it('sin cuenta de Shalom Pro usa la de la plataforma, y no vuelve a mirar la base en cada consulta', async () => {
    const { auth, logins, dbReads } = setup();
    expect((await auth.token('u2')).key).toBe(PLATFORM);
    expect((await auth.token('u2')).key).toBe(PLATFORM);
    expect((await auth.token()).key).toBe(PLATFORM);
    expect(dbReads).toEqual(['u2']);
    expect(logins).toEqual(['plataforma@mathyu.pe']);
  });

  it('si la cuenta del cliente no entra (cambió la contraseña), rastrea con la de la plataforma', async () => {
    const { auth, logins } = setup({ accounts: { u3: [{ ref: 'default', email: 'diego@tienda.pe', password: 'vieja' }] } });
    expect((await auth.token('u3')).key).toBe(PLATFORM);
    expect(logins).toEqual(['diego@tienda.pe', 'plataforma@mathyu.pe']);
  });

  it('al reconectar su cuenta se vuelve a mirar', async () => {
    const accounts: Record<string, Array<{ ref: string; email: string; password: string }>> = {};
    const { auth, dbReads } = setup({ accounts });
    expect((await auth.token('u4')).key).toBe(PLATFORM);
    accounts.u4 = [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }];
    expect((await auth.token('u4')).key).toBe(PLATFORM);
    auth.forget('u4');
    expect((await auth.token('u4')).key).toBe('user:u4');
    expect(dbReads).toEqual(['u4', 'u4']);
  });

  it('sin cuenta del cliente ni de la plataforma: 503 que dice qué hacer', async () => {
    const { auth } = setup({ platform: false });
    const err = await auth.token('u5').catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.getStatus()).toBe(503);
    expect(err.message).toContain('PUT /v1/shalom/pro/account');
  });

  it('varias consultas a la vez inician sesión una sola vez', async () => {
    const { auth, logins } = setup();
    await Promise.all([auth.token(), auth.token(), auth.token()]);
    expect(logins).toHaveLength(1);
  });

  type Post = (r: string, b: Record<string, string>, h?: Record<string, string>) => Promise<unknown>;

  /**
   * Shalom simulado para rastrear: rechaza las próximas `reject` búsquedas con 403. `isolated` hace
   * lo que el real: reutiliza la sesión; al abrir una nueva inicia sesión en ella (el mismo `post`)
   * y manda su token en cada llamada; si Shalom rechaza (o el login falla), la descarta.
   */
  function tracking(s: ReturnType<typeof setup>, reject: number, guides = new ShalomGuideCache({ enabled: false } as unknown as PrismaService)) {
    const seen: Array<{ route: string; token?: string }> = [];
    const state = { rejectNext: reject, open: false, headers: {} as Record<string, string> };
    const post: Post = async (route, body, headers) => {
      if (route === 'pro/login') return s.web.post(route, body);
      seen.push({ route, token: headers?.['x-auth-token'] });
      if (route === 'rastrea/buscar' && state.rejectNext-- > 0) throw new ShalomAuthError('/rastrea/buscar', 403);
      return route === 'rastrea/buscar' ? { data: { ose_id: 555 } } : { message: 'ok', data: {} };
    };
    const web = {
      trackSlot: async () => {},
      isolated: async <T>(fn: (post: Post) => Promise<T>, loginFn?: (post: Post) => Promise<Record<string, string>>) => {
        if (!state.open) {
          state.open = true;
          state.headers = {};
          if (loginFn) {
            try {
              state.headers = await loginFn(post);
            } catch (err) {
              state.open = false;
              throw err;
            }
          }
        }
        const h = state.headers;
        try {
          return await fn((route, body, extra) => post(route, body, { ...h, ...extra }));
        } catch (err) {
          if (err instanceof ShalomAuthError) state.open = false;
          throw err;
        }
      },
    } as unknown as ShalomWebClient;
    return { seen, state, shalom: new ShalomService(web, s.captcha, s.config, guides, s.auth) };
  }

  it('el login va en la misma sesión que buscar y estados; si Shalom rechaza una sesión reutilizada, entra en otra y reintenta una vez', async () => {
    const s = setup();
    const { seen, state, shalom } = tracking(s, 0);
    expect(await shalom.statusByOseId('555')).not.toBeNull();
    // La segunda consulta reutiliza la sesión (sin login); Shalom ya no la acepta.
    state.rejectNext = 1;
    expect(await shalom.statusByOseId('556')).not.toBeNull();
    expect(s.logins).toEqual(['plataforma@mathyu.pe', 'plataforma@mathyu.pe']);
    expect(seen).toEqual([
      { route: 'rastrea/buscar', token: 'tok-plataforma@mathyu.pe-1' },
      { route: 'rastrea/estados', token: 'tok-plataforma@mathyu.pe-1' },
      { route: 'rastrea/buscar', token: 'tok-plataforma@mathyu.pe-1' },
      { route: 'rastrea/buscar', token: 'tok-plataforma@mathyu.pe-2' },
      { route: 'rastrea/estados', token: 'tok-plataforma@mathyu.pe-2' },
    ]);
  });

  it('si la cuenta del cliente no entra, rastrea con la de la plataforma (en la misma sesión) sin pausar ni volver a mirar la base', async () => {
    const s = setup({ accounts: { u3: [{ ref: 'default', email: 'diego@tienda.pe', password: 'vieja' }] } });
    const { seen, state, shalom } = tracking(s, 0);
    expect(await shalom.track({ orderNumber: '12345678', orderCode: 'AB12' }, { userId: 'u3' })).not.toBeNull();
    expect(s.logins).toEqual(['diego@tienda.pe', 'plataforma@mathyu.pe']);
    expect(seen[0]).toEqual({ route: 'rastrea/buscar', token: 'tok-plataforma@mathyu.pe-1' });
    // Otra sesión: ya no prueba su cuenta ni lee la base (por SKIP_MS).
    state.open = false;
    expect(await shalom.track({ orderNumber: '87654321', orderCode: 'CD34' }, { userId: 'u3' })).not.toBeNull();
    expect(s.logins).toEqual(['diego@tienda.pe', 'plataforma@mathyu.pe', 'plataforma@mathyu.pe']);
    expect(s.dbReads).toEqual(['u3']);
  });

  it('si Shalom rechaza el captcha del login, pausa sin probar la cuenta de la plataforma ni dejar de usar la del cliente', async () => {
    const s = setup({ accounts: { u1: [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }] } });
    const rejectCaptcha: Post = async (_route, body) => {
      s.logins.push(body.email);
      throw new UpstreamError('shalom', 'Verificación de seguridad fallida.', { status: 400 });
    };
    (s.web as unknown as { post: Post }).post = rejectCaptcha;
    const { seen, shalom } = tracking(s, 0);
    const err = await shalom.track({ orderNumber: '12345678', orderCode: 'AB12' }, { userId: 'u1' }).catch((e) => e);
    expect(err).toBeInstanceOf(ShalomAuthError);
    expect(err.getStatus()).toBe(503);
    expect(s.logins).toEqual(['diego@tienda.pe']);
    expect(seen).toEqual([]);
    // Su cuenta no queda descartada: el próximo login (pasada la pausa) vuelve a ser con la suya.
    await expect(s.auth.loginInSession(rejectCaptcha as ShalomPost, 'u1')).rejects.toThrow(/Verificación/);
    expect(s.logins).toEqual(['diego@tienda.pe', 'diego@tienda.pe']);
    expect(s.dbReads).toEqual(['u1', 'u1']);
  });

  it('con el login apagado rastrea sin sesión; si Shalom rechaza, también pausa', async () => {
    const s = setup();
    (s.config.shalom.tracking as { login: boolean }).login = false;
    const { seen, shalom } = tracking(s, 100);
    await expect(shalom.statusByOseId('555')).rejects.toBeInstanceOf(ShalomAuthError);
    await expect(shalom.statusByOseId('556')).rejects.toBeInstanceOf(ShalomAuthError);
    expect(s.logins).toEqual([]);
    expect(seen).toEqual([{ route: 'rastrea/buscar', token: undefined }]);
  });

  it('con el rastreo pausado, una guía que la instancia no conoce responde 503 sin leer la base; una que sabe inexistente, 404', async () => {
    const s = setup();
    (s.config.shalom.tracking as { login: boolean }).login = false;
    const noDb = new Proxy({ enabled: true } as Record<string, unknown>, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        throw new Error(`no debía tocar la base (prisma.${String(prop)})`);
      },
    }) as unknown as PrismaService;
    const guides = new ShalomGuideCache(noDb);
    const { shalom } = tracking(s, 100, guides);
    // Shalom rechaza (por ose_id, sin caché de guías): se pausa.
    await expect(shalom.statusByOseId('555')).rejects.toBeInstanceOf(ShalomAuthError);
    await expect(shalom.track({ orderNumber: '12345678', orderCode: 'AB12' })).rejects.toBeInstanceOf(ShalomAuthError);
    guides.markMissing(await guideKey('87654321', 'CD34'));
    expect(await shalom.track({ orderNumber: '87654321', orderCode: 'CD34' })).toBeNull();
  });

  it('si Shalom no deja iniciar sesión con la cuenta de la plataforma, pausa: no reintenta el login en cada consulta', async () => {
    const s = setup();
    (s.config.shalom.tracking as { password: string }).password = 'equivocada';
    const { seen, shalom } = tracking(s, 0);
    await expect(shalom.statusByOseId('555')).rejects.toBeInstanceOf(ShalomAuthError);
    await expect(shalom.statusByOseId('556')).rejects.toBeInstanceOf(ShalomAuthError);
    expect(s.logins).toEqual(['plataforma@mathyu.pe']);
    expect(seen).toEqual([]);
  });

  it('si Shalom rechaza aun con sesión recién iniciada, pausa el rastreo: no vuelve a iniciar sesión ni gasta captcha', async () => {
    const s = setup({ accounts: { u1: [{ ref: 'default', email: 'diego@tienda.pe', password: 'clave-diego' }] } });
    const { seen, shalom } = tracking(s, 100);
    const first = await shalom.track({ orderNumber: '12345678', orderCode: 'AB12' }, { userId: 'u1' }).catch((e) => e);
    expect(first).toBeInstanceOf(ShalomAuthError);
    expect(first.getStatus()).toBe(503);
    expect(first.getResponse().detail.retryAfterSeconds).toBe(15 * 60);
    expect(s.logins).toEqual(['diego@tienda.pe']);
    expect(seen).toHaveLength(1);
    // Las siguientes fallan al toque: sin login, sin captcha, sin llamar a Shalom.
    for (const userId of ['u1', undefined]) {
      await expect(shalom.track({ orderNumber: '87654321', orderCode: 'CD34' }, { userId })).rejects.toBeInstanceOf(ShalomAuthError);
    }
    expect(s.logins).toEqual(['diego@tienda.pe']);
    expect(seen).toHaveLength(1);
  });
});
