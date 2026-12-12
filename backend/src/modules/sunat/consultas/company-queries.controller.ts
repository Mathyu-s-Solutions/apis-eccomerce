import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Query, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiProduces, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { SunatCompany } from '../../../../generated/prisma';
import { API_KEY_STORE, type ApiKeyRecord, type ApiKeyStore } from '../../../auth/api-key.store';
import { Cost, type CostFn } from '../../../auth/cost.decorator';
import { CurrentKey } from '../../../auth/current-key.decorator';
import { ForProduct } from '../../../auth/product.decorator';
import { Company, CompanyGuard } from '../company.guard';
import {
  MAX_PURCHASE_FILES,
  type PurchaseFilesDto,
  type PurchaseFilesQueryDto,
  PurchaseFilesQuerySchema,
  PurchaseFilesSchema,
  type SireQueryDto,
  SireQuerySchema,
  type ValidityDto,
  ValiditySchema,
} from '../dto/consultas.dto';
import { SunatValidationPipe } from '../sunat-validation.pipe';
import { lookupCost } from './consultas.controller';
import { type PurchaseFilesItem, PurchaseFilesService } from './purchase-files.service';
import { SireService } from './sire.service';
import { ValidityService } from './validity.service';

/**
 * La descarga de compras cobra un comprobante por cada uno que pide (en todos los
 * planes, como emitir); al responder se devuelve lo que no trajo archivos.
 */
export const purchaseFilesCost: CostFn = (req) => {
  const body = req.body as { comprobantes?: unknown } | undefined;
  if (Array.isArray(body?.comprobantes)) return Math.min(Math.max(body.comprobantes.length, 1), MAX_PURCHASE_FILES);
  const perPage = Number((req.query as { per_page?: unknown } | undefined)?.per_page ?? 20);
  return Number.isFinite(perPage) ? Math.min(Math.max(Math.floor(perPage), 1), MAX_PURCHASE_FILES) : 20;
};
/** Cada llamada son hasta 150 pedidos a SUNAT con las credenciales de la empresa. */
const DOWNLOADS_PER_MINUTE = { key: { limit: 4, ttl: 60_000 } };
const charged = (items: PurchaseFilesItem[]) => items.filter((i) => i.estado === 'ok' || i.estado === 'parcial').length;

const FILES_QUERY = [
  { name: 'archivos', required: false, example: 'xml,cdr,pdf', description: 'Qué archivos traer: xml, cdr, pdf (por defecto los tres)' },
  { name: 'formato', required: false, enum: ['json', 'zip'], description: '`json` (archivos en base64, por defecto) o `zip` (un ZIP con los archivos y un resumen.json)' },
] as const;

const SIRE_QUERY = [
  { name: 'period', required: true, example: '202609', description: 'Periodo AAAAMM' },
  { name: 'page', required: false, example: 1 },
  { name: 'per_page', required: false, example: 50, description: 'Hasta 100' },
  { name: 'start_date', required: false, example: '2026-09-01' },
  { name: 'end_date', required: false, example: '2026-09-30' },
  { name: 'document_type', required: false, example: '01', description: '01 factura, 03 boleta, 07 nota de crédito, 08 nota de débito' },
  { name: 'document_ruc', required: false, description: 'RUC del proveedor (compras) o documento del cliente (ventas)' },
  { name: 'refresh', required: false, enum: ['1', '0'], description: 'Vuelve a pedir la propuesta a SUNAT (se guarda 10 minutos)' },
] as const;

/** Consultas que se hacen con las credenciales de la empresa: validez de comprobantes y SIRE. */
@ApiTags('sunat · consultas')
@ApiSecurity('api-key')
@ApiHeader({ name: 'x-ruc', required: false, description: 'RUC de la empresa que consulta. Solo hace falta si tu cuenta tiene más de una.' })
@ForProduct('sunat')
@UseGuards(CompanyGuard)
@Controller('sunat')
export class CompanyQueriesController {
  constructor(
    private readonly validity: ValidityService,
    private readonly sire: SireService,
    private readonly purchaseFiles: PurchaseFilesService,
    @Inject(API_KEY_STORE) private readonly store: ApiKeyStore,
  ) {}

  /** Devuelve la cuota reservada de lo que no trajo archivos y arma la respuesta (JSON o ZIP). */
  private async filesResponse(
    key: ApiKeyRecord | undefined,
    reserved: number,
    result: { resumen: object; items: PurchaseFilesItem[] },
    formato: 'json' | 'zip',
    zipName: string,
    extra: object = {},
  ) {
    const unused = reserved - charged(result.items);
    if (key && unused > 0) await this.store.refund(key, unused, 'sunat').catch(() => undefined);
    if (formato === 'zip') {
      return new StreamableFile(this.purchaseFiles.zip(result, extra), { type: 'application/zip', disposition: `attachment; filename="${zipName}"` });
    }
    return { success: true, message: 'Descarga de comprobantes de compras realizada', payload: { ...extra, ...result } };
  }

  @Post(['cpe/validez', 'cpe/validity'])
  @HttpCode(HttpStatus.OK)
  @Cost(lookupCost)
  @ApiOperation({
    summary: 'Consulta de validez de un comprobante de cualquier emisor',
    description:
      'Usa la consulta integrada oficial de SUNAT con las credenciales de API de tu empresa (`api_client_id` y `api_client_secret`). ' +
      'Devuelve si el comprobante existe, está aceptado o anulado, y el estado y condición del RUC emisor.',
  })
  @ApiBody({ schema: { type: 'object', example: { documento: 'factura', ruc_emisor: '20553300429', serie: 'FF01', numero: 2259, fecha_de_emision: '2024-07-12', total: '3411.38' } } })
  async check(@Company() company: SunatCompany, @Body(new SunatValidationPipe(ValiditySchema)) dto: ValidityDto) {
    return { success: true, message: 'Consulta realizada correctamente', payload: await this.validity.check(company, dto) };
  }

  @Get(['rce', 'sire/rce'])
  @Cost(lookupCost)
  @ApiOperation({
    summary: 'Reporte de compras (SIRE · RCE): comprobantes que tus proveedores emitieron a tu RUC',
    description: 'La propuesta del Registro de Compras Electrónico de SUNAT para el periodo, paginada. Necesita las credenciales de API y el usuario SOL de la empresa.',
  })
  @ApiQuery(SIRE_QUERY[0])
  @ApiQuery(SIRE_QUERY[1])
  @ApiQuery(SIRE_QUERY[2])
  @ApiQuery(SIRE_QUERY[3])
  @ApiQuery(SIRE_QUERY[4])
  @ApiQuery(SIRE_QUERY[5])
  @ApiQuery(SIRE_QUERY[6])
  @ApiQuery(SIRE_QUERY[7])
  async purchases(@Company() company: SunatCompany, @Query(new SunatValidationPipe(SireQuerySchema)) q: SireQueryDto) {
    return { success: true, message: 'Reporte de compras obtenido correctamente', payload: await this.sire.report(company, 'rce', q) };
  }

  @Get(['rvie', 'sire/rvie'])
  @Cost(lookupCost)
  @ApiOperation({
    summary: 'Reporte de ventas (SIRE · RVIE): comprobantes emitidos por tu RUC',
    description: 'La propuesta del Registro de Ventas e Ingresos Electrónico de SUNAT para el periodo, paginada. Necesita las credenciales de API y el usuario SOL de la empresa.',
  })
  @ApiQuery(SIRE_QUERY[0])
  @ApiQuery(SIRE_QUERY[1])
  @ApiQuery(SIRE_QUERY[2])
  @ApiQuery(SIRE_QUERY[3])
  @ApiQuery(SIRE_QUERY[4])
  @ApiQuery(SIRE_QUERY[5])
  @ApiQuery(SIRE_QUERY[6])
  @ApiQuery(SIRE_QUERY[7])
  async sales(@Company() company: SunatCompany, @Query(new SunatValidationPipe(SireQuerySchema)) q: SireQueryDto) {
    return { success: true, message: 'Reporte de ventas obtenido correctamente', payload: await this.sire.report(company, 'rvie', q) };
  }

  @Post(['rce/files', 'rce/archivos'])
  @HttpCode(HttpStatus.OK)
  @Throttle(DOWNLOADS_PER_MINUTE)
  @Cost(purchaseFilesCost)
  @ApiProduces('application/json', 'application/zip')
  @ApiOperation({
    summary: 'Descarga masiva del XML, CDR y PDF de comprobantes que recibiste (compras)',
    description:
      `Hasta ${MAX_PURCHASE_FILES} facturas, boletas o notas por llamada, tal como las tiene SUNAT. Necesita las credenciales de API y el usuario SOL de la empresa, ` +
      'y que SUNAT le haya habilitado a esas credenciales la consulta de comprobantes (si no, responde 422). ' +
      'Cada comprobante vuelve con su `estado` (ok, parcial, no_encontrado, no_disponible, error o pendiente) y sus archivos en base64; con `formato: zip`, en un ZIP. ' +
      'Consume uno de la cuota por comprobante que trae archivos.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      example: { comprobantes: [{ ruc_emisor: '20553300429', documento: 'factura', serie: 'F001', numero: 2259 }], archivos: ['xml', 'cdr', 'pdf'], formato: 'json' },
    },
  })
  async purchaseFilesByList(
    @Company() company: SunatCompany,
    @CurrentKey() key: ApiKeyRecord | undefined,
    @Body(new SunatValidationPipe(PurchaseFilesSchema)) dto: PurchaseFilesDto,
  ) {
    const result = await this.purchaseFiles.download(company, dto.comprobantes, dto.archivos);
    return this.filesResponse(key, Math.min(dto.comprobantes.length, MAX_PURCHASE_FILES), result, dto.formato, `compras-${company.ruc}.zip`);
  }

  @Get(['rce/files', 'rce/archivos'])
  @Throttle(DOWNLOADS_PER_MINUTE)
  @Cost(purchaseFilesCost)
  @ApiProduces('application/json', 'application/zip')
  @ApiOperation({
    summary: 'Descarga masiva del XML, CDR y PDF de tus compras de un periodo (SIRE)',
    description:
      `Toma una página del reporte de compras del SIRE (mismos filtros que GET /sunat/rce, hasta ${MAX_PURCHASE_FILES} por página) y descarga los archivos de cada comprobante. ` +
      'Recorre las páginas con `page` hasta `paginate.total_pages`. Consume uno de la cuota por comprobante que trae archivos.',
  })
  @ApiQuery(SIRE_QUERY[0])
  @ApiQuery(SIRE_QUERY[1])
  @ApiQuery({ name: 'per_page', required: false, example: 20, description: `Hasta ${MAX_PURCHASE_FILES}` })
  @ApiQuery(SIRE_QUERY[3])
  @ApiQuery(SIRE_QUERY[4])
  @ApiQuery(SIRE_QUERY[5])
  @ApiQuery(SIRE_QUERY[6])
  @ApiQuery(SIRE_QUERY[7])
  @ApiQuery(FILES_QUERY[0])
  @ApiQuery(FILES_QUERY[1])
  async purchaseFilesByPeriod(
    @Company() company: SunatCompany,
    @CurrentKey() key: ApiKeyRecord | undefined,
    @Query(new SunatValidationPipe(PurchaseFilesQuerySchema)) q: PurchaseFilesQueryDto,
  ) {
    const { paginate, consultado, ...result } = await this.purchaseFiles.byPeriod(company, q);
    return this.filesResponse(key, q.per_page, result, q.formato, `compras-${company.ruc}-${q.period}-p${q.page}.zip`, { paginate, consultado });
  }
}
