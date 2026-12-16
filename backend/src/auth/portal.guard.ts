import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../config/configuration';

const USER_PROP = 'portalUserId';

/**
 * Solo el portal: `x-portal-secret` (PORTAL_API_SECRET) y el usuario de la
 * sesión en `x-portal-user`. El portal ya autenticó a la persona.
 */
@Injectable()
export class PortalGuard implements CanActivate {
  constructor(@Inject(CONFIG_TOKEN) private readonly config: AppConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    const expected = this.config.portal.secret;
    if (!expected) throw new NotFoundException();
    const req = ctx.switchToHttp().getRequest();
    const given = Buffer.from(String(req.headers['x-portal-secret'] ?? ''));
    const want = Buffer.from(expected);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new UnauthorizedException();
    const userId = String(req.headers['x-portal-user'] ?? '').trim();
    if (!/^[\w-]{3,64}$/.test(userId)) throw new UnauthorizedException();
    req[USER_PROP] = userId;
    return true;
  }
}

export const PortalUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest()[USER_PROP]);
