import { z } from 'zod';

/**
 * Lo que usamos del webhook de la API de WhatsApp Cloud. Meta agrega campos sin avisar: todo
 * es `passthrough` u opcional y lo desconocido se ignora, nunca se rechaza.
 * https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
 */

const media = z.object({ id: z.string().optional(), caption: z.string().optional(), mime_type: z.string().optional() }).passthrough();

export const InboundMessageSchema = z
  .object({
    id: z.string(),
    from: z.string(),
    timestamp: z.string().optional(),
    type: z.string(),
    text: z.object({ body: z.string() }).passthrough().optional(),
    interactive: z
      .object({
        type: z.string().optional(),
        button_reply: z.object({ id: z.string().optional(), title: z.string() }).passthrough().optional(),
        list_reply: z.object({ id: z.string().optional(), title: z.string(), description: z.string().optional() }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
    button: z.object({ text: z.string().optional(), payload: z.string().optional() }).passthrough().optional(),
    image: media.optional(),
    video: media.optional(),
    document: media.extend({ filename: z.string().optional() }).optional(),
    audio: media.optional(),
    sticker: media.optional(),
    location: z
      .object({
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        name: z.string().optional(),
        address: z.string().optional(),
      })
      .passthrough()
      .optional(),
    contacts: z.array(z.object({ name: z.object({ formatted_name: z.string().optional() }).passthrough().optional() }).passthrough()).optional(),
    reaction: z.object({ emoji: z.string().optional(), message_id: z.string().optional() }).passthrough().optional(),
    // Clic en un anuncio de Facebook/Instagram que abre WhatsApp.
    referral: z.object({ headline: z.string().optional(), body: z.string().optional(), source_url: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();
export type InboundMessage = z.infer<typeof InboundMessageSchema>;

/** Mensaje que alguien del negocio mandó desde la app WhatsApp Business (coexistencia). */
export const EchoMessageSchema = z
  .object({
    id: z.string(),
    from: z.string().optional(),
    to: z.string(),
    timestamp: z.string().optional(),
    type: z.string(),
    text: z.object({ body: z.string() }).passthrough().optional(),
  })
  .passthrough();
export type EchoMessage = z.infer<typeof EchoMessageSchema>;

export const StatusSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    recipient_id: z.string().optional(),
    errors: z.array(z.object({ code: z.number().optional(), title: z.string().optional(), message: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough();

const ChangeValueSchema = z
  .object({
    messaging_product: z.string().optional(),
    metadata: z.object({ phone_number_id: z.string(), display_phone_number: z.string().optional() }).passthrough().optional(),
    contacts: z.array(z.object({ wa_id: z.string().optional(), profile: z.object({ name: z.string().optional() }).passthrough().optional() }).passthrough()).optional(),
    messages: z.array(z.unknown()).optional(),
    message_echoes: z.array(z.unknown()).optional(),
    statuses: z.array(z.unknown()).optional(),
  })
  .passthrough();

export const WebhookPayloadSchema = z
  .object({
    object: z.string(),
    entry: z
      .array(
        z
          .object({
            id: z.string().optional(),
            changes: z.array(z.object({ field: z.string(), value: ChangeValueSchema }).passthrough()).default([]),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();
export type WebhookPayload = z.infer<typeof WebhookPayloadSchema>;
export type ChangeValue = z.infer<typeof ChangeValueSchema>;

/** Cada elemento por separado: uno raro no tumba a los demás del mismo webhook. */
export function parseEach<T>(schema: z.ZodType<T>, items: unknown[] | undefined): T[] {
  const out: T[] = [];
  for (const item of items ?? []) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/**
 * El mensaje del cliente como texto para la IA. null: no hay nada que responder (una reacción).
 * Lo que la IA no puede ver ni oír (audio, imagen) se describe para que lo diga y pida texto.
 */
export function inboundText(msg: InboundMessage): string | null {
  const caption = (m?: { caption?: string }) => (m?.caption?.trim() ? `: ${m.caption.trim()}` : '');
  let text: string | null;
  switch (msg.type) {
    case 'text':
      text = msg.text?.body?.trim() || null;
      break;
    case 'interactive': {
      const r = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
      const desc = msg.interactive?.list_reply?.description;
      text = r ? `${r.title}${desc ? ` (${desc})` : ''}` : '[El cliente respondió a un mensaje interactivo]';
      break;
    }
    case 'button':
      text = msg.button?.text ?? msg.button?.payload ?? '[El cliente tocó un botón]';
      break;
    case 'image':
      text = `[El cliente envió una imagen${caption(msg.image)}]`;
      break;
    case 'video':
      text = `[El cliente envió un video${caption(msg.video)}]`;
      break;
    case 'document':
      text = `[El cliente envió un documento${msg.document?.filename ? ` (${msg.document.filename})` : ''}${caption(msg.document)}]`;
      break;
    case 'audio':
      text = '[El cliente envió un audio de voz; no puedes escucharlo]';
      break;
    case 'sticker':
      text = '[El cliente envió un sticker]';
      break;
    case 'location': {
      const l = msg.location;
      const where = [l?.name, l?.address].filter(Boolean).join(', ');
      const coords = l?.latitude !== undefined && l?.longitude !== undefined ? ` (${l.latitude}, ${l.longitude})` : '';
      text = `[El cliente compartió su ubicación${where ? `: ${where}` : ''}${coords}]`;
      break;
    }
    case 'contacts': {
      const names = (msg.contacts ?? []).map((c) => c.name?.formatted_name).filter(Boolean).join(', ');
      text = `[El cliente compartió un contacto${names ? `: ${names}` : ''}]`;
      break;
    }
    case 'reaction':
      return null;
    default:
      text = `[El cliente envió un mensaje de tipo ${msg.type} que no puedes ver]`;
  }
  if (msg.referral?.headline || msg.referral?.body) {
    const ad = [msg.referral.headline, msg.referral.body].filter(Boolean).join(' — ');
    text = `[Llegó desde el anuncio: ${ad}]\n${text ?? ''}`.trim();
  }
  return text;
}
