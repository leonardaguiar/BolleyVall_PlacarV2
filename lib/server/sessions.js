import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getPool, withTransaction } from './postgres.js';
import { syncMatchRows } from './match-records.js';
import { attachShortCode, ORGANIZER_CODE_LENGTH } from './short-links.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_JSON_BYTES = 1024 * 1024;

export class SessionNotFoundError extends Error {
  constructor(id) {
    super('Sala não encontrada.');
    this.name = 'SessionNotFoundError';
    this.sessionId = id;
    this.status = 404;
  }
}

export class SessionRevisionConflictError extends Error {
  constructor(currentRevision) {
    super('A sala foi atualizada por outro aparelho.');
    this.name = 'SessionRevisionConflictError';
    this.currentRevision = currentRevision;
    this.status = 409;
  }
}

export class SessionNotActiveError extends Error {
  constructor() {
    super('A competição foi encerrada e esta sala está somente para visualização.');
    this.name = 'SessionNotActiveError';
    this.status = 409;
  }
}

export class SessionControlRequiredError extends Error {
  constructor() {
    super('Este aparelho precisa manter o controle ativo para alterar a sala.');
    this.name = 'SessionControlRequiredError';
    this.status = 409;
  }
}

function validateUuid(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new TypeError('Identificador de sala inválido.');
  }
}

function validateJsonObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' deve ser um objeto JSON.');
  }
  const serialized = JSON.stringify(value);
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_JSON_BYTES) {
    throw new RangeError(label + ' excede o limite permitido.');
  }
  return serialized;
}

export function validatePlan(plan) {
  if (typeof plan.unit !== 'string' || !Array.isArray(plan.fases) || plan.fases.length < 1) {
    throw new TypeError('Plano do sorteio inválido.');
  }
  return validateJsonObject(plan, 'Plano do sorteio');
}

export function validateState(state) {
  if (!Number.isInteger(state.faseAtual) || !Array.isArray(state.fases) || !Array.isArray(state.historico)) {
    throw new TypeError('Estado da sala inválido.');
  }
  return validateJsonObject(state, 'Estado da sala');
}

export async function createSession({ plan, state, deviceId }) {
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) throw new TypeError('Identificador deste aparelho inválido.');
  const planJson = validatePlan(plan);
  const initialState = structuredClone(state);
  if (initialState.placar?.running && !initialState.placar.startedAt) initialState.placar.startedAt = new Date().toISOString();
  const stateJson = validateState(initialState);
  const id = randomUUID();
  const accessId = randomUUID();
  const accessToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(accessToken).digest('hex');

  return withTransaction(async client => {
    const created = await client.query(
      'INSERT INTO sessions (id, plan_json) VALUES ($1, $2::jsonb) RETURNING id, status, revision, created_at, updated_at',
      [id, planJson]
    );
    await client.query(
      'INSERT INTO session_state (session_id, state_json) VALUES ($1, $2::jsonb)',
      [id, stateJson]
    );
    // F-003: partidas trazidas do aparelho na ativação entram no registro do banco
    await syncMatchRows(client, id, plan, initialState);
    await client.query(
      'INSERT INTO session_access (id, session_id, token_hash, role) VALUES ($1, $2, $3, $4)',
      [accessId, id, tokenHash, 'organizer']
    );
    // F-005: link curto do organizador (12 caracteres); null se não puder ser gerado
    const shortCode = await attachShortCode(client, accessId, accessToken, ORGANIZER_CODE_LENGTH);
    await client.query(
      `INSERT INTO control_lease (session_id, access_id, device_id, acquired_at, heartbeat_at, takeover_at)
       VALUES ($1, $2, $3, NOW(), NOW(), NOW() + INTERVAL '1 minute')`,
      [id, accessId, deviceId]
    );
    await client.query(
      'INSERT INTO session_events (id, session_id, revision, event_type, payload, actor_access_id) VALUES ($1, $2, 0, $3, $4::jsonb, $5)',
      [randomUUID(), id, 'session.created', JSON.stringify({ source: 'local' }), accessId]
    );
    const row = created.rows[0];
    return {
      id: row.id,
      status: row.status,
      revision: Number(row.revision),
      plan,
      state: initialState,
      accessToken,
      shortCode,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  });
}

export async function authorizeSessionAccess(id, accessToken) {
  validateUuid(id);
  if (typeof accessToken !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(accessToken)) {
    return null;
  }
  const tokenHash = createHash('sha256').update(accessToken).digest('hex');
  const result = await getPool().query(
    `SELECT id, role
       FROM session_access
      WHERE session_id = $1
        AND token_hash = $2
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())`,
    [id, tokenHash]
  );
  return result.rows[0] || null;
}

export async function getSession(id, { includeLastMatchBefore = false } = {}) {
  validateUuid(id);
  const result = await getPool().query(
    'SELECT s.id, s.status, s.plan_json, s.revision, s.created_at, s.updated_at, st.state_json, st.updated_at AS state_updated_at FROM sessions s JOIN session_state st ON st.session_id = s.id WHERE s.id = $1',
    [id]
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const [lastCommandResult, undoResult] = await Promise.all([
    getPool().query(
      `SELECT payload->>'commandType' AS type, payload->>'matchId' AS "matchId",
              CASE WHEN $2::boolean THEN payload->'beforeState' ELSE NULL END AS "beforeState",
              CASE WHEN $2::boolean THEN payload->'beforePlan' ELSE NULL END AS "beforePlan"
         FROM session_events WHERE session_id = $1 AND payload ? 'commandId'
        ORDER BY revision DESC LIMIT 1`, [id, includeLastMatchBefore]
    ),
    getPool().query(
      `SELECT 1 FROM session_events action
        WHERE action.session_id = $1 AND action.payload ? 'commandId'
          AND action.payload->>'commandType' <> 'command.undo'
          AND NOT EXISTS (
            SELECT 1 FROM session_events undone
             WHERE undone.session_id = action.session_id AND undone.event_type = 'command_undone'
               AND undone.payload->>'undoOf' = action.payload->>'commandId'
          )
        ORDER BY action.revision DESC LIMIT 1`, [id]
    )
  ]);
  return {
    id: row.id,
    status: row.status,
    revision: Number(row.revision),
    plan: row.plan_json,
    state: row.state_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    stateUpdatedAt: row.state_updated_at,
    lastCommand: lastCommandResult.rows[0] || null,
    undoAvailable: undoResult.rowCount > 0
  };
}

export async function updateSession({ id, expectedRevision, plan, state, actorAccessId, deviceId }) {
  validateUuid(id);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new TypeError('Revisão esperada inválida.');
  }
  const planJson = plan === undefined ? null : validatePlan(plan);
  const stateJson = state === undefined ? null : validateState(state);
  if (planJson === null && stateJson === null) {
    throw new TypeError('Informe o plano ou o estado que será atualizado.');
  }
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) throw new TypeError('Identificador deste aparelho inválido.');

  return withTransaction(async client => {
    const currentResult = await client.query(
      'SELECT status, revision FROM sessions WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (!currentResult.rowCount) throw new SessionNotFoundError(id);

    if (currentResult.rows[0].status !== 'active') throw new SessionNotActiveError();
    const control = await client.query(
      `SELECT 1 FROM control_lease l
        JOIN session_access a ON a.id = l.access_id AND a.session_id = l.session_id
       WHERE l.session_id = $1 AND l.access_id = $2 AND l.device_id = $3
         AND a.revoked_at IS NULL
         AND (a.expires_at IS NULL OR a.expires_at > NOW())`,
      [id, actorAccessId, deviceId]
    );
    if (!control.rowCount) throw new SessionControlRequiredError();
    const currentRevision = Number(currentResult.rows[0].revision);
    if (currentRevision !== expectedRevision) {
      throw new SessionRevisionConflictError(currentRevision);
    }

    const nextRevision = currentRevision + 1;
    const updated = await client.query(
      'UPDATE sessions SET plan_json = COALESCE($2::jsonb, plan_json), revision = $3, updated_at = NOW() WHERE id = $1 RETURNING id, status, revision, created_at, updated_at, plan_json',
      [id, planJson, nextRevision]
    );
    if (stateJson !== null) {
      await client.query(
        'UPDATE session_state SET state_json = $2::jsonb, updated_at = NOW() WHERE session_id = $1',
        [id, stateJson]
      );
      await syncMatchRows(client, id, updated.rows[0].plan_json, JSON.parse(stateJson));
    }

    const eventType = planJson !== null && stateJson !== null
      ? 'session.updated'
      : planJson !== null ? 'session.plan.updated' : 'session.state.updated';
    await client.query(
      'INSERT INTO session_events (id, session_id, revision, event_type, payload, actor_access_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6)',
      [randomUUID(), id, nextRevision, eventType, JSON.stringify({ planChanged: planJson !== null, stateChanged: stateJson !== null }), actorAccessId || null]
    );

    const row = updated.rows[0];
    return {
      id: row.id,
      status: row.status,
      revision: Number(row.revision),
      plan: row.plan_json,
      state: state === undefined ? undefined : JSON.parse(stateJson),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  });
}

export async function finishSession({ id, actorAccessId, deviceId }) {
  validateUuid(id);
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) throw new TypeError('Identificador deste aparelho inválido.');
  return withTransaction(async client => {
    const current = await client.query(
      'SELECT status, revision FROM sessions WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (!current.rowCount) throw new SessionNotFoundError(id);
    const control = await client.query(
      `SELECT 1 FROM control_lease l
        JOIN session_access a ON a.id = l.access_id AND a.session_id = l.session_id
       WHERE l.session_id = $1 AND l.access_id = $2 AND l.device_id = $3
         AND a.revoked_at IS NULL
         AND (a.expires_at IS NULL OR a.expires_at > NOW())`,
      [id, actorAccessId, deviceId]
    );
    if (current.rows[0].status === 'active' && !control.rowCount) throw new SessionControlRequiredError();
    if (current.rows[0].status !== 'active') {
      return { id, status: current.rows[0].status, revision: Number(current.rows[0].revision) };
    }
    const revision = Number(current.rows[0].revision) + 1;
    const result = await client.query(
      "UPDATE sessions SET status = 'finished', revision = $2, updated_at = NOW() WHERE id = $1 RETURNING id, status, revision",
      [id, revision]
    );
    await client.query(
      'INSERT INTO session_events (id, session_id, revision, event_type, payload, actor_access_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6)',
      [randomUUID(), id, revision, 'competition.finished', JSON.stringify({}), actorAccessId || null]
    );
    await client.query('DELETE FROM control_lease WHERE session_id = $1', [id]);
    return { ...result.rows[0], revision: Number(result.rows[0].revision) };
  });
}
