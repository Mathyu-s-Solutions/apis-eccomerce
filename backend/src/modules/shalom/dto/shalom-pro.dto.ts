import { z } from 'zod';

/** Cuenta de Shalom Pro (pro.shalom.pe) del cliente: con ella se crean las guías. */
export const ShalomProAccountSchema = z.object({
  email: z.string().trim().toLowerCase().email('email no es un correo válido'),
  password: z.string().min(1, 'password es requerido').max(200),
});
export type ShalomProAccountDto = z.infer<typeof ShalomProAccountSchema>;

/** Cuenta de PUT /shalom/pro/account (la única, salvo con varias conectadas). */
export const DEFAULT_PRO_ACCOUNT = 'default';

/** Identificador de una cuenta de Shalom Pro que elige el cliente (p. ej. el id de su negocio). */
export const PRO_ACCOUNT_REF = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const PRO_ACCOUNT_REF_HINT = 'account: el identificador de la cuenta de Shalom Pro (letras, números, "_", "." o "-"; hasta 64)';

/** Tamaños de Shalom: los mismos de POST /quote, más `custom` (otra medida, por peso o volumen). */
export const SHALOM_PACKAGES = ['envelope', 'xxs', 'xs', 's', 'm', 'l', 'custom'] as const;
export type ShalomPackage = (typeof SHALOM_PACKAGES)[number];

/**
 * "Declaración jurada · Usted declara enviar" de Shalom Pro, con el texto exacto de sus
 * opciones (`sworn-declaration-*.js` del portal, 4-dic-2026). Shalom la exige si ni el
 * remitente ni el destinatario tienen RUC (ver `needsDeclaration`), con o sin guías de remisión.
 */
export const SHALOM_DECLARATIONS = {
  documents: 'Documentos (Uso personal)',
  clothes: 'Ropa (Uso personal)',
  appliances: 'Electrodomésticos (Uso personal)',
  shoes: 'Calzado (Uso personal)',
  parts: 'Repuestos (Uso personal)',
  toys: 'Juguetes (Uso personal)',
  cosmetics: 'Cosméticos / Bisutería (Uso personal)',
  tools: 'Herramientas / Ferretería (Uso personal)',
} as const;
export type ShalomDeclaration = keyof typeof SHALOM_DECLARATIONS;
const DECLARATION_KEYS = Object.keys(SHALOM_DECLARATIONS) as [ShalomDeclaration, ...ShalomDeclaration[]];

/** Como el portal: la declaración va salvo que el remitente o el destinatario tenga RUC (11 dígitos). */
export function needsDeclaration(senderDocument: string, recipientDocument: string): boolean {
  return senderDocument.length !== 11 && recipientDocument.length !== 11;
}

export const DECLARATION_HINT =
  `declaration: lo que envías, para la declaración jurada de Shalom Pro: ${DECLARATION_KEYS.map((k) => `${k} (${SHALOM_DECLARATIONS[k]})`).join(', ')}`;

/**
 * Cobro Seguro de Shalom Pro: el destinatario paga el producto al recoger y Shalom se lo deposita al
 * remitente en 48 h hábiles, con 5% de comisión. Hasta S/2000, 1 paquete hasta el tamaño L y solo
 * entrega en agencia (PDF "Cobro Seguro" del portal y `ServicioCobranza` de `FormEnvio-*.js`, 11-dic-2026).
 * La cuenta lo activa una vez en pro.shalom.pe/cobroseguro (cuenta BCP o BBVA a nombre del titular).
 */
export const SECURE_COLLECTION = { maxPen: 2000, commissionRate: 0.05, activateUrl: 'https://pro.shalom.pe/cobroseguro' } as const;

/** Claves que Shalom Pro no acepta (números repetidos o consecutivos), más 0000 y 0123. */
export const WEAK_SECURITY_CODES = ['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '0123', '1234', '2345', '3456', '4567', '5678', '6789'];

/** Tipo de documento por su largo, como en Shalom Pro. */
export function documentType(document: string): 'DNI' | 'CE' | 'RUC' | 'PS' | null {
  if (!/^\d+$/.test(document)) return null;
  if (document.length === 8) return 'DNI';
  if (document.length === 9) return 'CE';
  if (document.length === 11) return /^(10|20)/.test(document) ? 'RUC' : null;
  if (document.length === 12) return 'PS';
  return null;
}

const phone = z.string().trim().regex(/^9\d{8}$/, 'debe ser un celular de 9 dígitos');
const agencyCode = (field: string) => z.string().trim().regex(/^\d{1,6}$/, `${field}: el code de la agencia (GET /v1/shalom/agencies)`);
/** Topes del formulario de Shalom Pro ("Otra medida"): cada lado hasta 1.5 m y el peso hasta 500 kg. */
export const SHALOM_MAX_SIDE_CM = 150;
export const SHALOM_MAX_WEIGHT_KG = 500;
const measure = (field: string, max: number, unit: string) =>
  z
    .number({ error: `${field}: un número en ${unit}` })
    .positive(`${field}: mayor que 0`)
    .max(max, `${field}: hasta ${max} ${unit} (el máximo de Shalom Pro)`)
    .optional();
const side = (field: string) => measure(field, SHALOM_MAX_SIDE_CM, 'cm');

/** Shalom Pro recibe las medidas en metros (2 decimales); la API, en centímetros. */
export const cmToMeters = (cm: number | undefined): number | '' => (cm === undefined ? '' : Math.max(1, Math.round(cm)) / 100);

/** La ruta y el bulto: lo que Shalom Pro necesita para calcular la tarifa. */
const PARCEL = {
  /** Con qué cuenta de Shalom Pro (su identificador); hace falta si hay varias conectadas. */
  account: z.string().trim().regex(PRO_ACCOUNT_REF, PRO_ACCOUNT_REF_HINT).optional(),
  origin: agencyCode('origin'),
  destination: agencyCode('destination'),
  air: z.boolean().optional(),
  package: z.enum(SHALOM_PACKAGES, { error: `package debe ser uno de: ${SHALOM_PACKAGES.join(', ')}` }),
  /** Solo con `package: "custom"`: el peso o las tres medidas. */
  weightKg: measure('weightKg', SHALOM_MAX_WEIGHT_KG, 'kg'),
  lengthCm: side('lengthCm'),
  widthCm: side('widthCm'),
  heightCm: side('heightCm'),
};

type Issue = (path: string[], message: string) => void;

function checkParcel(v: { origin: string; destination: string; package: ShalomPackage; weightKg?: number; lengthCm?: number; widthCm?: number; heightCm?: number }, issue: Issue): void {
  if (v.origin === v.destination) issue(['destination'], 'El destino debe ser otra agencia.');
  if (v.package === 'custom') {
    const volume = v.lengthCm && v.widthCm && v.heightCm;
    if (!v.weightKg && !volume) issue(['weightKg'], 'Con package "custom" manda weightKg o las tres medidas (lengthCm, widthCm, heightCm).');
  }
}

/** POST /shalom/shipments/quote: la tarifa de Shalom Pro para un bulto, sin crear la guía. */
export const ShalomShipmentQuoteSchema = z
  .object(PARCEL)
  .superRefine((v, ctx) => checkParcel(v, (path, message) => ctx.addIssue({ code: 'custom', path, message })));
export type ShalomShipmentQuoteDto = z.infer<typeof ShalomShipmentQuoteSchema>;

export const ShalomShipmentSchema = z
  .object({
    ...PARCEL,
    quantity: z.number().int().min(1).max(99).default(1),
    /** Quién paga el flete: el remitente (al dejarlo en la agencia) o el destinatario (al recogerlo). */
    payer: z.enum(['sender', 'recipient']).default('sender'),
    recipient: z.object({
      document: z.string().trim().regex(/^\d{8,12}$/, 'recipient.document: DNI (8), CE (9), RUC (11) o pasaporte (12)'),
      /** Nombres, o la razón social si es RUC. */
      name: z.string().trim().min(1, 'recipient.name es requerido').max(120),
      paternalSurname: z.string().trim().max(60).optional(),
      maternalSurname: z.string().trim().max(60).optional(),
      phone,
      email: z.string().trim().email('recipient.email no es un correo válido').optional(),
    }),
    /** Celular del remitente si no quieres el de tu cuenta de Shalom Pro. */
    senderPhone: phone.optional(),
    /** Clave de 4 dígitos para recoger el envío; si no la mandas, se genera una. */
    securityCode: z.string().trim().regex(/^\d{4}$/, 'securityCode: 4 dígitos').optional(),
    /** Guías de remisión que acompañan la carga (opcionales). */
    referralGuides: z
      .array(z.object({ series: z.string().trim().min(1).max(10), number: z.string().trim().min(1).max(20) }))
      .max(10)
      .optional(),
    /** Declaración jurada: la pide Shalom Pro entre personas naturales; con RUC de un lado no se manda. */
    declaration: z.enum(DECLARATION_KEYS, { error: DECLARATION_HINT }).optional(),
    /** Cobro Seguro: lo que el destinatario paga por el producto al recoger, en soles. */
    collectAmount: z
      .number({ error: 'collectAmount: el monto a cobrar en soles' })
      .positive('collectAmount: mayor que 0')
      .max(SECURE_COLLECTION.maxPen, `collectAmount: hasta S/${SECURE_COLLECTION.maxPen} (el tope del Cobro Seguro de Shalom)`)
      .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'collectAmount: hasta 2 decimales')
      .optional(),
  })
  .superRefine((v, ctx) => {
    const issue: Issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });
    checkParcel(v, issue);
    if (v.collectAmount !== undefined) {
      if (v.quantity !== 1) issue(['quantity'], 'Con Cobro Seguro (collectAmount) Shalom acepta 1 paquete por envío.');
      if (v.package === 'custom') issue(['package'], 'Con Cobro Seguro (collectAmount) Shalom acepta hasta el Paquete L: usa envelope, xxs, xs, s, m o l.');
    }
    const type = documentType(v.recipient.document);
    if (!type) issue(['recipient', 'document'], 'recipient.document no es un DNI, CE, RUC (10/20) ni pasaporte válido.');
    if (type && type !== 'RUC') {
      if (!v.recipient.paternalSurname) issue(['recipient', 'paternalSurname'], 'recipient.paternalSurname es requerido (salvo RUC).');
      if (!v.recipient.maternalSurname) issue(['recipient', 'maternalSurname'], 'recipient.maternalSurname es requerido (salvo RUC).');
    }
    if (v.securityCode && WEAK_SECURITY_CODES.includes(v.securityCode)) {
      issue(['securityCode'], 'Por seguridad la clave no puede tener números repetidos ni consecutivos.');
    }
  });
export type ShalomShipmentDto = z.infer<typeof ShalomShipmentSchema>;
