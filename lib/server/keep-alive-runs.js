import { getPool } from './postgres';

// Junto com os 5 s para conectar (postgres.js), a página responde em até cerca de 9 s.
const QUERY_TIMEOUT_MS = 4000;
const SUCCESS_TTL_MS = 60 * 1000;
const FAILURE_TTL_MS = 15 * 1000;

// Por processo do servidor: o último resultado e a consulta em andamento, compartilhados por todas as
// aberturas de /status. Assim a página ocupa no máximo 1 das 4 conexões usadas pelas salas.
let saved = null;
let pending = null;

async function queryRuns() {
  const consultedAt = new Date();
  try {
    const { rows } = await getPool().query({
      text: 'SELECT executed_at FROM keep_alive_runs ORDER BY executed_at DESC LIMIT 1000',
      query_timeout: QUERY_TIMEOUT_MS
    });
    const result = { ok: true, consultedAt, runs: rows.map(row => row.executed_at) };
    saved = { result, expiresAt: consultedAt.getTime() + SUCCESS_TTL_MS };
  } catch (error) {
    console.error('[status] falha ao consultar as execuções:', error?.code || 'erro interno');
    // A falha substitui o sucesso anterior: a página nunca mostra "Tudo certo" com dado vencido.
    saved = { result: { ok: false, consultedAt }, expiresAt: Date.now() + FAILURE_TTL_MS };
  }
  return saved.result;
}

// Nunca lança erro: { ok: true, consultedAt, runs } ou { ok: false, consultedAt }.
export async function readKeepAliveRuns() {
  if (saved && Date.now() < saved.expiresAt) return saved.result;
  if (!pending) {
    pending = queryRuns().finally(() => { pending = null; });
  }
  return pending;
}
