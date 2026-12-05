/**
 * Tapa la API key de una URL antes de escribirla en un log. El servidor MCP la acepta como
 * ?key= (o ?api_key=) porque los conectores de ChatGPT y de Claude solo dejan poner una URL.
 */
export function maskUrlSecrets(url: string): string {
  return url.replace(/([?&](?:key|api_key)=)[^&#]*/gi, '$1[redacted]');
}
