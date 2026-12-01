import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaClient } from '../../generated/prisma';
import { CONFIG_TOKEN, type AppConfig } from '../config/configuration';

/**
 * Cliente Prisma gestionado por Nest. Solo se usa si hay DATABASE_URL, así la
 * app sigue arrancando sin BD (store de API keys en memoria).
 *
 * No conecta al arrancar: conecta en la primera consulta. Cada conexión despierta Neon
 * (5 min encendido como mínimo), y una instancia nueva de Cloud Run no siempre la necesita.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor(@Inject(CONFIG_TOKEN) private readonly config: AppConfig) {
    super(
      config.auth.databaseUrl
        ? { datasourceUrl: config.auth.databaseUrl }
        : {},
    );
  }

  get enabled(): boolean {
    return !!this.config.auth.databaseUrl;
  }

  /** Después de las escrituras diferidas (DeferredWrites, en beforeApplicationShutdown). */
  async onApplicationShutdown(): Promise<void> {
    if (this.enabled) await this.$disconnect();
  }
}
