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

// Fora de transação de propósito: se a limpeza falhar, o registro novo já está gravado
// e a próxima execução tenta limpar de novo.
async function deleteOldRuns() {
  try {
    await getPool().query("DELETE FROM keep_alive_runs WHERE executed_at < NOW() - INTERVAL '90 days'");
  } catch (error) {
    console.error('[keep-alive] registro gravado, mas a limpeza falhou:', error?.code || 'erro interno');
  }
}

// Rotina do Vercel Cron, 6 vezes por dia (F-012, F-036): lê o banco e grava a data e a hora da
// execução, para o Supabase não pausar o projeto por inatividade e para haver prova de cada execução.
export async function GET(request) {
  if (!isAuthorized(request)) {
    return json({ error: 'Não autorizado.' }, 401);
  }
  try {
    await getPool().query('SELECT count(*) FROM sessions');
    await getPool().query('INSERT INTO keep_alive_runs DEFAULT VALUES');
  } catch (error) {
    console.error('[keep-alive] falha ao consultar ou registrar:', error?.code || 'erro interno');
    return json({ error: 'Banco indisponível.' }, error?.code === 'DATABASE_URL_MISSING' ? 503 : 500);
  }
  console.log('[keep-alive] ok');
  await deleteOldRuns();
  return json({ ok: true });
}
