/**
 * Prueba de dominio para reclamar nuestras fichas en Glama (glama.ai/mcp/connectors/com.mathyusolutions.*).
 * El token está ligado a nuestra cuenta de Glama, no es secreto y Glama lo revisa cada día: no lo quites.
 * Se sirve igual en todos los subdominios (shalom., olva., sunat. y apis.).
 */
const CLAIM = {
  $schema: 'https://glama.ai/mcp/schemas/connector.json',
  claim: 'glama_claim_y5PVSNGXKKK5Sb112FhISRuWI0NY4p6a',
};

export function GET(): Response {
  return Response.json(CLAIM);
}
