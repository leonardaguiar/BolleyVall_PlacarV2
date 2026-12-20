import { randomUUID } from 'node:crypto';
import { withTransaction } from './postgres.js';
import { SessionNotFoundError } from './sessions.js';
import { syncMatchRows } from './match-records.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPERATOR_COMMANDS = new Set(['snapshot.replace', 'score.adjust', 'teams.swapSides', 'timer.toggle', 'match.finish', 'queue.skip', 'queue.togglePlayed']);
const ORGANIZER_COMMANDS = new Set([...OPERATOR_COMMANDS, 'match.correct', 'command.undo']);

export class SessionCommandError extends Error {
  constructor(message, status = 400, details = {}) {
    super(message);
    this.name = 'SessionCommandError';
    this.status = status;
    Object.assign(this, details);
  }
}

function validateEnvelope({ id, accessId, deviceId, expectedRevision, commandId, type }) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new TypeError('Identificador de sala inválido.');
  if (typeof accessId !== 'string' || !UUID_RE.test(accessId)) throw new TypeError('Acesso inválido.');
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) throw new TypeError('Identificador deste aparelho inválido.');
  if (typeof commandId !== 'string' || !UUID_RE.test(commandId)) throw new TypeError('Identificador do comando inválido.');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new TypeError('Revisão esperada inválida.');
  if (typeof type !== 'string') throw new TypeError('Comando inválido.');
}

function elapsedSeconds(score) {
  const base = Number.isInteger(score.seconds) ? score.seconds : 0;
  if (!score.running || !score.startedAt) return base;
  const started = Date.parse(score.startedAt);
  if (!Number.isFinite(started)) return base;
  return base + Math.max(0, Math.floor((Date.now() - started) / 1000));
}

function scoreOf(state) {
  if (!state.placar || typeof state.placar !== 'object') state.placar = {};
  if (!Number.isInteger(state.placar.a) || state.placar.a < 0) state.placar.a = 0;
  if (!Number.isInteger(state.placar.b) || state.placar.b < 0) state.placar.b = 0;
  if (!Number.isInteger(state.placar.seconds) || state.placar.seconds < 0) state.placar.seconds = 0;
  return state.placar;
}

function currentPhase(plan, state) {
  const index = state.faseAtual;
  const config = plan.fases?.[index];
  const progress = state.fases?.[index];
  if (!config || !progress || !Array.isArray(progress.quadra) || progress.quadra.length !== 2) {
    throw new SessionCommandError('Não há partida ativa nesta fase.', 409);
  }
  return { index, config, progress };
}

function assertOngoingMatch(plan, state) {
  const phase = currentPhase(plan, state);
  if (phase.config.modo === 'jogo' && phase.progress.vencedor !== null && phase.progress.vencedor !== undefined) {
    throw new SessionCommandError('Esta rodada já foi encerrada.', 409);
  }
  return phase;
}

function nextQueuedId(phase) {
  if (!phase.fila?.length) return null;
  if (phase.fila.every(item => item.jogou)) phase.fila.forEach(item => { item.jogou = false; });
  const index = phase.fila.findIndex(item => !item.jogou);
  return phase.fila.splice(index < 0 ? 0 : index, 1)[0]?.id ?? null;
}

// "Vencedor permanece por mais uma partida": configuração única da competição (plan.configuracao.vencedorPermanece).
// Planos antigos sem o campo contam como ligado. No trio rotativo com exatamente 6 pessoas disponíveis o vencedor sempre sai.
function winnerStays(plan, state, phaseConfig) {
  if (plan.configuracao?.vencedorPermanece === false) return false;
  const key = name => String(name).trim().toLocaleLowerCase('pt-BR');
  const absent = new Set((state.gestao?.ausentes || []).map(key));
  const active = (plan.participantes || []).filter(person => !absent.has(key(person.n))).length;
  const rotatingTrio = phaseConfig.modelo2 ? phaseConfig.modelo2.tamanho === 3 : !!phaseConfig.rotativo;
  return !(rotatingTrio && active === 6);
}

// maxGames: 2 com "Vencedor permanece" ligado; 1 quando desligado (o vencedor sai logo, atrás de quem perdeu)
function advanceQueue(phase, winnerId, loserId, maxGames = 2) {
  phase.fila ||= [];
  phase.sequencia ||= {};
  phase.fila.push({ id: loserId, jogou: true });
  if (Number(phase.sequencia[winnerId] || 1) >= maxGames) {
    phase.fila.push({ id: winnerId, jogou: true });
    const first = nextQueuedId(phase);
    const second = nextQueuedId(phase);
    if (first !== null && second !== null) {
      phase.quadra = [first, second];
      phase.sequencia[first] = 1;
      phase.sequencia[second] = 1;
    }
  } else {
    const challenger = nextQueuedId(phase);
    if (challenger !== null) {
      phase.sequencia[winnerId] = Number(phase.sequencia[winnerId] || 1) + 1;
      phase.sequencia[challenger] = 1;
      phase.quadra = [winnerId, challenger];
    }
  }
}

const playerKey = name => String(name).trim().toLocaleLowerCase('pt-BR');

// F-014, "uma pessoa, uma vaga": quem ocupa SEM registro uma vaga dos times em quadra (ou de um time
// que tem registro) é dono dela e perde a vaga guardada, em cascata. Os times considerados são fixados
// no início, então o resultado não depende da ordem das chaves (o JSONB não preserva a ordem).
// Mesma regra de vagasSemDonoRepetido em public/fila.js e de slotsWithoutRepeatedOwner em
// app/s/[id]/page.jsx.
function slotsWithoutRepeatedOwner(teams, court, slots) {
  const result = { ...slots };
  const teamIds = new Set([...(court || []), ...Object.keys(result).map(key => Number(key.split(':')[0]))]);
  for (;;) {
    const staying = new Set();
    teamIds.forEach(teamId => (teams[teamId] || []).forEach((name, position) => {
      if (!Object.prototype.hasOwnProperty.call(result, teamId + ':' + position)) staying.add(playerKey(name));
    }));
    const key = Object.keys(result).find(slotKey => staying.has(playerKey(result[slotKey])));
    if (key === undefined) return result;
    delete result[key];
  }
}

// F-002: no fim da partida, cada vaga de troca "só nesta partida" volta para o dono
// (progress.vagasTemporarias = { "idDoTime:posição": dono }); dono ausente não volta,
// nem dono que já ocupa outra vaga em que fica (F-014).
// Mesma regra de aplicarDonosNasVagas/devolverVagasAosDonos em public/fila.js e de
// returnSlotsToOwners em app/s/[id]/page.jsx: as três precisam continuar iguais.
function returnSlotsToOwners(config, progress, state) {
  const slots = progress.vagasTemporarias && typeof progress.vagasTemporarias === 'object' ? progress.vagasTemporarias : {};
  const absent = new Set((state.gestao?.ausentes || []).map(playerKey));
  const valid = {};
  for (const key of Object.keys(slots)) {
    const [teamId, position] = key.split(':').map(Number);
    const owner = slots[key];
    const team = config.times?.[teamId];
    if (!Array.isArray(team) || !(position >= 0 && position < team.length) || typeof owner !== 'string' || absent.has(playerKey(owner))) continue;
    valid[key] = owner;
  }
  const finalSlots = slotsWithoutRepeatedOwner(config.times || {}, progress.quadra, valid);
  for (const key of Object.keys(finalSlots)) {
    const [teamId, position] = key.split(':').map(Number);
    config.times[teamId][position] = finalSlots[key];
  }
  delete progress.vagasTemporarias;
  delete progress.substituicoes;
}

// Plano com as vagas da fase atual devolvidas aos donos: é o que o encerramento da partida
// (feito no aparelho do operador) envia. Sem trocas na partida, devolve null.
function planWithSlotsReturned(plan, state) {
  const progress = state?.fases?.[state?.faseAtual];
  const config = plan?.fases?.[state?.faseAtual];
  if (!progress?.vagasTemporarias || !config) return null;
  const restored = structuredClone(plan);
  returnSlotsToOwners(restored.fases[state.faseAtual], structuredClone(progress), state);
  return restored;
}

// F-003: modo, rodadas e formato da partida, lidos do plano antes de qualquer troca de formato.
// Mesmos campos de dadosDoRegistro (public/fila.js) e de recordDetails (app/s/[id]/page.jsx).
function recordDetails(plan, index) {
  return {
    phaseIndex: index,
    modo: plan.configuracao?.tipo ?? null,
    comRodadas: plan.fases.length > 1 || plan.configuracao?.tipo === 'dupla-rodadas',
    formato: plan.tamanho ?? null
  };
}

function copyOrDelete(target, source, key) {
  if (source && Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
  else delete target[key];
}

// original: na correção ("Corrigir último resultado"), a linha encerrada antes; hora e duração vêm dela.
function finishMatch(plan, state, winnerSideOverride = null, original = null) {
  const { index, config, progress } = currentPhase(plan, state);
  if (config.modo === 'jogo' && progress.vencedor !== null && progress.vencedor !== undefined) {
    throw new SessionCommandError('Esta rodada já foi encerrada.', 409);
  }
  const score = scoreOf(state);
  if (winnerSideOverride === null && score.a === score.b) {
    throw new SessionCommandError('O placar está empatado. Some pontos para definir um vencedor.', 422);
  }
  const winnerSide = winnerSideOverride ?? (score.a > score.b ? 1 : 2);
  const winnerId = progress.quadra[winnerSide - 1];
  const loserId = progress.quadra[winnerSide === 1 ? 1 : 0];
  const teamA = config.times?.[progress.quadra[0]];
  const teamB = config.times?.[progress.quadra[1]];
  if (!Array.isArray(teamA) || !Array.isArray(teamB)) throw new SessionCommandError('Os times da partida não são válidos.', 409);
  // cópias: a devolução das vagas (abaixo) muda os times do plano
  const winner = config.times[winnerId].slice();
  const loser = config.times[loserId].slice();
  const matchNumber = Number(progress.jogos || 0) + 1;
  const match = {
    matchId: randomUUID(),
    phaseIndex: index,
    titulo: config.titulo,
    numero: matchNumber,
    vencedor: winner.join(' + '),
    perdedor: loser.join(' + '),
    vencedores: winner,
    perdedores: loser,
    teams: [teamA.slice(), teamB.slice()],
    scoreA: score.a,
    scoreB: score.b,
    winnerSide,
    // F-003: registro completo. Mesmos campos em registrarVitoria/cancelarPartida (public/fila.js)
    // e em finishLocalMatch (app/s/[id]/page.jsx): os três precisam continuar iguais.
    encerradoEm: new Date().toISOString(),
    duracao: elapsedSeconds(score),
    ...recordDetails(plan, index)
  };
  if (original) {
    match.corrigido = true;
    copyOrDelete(match, original, 'encerradoEm');
    copyOrDelete(match, original, 'duracao');
  }
  if (Array.isArray(progress.substituicoes) && progress.substituicoes.length) {
    match.substituicoes = progress.substituicoes.map(item => ({ entra: item.entra, sai: item.sai }));
  }
  progress.jogos = matchNumber;
  state.historico ||= [];
  state.historico.push(match);
  returnSlotsToOwners(config, progress, state);

  if (config.modo === 'jogo') {
    progress.vencedor = winnerId;
    if (index < plan.fases.length - 1) state.faseAtual += 1;
  } else {
    advanceQueue(progress, winnerId, loserId, winnerStays(plan, state, config) ? 2 : 1);
  }
  state.placar = { ...score, a: 0, b: 0, seconds: 0, running: false, startedAt: null };
  return match;
}

// Cancelamento de partida (snapshot.replace com actionType 'match.cancel'): só com o placar da sala
// em 0 x 0, numa fase com fila e sem bloqueio. Recusas de estado usam 409, para o Sortear descartar
// o envio e recarregar a sala (outro 4xx faria o aparelho reenviar sem parar).
function validateMatchCancel(beforePlan, beforeState, nextState) {
  const { config, progress } = currentPhase(beforePlan, structuredClone(beforeState));
  if (config.modo !== 'fila' || progress.bloqueada) {
    throw new SessionCommandError('Não é possível cancelar a partida nesta situação.', 409);
  }
  const before = scoreOf(structuredClone(beforeState));
  if (before.a !== 0 || before.b !== 0) {
    throw new SessionCommandError('Um ponto foi marcado. Só é possível cancelar com o placar 0 x 0.', 409);
  }
  const previousCount = Array.isArray(beforeState.historico) ? beforeState.historico.length : 0;
  if (nextState.historico.length !== previousCount + 1 || nextState.historico.at(-1)?.cancelada !== true) {
    throw new TypeError('O cancelamento enviado é inválido.');
  }
  nextState.placar = { ...scoreOf(nextState), a: 0, b: 0, seconds: 0, running: false, startedAt: null };
}

// Substituição de jogador (snapshot.replace com actionType 'player.substitute', só organizador):
// mesma partida, uma pessoa sai de um time em quadra e uma pessoa ativa de fora entra.
// Todas as recusas usam 409, para o Sortear descartar o envio e recarregar a sala.
const TEXT_MATCH_CHANGED = 'A partida mudou. Abra a substituição de novo.';
const TEXT_UNAVAILABLE = 'Essa pessoa não está mais disponível para entrar.';

function validatePlayerSubstitute(beforePlan, beforeState, plan, state) {
  const refuse = message => { throw new SessionCommandError(message, 409); };
  let before;
  try { before = assertOngoingMatch(beforePlan, structuredClone(beforeState)); } catch { refuse(TEXT_MATCH_CHANGED); }
  if (before.progress.bloqueada) refuse('Não é possível substituir nesta situação.');
  const index = before.index;
  const after = state.fases?.[index];
  const afterConfig = plan.fases?.[index];
  if (state.faseAtual !== index || !after || !afterConfig
      || Number(after.jogos || 0) !== Number(before.progress.jogos || 0)
      || Number(after.revisaoJogo || 0) !== Number(before.progress.revisaoJogo || 0)
      || JSON.stringify(after.quadra) !== JSON.stringify(before.progress.quadra)
      || (state.historico?.length || 0) !== (beforeState.historico?.length || 0)) refuse(TEXT_MATCH_CHANGED);
  if (JSON.stringify(state.gestao?.ausentes || []) !== JSON.stringify(beforeState.gestao?.ausentes || [])
      || JSON.stringify(plan.participantes || []) !== JSON.stringify(beforePlan.participantes || [])) refuse(TEXT_MATCH_CHANGED);

  // nomes em quadra antes e depois: exatamente um saiu e um entrou
  const courtNames = config => before.progress.quadra.flatMap(id => config.times?.[id] || []);
  const beforeKeys = courtNames(before.config).map(playerKey);
  const afterNames = courtNames(afterConfig);
  const afterKeys = afterNames.map(playerKey);
  const left = beforeKeys.filter(key => !afterKeys.includes(key));
  const entered = afterNames.filter(name => !beforeKeys.includes(playerKey(name)));
  if (left.length !== 1 || entered.length !== 1 || afterKeys.length !== beforeKeys.length) refuse('A substituição enviada é inválida.');
  const absent = new Set((beforeState.gestao?.ausentes || []).map(playerKey));
  const isParticipant = (beforePlan.participantes || []).some(person => playerKey(person.n) === playerKey(entered[0]));
  if (!isParticipant || absent.has(playerKey(entered[0]))) refuse(TEXT_UNAVAILABLE);

  // a troca fica registrada na lista da partida
  const previous = Array.isArray(before.progress.substituicoes) ? before.progress.substituicoes : [];
  const list = after.substituicoes;
  const last = Array.isArray(list) ? list.at(-1) : null;
  if (!Array.isArray(list) || list.length !== previous.length + 1 || typeof last?.entra !== 'string' || typeof last?.sai !== 'string'
      || playerKey(last.entra) !== playerKey(entered[0]) || playerKey(last.sai) !== left[0]) refuse('A substituição enviada é inválida.');

  // placar e cronômetro não mudam com a substituição
  state.placar = structuredClone(scoreOf(structuredClone(beforeState)));
}

function applySimpleCommand(type, data, plan, state) {
  switch (type) {
    case 'teams.swapSides': {
      const { progress } = assertOngoingMatch(plan, state);
      [progress.quadra[0], progress.quadra[1]] = [progress.quadra[1], progress.quadra[0]];
      const score = scoreOf(state);
      [score.a, score.b] = [score.b, score.a];
      const colors = {
        colorA: score.colorA || '#2F6FED',
        colorADim: score.colorADim || '#1E4CA8',
        colorB: score.colorB || '#E5484D',
        colorBDim: score.colorBDim || '#A32A2E'
      };
      score.colorA = colors.colorB;
      score.colorADim = colors.colorBDim;
      score.colorB = colors.colorA;
      score.colorBDim = colors.colorADim;
      [score.nameA, score.nameB] = [score.nameB, score.nameA];
      return { state, match: null };
    }
    case 'score.adjust': {
      if (!['a', 'b'].includes(data.side) || ![-1, 1].includes(data.delta)) throw new TypeError('Informe o lado e o ajuste de um ponto.');
      assertOngoingMatch(plan, state);
      const score = scoreOf(state);
      score[data.side] = Math.max(0, score[data.side] + data.delta);
      if (!score.running) {
        score.running = true;
        score.startedAt = new Date().toISOString();
      }
      return { state, match: null };
    }
    case 'timer.toggle': {
      assertOngoingMatch(plan, state);
      const score = scoreOf(state);
      if (score.running) {
        score.seconds = elapsedSeconds(score);
        score.running = false;
        score.startedAt = null;
      } else {
        score.running = true;
        score.startedAt = new Date().toISOString();
      }
      return { state, match: null };
    }
    case 'match.finish': {
      const match = finishMatch(plan, state);
      return { state, match };
    }
    case 'queue.skip':
    case 'queue.togglePlayed': {
      if (!Number.isInteger(data.teamId) || data.teamId < 0) throw new TypeError('Time inválido para a fila.');
      const { config, progress } = assertOngoingMatch(plan, state);
      if (config.modo !== 'fila') throw new SessionCommandError('Esta fase não usa fila.', 409);
      const item = progress.fila?.find(row => row.id === data.teamId);
      if (!item) throw new SessionCommandError('O time não está na fila atual.', 409);
      if (type === 'queue.togglePlayed') item.jogou = !item.jogou;
      else {
        progress.fila.splice(progress.fila.indexOf(item), 1);
        item.jogou = false;
        progress.fila.push(item);
      }
      return { state, match: null };
    }
    default: throw new TypeError('Comando desconhecido.');
  }
}

async function persistState(client, id, state, revision) {
  await client.query('UPDATE session_state SET state_json = $2::jsonb, updated_at = NOW() WHERE session_id = $1', [id, JSON.stringify(state)]);
  await client.query('UPDATE sessions SET revision = $2, updated_at = NOW() WHERE id = $1', [id, revision]);
}

async function persistSnapshot(client, id, plan, state, revision) {
  await client.query('UPDATE sessions SET plan_json = $2::jsonb, revision = $3, updated_at = NOW() WHERE id = $1', [id, JSON.stringify(plan), revision]);
  await client.query('UPDATE session_state SET state_json = $2::jsonb, updated_at = NOW() WHERE session_id = $1', [id, JSON.stringify(state)]);
}

export function validateSnapshot(plan, state) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || typeof plan.unit !== 'string'
      || !Array.isArray(plan.fases) || plan.fases.length < 1) throw new TypeError('O plano compartilhado é inválido.');
  if (!state || typeof state !== 'object' || Array.isArray(state) || !Number.isInteger(state.faseAtual)
      || !Array.isArray(state.fases) || !Array.isArray(state.historico)) throw new TypeError('O andamento compartilhado é inválido.');
  const size = Buffer.byteLength(JSON.stringify({ plan, state }), 'utf8');
  if (size > 2.25 * 1024 * 1024) throw new TypeError('O andamento compartilhado excede o limite permitido.');
}

// slotsReturnedPlan (F-002): o mesmo plano com as vagas devolvidas aos donos; um time do plano
// enviado pode ser igual ao atual ou ao desse plano (e nada além disso).
export function operatorPlanCompatible(current, next, pendingFormat = null, slotsReturnedPlan = null) {
  const currentConfig = structuredClone(current.configuracao || {});
  const nextConfig = structuredClone(next?.configuracao || {});
  const formatChangeAllowed = pendingFormat === 'trios' || pendingFormat === 'duplas';
  if (formatChangeAllowed) {
    delete currentConfig.tipo; delete currentConfig.tamanho;
    delete nextConfig.tipo; delete nextConfig.tamanho;
  }
  const nextSize = pendingFormat === 'trios' ? 3 : pendingFormat === 'duplas' ? 2 : current.tamanho;
  if (!next || (formatChangeAllowed ? next.tamanho !== nextSize : next.unit !== current.unit || next.tamanho !== current.tamanho)
      || JSON.stringify(nextConfig) !== JSON.stringify(currentConfig)
      || (formatChangeAllowed && (next.unit !== (nextSize === 3 ? 'Trio' : 'Dupla')
        || next.configuracao?.tipo !== (nextSize === 3 ? 'trio-rotativo-modelo2' : 'dupla-dinamica-modelo2')))
      || JSON.stringify(next.participantes || []) !== JSON.stringify(current.participantes || [])
      || !Array.isArray(next.fases) || next.fases.length !== current.fases.length) return false;
  return current.fases.every((phase, index) => {
    const candidate = next.fases[index];
    return candidate && candidate.modo === phase.modo && !!candidate.modelo2 === !!phase.modelo2
      && (!phase.modelo2 || candidate.modelo2.tamanho === phase.modelo2.tamanho || (formatChangeAllowed && candidate.modelo2.tamanho === nextSize))
      && !!candidate.rotativo === !!phase.rotativo
      && Array.isArray(candidate.times) && candidate.times.length >= phase.times.length
      && phase.times.every((team, teamIndex) => JSON.stringify(team) === JSON.stringify(candidate.times[teamIndex])
        || (!!slotsReturnedPlan && JSON.stringify(slotsReturnedPlan.fases?.[index]?.times?.[teamIndex]) === JSON.stringify(candidate.times[teamIndex])));
  });
}

export async function applySessionCommand({ id, accessId, deviceId, expectedRevision, commandId, type, data = {} }) {
  validateEnvelope({ id, accessId, deviceId, expectedRevision, commandId, type });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Dados do comando inválidos.');

  return withTransaction(async client => {
    const sessionResult = await client.query(
      `SELECT s.status, s.revision, s.plan_json, st.state_json
         FROM sessions s JOIN session_state st ON st.session_id = s.id
        WHERE s.id = $1 FOR UPDATE OF s, st`, [id]);
    if (!sessionResult.rowCount) throw new SessionNotFoundError(id);
    const row = sessionResult.rows[0];
    if (row.status !== 'active') throw new SessionCommandError('A competição foi encerrada; esta sala está somente para visualização.', 409);
    const accessResult = await client.query(
      `SELECT role FROM session_access WHERE id = $1 AND session_id = $2 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())`, [accessId, id]);
    if (!accessResult.rowCount) throw new SessionCommandError('Este acesso foi revogado ou expirou.', 401);
    const role = accessResult.rows[0].role;
    const allowed = role === 'organizer' ? ORGANIZER_COMMANDS : role === 'operator' ? OPERATOR_COMMANDS : new Set();
    if (!allowed.has(type)) throw new SessionCommandError('Este papel não pode executar esta ação.', 403);
    if (type === 'snapshot.replace' && role === 'operator') {
      const actionType = data.actionType || 'state.update';
      const organizerOnly = new Set(['match.correct', 'command.undo', 'participant.absent', 'participant.reactivate', 'participant.add', 'participant.level', 'format.change', 'format.change.cancel', 'match.cancel', 'player.substitute']);
      const currentProgress = row.state_json?.fases?.[row.state_json?.faseAtual];
      const legacyPending = currentProgress?.mudancaFormatoPendente;
      const pendingFormat = row.state_json?.gestao?.mudancaFormatoPendente
        || (legacyPending && typeof legacyPending === 'object'
          ? (legacyPending.tamanho === 3 ? 'trios' : 'duplas')
          : null);
      const completingScheduledFormat = actionType === 'match.finish' ? pendingFormat : null;
      const submittedPlan = data.plan || row.plan_json;
      // F-002: ao encerrar uma partida com troca "só nesta partida", as vagas voltam aos donos no plano enviado
      const slotsReturnedPlan = actionType === 'match.finish' ? planWithSlotsReturned(row.plan_json, row.state_json) : null;
      if (organizerOnly.has(actionType) || !operatorPlanCompatible(row.plan_json, submittedPlan, completingScheduledFormat, slotsReturnedPlan)
          || JSON.stringify(data.state?.gestao?.ausentes || []) !== JSON.stringify(row.state_json?.gestao?.ausentes || [])
          || JSON.stringify(submittedPlan?.participantes || []) !== JSON.stringify(row.plan_json?.participantes || [])) {
        throw new SessionCommandError('Este papel não pode alterar participantes, formato ou configuração do sorteio.', 403);
      }
    }
    const lease = await client.query(
      `SELECT 1 FROM control_lease l JOIN session_access a ON a.id = l.access_id AND a.session_id = l.session_id
        WHERE l.session_id = $1 AND l.access_id = $2 AND l.device_id = $3
          AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > NOW())`, [id, accessId, deviceId]);
    if (!lease.rowCount) throw new SessionCommandError('Este aparelho não detém o controle ativo da sala.', 409);

    const prior = await client.query(
      `SELECT revision, payload FROM session_events WHERE session_id = $1 AND payload->>'commandId' = $2 LIMIT 1`, [id, commandId]);
    if (prior.rowCount) {
      return {
        id, status: row.status, revision: Number(row.revision), plan: row.plan_json, state: row.state_json,
        role, duplicate: true, commandId
      };
    }
    const revision = Number(row.revision);
    if (revision !== expectedRevision) {
      throw new SessionCommandError('A sala recebeu outra ação; o estado foi atualizado.', 409, { currentRevision: revision });
    }

    const beforePlan = row.plan_json;
    const beforeState = row.state_json;
    let plan = structuredClone(beforePlan);
    let state = structuredClone(beforeState);
    let match = null;
    let undoOf = null;
    let eventType = ({
      'snapshot.replace': 'session_snapshot_replaced',
      'score.adjust': 'score_adjusted',
      'teams.swapSides': 'team_sides_swapped',
      'timer.toggle': 'timer_toggled',
      'match.finish': 'match_finished',
      'queue.skip': 'queue_skipped',
      'queue.togglePlayed': 'queue_play_status_toggled'
    })[type] || type.replaceAll('.', '_');
    if (type === 'match.correct') {
      const latest = await client.query(
        `SELECT event_type, payload FROM session_events WHERE session_id = $1 AND payload ? 'commandId'
          ORDER BY revision DESC LIMIT 1`, [id]);
      const lastMatch = state.historico?.at(-1);
      if (!latest.rowCount || latest.rows[0].event_type !== 'match_finished'
          || !lastMatch?.matchId || latest.rows[0].payload.matchId !== lastMatch.matchId
          || !latest.rows[0].payload.beforeState) {
        throw new SessionCommandError('Só é possível corrigir o último resultado antes de registrar outra ação.', 409);
      }
      const wantedSide = latest.rows[0].payload.winnerSide === 1 ? 2 : 1;
      state = structuredClone(latest.rows[0].payload.beforeState);
      // com troca na partida, o encerramento mudou o plano (vagas devolvidas): corrige a partir do plano de antes
      if (latest.rows[0].payload.beforePlan && state.fases?.[state.faseAtual]?.vagasTemporarias) {
        plan = structuredClone(latest.rows[0].payload.beforePlan);
      }
      match = finishMatch(plan, state, wantedSide, lastMatch);
      eventType = 'match_corrected';
    } else if (type === 'command.undo') {
      const latest = await client.query(
        `SELECT action.payload FROM session_events action
          WHERE action.session_id = $1 AND action.payload ? 'commandId'
            AND action.payload->>'commandType' <> 'command.undo'
            AND NOT EXISTS (
              SELECT 1 FROM session_events undone
               WHERE undone.session_id = action.session_id AND undone.event_type = 'command_undone'
                 AND undone.payload->>'undoOf' = action.payload->>'commandId'
            )
          ORDER BY action.revision DESC LIMIT 1`, [id]);
      if (!latest.rowCount || !latest.rows[0].payload.beforeState) {
        throw new SessionCommandError('Não há uma ação recente disponível para desfazer.', 409);
      }
      undoOf = latest.rows[0].payload.commandId;
      state = structuredClone(latest.rows[0].payload.beforeState);
      if (latest.rows[0].payload.beforePlan) plan = structuredClone(latest.rows[0].payload.beforePlan);
      eventType = 'command_undone';
    } else if (type === 'snapshot.replace') {
      const snapshotPlan = data.plan || beforePlan;
      validateSnapshot(snapshotPlan, data.state);
      plan = structuredClone(snapshotPlan);
      // níveis dos jogadores: só o organizador altera; o operador mantém os do servidor
      if (role === 'operator') {
        if (beforePlan?.niveis) plan.niveis = structuredClone(beforePlan.niveis);
        else delete plan.niveis;
      }
      state = structuredClone(data.state);
      const actionType = typeof data.actionType === 'string' ? data.actionType : 'state.update';
      const allowedActionTypes = new Set(['score.adjust', 'teams.swapSides', 'timer.toggle', 'match.finish', 'queue.skip', 'queue.togglePlayed', 'match.correct', 'command.undo', 'participant.absent', 'participant.reactivate', 'participant.add', 'participant.level', 'format.change', 'format.change.cancel', 'match.cancel', 'player.substitute', 'state.update']);
      if (!allowedActionTypes.has(actionType)) throw new TypeError('Ação do andamento compartilhado inválida.');
      if (actionType === 'match.cancel') validateMatchCancel(beforePlan, beforeState, state);
      if (actionType === 'player.substitute') validatePlayerSubstitute(beforePlan, beforeState, plan, state);
      eventType = ({
        'match.finish': 'match_finished',
        'match.cancel': 'match_cancelled',
        'player.substitute': 'player_substituted',
        'match.correct': 'match_corrected',
        'command.undo': 'command_undone',
        'format.change': 'format_changed',
        'format.change.cancel': 'format_change_cancelled'
      })[actionType] || actionType.replaceAll('.', '_');
      const lastMatch = state.historico?.at(-1);
      match = lastMatch?.matchId ? lastMatch : null;
      if (actionType === 'command.undo') undoOf = 'snapshot';
    } else {
      // a cópia do plano: o encerramento devolve as vagas aos donos (F-002) e muda os times
      const result = applySimpleCommand(type, data, plan, state);
      state = result.state;
      match = result.match;
    }

    const nextRevision = revision + 1;
    const planChanged = JSON.stringify(plan) !== JSON.stringify(beforePlan);
    if (type === 'snapshot.replace' || planChanged) await persistSnapshot(client, id, plan, state, nextRevision);
    else await persistState(client, id, state, nextRevision);
    // F-003: matches espelha o histórico da sala sempre que ele muda (em qualquer comando)
    if (JSON.stringify(state.historico || []) !== JSON.stringify(beforeState.historico || [])) {
      await syncMatchRows(client, id, plan, state);
    }
    await client.query(
      `INSERT INTO session_events (id, session_id, revision, event_type, payload, actor_access_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [randomUUID(), id, nextRevision, eventType, JSON.stringify({ commandId, commandType: type === 'snapshot.replace' ? (data.actionType || 'state.update') : type, data: type === 'snapshot.replace' ? { actionType: data.actionType || 'state.update' } : data, matchId: match?.matchId || null, winnerSide: match?.winnerSide || null, undoOf, beforePlan: planChanged ? beforePlan : undefined, beforeState }), accessId]
    );
    return { id, status: row.status, revision: nextRevision, plan, state, role, commandId };
  });
}
