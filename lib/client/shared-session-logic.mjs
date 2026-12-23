// Lógica da sala sincronizada sem React (F-030): projeção local de cada comando (projectLocalCommand),
// entrada da prévia do Modelo 2 (model2PreviewInputOf) e createDeviceId. Movida de app/s/[id]/page.jsx sem
// alteração, para poder ser testada no Node (tests/regras/sala-modelo2.test.mjs). A tela da sala só importa
// estas três funções.
// Regras da Dupla Modelo 2, as mesmas usadas pela tela Sortear (public/duplas-modelo2.js)
import DuplasModelo2 from '../../public/duplas-modelo2.js';

export function createDeviceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const value = Math.floor(Math.random() * 16);
    return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function elapsedSeconds(score) {
  const base = Number.isInteger(score.seconds) ? score.seconds : 0;
  if (!score.running || !score.startedAt) return base;
  const started = Date.parse(score.startedAt);
  return Number.isFinite(started) ? base + Math.max(0, Math.floor((Date.now() - started) / 1000)) : base;
}

function nextQueuedId(phase) {
  if (!phase.fila?.length) return null;
  if (phase.fila.every(item => item.jogou)) phase.fila.forEach(item => { item.jogou = false; });
  const index = phase.fila.findIndex(item => !item.jogou);
  return phase.fila.splice(index < 0 ? 0 : index, 1)[0]?.id ?? null;
}

// maxGames: 2 com "Vencedor permanece" ligado; 1 quando desligado (o vencedor sai logo, atrás de quem perdeu)
function advanceLocalQueue(phase, winnerId, loserId, maxGames = 2) {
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
const teamKey = team => (team || []).map(playerKey).sort().join('|');

function ensureManagement(state, plan) {
  state.gestao ||= { ausentes: [], stats: {}, mensagem: '' };
  state.gestao.ausentes ||= [];
  state.gestao.stats ||= {};
  for (const person of plan.participantes || []) {
    const key = playerKey(person.n);
    state.gestao.stats[key] ||= { espera: 0, partidas: 0 };
  }
}

function activePlayers(plan, state) {
  ensureManagement(state, plan);
  const absent = new Set(state.gestao.ausentes.map(playerKey));
  return (plan.participantes || []).filter(person => !absent.has(playerKey(person.n)));
}

// "Vencedor permanece por mais uma partida": configuração única da competição (plan.configuracao.vencedorPermanece).
// Planos antigos sem o campo contam como ligado. No trio rotativo com exatamente 6 pessoas disponíveis o vencedor sempre sai.
function winnerStays(plan, state, phase) {
  if (plan.configuracao?.vencedorPermanece === false) return false;
  const rotatingTrio = phase.modelo2 ? phase.modelo2.tamanho === 3 : !!phase.rotativo;
  return !(rotatingTrio && activePlayers(plan, state).length === 6);
}

function playerPriority(person, state) {
  const stat = state.gestao.stats[playerKey(person.n)] || { espera: 0, partidas: 0 };
  return (stat.espera || 0) * 100 - (stat.partidas || 0) * 4;
}

function combinationsOf(people, size, limit = 10000) {
  const out = [];
  (function visit(start, current) {
    if (out.length >= limit) return;
    if (current.length === size) { out.push(current.slice()); return; }
    for (let i = start; i < people.length && out.length < limit; i++) {
      current.push(people[i]); visit(i + 1, current); current.pop();
    }
  })(0, []);
  return out;
}

function teamFits(team, size, config) {
  if (team.length !== size || size !== 3 || !config?.cap) return team.length === size;
  const men = team.filter(person => person.g === 'M').length;
  return config.cap.exact ? men === config.cap.N : men <= config.cap.N;
}

// forbidden (F-018, opcional): chaves de times que não podem ser formados
function chooseTeams(people, size, count, config, state, { exclude = [], used = [], mixed = false, forbidden = null } = {}) {
  const reserved = new Set(exclude.map(playerKey));
  const usedSet = new Set(used);
  const pool = people.slice().sort(() => Math.random() - 0.5);
  const candidates = combinationsOf(pool, size, size === 3 ? 20000 : 50000)
    .filter(team => teamFits(team, size, config) && team.every(person => !reserved.has(playerKey(person.n)))
      && !(forbidden && forbidden.has(DuplasModelo2.chaveDupla(team))))
    .map(team => {
      const wait = team.reduce((sum, person) => sum + (state.gestao.stats[playerKey(person.n)]?.espera || 0), 0);
      const score = team.reduce((sum, person) => sum + playerPriority(person, state), 0)
        + (mixed && team.some(person => person.g === 'M') && team.some(person => person.g === 'F') ? 1000000 : 0)
        + (usedSet.has(teamKey(team.map(person => person.n))) ? 0 : 1000000000)
        + Math.random();
      return { team, wait, score };
    }).sort((a, b) => b.score - a.score);
  if (count === 1) return candidates.length ? [candidates[0].team] : [];
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const names = new Set(candidates[i].team.map(person => playerKey(person.n)));
      if (candidates[j].team.some(person => names.has(playerKey(person.n)))) continue;
      if (Math.abs(candidates[i].wait - candidates[j].wait) > 1000) continue;
      return [candidates[i].team, candidates[j].team];
    }
  }
  return candidates.length ? [candidates[0].team] : [];
}

// duplas que já venceram alguma partida (regra 6 da Dupla Modelo 2)
function winningPairs(state) {
  const keys = new Set();
  for (const match of state.historico || []) {
    if (Array.isArray(match.vencedores) && match.vencedores.length === 2) keys.add(DuplasModelo2.chaveDupla(match.vencedores));
  }
  return keys;
}

// F-028: opções da montagem do Modelo 2 (duplas e trios). A regra fica em public/duplas-modelo2.js
// (proximaPartidaModelo2), a mesma usada pelo Sortear em public/fila.js (opcoesDaMontagemModelo2).
function model2Options(plan, state, phase) {
  const model = phase.modelo2;
  const size = model.tamanho === 3 ? 3 : 2;
  const usedByFormat = model.usadasPorFormato || (model.usadasPorFormato = { [size]: (model.usadas || []).slice() });
  model.usadas = usedByFormat[String(size)] ||= [];
  return {
    ativos: activePlayers(plan, state),
    tamanho: size,
    misto: !!model.misto,
    cap: size === 3 ? model.cap || null : null,
    niveis: plan.niveis,
    estatisticas: name => state.gestao.stats[playerKey(name)],
    usadas: model.usadas,
    vencedoras: winningPairs(state),
    evitarJuntos: DuplasModelo2.timesPerdedoresSemJogar(state.historico)   // quem perdeu e ainda não voltou a jogar
  };
}

function addRuntimeTeam(phase, progress, team) {
  const names = team.map(person => person.n);
  let id = phase.times.findIndex(existing => teamKey(existing) === teamKey(names));
  if (id < 0) { id = phase.times.length; phase.times.push(names); }
  progress.sequencia ||= {};
  progress.sequencia[id] = 0;
  return id;
}

// F-030: time do Modelo 2 que entra na quadra. Além de entrar no plano, é gravado na lista de usadas (dupla: uma
// chave por entrada; trio: só se ainda não estiver), com a mesma regra do Sortear (fila.js/adicionarTimeModelo2).
function addModel2Team(phase, progress, team) {
  const id = addRuntimeTeam(phase, progress, team);
  DuplasModelo2.registrarEntradaModelo2(phase.modelo2, team);
  return id;
}

function updateWaitingStats(state, phase, progress) {
  const onCourt = new Set((progress.quadra || []).flatMap(id => phase.times[id] || []).map(playerKey));
  const absent = new Set((state.gestao.ausentes || []).map(playerKey));
  for (const person of phase.rotativo?.jogadores || phase.modelo2?.jogadores || []) {
    const key = playerKey(person.n);
    if (absent.has(key)) continue;
    const stat = state.gestao.stats[key] ||= { espera: 0, partidas: 0 };
    if (onCourt.has(key)) { stat.espera = 0; stat.partidas += 1; }
    else stat.espera = (stat.espera || 0) + 1;
  }
}

// F-031: a lista de duplas/trios do Modelo 2 fica no plano (phase.modelo2) e no andamento (progress.modelo2). O
// andamento é sempre a cópia mais recente (o Sortear da sala grava só nele), então, antes de montar, o placar da
// sala copia a lista do andamento para o plano. Sem isso, uma partida terminada pelo Sortear da sala seguida de uma
// pelo placar da sala montava com a lista velha do plano e depois a gravava por cima da certa.
function adoptProgressModel2Lists(phase, progress) {
  const model = phase?.modelo2, fromProgress = progress?.modelo2;
  if (!model || !fromProgress || model === fromProgress) return;
  const byFormat = fromProgress.usadasPorFormato && typeof fromProgress.usadasPorFormato === 'object'
    ? structuredClone(fromProgress.usadasPorFormato)
    // andamento antigo (só "usadas"): vale para o formato dele; os outros formatos ficam como estão no plano
    : { ...structuredClone(model.usadasPorFormato || {}), [String(fromProgress.tamanho || model.tamanho)]: (fromProgress.usadas || []).slice() };
  model.usadasPorFormato = byFormat;
  model.usadas = byFormat[String(model.tamanho)] ||= [];
}

function refreshModel2Metadata(plan, phase, state) {
  const model = phase.modelo2;
  if (!model) return;
  const people = activePlayers(plan, state);
  model.jogadores = people.map(person => ({ ...person }));
  if (model.tamanho === 2) {
    // duplas: com misto, só as mistas; sem pessoa repetida entre vizinhas, começando pela quadra
    const progressNow = state.fases[state.faseAtual];
    const onCourt = (progressNow?.quadra || []).map(id => phase.times[id] || []).filter(team => team.length === 2);
    const possible = DuplasModelo2.gerarDuplasPossiveis(people, model.misto).map(team => team.map(person => person.n));
    model.totalCombinacoes = DuplasModelo2.totalDeDuplas(people, model.misto);
    model.combinacoesCompartilhadas = DuplasModelo2.ordenarListaReferencia(possible, onCourt).slice(0, 2000);
  } else {
    model.totalCombinacoes = people.length * (people.length - 1) * (people.length - 2) / 6;
    model.combinacoesCompartilhadas = combinationsOf(people, model.tamanho, 2000)
      .filter(team => teamFits(team, model.tamanho, { cap: model.cap }))
      .map(team => team.map(person => person.n));
  }
  const progress = state.fases[state.faseAtual];
  if (progress?.modelo2) progress.modelo2 = structuredClone(model);
}

function getTwoCompatible(progress, phase, againstId = null) {
  const team = id => new Set((phase.times[id] || []).map(playerKey));
  const firstSet = againstId === null ? null : team(againstId);
  const a = progress.fila.findIndex(item => !item.jogou && (!firstSet || !(phase.times[item.id] || []).some(name => firstSet.has(playerKey(name)))));
  if (a < 0) return null;
  const first = progress.fila[a];
  const firstNames = team(first.id);
  let b = progress.fila.findIndex((item, index) => index !== a && !item.jogou && !(phase.times[item.id] || []).some(name => firstNames.has(playerKey(name))));
  if (b < 0) {
    progress.fila.forEach(item => { item.jogou = false; });
    b = progress.fila.findIndex((item, index) => index !== a && !(phase.times[item.id] || []).some(name => firstNames.has(playerKey(name))));
  }
  if (b < 0) return null;
  const second = progress.fila[b];
  progress.fila = progress.fila.filter((_, index) => index !== a && index !== b);
  return [first.id, second.id];
}

// F-010: mesma regra de retirarDoisCompativeis em public/fila.js (duas tentativas, a 2ª depois de
// reiniciar as marcações "já jogou"). Devolve os dois primeiros times da fila sem pessoa em comum.
function takeTwoCompatible(progress, phase) {
  const shareSomeone = (idA, idB) => {
    const namesA = new Set((phase.times[idA] || []).map(playerKey));
    return (phase.times[idB] || []).some(name => namesA.has(playerKey(name)));
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (progress.fila.length > 1 && progress.fila.every(item => item.jogou)) progress.fila.forEach(item => { item.jogou = false; });
    for (let i = 0; i < progress.fila.length; i++) {
      if (progress.fila[i].jogou) continue;
      for (let j = i + 1; j < progress.fila.length; j++) {
        if (progress.fila[j].jogou || shareSomeone(progress.fila[i].id, progress.fila[j].id)) continue;
        const a = progress.fila[i].id, b = progress.fila[j].id;
        progress.fila.splice(j, 1); progress.fila.splice(i, 1);
        return [a, b];
      }
    }
    progress.fila.forEach(item => { item.jogou = false; });
  }
  return null;
}

function getOneCompatible(progress, phase, againstId) {
  const against = new Set((phase.times[againstId] || []).map(playerKey));
  let index = progress.fila.findIndex(item => !item.jogou
    && !(phase.times[item.id] || []).some(name => against.has(playerKey(name))));
  if (index < 0) {
    progress.fila.forEach(item => { item.jogou = false; });
    index = progress.fila.findIndex(item => !(phase.times[item.id] || []).some(name => against.has(playerKey(name))));
  }
  return index < 0 ? null : progress.fila.splice(index, 1)[0].id;
}

function rebuildAfterRosterChange(plan, state, phase, progress, redrawCourt = false) {
  const config = plan.configuracao || {};
  const people = activePlayers(plan, state);
  const model2 = phase.modelo2;
  const rotating = phase.rotativo;
  if (model2) {
    progress.fila = [];
    if (model2.tamanho === 3 && people.length < 6) {
      const usedByFormat = model2.usadasPorFormato || (model2.usadasPorFormato = { '3': (model2.usadas || []).slice() });
      usedByFormat['3'] = (model2.usadas || []).slice();
      usedByFormat['2'] ||= [];
      plan.tamanho = 2; plan.unit = 'Dupla';
      plan.configuracao.tamanho = 2; plan.configuracao.tipo = 'dupla-dinamica-modelo2';
      model2.tamanho = 2; model2.usadas = usedByFormat['2']; model2.cap = null;
    }
    // a permanência do vencedor não é mais gravada aqui: vem de winnerStays (configuração única)
    if (redrawCourt) {
      // F-028: quadra refeita (troca de formato ou falta de gente): 2 times entre todos os ativos
      const teams = DuplasModelo2.proximaPartidaModelo2({ ...model2Options(plan, state, phase), caso: 'novoFormato' });
      if (!teams) { progress.bloqueada = true; refreshModel2Metadata(plan, phase, state); return; }
      progress.quadra = teams.map(team => addModel2Team(phase, progress, team));
      progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
      progress.bloqueada = false;
    }
    if (people.length >= model2.tamanho * 2 && progress.quadra.every(id => (phase.times[id] || []).length === model2.tamanho)) progress.bloqueada = false;
    refreshModel2Metadata(plan, phase, state);   // F-028: a fila fica vazia (pote de pessoas)
    return;
  }
  if (rotating) {
    rotating.jogadores = people.map(person => ({ ...person }));
    rotating.totalCombinacoes = people.length * (people.length - 1) * (people.length - 2) / 6;
    if (people.length < 6) {
      plan.tamanho = 2; plan.unit = 'Dupla';
      config.tipo = 'dupla-dinamica';
      phase.rotativo = null;
      phase.dinamico = true;
      if (redrawCourt) {
        const teams = chooseTeams(people, 2, 2, {}, state, { mixed: config.misto });
        if (teams.length < 2) { progress.bloqueada = true; return; }
        progress.quadra = teams.map(team => addRuntimeTeam(phase, progress, team));
        progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
      }
      progress.bloqueada = false;
      progress.fila = [];
      return;
    }
    progress.bloqueada = false;
    const teamSize = 3;
    if (people.length % 3 === 0 && rotating.totalCombinacoes <= 2000) {
      rotating.modo = 'completo';
      const court = new Set(progress.quadra.map(id => teamKey(phase.times[id] || [])));
      const combos = combinationsOf(people, teamSize, 2000).filter(team => teamFits(team, teamSize, config) && !court.has(teamKey(team.map(person => person.n))));
      progress.fila = combos.map(team => ({ id: addRuntimeTeam(phase, progress, team), jogou: false }));
    } else {
      rotating.modo = 'reservas';
      progress.fila = [];
    }
    return;
  }
  if (plan.tamanho === 3 && people.length < 6) {
    plan.tamanho = 2; plan.unit = 'Dupla';
    config.tamanho = 2; config.tipo = 'dupla-dinamica';
    phase.rotativo = null; phase.dinamico = true;
  }
  const size = plan.tamanho || 2;
  const courtNames = new Set(redrawCourt ? [] : progress.quadra.flatMap(id => phase.times[id] || []).map(playerKey));
  const available = people.filter(person => !courtNames.has(playerKey(person.n)));
  progress.fila = [];
  if (redrawCourt) {
    const teams = chooseTeams(people, size, 2, config, state, { mixed: config.misto });
    if (teams.length < 2) { progress.bloqueada = true; return; }
    progress.quadra = teams.map(team => addRuntimeTeam(phase, progress, team));
    progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
    progress.bloqueada = false;
  }
  if (phase.dinamico || ['dupla-dinamica', 'dupla-dinamica-modelo2'].includes(config.tipo)) {
    const inCourt = new Set(progress.quadra.flatMap(id => phase.times[id] || []).map(playerKey));
    const candidates = combinationsOf(people, size, 2000).filter(team => teamFits(team, size, config)
      && !team.every(person => inCourt.has(playerKey(person.n))));
    candidates.forEach(team => progress.fila.push({ id: addRuntimeTeam(phase, progress, team), jogou: false }));
  } else {
    for (let i = 0; i + size <= available.length; i += size) {
      progress.fila.push({ id: addRuntimeTeam(phase, progress, available.slice(i, i + size)), jogou: false });
    }
  }
}

// F-014, "uma pessoa, uma vaga": quem ocupa SEM registro uma vaga dos times em quadra (ou de um time
// que tem registro) é dono dela e perde a vaga guardada, em cascata. Os times considerados são fixados
// no início, então o resultado não depende da ordem das chaves (o JSONB não preserva a ordem).
// Mesma regra de vagasSemDonoRepetido em public/fila.js e de slotsWithoutRepeatedOwner em
// lib/server/session-commands.js.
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
// returnSlotsToOwners em lib/server/session-commands.js: as três precisam continuar iguais.
function returnSlotsToOwners(phase, progress, state) {
  const slots = progress.vagasTemporarias && typeof progress.vagasTemporarias === 'object' ? progress.vagasTemporarias : {};
  const absent = new Set((state.gestao?.ausentes || []).map(playerKey));
  const valid = {};
  for (const key of Object.keys(slots)) {
    const [teamId, position] = key.split(':').map(Number);
    const owner = slots[key];
    const team = phase.times?.[teamId];
    if (!Array.isArray(team) || !(position >= 0 && position < team.length) || typeof owner !== 'string' || absent.has(playerKey(owner))) continue;
    valid[key] = owner;
  }
  const finalSlots = slotsWithoutRepeatedOwner(phase.times || {}, progress.quadra, valid);
  for (const key of Object.keys(finalSlots)) {
    const [teamId, position] = key.split(':').map(Number);
    phase.times[teamId][position] = finalSlots[key];
  }
  delete progress.vagasTemporarias;
  delete progress.substituicoes;
}

// F-029: entrada da prévia dos próximos times do Modelo 2 (regras em public/duplas-modelo2.js, as mesmas de
// Fila.pedirPreviaModelo2 no Sortear). Só lê o snapshot: as vagas voltam aos donos numa cópia dos times.
export function model2PreviewInputOf(plan, state) {
  const slotsBackToOwners = (times, slots, absentKeys, court) =>
    returnSlotsToOwners({ times }, { vagasTemporarias: slots, quadra: court }, { gestao: { ausentes: [...absentKeys] } });
  return DuplasModelo2.entradaDaPreviaModelo2(plan, state, slotsBackToOwners);
}

// F-003: modo, rodadas e formato da partida (mesma regra de recordDetails no servidor e
// de dadosDoRegistro em public/fila.js).
function recordDetails(plan, phaseIndex) {
  return {
    phaseIndex,
    modo: plan.configuracao?.tipo ?? null,
    comRodadas: plan.fases.length > 1 || plan.configuracao?.tipo === 'dupla-rodadas',
    formato: plan.tamanho ?? null
  };
}

// F-003: na correção, a linha refeita guarda a hora e a duração da linha original.
function markCorrected(row, original) {
  row.corrigido = true;
  for (const key of ['encerradoEm', 'duracao']) {
    if (Object.prototype.hasOwnProperty.call(original, key)) row[key] = original[key];
    else delete row[key];
  }
}

// F-010: dupla dinâmica Modelo 1. Mesma ordem do ramo "faseMontaPorPessoa" de atualizarFilaDepoisDoJogo
// em public/fila.js, para que o placar da sala e o Sortear cheguem à mesma partida.
function finishDynamicPairsMatch(next, phase, progress, winnerId, loserId) {
  const state = next.state;
  progress.fila ||= [];
  progress.sequencia ||= {};
  progress.fila.push({ id: loserId, jogou: true });
  const maxGames = winnerStays(next.plan, state, phase) ? 2 : 1;
  let challenger = null;
  if (Number(progress.sequencia[winnerId] || 1) < maxGames) challenger = getOneCompatible(progress, phase, winnerId);
  if (challenger !== null) {
    progress.sequencia[winnerId] = Number(progress.sequencia[winnerId] || 1) + 1;
    progress.sequencia[challenger] = 1;
    progress.quadra = [winnerId, challenger];
    return;
  }
  // o vencedor sai (atrás de quem perdeu) e entram dois times sem pessoa em comum
  progress.fila.push({ id: winnerId, jogou: true });
  const nextIds = takeTwoCompatible(progress, phase);
  if (nextIds) {
    progress.quadra = nextIds;
    nextIds.forEach(id => { progress.sequencia[id] = 1; });
    return;
  }
  progress.bloqueada = true;
  state.gestao.mensagem = 'Resultado registrado. Não há outros times para entrar na quadra.';
}

function finishLocalMatch(next, phase, progress, winnerSide) {
  const state = next.state;
  const score = state.placar;
  const winnerId = progress.quadra[winnerSide - 1];
  const loserId = progress.quadra[winnerSide === 1 ? 1 : 0];
  const teamA = phase.times[progress.quadra[0]], teamB = phase.times[progress.quadra[1]];
  if (!Array.isArray(teamA) || !Array.isArray(teamB)) return false;
  adoptProgressModel2Lists(phase, progress);   // F-031: monta com a lista mais recente (a do andamento)
  ensureManagement(state, next.plan);
  const absent = new Set(state.gestao.ausentes.map(playerKey));
  const winner = (phase.times[winnerId] || []).filter(name => !absent.has(playerKey(name)));
  const loser = (phase.times[loserId] || []).filter(name => !absent.has(playerKey(name)));
  const number = Number(progress.jogos || 0) + 1;
  progress.jogos = number;
  state.historico ||= [];
  const row = {
    matchId: createDeviceId(), phaseIndex: state.faseAtual, titulo: phase.titulo, numero: number,
    vencedor: winner.length ? winner.join(' + ') : 'sem participantes presentes',
    perdedor: loser.length ? loser.join(' + ') : 'sem participantes presentes',
    vencedores: winner, perdedores: loser, teams: [teamA.slice(), teamB.slice()],
    scoreA: score.a, scoreB: score.b, winnerSide,
    // F-003: registro completo, antes de qualquer troca de formato (abaixo). Mesmos campos em
    // registrarVitoria/cancelarPartida (public/fila.js) e em finishMatch (lib/server/session-commands.js).
    encerradoEm: new Date().toISOString(),
    duracao: elapsedSeconds(score || {}),
    ...recordDetails(next.plan, state.faseAtual)
  };
  if (Array.isArray(progress.substituicoes) && progress.substituicoes.length) {
    row.substituicoes = progress.substituicoes.map(item => ({ entra: item.entra, sai: item.sai }));
  }
  state.historico.push(row);
  updateWaitingStats(state, phase, progress);
  // F-002: antes de qualquer avanço da fila (e dos retornos antecipados abaixo)
  returnSlotsToOwners(phase, progress, state);
  if (activePlayers(next.plan, state).length < 4) {
    progress.fila = [];
    progress.bloqueada = true;
    state.gestao.mensagem = 'Resultado registrado. Não é possível montar novas partidas com menos de quatro pessoas disponíveis.';
    state.placar = { ...score, a: 0, b: 0, seconds: 0, running: false, startedAt: null };
    return true;
  }
  if (phase.modo === 'jogo') {
    progress.vencedor = winnerId;
    if (state.faseAtual < next.plan.fases.length - 1) state.faseAtual += 1;
    return true;
  }

  const model = phase.modelo2;
  const rotating = phase.rotativo;
  if (model) {
    const size = model.tamanho;
    const usedByFormat = model.usadasPorFormato || (model.usadasPorFormato = { [size]: (model.usadas || []).slice() });
    model.usadas = usedByFormat[String(size)] ||= [];
    for (const id of progress.quadra) {
      const signature = teamKey(phase.times[id] || []);
      if (signature && !model.usadas.includes(signature)) model.usadas.push(signature);
    }
    const legacyPending = progress.mudancaFormatoPendente;
    const pendingTarget = state.gestao.mudancaFormatoPendente
      || (legacyPending && typeof legacyPending === 'object'
        ? (legacyPending.tamanho === 3 ? 'trios' : 'duplas')
        : null);
    if (pendingTarget) {
      const target = pendingTarget;
      const oldKey = String(size);
      usedByFormat[oldKey] = model.usadas.slice();
      const nextSize = target === 'trios' ? 3 : 2;
      const nextKey = String(nextSize);
      usedByFormat[nextKey] ||= [];
      next.plan.tamanho = nextSize;
      next.plan.unit = nextSize === 3 ? 'Trio' : 'Dupla';
      next.plan.configuracao.tamanho = nextSize;
      next.plan.configuracao.tipo = nextSize === 3 ? 'trio-rotativo-modelo2' : 'dupla-dinamica-modelo2';
      if (nextSize === 3) next.plan.configuracao.tipoTrioOriginal = 'trio-rotativo-modelo2';
      model.tamanho = nextSize; model.usadas = usedByFormat[nextKey];
      model.cap = nextSize === 3 ? next.plan.configuracao.cap || null : null;
      state.gestao.mudancaFormatoPendente = null;
      delete progress.mudancaFormatoPendente;
      progress.fila = [];
      rebuildAfterRosterChange(next.plan, state, phase, progress, true);
      state.gestao.mensagem = progress.bloqueada
        ? 'O formato foi atualizado, mas não foi possível montar as próximas equipes.'
        : 'A próxima partida já foi refeita em ' + (nextSize === 3 ? 'trios.' : 'duplas.');
    } else {
      // F-028: o time que entra é montado agora, com o pote de pessoas (mesma regra de
      // atualizarFilaModelo2DepoisDoJogo em public/fila.js; a regra fica em duplas-modelo2.js)
      const stays = winnerStays(next.plan, state, phase) && Number(progress.sequencia[winnerId] || 1) < 2;
      progress.fila = [];
      const entering = DuplasModelo2.proximaPartidaModelo2({
        ...model2Options(next.plan, state, phase),
        caso: stays ? 'fica' : 'sai',
        vencedor: (phase.times[winnerId] || []).slice(),
        perdedor: (phase.times[loserId] || []).slice()
      });
      if (!entering) {
        progress.bloqueada = true;
        state.gestao.mensagem = 'Não foi possível formar duas equipes para a próxima partida. Reative ou adicione participantes para continuar.';
      } else if (stays) {
        const challenger = addModel2Team(phase, progress, entering[0]);
        progress.quadra = [winnerId, challenger];
        progress.sequencia[winnerId] = Number(progress.sequencia[winnerId] || 1) + 1;
        progress.sequencia[challenger] = 1;
        progress.bloqueada = false;
      } else {
        progress.quadra = entering.map(team => addModel2Team(phase, progress, team));
        progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
        progress.bloqueada = false;
      }
      refreshModel2Metadata(next.plan, phase, state);
    }
  } else if (rotating?.modo === 'reservas') {
    const people = activePlayers(next.plan, state);
    const stays = winnerStays(next.plan, state, phase) && Number(progress.sequencia[winnerId] || 1) < 2;
    let teams = [];
    if (stays) teams = chooseTeams(people, 3, 1, next.plan.configuracao, state, { exclude: phase.times[winnerId] || [], mixed: rotating.misto });
    if (stays && teams.length) {
      const challenger = addRuntimeTeam(phase, progress, teams[0]);
      progress.quadra = [winnerId, challenger];
      progress.sequencia[winnerId] = Number(progress.sequencia[winnerId] || 1) + 1;
      progress.sequencia[challenger] = 1;
    } else {
      teams = chooseTeams(people, 3, 2, next.plan.configuracao, state, { mixed: rotating.misto });
      if (teams.length < 2) progress.bloqueada = true;
      else {
        progress.quadra = teams.map(team => addRuntimeTeam(phase, progress, team));
        progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
        progress.bloqueada = false;
      }
    }
  } else if (rotating) {
    progress.fila ||= [];
    progress.fila.push({ id: loserId, jogou: true });
    const maxGames = winnerStays(next.plan, state, phase) ? 2 : 1;
    const winnerLeaves = Number(progress.sequencia[winnerId] || 1) >= maxGames;
    if (winnerLeaves) progress.fila.push({ id: winnerId, jogou: true });
    if (!winnerLeaves) {
      const challenger = getOneCompatible(progress, phase, winnerId);
      if (challenger !== null) {
        progress.quadra = [winnerId, challenger];
        progress.sequencia[winnerId] = Number(progress.sequencia[winnerId] || 1) + 1;
        progress.sequencia[challenger] = 1;
      } else rebuildAfterRosterChange(next.plan, state, phase, progress, true);
    } else {
      const nextIds = getTwoCompatible(progress, phase);
      if (nextIds) {
        progress.quadra = nextIds;
        nextIds.forEach(id => { progress.sequencia[id] = 1; });
      } else rebuildAfterRosterChange(next.plan, state, phase, progress, true);
    }
  } else if (phase.dinamico) {
    finishDynamicPairsMatch(next, phase, progress, winnerId, loserId);
  } else {
    advanceLocalQueue(progress, winnerId, loserId, winnerStays(next.plan, state, phase) ? 2 : 1);
  }
  state.placar = { ...score, a: 0, b: 0, seconds: 0, running: false, startedAt: null };
  if (progress.bloqueada && !state.gestao.mensagem) {
    state.gestao.mensagem = 'Resultado registrado. Não foi possível montar os próximos times; reative ou adicione participantes para continuar.';
  }
  return true;
}

export function projectLocalCommand(session, type, data) {
  if (type === 'match.correct') {
    const previous = data.beforeState || session.lastCommand?.beforeState;
    const beforePlan = data.beforePlan || session.lastCommand?.beforePlan || session.plan;
    const lastMatch = session.state?.historico?.at(-1);
    if (!previous || !beforePlan || !lastMatch || ![1, 2].includes(lastMatch.winnerSide)) return null;
    const corrected = structuredClone(session);
    corrected.plan = structuredClone(beforePlan);
    corrected.state = structuredClone(previous);
    const phase = corrected.plan.fases[corrected.state.faseAtual];
    const progress = corrected.state.fases[corrected.state.faseAtual];
    if (!phase || !progress || !finishLocalMatch(corrected, phase, progress, lastMatch.winnerSide === 1 ? 2 : 1)) return null;
    markCorrected(corrected.state.historico.at(-1), lastMatch);
    return corrected;
  }
  const next = structuredClone(session);
  const plan = next.plan;
  const state = next.state;
  const phase = plan?.fases?.[state?.faseAtual];
  const progress = state?.fases?.[state?.faseAtual];
  if (!phase || !progress) return null;
  ensureManagement(state, plan);
  // F-031: ausência, reativação e pessoa nova refazem a lista do Modelo 2 (rebuildAfterRosterChange) a partir da
  // lista mais recente, a do andamento. Não vai dentro de rebuildAfterRosterChange porque finishLocalMatch também a
  // chama, depois de já ter acrescentado ao plano os times em quadra.
  if (type.startsWith('participant.')) adoptProgressModel2Lists(phase, progress);
  const score = state.placar ||= {};
  score.a = Number.isInteger(score.a) && score.a >= 0 ? score.a : 0;
  score.b = Number.isInteger(score.b) && score.b >= 0 ? score.b : 0;
  const ongoing = phase.modo !== 'jogo' || progress.vencedor === null || progress.vencedor === undefined;
  const players = activePlayers(plan, state);

  if (type === 'score.adjust' && ongoing && ['a', 'b'].includes(data.side) && [-1, 1].includes(data.delta)) {
    score[data.side] = Math.max(0, score[data.side] + data.delta);
    if (!score.running) { score.running = true; score.startedAt = new Date().toISOString(); }
  } else if (type === 'timer.toggle' && ongoing) {
    if (score.running) { score.seconds = elapsedSeconds(score); score.running = false; score.startedAt = null; }
    else { score.running = true; score.startedAt = new Date().toISOString(); }
  } else if (type === 'teams.swapSides' && ongoing && progress.quadra?.length === 2) {
    [progress.quadra[0], progress.quadra[1]] = [progress.quadra[1], progress.quadra[0]];
    [score.a, score.b] = [score.b, score.a];
    [score.colorA, score.colorB] = [score.colorB || '#E5484D', score.colorA || '#2F6FED'];
    [score.colorADim, score.colorBDim] = [score.colorBDim || '#A32A2E', score.colorADim || '#1E4CA8'];
    [score.nameA, score.nameB] = [score.nameB, score.nameA];
  } else if (['queue.skip', 'queue.togglePlayed'].includes(type) && ongoing && phase.modo === 'fila' && Number.isInteger(data.teamId)) {
    const item = progress.fila?.find(row => row.id === data.teamId);
    if (item && type === 'queue.togglePlayed') item.jogou = !item.jogou;
    else if (item) { progress.fila.splice(progress.fila.indexOf(item), 1); item.jogou = false; progress.fila.push(item); }
  } else if (type === 'match.finish' && ongoing && score.a !== score.b) {
    const ok = finishLocalMatch(next, phase, progress, score.a > score.b ? 1 : 2);
    if (!ok) return null;
  } else if (type === 'format.change' && phase.modelo2 && ['trios', 'duplas'].includes(data.format)) {
    if (state.gestao.mudancaFormatoPendente === data.format) state.gestao.mudancaFormatoPendente = null;
    else {
      const size = data.format === 'trios' ? 3 : 2;
      if (players.length < size * 2) return null;
      state.gestao.mudancaFormatoPendente = data.format;
    }
  } else if (type === 'participant.absent' && plan.participantes?.some(person => playerKey(person.n) === playerKey(data.name))) {
    const person = plan.participantes.find(item => playerKey(item.n) === playerKey(data.name));
    if (!state.gestao.ausentes.some(name => playerKey(name) === playerKey(person.n))) state.gestao.ausentes.push(person.n);
    const currentNames = progress.quadra.flatMap(id => phase.times[id] || []);
    const missing = currentNames.filter(name => state.gestao.ausentes.some(absent => playerKey(absent) === playerKey(name)));
    const occupied = new Set(currentNames.map(playerKey));
    const availableNow = activePlayers(plan, state);
    const reserves = availableNow.filter(item => !occupied.has(playerKey(item.n))).sort((a, b) => playerPriority(b, state) - playerPriority(a, state));
    const size = (phase.times[progress.quadra[0]] || []).length;
    if (size === 3 && (availableNow.length < 6 || reserves.length < missing.length)) {
      rebuildAfterRosterChange(plan, state, phase, progress, true);
      state.gestao.mensagem = availableNow.length < 4
        ? 'Não é possível montar partidas com menos de quatro pessoas disponíveis.'
        : 'Não foi possível manter dois trios completos; a partida foi refeita em duplas.';
    } else {
      let reserveIndex = 0;
      const notReplaced = [];
      for (const id of progress.quadra) {
        phase.times[id] = (phase.times[id] || []).map(name => {
          if (!state.gestao.ausentes.some(absent => playerKey(absent) === playerKey(name))) return name;
          const replacement = reserves[reserveIndex++];
          if (!replacement) { notReplaced.push(name); return name; }
          return replacement.n;
        });
      }
      rebuildAfterRosterChange(plan, state, phase, progress, false);
      state.gestao.mensagem = notReplaced.length ? 'Sem reservas suficientes; '+notReplaced.join(', ')+' permanece apenas nesta partida e não conta no histórico ou ranking.' : 'Ausência registrada; os próximos sorteios foram atualizados.';
      if (availableNow.length < 4) {
        progress.semProximasPartidas = true;
        state.gestao.mensagem += ' Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.';
      }
    }
  } else if (type === 'participant.reactivate' && plan.participantes?.some(person => playerKey(person.n) === playerKey(data.name))) {
    state.gestao.ausentes = state.gestao.ausentes.filter(name => playerKey(name) !== playerKey(data.name));
    // F-028: no Modelo 2 a pessoa volta com a espera que tinha (congelada); nos outros modos zera
    const stats = state.gestao.stats[playerKey(data.name)]; if (stats && !phase.modelo2) stats.espera = 0;
    rebuildAfterRosterChange(plan, state, phase, progress, false);
    state.gestao.mensagem = 'Participante reativado para os próximos sorteios.';
  } else if (type === 'participant.add' && typeof data.name === 'string' && data.name.trim()
      && !plan.participantes?.some(person => playerKey(person.n) === playerKey(data.name))) {
    const name = data.name.trim();
    if (plan.configuracao?.misto && !['M', 'F'].includes(data.gender)) return null;
    plan.participantes ||= [];
    plan.participantes.push({ n: name, g: ['M', 'F'].includes(data.gender) ? data.gender : null });
    if (data.level !== undefined) {
      plan.niveis ||= {};
      plan.niveis[playerKey(name)] = DuplasModelo2.nivelValido(data.level);
    }
    state.gestao.stats[playerKey(name)] = { espera: 0, partidas: 0 };
    const currentNames = progress.quadra.flatMap(id => phase.times[id] || []);
    const missing = currentNames.filter(current => state.gestao.ausentes.some(absent => playerKey(absent) === playerKey(current)));
    const size = (phase.times[progress.quadra[0]] || []).length;
    const occupied = new Set(currentNames.map(playerKey));
    const reserves = activePlayers(plan, state).filter(person => !occupied.has(playerKey(person.n)))
      .sort((a, b) => playerPriority(b, state) - playerPriority(a, state));
    if (missing.length && size === 3 && (activePlayers(plan, state).length < 6 || reserves.length < missing.length)) {
      rebuildAfterRosterChange(plan, state, phase, progress, true);
      state.gestao.mensagem = 'Pessoa adicionada. Não foi possível manter dois trios completos; a partida foi refeita em duplas.';
    } else {
      let reserveIndex = 0;
      const unfilled = [];
      for (const id of progress.quadra) {
        phase.times[id] = (phase.times[id] || []).map(current => {
          if (!state.gestao.ausentes.some(absent => playerKey(absent) === playerKey(current))) return current;
          const reserve = reserves[reserveIndex++];
          if (!reserve) { unfilled.push(current); return current; }
          return reserve.n;
        });
      }
      rebuildAfterRosterChange(plan, state, phase, progress, false);
      state.gestao.mensagem = unfilled.length
        ? 'Pessoa adicionada. Sem reservas suficientes para substituir '+unfilled.join(', ')+' nesta partida.'
        : missing.length ? 'Pessoa adicionada e usada para cobrir uma ausência na partida atual.' : name+' foi adicionado e entra nas próximas partidas.';
    }
  } else if (type === 'command.undo') {
    return null;
  } else {
    return null;
  }
  return next;
}
