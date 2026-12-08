import { createHash, timingSafeEqual } from 'node:crypto';
import { getPool } from '../../../../lib/server/postgres';

export const runtime = 'nodejs';

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

// Compara o cabeçalho Authorization com "Bearer <CRON_SECRET>" em tempo constante.
// Sem CRON_SECRET (ausente ou vazio) a rota nunca fica aberta.
function isAuthorized(request) {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const received = request.headers.get('authorization') || '';
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(received), hash(`Bearer ${secret}`));
}

// Rotina diária do Vercel Cron: faz uma leitura real no banco (sem alterar nada)
// para o Supabase não pausar o projeto por inatividade.
export async function GET(request) {
  if (!isAuthorized(request)) {
    return json({ error: 'Não autorizado.' }, 401);
  }
  try {
    await getPool().query('SELECT count(*) FROM sessions');
    console.log('[keep-alive] ok');
    return json({ ok: true });
  } catch (error) {
    console.error('[keep-alive] falha ao consultar o banco:', error?.code || 'erro interno');
    return json({ error: 'Banco indisponível.' }, error?.code === 'DATABASE_URL_MISSING' ? 503 : 500);
  }
}
