import { randomUUID } from 'node:crypto';

// F-003: a tabela matches é um espelho de state.historico da sala (registro completo de cada partida).
// A linha do histórico é montada em três lugares com os mesmos campos: registrarVitoria/cancelarPartida
// (public/fila.js), finishLocalMatch (app/s/[id]/page.jsx) e finishMatch (lib/server/session-commands.js).
// Chave de cada partida no banco: (session_id, phase_index, match_number).

const isNonNegativeInteger = value => Number.isInteger(value) && value >= 0;

function phaseIndexOf(match, plan) {
  if (isNonNegativeInteger(match.phaseIndex)) return match.phaseIndex;
  // linhas antigas sem phaseIndex: procura a fase pelo título
  const byTitle = (plan?.fases || []).findIndex(phase => phase?.titulo === match.titulo);
  return byTitle >= 0 ? byTitle : 0;
}

function namesOrEmpty(list) {
  return Array.isArray(list) ? list.filter(name => typeof name === 'string') : [];
}

// Converte uma linha do histórico numa linha da tabela matches (valores inválidos viram null).
function toMatchRow(match, plan) {
  const cancelled = match.cancelada === true;
  const side = match.winnerSide === 2 ? 2 : 1;
  const hasScore = !cancelled && isNonNegativeInteger(match.scoreA) && isNonNegativeInteger(match.scoreB);
  const endedAt = typeof match.encerradoEm === 'string' && Number.isFinite(Date.parse(match.encerradoEm))
    ? new Date(match.encerradoEm).toISOString()
    : null;
  const teams = Array.isArray(match.teams) ? match.teams : [];
  return {
    id: randomUUID(),
    phase_index: phaseIndexOf(match, plan),
    match_number: match.numero,
    team_a_json: cancelled ? namesOrEmpty(teams[0]) : namesOrEmpty(side === 1 ? match.vencedores : match.perdedores),
    team_b_json: cancelled ? namesOrEmpty(teams[1]) : namesOrEmpty(side === 1 ? match.perdedores : match.vencedores),
    score_a: hasScore ? match.scoreA : null,
    score_b: hasScore ? match.scoreB : null,
    winner_side: cancelled ? null : side,
    ended_at: endedAt,
    duration_seconds: !cancelled && isNonNegativeInteger(match.duracao) ? match.duracao : null,
    draw_mode: typeof match.modo === 'string' && match.modo.length <= 40 ? match.modo : null,
    with_rounds: typeof match.comRodadas === 'boolean' ? match.comRodadas : null,
    team_size: match.formato === 2 || match.formato === 3 ? match.formato : null,
    cancelled,
    corrected: match.corrigido === true
  };
}

function buildRows(plan, state) {
  const rowsByKey = new Map();
  for (const match of Array.isArray(state?.historico) ? state.historico : []) {
    if (!match || typeof match !== 'object' || !Number.isInteger(match.numero) || match.numero < 1) continue;
    const row = toMatchRow(match, plan);
    // número repetido na mesma fase: fica a última linha (o upsert em lote não aceita chave repetida)
    rowsByKey.set(row.phase_index + ':' + row.match_number, row);
  }
  return [...rowsByKey.values()];
}

async function writeRows(client, sessionId, rows) {
  await client.query(
    `DELETE FROM matches m
      WHERE m.session_id = $1
        AND NOT EXISTS (SELECT 1 FROM unnest($2::int[], $3::int[]) AS k(p, n)
                         WHERE k.p = m.phase_index AND k.n = m.match_number)`,
    [sessionId, rows.map(row => row.phase_index), rows.map(row => row.match_number)]
  );
  if (!rows.length) return;
  await client.query(
    `INSERT INTO matches (id, session_id, phase_index, match_number, team_a_json, team_b_json, score_a, score_b,
                          winner_side, ended_at, duration_seconds, draw_mode, with_rounds, team_size, cancelled, corrected)
     SELECT r.id, $1, r.phase_index, r.match_number, r.team_a_json, r.team_b_json, r.score_a, r.score_b,
            r.winner_side, r.ended_at, r.duration_seconds, r.draw_mode, r.with_rounds, r.team_size, r.cancelled, r.corrected
       FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, phase_index int, match_number int, team_a_json jsonb, team_b_json jsonb,
            score_a int, score_b int, winner_side smallint, ended_at timestamptz, duration_seconds int, draw_mode text,
            with_rounds boolean, team_size smallint, cancelled boolean, corrected boolean)
     ON CONFLICT (session_id, phase_index, match_number) DO UPDATE SET
       team_a_json = EXCLUDED.team_a_json, team_b_json = EXCLUDED.team_b_json,
       score_a = EXCLUDED.score_a, score_b = EXCLUDED.score_b, winner_side = EXCLUDED.winner_side,
       ended_at = EXCLUDED.ended_at, duration_seconds = EXCLUDED.duration_seconds, draw_mode = EXCLUDED.draw_mode,
       with_rounds = EXCLUDED.with_rounds, team_size = EXCLUDED.team_size,
       cancelled = EXCLUDED.cancelled, corrected = EXCLUDED.corrected`,
    [sessionId, JSON.stringify(rows)]
  );
}

// Espelha state.historico em matches, dentro da transação do chamador. Uma falha aqui não derruba
// o comando: volta só a cópia (SAVEPOINT) e registra o erro no log do servidor.
export async function syncMatchRows(client, sessionId, plan, state) {
  await client.query('SAVEPOINT match_rows');
  try {
    await writeRows(client, sessionId, buildRows(plan, state));
    await client.query('RELEASE SAVEPOINT match_rows');
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT match_rows');
    console.error('Falha ao gravar o registro das partidas:', error.code || error.message);
  }
}
