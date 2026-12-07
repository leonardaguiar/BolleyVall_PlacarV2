// F-005: link curto próprio da sala (/r/CODIGO) e limite de tentativas com códigos inválidos.
//
// O banco não guarda o código legível:
// - short_code_hash: sha256 do código, usado para achar o acesso e garantir unicidade;
// - short_token_box: token longo do acesso cifrado (AES-256-GCM) com uma chave derivada do código.
// Quem abre o link curto recebe o token longo e segue o fluxo normal de /s/<id>#<token>.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { withTransaction } from './postgres.js';
import { requestClientAddress } from './session-limits.js';

// Letras maiúsculas sem I, L e O, mais os algarismos de 2 a 9 (31 símbolos)
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^(?:[A-HJKMNP-Z2-9]{10}|[A-HJKMNP-Z2-9]{12})$/;

export const ORGANIZER_CODE_LENGTH = 12;
export const MEMBER_CODE_LENGTH = 10;

const MAX_FAILURES_PER_WINDOW = 10; // 10 erros em 10 minutos...
const FAILURE_WINDOW = '10 minutes';
const BLOCK_DURATION = '15 minutes'; // ...bloqueiam o IP por 15 minutos

export function generateShortCode(length) {
  let code = '';
  for (let index = 0; index < length; index += 1) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

function normalizeCode(raw) {
  if (typeof raw !== 'string' || raw.length > 64) return '';
  return raw.trim().toUpperCase();
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

function codeLookupHash(code) {
  return sha256Hex('bv-short-id:' + code);
}

function codeKey(code) {
  return createHash('sha256').update('bv-short-key:' + code).digest();
}

function sealToken(code, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', codeKey(code), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64url')).join('.');
}

function openToken(code, box) {
  try {
    const [iv, tag, encrypted] = String(box).split('.').map(part => Buffer.from(part, 'base64url'));
    // Só aceita a tag completa de 16 bytes; tag truncada é tratada como código inválido
    if (!tag || tag.length !== 16) return null;
    const decipher = createDecipheriv('aes-256-gcm', codeKey(code), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Gera o código curto de um acesso recém-criado, dentro da transação do chamador.
 * Usa um SAVEPOINT para que uma falha (colisão de código ou migração ausente)
 * não derrube a criação da sala: tenta duas vezes e, se não der, devolve null
 * e o aparelho fica só com o link longo.
 */
export async function attachShortCode(client, accessId, accessToken, length) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const code = generateShortCode(length);
    await client.query('SAVEPOINT short_code');
    try {
      await client.query(
        'UPDATE session_access SET short_code_hash = $2, short_token_box = $3 WHERE id = $1',
        [accessId, codeLookupHash(code), sealToken(code, accessToken)]
      );
      await client.query('RELEASE SAVEPOINT short_code');
      return code;
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT short_code');
      console.error('Falha ao gerar link curto:', error?.code || 'erro interno');
    }
  }
  return null;
}

// Expande um IPv6 e devolve só o prefixo /64 (quatro primeiros grupos).
// Uma conexão doméstica costuma ter um /64 inteiro e troca de endereço dentro dele à vontade.
function ipv6Prefix64(address) {
  const [head, tail = ''] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  const groups = address.includes('::')
    ? [...headGroups, ...Array(Math.max(0, missing)).fill('0'), ...tailGroups]
    : headGroups;
  return groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(':') + '::/64';
}

function attemptClientKey(request) {
  let address = requestClientAddress(request).toLowerCase().replace(/^\[|\]$/g, '');
  const mappedIpv4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mappedIpv4) address = mappedIpv4[1];
  else if (isIPv6(address)) address = ipv6Prefix64(address);
  return sha256Hex(address);
}

async function registerFailure(client, clientKey) {
  await client.query(
    `INSERT INTO short_link_attempts (client_key, window_started_at, failure_count, blocked_until)
     VALUES ($1, NOW(), 1, NULL)
     ON CONFLICT (client_key) DO UPDATE SET
       window_started_at = CASE
         WHEN short_link_attempts.window_started_at <= NOW() - INTERVAL '${FAILURE_WINDOW}' THEN NOW()
         ELSE short_link_attempts.window_started_at
       END,
       failure_count = CASE
         WHEN short_link_attempts.window_started_at <= NOW() - INTERVAL '${FAILURE_WINDOW}' THEN 1
         ELSE short_link_attempts.failure_count + 1
       END,
       blocked_until = CASE
         WHEN short_link_attempts.window_started_at > NOW() - INTERVAL '${FAILURE_WINDOW}'
          AND short_link_attempts.failure_count + 1 >= $2 THEN NOW() + INTERVAL '${BLOCK_DURATION}'
         ELSE NULL
       END`,
    [clientKey, MAX_FAILURES_PER_WINDOW]
  );
}

/**
 * Resolve um código curto. Devolve um de:
 * - { status: 'ok', id, role, accessToken }
 * - { status: 'invalid' }   código inexistente, revogado, renovado ou fora do formato (conta como erro)
 * - { status: 'blocked', retryAfterSeconds }   IP bloqueado; o código nem é verificado
 * Erros de banco sobem para a rota e não contam como tentativa.
 */
export async function resolveShortCode(request, rawCode) {
  const clientKey = attemptClientKey(request);
  const code = normalizeCode(rawCode);

  return withTransaction(async client => {
    // Põe em fila as tentativas do mesmo IP em todas as cópias do servidor,
    // para que uma rajada paralela não passe do limite.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [clientKey]);

    const blocked = await client.query(
      `SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (blocked_until - NOW()))))::INTEGER AS retry_after_seconds
         FROM short_link_attempts
        WHERE client_key = $1 AND blocked_until > NOW()`,
      [clientKey]
    );
    if (blocked.rowCount) {
      return { status: 'blocked', retryAfterSeconds: Number(blocked.rows[0].retry_after_seconds) };
    }

    if (CODE_RE.test(code)) {
      const found = await client.query(
        `SELECT session_id, role, short_token_box
           FROM session_access
          WHERE short_code_hash = $1
            AND revoked_at IS NULL
            AND short_token_box IS NOT NULL
            AND (expires_at IS NULL OR expires_at > NOW())`,
        [codeLookupHash(code)]
      );
      const row = found.rows[0];
      const accessToken = row ? openToken(code, row.short_token_box) : null;
      if (row && accessToken) return { status: 'ok', id: row.session_id, role: row.role, accessToken };
    }

    await registerFailure(client, clientKey);
    return { status: 'invalid' };
  });
}
