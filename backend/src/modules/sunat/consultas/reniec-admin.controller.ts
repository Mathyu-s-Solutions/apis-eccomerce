import { BadRequestException, Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { PortalGuard } from '../../../auth/portal.guard';
import { Public } from '../../../auth/public.decorator';
import { isValidDni, rucFromDni } from '../core/ruc';
import { ubigeoNames } from '../core/ubigeos';
import { PadronService } from './padron.service';
import { ReniecService } from './reniec.service';

/**
 * Consulta de personas del padrón RENIEC para el panel de admin: búsqueda difusa por
 * nombre y ficha completa por DNI (con todos los campos del padrón más los datos de
 * SUNAT si la persona tiene RUC). Son datos personales (Ley 29733), así que va solo
 * por el portal (PortalGuard) y el frontend lo expone únicamente al admin; nunca en
 * la API pública con API key.
 */
@ApiExcludeController()
@Public()
@UseGuards(PortalGuard)
@Controller('internal/portal/reniec')
export class ReniecAdminController {
  constructor(
    private readonly reniec: ReniecService,
    private readonly padron: PadronService,
  ) {}

  @Get('search')
  async search(@Query('q') q?: string, @Query('limit') limit?: string) {
    const query = (q ?? '').trim();
    if (query.replace(/[^A-Za-zÀ-ÿ]/g, '').length < 2) {
      throw new BadRequestException('Escribe al menos dos letras del nombre o apellido.');
    }
    if (!this.reniec.isConfigured()) {
      throw new BadRequestException('El padrón RENIEC no está disponible en este servidor.');
    }
    const n = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const results = await this.reniec.search(query, n);
    return { query, count: results.length, results };
  }

  @Get('dni/:dni')
  async dni(@Param('dni') raw: string) {
    const dni = (raw ?? '').trim().replace(/\D/g, '').padStart(8, '0');
    if (!isValidDni(dni)) throw new BadRequestException('El DNI debe tener 8 dígitos.');

    const [record, sunat] = await Promise.all([
      this.reniec.lookup(dni),
      this.padron.dni(dni).catch(() => null),
    ]);

    const fields = record?.fields ?? [];
    return {
      dni,
      configured: this.reniec.isConfigured(),
      found: !!record || !!sunat,
      nombre: record?.nombre ?? sunat?.razon_social ?? null,
      // Todas las columnas del padrón, crudas (el frontend las etiqueta). Ver reniec-build.mjs.
      fields,
      // El ubigeo de nacimiento (campo 8) es un código de 6 dígitos; lo resolvemos aquí
      // porque la tabla de ubigeos vive en el backend.
      lugarNacimiento: ubigeoNames(fields[8]),
      ruc: rucFromDni(dni),
      sunat,
    };
  }
}
