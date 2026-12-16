/**
 * Tapa la API key de una URL antes de escribirla en un log. El servidor MCP la acepta como
 * ?key= (o ?api_key=) porque los conectores de ChatGPT y de Claude solo dejan poner una URL.
 * También el token con que Meta verifica el webhook de WhatsApp (?hub.verify_token=).
 */
export function maskUrlSecrets(url: string): string {
  return url.replace(/([?&](?:key|api_key|hub\.verify_token)=)[^&#]*/gi, '$1[redacted]');
}
