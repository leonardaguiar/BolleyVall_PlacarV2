// F-005: resolve um link curto (/r/CODIGO) e devolve o token longo da sala.
// O código vem no corpo do POST (não na URL) e nunca é registrado no log.
import { resolveShortCode } from '../../../lib/server/short-links.js';

export const runtime = 'nodejs';

const INVALID_MESSAGE = 'Link inválido ou expirado.';
const UNAVAILABLE_MESSAGE = 'Não foi possível carregar a sala.';
const MAX_BODY_BYTES = 1024;

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function matchesRequestOrigin(request, origin) {
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  const requestUrl = new URL(request.url);
  const host = request.headers.get('host') || requestUrl.host;
  return originUrl.protocol === requestUrl.protocol && originUrl.host.toLowerCase() === host.toLowerCase();
}

// Lê o corpo até MAX_BODY_BYTES; devolve null se passar disso
async function readSmallBody(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    return '';
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

export async function POST(request) {
  const origin = request.headers.get('origin');
  if (origin && !matchesRequestOrigin(request, origin)) {
    return json({ error: 'Origem da requisição não permitida.' }, 403);
  }

  // Corpo acima de 1 KB é recusado sem ser lido por inteiro (e sem consultar o banco)
  const text = await readSmallBody(request);
  if (text === null) return json({ error: 'O corpo da requisição excede o limite permitido.' }, 413);

  // Corpo só com { code }; qualquer outra coisa vira código vazio (conta como erro)
  let code = '';
  try {
    const input = JSON.parse(text);
    const onlyCode = input && typeof input === 'object' && !Array.isArray(input)
      && Object.keys(input).every(key => key === 'code');
    if (onlyCode && typeof input.code === 'string') code = input.code;
  } catch {}

  try {
    const result = await resolveShortCode(request, code);
    if (result.status === 'ok') {
      return json({ id: result.id, role: result.role, accessToken: result.accessToken });
    }
    if (result.status === 'blocked') {
      const minutes = Math.max(1, Math.ceil(result.retryAfterSeconds / 60));
      return json(
        {
          error: `Muitas tentativas com links inválidos. Tente novamente em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`,
          retryAfterSeconds: result.retryAfterSeconds
        },
        429,
        { 'Retry-After': String(result.retryAfterSeconds) }
      );
    }
    return json({ error: INVALID_MESSAGE }, 404);
  } catch (error) {
    if (error?.code === 'DATABASE_URL_MISSING') return json({ error: UNAVAILABLE_MESSAGE }, 503);
    console.error('Falha ao abrir link curto:', error?.code || 'erro interno');
    return json({ error: UNAVAILABLE_MESSAGE }, 500);
  }
}
