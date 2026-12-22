import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG_TOKEN, type AppConfig } from '../../../config/configuration';
import { blobSourceFrom } from './blob-source';
import { type ReniecRecord, ReniecReader } from './reniec.reader';
import type { ReniecMatch } from './reniec-search';

@Injectable()
export class ReniecService {
  private readonly logger = new Logger(ReniecService.name);
  private readonly reader?: ReniecReader;

  constructor(@Inject(CONFIG_TOKEN) config: AppConfig) {
    const url = config.sunat.reniecUrl;
    if (url) this.reader = new ReniecReader(blobSourceFrom(url, {
      r2AccountId: config.r2?.accountId,
      r2AccessKeyId: config.r2?.accessKeyId,
      r2SecretKey: config.r2?.secretKey,
    }));
    else this.logger.log('Sin RENIEC_URL: las consultas de DNI usarán solo el padrón de SUNAT.');
  }

  isConfigured(): boolean {
    return !!this.reader;
  }

  async lookup(dni: string): Promise<ReniecRecord | null> {
    if (!this.reader) return null;
    try {
      return await this.reader.find(dni);
    } catch (e) {
      this.logger.error(`No se pudo leer el índice RENIEC: ${String(e)}`);
      return null;
    }
  }

  /**
   * Busca personas por nombre o apellido con tolerancia a erratas. Solo para el
   * panel de admin: recorre todo el padrón, así que es una operación pesada.
   */
  async search(query: string, limit = 50): Promise<ReniecMatch[]> {
    if (!this.reader) return [];
    try {
      return await this.reader.search(query, limit);
    } catch (e) {
      this.logger.error(`No se pudo buscar en el índice RENIEC: ${String(e)}`);
      throw e;
    }
  }
}
