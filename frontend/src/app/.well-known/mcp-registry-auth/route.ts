/**
 * Prueba de dominio para el registro oficial de MCP (registry.modelcontextprotocol.io): con ella
 * publicamos los servidores MCP como com.mathyusolutions.<subdominio>/... Es la clave pública
 * Ed25519; la privada no está en el repo. Se sirve igual en todos los subdominios, sin redirecciones.
 */
const PROOF = 'v=MCPv1; k=ed25519; p=Y622B7CjGlKpga4EVLVLC3SUv5HnUdbg0DqXfNbPfdQ=';

export function GET(): Response {
  return new Response(`${PROOF}\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
