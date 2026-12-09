'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import SyncManager from '../../sync-manager.jsx';
import { readSharedSession, updateSharedSession } from '../../../lib/client/shared-session-storage.js';
// Regras da Dupla Modelo 2, as mesmas usadas pela tela Sortear (public/duplas-modelo2.js)
import DuplasModelo2 from '../../../public/duplas-modelo2.js';

const NETWORK_TIMEOUT_MS = 8000;
// F-011: tempo máximo esperando o servidor liberar o controle ao sair da sala
const LEAVE_RELEASE_TIMEOUT_MS = 3000;
// F-023: tempo máximo esperando o envio da última ação antes de abrir o Sortear
const DRAW_PAGE_FLUSH_TIMEOUT_MS = 3000;
const UNSENT_ACTION_MESSAGE = 'A última ação ainda não foi enviada à sala. Ela será enviada sozinha quando a conexão voltar; depois disso, o Sortear pode ser aberto.';
// F-024: com conexão, uma ação não enviada dura no máximo 5 s; depois é descartada com este aviso
const PENDING_SEND_TIMEOUT_MS = 5000;
const DISCARDED_ACTION_MESSAGE = 'A última ação do placar não pôde ser registrada na sala e foi descartada. A tela mostra o estado atual da sala; confira e refaça, se preciso.';

// timeoutMs: tempo máximo da requisição; controllerRef: recebe o AbortController (para cancelar de fora)
async function fetchJsonWithTimeout(url, options, requestsRef, { timeoutMs = NETWORK_TIMEOUT_MS, controllerRef } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  requestsRef.current.add(controller);
  if (controllerRef) controllerRef.current = controller;
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    // F-024: página de erro sem JSON (ex.: 502/504 da plataforma) não é "sem rede": o status HTTP decide
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timeout);
    requestsRef.current.delete(controller);
    if (controllerRef?.current === controller) controllerRef.current = null;
  }
}

function createDeviceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const value = Math.floor(Math.random() * 16);
    return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

// F-011: "guarda do histórico". Ao sair da sala, a aba grava esta marca; se uma página da sala
// (ou do Sortear da sala) for reaberta pelo "Voltar" do navegador, ela vai para o placar local
// sem consultar a sala. Uma navegação nova (link colado, "Abrir", link curto) apaga a marca.
const leftRoomKey = roomId => `bolleyvall-saiu-da-sala:${roomId}`;

function markLeftRoom(roomId) {
  try { sessionStorage.setItem(leftRoomKey(roomId), '1'); } catch { /* armazenamento indisponível */ }
}

function hasLeftRoom(roomId) {
  try { return sessionStorage.getItem(leftRoomKey(roomId)) === '1'; } catch { return false; }
}

// Na carga da página: true se ela veio do "Voltar"/"Avançar" depois de a pessoa ter saído da sala
function reopenedAfterLeaving(roomId) {
  const navigationType = performance.getEntriesByType?.('navigation')?.[0]?.type;
  if (navigationType !== 'back_forward') {
    try { sessionStorage.removeItem(leftRoomKey(roomId)); } catch { /* armazenamento indisponível */ }
    return false;
  }
  return hasLeftRoom(roomId);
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

// Dupla Modelo 2: escolhe as duplas pelas prioridades combinadas (veja duplas-modelo2.js)
function chooseModel2Pairs(plan, state, people, count, { exclude = [], used = [], mixed = false, opponent = null, forbidden = null } = {}) {
  const reserved = new Set(exclude.map(playerKey));
  return DuplasModelo2.escolherDuplas({
    pessoas: people.filter(person => !reserved.has(playerKey(person.n))),
    quantas: count,
    estatisticas: name => state.gestao.stats[playerKey(name)],
    niveis: plan.niveis,
    usadas: used,
    vencedoras: winningPairs(state),
    misto: mixed,
    proibidas: forbidden,
    adversario: opponent
  });
}

// F-018: acrescenta em nextTeams (ids) os times que faltam, sem as pessoas do vencedor sempre que possível.
// Mesma regra de completarSemOVencedorModelo2 em public/fila.js (a regra fica em duplas-modelo2.js).
function completeWithoutWinner(plan, state, phase, progress, winnerId, nextTeams) {
  const model = phase.modelo2;
  const reserved = nextTeams.flatMap(id => phase.times[id] || []);
  const reservedKeys = new Set(reserved.map(playerKey));
  const opponent = nextTeams.length === 1 ? reserved : null;
  const choose = (people, count, { misto, proibidas }) => (model.tamanho === 2
    ? chooseModel2Pairs(plan, state, people, count, { mixed: misto, used: model.usadas, opponent, forbidden: proibidas })
    : chooseTeams(people, model.tamanho, count, { cap: model.cap }, state, { mixed: misto, used: model.usadas, forbidden: proibidas }));
  const teams = DuplasModelo2.completarSemVencedor({
    livres: activePlayers(plan, state).filter(person => !reservedKeys.has(playerKey(person.n))),
    vencedores: phase.times[winnerId] || [],
    quantas: 2 - nextTeams.length,
    tamanho: model.tamanho,
    misto: !!model.misto,
    prioridade: person => playerPriority(person, state),
    escolher: choose
  });
  teams.forEach(team => nextTeams.push(addRuntimeTeam(phase, progress, team)));
}

function addRuntimeTeam(phase, progress, team) {
  const names = team.map(person => person.n);
  let id = phase.times.findIndex(existing => teamKey(existing) === teamKey(names));
  if (id < 0) { id = phase.times.length; phase.times.push(names); }
  progress.sequencia ||= {};
  progress.sequencia[id] = 0;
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

function replenishModel2(plan, state, phase, progress) {
  const model = phase.modelo2;
  if (!model) return;
  const people = activePlayers(plan, state);
  const size = model.tamanho;
  const onCourt = new Set(progress.quadra.flatMap(id => phase.times[id] || []).map(playerKey));
  const inQueue = new Set(progress.fila.flatMap(item => phase.times[item.id] || []).map(playerKey));
  const available = people.filter(person => !onCourt.has(playerKey(person.n)) && !inQueue.has(playerKey(person.n)));
  const room = Math.min(2 - progress.fila.length, Math.floor(available.length / size));
  if (room < 1) { refreshModel2Metadata(plan, phase, state); return; }
  const usedByFormat = model.usadasPorFormato || (model.usadasPorFormato = { [size]: (model.usadas || []).slice() });
  model.usadas = usedByFormat[String(size)] ||= [];
  const opponent = progress.fila.length === 1 ? (phase.times[progress.fila[0].id] || null) : null;
  const teams = size === 2
    ? chooseModel2Pairs(plan, state, available, room, { mixed: model.misto, used: model.usadas, opponent })
    : chooseTeams(available, size, room, { cap: model.cap }, state, { mixed: model.misto, used: model.usadas });
  teams.forEach(team => progress.fila.push({ id: addRuntimeTeam(phase, progress, team), jogou: false }));
  refreshModel2Metadata(plan, phase, state);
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
      const teams = model2.tamanho === 2
        ? chooseModel2Pairs(plan, state, people, 2, { mixed: model2.misto, used: model2.usadas || [] })
        : chooseTeams(people, model2.tamanho, 2, { cap: model2.cap }, state, { mixed: model2.misto, used: model2.usadas || [] });
      if (teams.length < 2) { progress.bloqueada = true; return; }
      progress.quadra = teams.map(team => addRuntimeTeam(phase, progress, team));
      progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
      progress.bloqueada = false;
    }
    if (people.length >= model2.tamanho * 2 && progress.quadra.every(id => (phase.times[id] || []).length === model2.tamanho)) progress.bloqueada = false;
    replenishModel2(plan, state, phase, progress);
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
      const stays = winnerStays(next.plan, state, phase) && Number(progress.sequencia[winnerId] || 1) < 2;
      const prepared = progress.fila.map(item => item.id);
      progress.fila = [];
      if (stays) {
        let challenger = prepared.shift();
        if (challenger === undefined) {
          const winnerNames = phase.times[winnerId] || [];
          const team = size === 2
            ? chooseModel2Pairs(next.plan, state, activePlayers(next.plan, state), 1, { exclude: winnerNames, mixed: model.misto, used: model.usadas, opponent: winnerNames })
            : chooseTeams(activePlayers(next.plan, state), size, 1, { cap: model.cap }, state, { exclude: winnerNames, mixed: model.misto, used: model.usadas });
          if (team.length) challenger = addRuntimeTeam(phase, progress, team[0]);
        }
        if (challenger !== undefined) {
          progress.quadra = [winnerId, challenger];
          progress.sequencia[winnerId] = Number(progress.sequencia[winnerId] || 1) + 1;
          progress.sequencia[challenger] = 1;
          prepared.forEach(id => progress.fila.push({ id, jogou: false }));
        } else progress.bloqueada = true;
      } else {
        let nextTeams = prepared.slice(0, 2);
        // F-018: o vencedor tem de sair; o que falta é montado sem as pessoas dele
        if (nextTeams.length < 2) completeWithoutWinner(next.plan, state, phase, progress, winnerId, nextTeams);
        while (nextTeams.length < 2) {
          const reserved = nextTeams.flatMap(id => phase.times[id] || []);
          const opponent = nextTeams.length === 1 ? reserved : null;
          const chosen = size === 2
            ? chooseModel2Pairs(next.plan, state, activePlayers(next.plan, state), 2 - nextTeams.length, { exclude: reserved, mixed: model.misto, used: model.usadas, opponent })
            : chooseTeams(activePlayers(next.plan, state), size, 2 - nextTeams.length, { cap: model.cap }, state, { exclude: reserved, mixed: model.misto, used: model.usadas });
          if (!chosen.length) break;
          const before = nextTeams.length;
          chosen.forEach(team => nextTeams.push(addRuntimeTeam(phase, progress, team)));
          if (nextTeams.length === before) break;
        }
        if (nextTeams.length < 2) progress.bloqueada = true;
        else {
          progress.quadra = nextTeams.slice(0, 2);
          progress.quadra.forEach(id => { progress.sequencia[id] = 1; });
          prepared.slice(2).forEach(id => progress.fila.push({ id, jogou: false }));
          progress.bloqueada = false;
        }
      }
      replenishModel2(next.plan, state, phase, progress);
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

function projectLocalCommand(session, type, data) {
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
    const stats = state.gestao.stats[playerKey(data.name)]; if (stats) stats.espera = 0;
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

export default function SharedSessionPage() {
  const { id } = useParams();
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('connecting');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [accessToken, setAccessToken] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [controlMessage, setControlMessage] = useState('');
  const [controlBusy, setControlBusy] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const [clockNow, setClockNow] = useState(Date.now());
  const loadSessionRef = useRef(null);
  const connectionRef = useRef('connecting');
  const requestsRef = useRef(new Set());
  const sessionRef = useRef(null);
  const queueRef = useRef([]);
  const flushingRef = useRef(false);
  const remoteRevisionRef = useRef(0);
  const persistenceRef = useRef(Promise.resolve(true));
  // F-024: último estado lido do servidor (mostrado quando a fila é descartada)
  const lastRemoteRef = useRef(null);
  // F-024: muda a cada descarte; uma resposta atrasada de uma fila já descartada é ignorada
  const queueEpochRef = useRef(0);
  // F-024: envio de comando em andamento (cancelado no descarte)
  const commandRequestRef = useRef(null);
  // F-024: relógio da pendência (5 s com conexão; para enquanto não há conexão)
  const pendingElapsedRef = useRef(0);
  const pendingResumedAtRef = useRef(null);
  const pendingTimerRef = useRef(null);
  // F-023: token e aparelho também em refs. O poll, o "online" e a reconciliação chamam
  // flushQueuedCommands pela closure do primeiro render, em que o estado ainda era ''.
  const accessTokenRef = useRef('');
  const deviceIdRef = useRef('');

  const updateConnection = useCallback(status => {
    connectionRef.current = status;
    setConnection(status);
  }, []);

  // grava o estado e a fila no IndexedDB, com o dono da fila (F-024: a aba que a montou)
  function persistLocalState(nextSession = sessionRef.current, nextQueue = queueRef.current) {
    const update = { queue: nextQueue, ownerDeviceId: deviceIdRef.current };
    if (nextSession) update.session = nextSession;
    const pending = persistenceRef.current.then(() => updateSharedSession(id, update))
      .then(() => true, () => false);
    persistenceRef.current = pending;
    return pending;
  }

  // devolve true se mostrou e gravou o estado recebido
  function acceptRemoteSession(next) {
    if (Number(next.revision) < Number(remoteRevisionRef.current)) return false;
    remoteRevisionRef.current = next.revision;
    const current = sessionRef.current;
    if (current && current.revision === next.revision && JSON.stringify(current) === JSON.stringify(next)) return false;
    sessionRef.current = next;
    setSession(next);
    persistLocalState(next);
    return true;
  }

  // ---------- F-024: relógio da pendência ----------
  // Conta só com conexão. Reinicia a cada envio bem-sucedido (o prazo é por ação).
  function startPendingClock() {
    if (!queueRef.current.length || !navigator.onLine || pendingResumedAtRef.current !== null) return;
    pendingResumedAtRef.current = Date.now();
    const remaining = Math.max(0, PENDING_SEND_TIMEOUT_MS - pendingElapsedRef.current);
    pendingTimerRef.current = setTimeout(expirePending, remaining);
  }

  function pausePendingClock() {
    if (pendingResumedAtRef.current !== null) {
      pendingElapsedRef.current += Date.now() - pendingResumedAtRef.current;
      pendingResumedAtRef.current = null;
    }
    clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
  }

  function resetPendingClock() {
    clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
    pendingResumedAtRef.current = null;
    pendingElapsedRef.current = 0;
  }

  function pendingTimeLeft() {
    const running = pendingResumedAtRef.current !== null ? Date.now() - pendingResumedAtRef.current : 0;
    return Math.max(0, PENDING_SEND_TIMEOUT_MS - pendingElapsedRef.current - running);
  }

  function expirePending() {
    pendingTimerRef.current = null;
    if (!queueRef.current.length) { resetPendingClock(); return; }
    if (!navigator.onLine) { pausePendingClock(); return; }
    discardQueue();
  }

  // F-024: descarte único da fila. Sempre grava a fila vazia (mesmo sem mudança de estado),
  // mostra o último estado da sala e avisa a pessoa.
  function discardQueue() {
    const hadQueue = queueRef.current.length > 0;
    queueRef.current = [];
    resetPendingClock();
    queueEpochRef.current += 1;
    commandRequestRef.current?.abort();
    const remote = lastRemoteRef.current;
    if (remote) {
      sessionRef.current = remote;
      setSession(remote);
      remoteRevisionRef.current = remote.revision;
    }
    persistLocalState(sessionRef.current, []);
    if (hadQueue) setControlMessage(DISCARDED_ACTION_MESSAGE);
    void loadSessionRef.current?.();
  }

  function reconcileRemoteSession(remote) {
    lastRemoteRef.current = remote;
    if (!queueRef.current.length) {
      acceptRemoteSession(remote);
      return;
    }
    if (!remote.control?.ownedByThisDevice || !['organizer', 'operator'].includes(remote.role) || remote.status !== 'active') {
      discardQueue();
      return;
    }
    // F-024: mantém a revisão-base (a da sala quando a ação foi feita). Se a sala mudou no meio,
    // o servidor recusa com 409 e a ação é descartada, em vez de sobrescrever o que mudou.
    const local = sessionRef.current;
    const merged = { ...remote, revision: remoteRevisionRef.current, plan: local?.plan || remote.plan, state: local?.state || remote.state };
    sessionRef.current = merged;
    setSession(merged);
    persistLocalState(merged);
    void flushQueuedCommands();
  }

  async function flushQueuedCommands() {
    const token = accessTokenRef.current;
    const device = deviceIdRef.current;
    if (flushingRef.current || !queueRef.current.length || !token || !device
        || connectionRef.current !== 'connected' || !navigator.onLine) return;
    flushingRef.current = true;
    startPendingClock();
    try {
      while (queueRef.current.length && connectionRef.current === 'connected' && navigator.onLine) {
        const epoch = queueEpochRef.current;
        // mantém a ordem das gravações, mas uma falha no IndexedDB não impede o envio (F-024)
        await persistenceRef.current;
        if (epoch !== queueEpochRef.current || !queueRef.current.length) return;
        const command = queueRef.current[0];
        const sentRevision = remoteRevisionRef.current;
        let response, result;
        try {
          ({ response, data: result } = await fetchJsonWithTimeout(`/api/sessions/${id}/commands`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': device, 'Content-Type': 'application/json' },
            body: JSON.stringify({ expectedRevision: sentRevision, commandId: command.commandId, type: command.type, data: command.data }),
            cache: 'no-store'
          }, requestsRef, {
            // não passa do prazo da pendência
            timeoutMs: Math.max(250, Math.min(NETWORK_TIMEOUT_MS, pendingTimeLeft())),
            controllerRef: commandRequestRef
          }));
        } catch {
          if (epoch !== queueEpochRef.current) return;
          updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
          return;
        }
        if (epoch !== queueEpochRef.current) return;
        if (!response.ok) {
          // F-024: qualquer recusa 4xx é definitiva (inclui 409: a ação foi feita sobre um estado que a sala
          // já não tem). 5xx: mantém a fila; o relógio da pendência decide o descarte.
          if (response.status >= 400 && response.status < 500) discardQueue();
          else updateConnection('reconnecting');
          return;
        }
        remoteRevisionRef.current = result.revision;
        queueRef.current = queueRef.current.slice(1);
        resetPendingClock();
        if (queueRef.current.length) {
          startPendingClock();
          const local = { ...sessionRef.current, revision: result.revision, control: sessionRef.current?.control };
          sessionRef.current = local;
          await persistLocalState(local);
        } else if (!acceptRemoteSession({ ...sessionRef.current, ...result, control: sessionRef.current?.control })) {
          persistLocalState(sessionRef.current, []);
        }
      }
    } finally {
      flushingRef.current = false;
    }
  }

  useEffect(() => {
    // F-011: reaberta pelo "Voltar" depois de sair → placar local, sem nenhuma chamada à sala
    if (reopenedAfterLeaving(id)) {
      window.location.replace('/');
      return undefined;
    }
    const token = decodeURIComponent(location.hash.slice(1));
    if (!token) { setError('Este link não contém um token de acesso válido.'); return; }
    const storageKey = `bolleyvall-device:${id}`;
    let localDeviceId = sessionStorage.getItem(storageKey);
    if (!localDeviceId) {
      localDeviceId = createDeviceId();
      sessionStorage.setItem(storageKey, localDeviceId);
    }
    deviceIdRef.current = localDeviceId;
    accessTokenRef.current = token;
    setDeviceId(localDeviceId);
    setAccessToken(token);
    let active = true;
    let loaded = false;
    let accessRejected = false;
    let inFlight = false;
    let controller = null;

    void readSharedSession(id).then(saved => {
      if (!active || !saved) return;
      const savedQueue = Array.isArray(saved.queue) ? saved.queue : [];
      if (savedQueue.length && saved.ownerDeviceId !== localDeviceId) {
        // F-024: fila deixada por outra aba ou por uma visita anterior (ou gravada antes do dono existir):
        // descartada sem enviar; a tela segue com o estado da sala
        persistLocalState(sessionRef.current, []);
        setControlMessage(DISCARDED_ACTION_MESSAGE);
        return;
      }
      // F-024: sem fila, o estado guardado só serve enquanto a sala ainda não respondeu
      if (!savedQueue.length && lastRemoteRef.current) return;
      queueRef.current = savedQueue;
      startPendingClock();
      if (saved.session) {
        sessionRef.current = saved.session;
        remoteRevisionRef.current = saved.session.revision;
        setSession(saved.session);
        if (!accessRejected) setError('');
      }
      if (!navigator.onLine) updateConnection('offline');
    }).catch(() => {});

    async function loadSession() {
      if (!active || inFlight) return;
      if (!navigator.onLine) {
        updateConnection('offline');
        return;
      }
      inFlight = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(`/api/sessions/${id}`, {
          headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': localDeviceId },
          cache: 'no-store',
          signal: controller.signal
        });
        const data = await response.json();
        if (!response.ok) {
          const failure = new Error(data.error || 'Não foi possível carregar a sala.');
          failure.status = response.status;
          throw failure;
        }
        if (!active) return;
        reconcileRemoteSession(data);
        setError('');
        const wasDisconnected = connectionRef.current !== 'connected';
        updateConnection('connected');
        if (wasDisconnected) {
          // F-024: o aviso de descarte fica até a próxima ação da pessoa
          setControlMessage(message => (message === DISCARDED_ACTION_MESSAGE ? message : ''));
        }
        setLastUpdatedAt(Date.now());
        void flushQueuedCommands();
        loaded = true;
      } catch (cause) {
        if (!active) return;
        if (!loaded && cause.status && [401, 404].includes(cause.status)) {
          accessRejected = true;
          setError(cause.message);
        } else if (!loaded && !sessionRef.current) {
          setError(cause.name === 'AbortError'
            ? 'A conexão demorou mais que o esperado. Confira se o link usa o endereço do computador que está executando o servidor.'
            : cause.message);
        }
        updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
    }

    loadSessionRef.current = loadSession;
    loadSession();
    const interval = setInterval(loadSession, 2000);
    const onOffline = () => {
      updateConnection('offline');
      pausePendingClock();   // F-024: sem conexão, o prazo da pendência não conta
      controller?.abort();
      requestsRef.current.forEach(request => request.abort());
    };
    const onOnline = () => {
      updateConnection('reconnecting');
      startPendingClock();
      loadSession();
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      clearTimeout(pendingTimerRef.current);
      controller?.abort();
      requestsRef.current.forEach(request => request.abort());
    };
  }, [id, updateConnection]);

  // F-011: página restaurada do cache de voltar/avançar (os efeitos não rodam de novo) depois de sair
  useEffect(() => {
    const onPageShow = event => {
      if (event.persisted && hasLeftRoom(id)) window.location.replace('/');
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [id]);

  useEffect(() => {
    if (!session?.control?.ownedByThisDevice || !accessToken || !deviceId || session.status !== 'active') return undefined;
    let inFlight = false;
    const renew = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      if (!navigator.onLine) {
        updateConnection('offline');
        return;
      }
      inFlight = true;
      try {
        const { response } = await fetchJsonWithTimeout(`/api/sessions/${id}/control`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'renew' }),
          cache: 'no-store'
        }, requestsRef);
        if (!response.ok) {
          void loadSessionRef.current?.();
        }
      } catch {
        updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
      } finally { inFlight = false; }
    };
    const renewWhenActive = () => {
      if (document.visibilityState === 'visible') renew();
    };
    renew();
    const timer = setInterval(renew, 10000);
    document.addEventListener('visibilitychange', renewWhenActive);
    window.addEventListener('online', renewWhenActive);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', renewWhenActive);
      window.removeEventListener('online', renewWhenActive);
    };
  }, [accessToken, deviceId, id, session?.control?.ownedByThisDevice, session?.status, updateConnection]);

  async function controlAction(action) {
    if (controlBusy) return;
    if (connectionRef.current !== 'connected' || !navigator.onLine) {
      updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
      return;
    }
    if (!accessToken || !deviceId) {
      setControlMessage('Não foi possível identificar este aparelho. Recarregue a sala e tente novamente.');
      return;
    }
    setControlBusy(true);
    setControlMessage('');
    try {
      const { response, data } = await fetchJsonWithTimeout(`/api/sessions/${id}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
        cache: 'no-store'
      }, requestsRef);
      if (!response.ok) throw new Error(data.error || 'Não foi possível alterar o controle.');
      setControlMessage('');

      updateConnection('reconnecting');
      void loadSessionRef.current?.();
    } catch (cause) {
      if (cause.name === 'AbortError' || !navigator.onLine || cause instanceof TypeError) {
        updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
        void loadSessionRef.current?.();
      } else {
        setControlMessage(cause.message);
        await loadSessionRef.current?.();
      }
    } finally { setControlBusy(false); }
  }

  const phaseIndex = session?.state?.faseAtual ?? 0;
  const phase = session?.plan?.fases?.[phaseIndex];
  const progress = session?.state?.fases?.[phaseIndex];
  const teams = progress?.quadra?.map(teamId => phase?.times?.[teamId]?.join(' + ')) || [];
  const score = session?.state?.placar || {};
  const baseSeconds = Number.isInteger(score.seconds) ? score.seconds : 0;
  const startedAt = score.running && score.startedAt ? Date.parse(score.startedAt) : NaN;
  const seconds = baseSeconds + (Number.isFinite(startedAt) ? Math.max(0, Math.floor((clockNow - startedAt) / 1000)) : 0);
  const minutesText = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secondsText = String(seconds % 60).padStart(2, '0');
  const queue = (progress?.fila || []).slice(0, 2).map(item => ({
    id: item.id,
    name: phase?.times?.[item.id]?.join(' + ') || `Time ${item.id + 1}`,
    played: !!item.jogou
  }));
  const lastMatch = session?.state?.historico?.at(-1);
  const updatedTime = lastUpdatedAt
    ? new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(lastUpdatedAt)
    : '—';
  const scoreboardStyle = {
    '--team-a': score.colorA || '#2F6FED',
    '--team-a-dim': score.colorADim || '#1E4CA8',
    '--team-b': score.colorB || '#E5484D',
    '--team-b-dim': score.colorBDim || '#A32A2E'
  };
  const control = session?.control;
  const hasLease = session?.status === 'active'
    && control?.ownedByThisDevice
    && ['organizer', 'operator'].includes(session.role);
  const canControl = hasLease
    && !controlBusy
    && !progress?.bloqueada
    && !(phase?.modo === 'jogo' && progress?.vencedor !== null && progress?.vencedor !== undefined);
  const canOrganize = hasLease && connection === 'connected' && session.role === 'organizer';
  const canCorrectLatest = canOrganize && session?.lastCommand?.type === 'match.finish'
    && lastMatch?.matchId === session?.lastCommand?.matchId;

  useEffect(() => {
    if (!score.running) return undefined;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [score.running, score.startedAt]);

  useEffect(() => {
    let active = true;
    let wakeLock = null;
    let requesting = false;
    const requestWakeLock = async () => {
      if (!active || requesting || document.visibilityState !== 'visible' || !('wakeLock' in navigator) || (wakeLock && !wakeLock.released)) return;
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (!active) {
          await lock.release();
          return;
        }
        wakeLock = lock;
        lock.addEventListener('release', () => {
          if (wakeLock === lock) {
            wakeLock = null;
            if (active && document.visibilityState === 'visible') setTimeout(() => void requestWakeLock(), 0);
          }
        }, { once: true });
      } catch { /* API indisponível ou bloqueada pelo navegador/dispositivo */ }
      finally { requesting = false; }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void requestWakeLock();
    };
    void requestWakeLock();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (wakeLock && !wakeLock.released) void wakeLock.release();
    };
  }, []);

  async function sendCommand(type, data = {}) {
    const current = sessionRef.current;
    if (!hasLease || !accessToken || !deviceId) return;
    if (!current?.control?.ownedByThisDevice || current.status !== 'active') {
      return;
    }
    if (type === 'match.finish' && current.state?.placar?.a === current.state?.placar?.b) return;
    const projected = projectLocalCommand(current, type, data);
    const commandId = createDeviceId();
    const planChanged = projected && JSON.stringify(projected.plan) !== JSON.stringify(current.plan);
    const command = projected
      ? { commandId, type: 'snapshot.replace', data: { actionType: type, ...(planChanged ? { plan: projected.plan } : {}), state: projected.state } }
      : { commandId, type, data };
    if (!projected && !['match.correct', 'command.undo'].includes(type)) return;
    setControlMessage('');   // F-024: nova ação da pessoa apaga o aviso de descarte
    queueRef.current = [...queueRef.current, command];
    startPendingClock();
    let saved;
    if (projected) {
      projected.revision = remoteRevisionRef.current;
      sessionRef.current = projected;
      setSession(projected);
      saved = persistLocalState(projected, queueRef.current);
    } else {
      saved = persistLocalState(current, queueRef.current);
    }
    // F-024: envia mesmo se a gravação local falhou (ex.: aparelho sem espaço)
    await saved;
    if (connectionRef.current === 'connected' && navigator.onLine) void flushQueuedCommands();
  }

  async function finishCompetition() {
    if (!canOrganize) return;
    setControlBusy(true);
    setControlMessage('');
    try {
      const { response, data: result } = await fetchJsonWithTimeout(`/api/sessions/${id}/finish`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'X-Device-Id': deviceId },
        cache: 'no-store'
      }, requestsRef);
      if (!response.ok) throw new Error(result.error || 'Não foi possível encerrar a competição.');
      setControlMessage('');

      updateConnection('reconnecting');
      void loadSessionRef.current?.();
    } catch (cause) {
      if (cause.name === 'AbortError' || !navigator.onLine || cause instanceof TypeError) {
        updateConnection(navigator.onLine ? 'reconnecting' : 'offline');
        void loadSessionRef.current?.();
      } else {
        setControlMessage(cause.message);
        await loadSessionRef.current?.();
      }
    } finally { setControlBusy(false); }
  }

  function finishCurrentMatch() {
    if (canControl) setPendingConfirmation({ type: 'match.finish', message: 'Encerrar a partida? O time com mais pontos será registrado como vencedor.' });
  }

  async function correctLatestResult() {
    if (!canCorrectLatest || !accessToken) return;
    setControlBusy(true);
    try {
      const { response, data } = await fetchJsonWithTimeout(`/api/sessions/${id}?includeMatchBefore=1`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'X-Device-Id': deviceId }, cache: 'no-store'
      }, requestsRef);
      if (!response.ok || !data.lastCommand?.beforeState) throw new Error(data.error || 'Não foi possível carregar o estado anterior à partida.');
      setPendingConfirmation({
        type: 'match.correct', data: { beforeState: data.lastCommand.beforeState, beforePlan: data.lastCommand.beforePlan },
        message: 'Corrigir o último resultado e trocar o vencedor registrado?'
      });
    } catch (cause) { setControlMessage(cause.message); }
    finally { setControlBusy(false); }
  }

  function undoLastAction() {
    if (canOrganize) setPendingConfirmation({ type: 'command.undo', message: 'Desfazer a última ação registrada na sala?' });
  }

  // F-011: sair da sala. Nunca encerra a sala; só libera o controle se ele for deste aparelho.
  async function leaveRoom() {
    if (leaving) return;
    setLeaving(true);
    const current = sessionRef.current;
    const ownsControl = current?.status === 'active'
      && current?.control?.ownedByThisDevice
      && ['organizer', 'operator'].includes(current.role);
    if (ownsControl && accessToken && deviceId && navigator.onLine) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), LEAVE_RELEASE_TIMEOUT_MS);
      try {
        await fetch(`/api/sessions/${id}/control`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'X-Device-Id': deviceId, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'release' }),
          cache: 'no-store',
          keepalive: true,
          signal: controller.signal
        });
      } catch { /* sem resposta: o controle fica livre depois de 1 minuto sem sinal */ }
      finally { clearTimeout(timeout); }
    }
    markLeftRoom(id);
    window.location.replace('/');
  }

  function askLeaveRoom() {
    if (leaving) return;
    if (session?.role === 'viewer') {
      void leaveRoom();
      return;
    }
    const unsentWarning = queueRef.current.length > 0
      ? ' Há ações ainda não enviadas; ao sair elas podem se perder.'
      : '';
    setPendingConfirmation({
      type: 'room.leave',
      message: `Sair da sala? A sala continua para os outros. Você pode voltar pelo mesmo link.${unsentWarning}`
    });
  }

  // F-023: "Sortear time" e "Gerenciar fila…". Com ação do placar ainda não enviada, tenta enviá-la antes
  // de sair da página (a navegação cancelaria o envio). Sem conexão, fica no placar com o aviso.
  // F-024: "Reconectando…" com internet não prende a pessoa: espera até 3 s e abre o Sortear, que resolve a pendência.
  async function openDrawPage(event) {
    if (!queueRef.current.length) return;
    event.preventDefault();
    const href = event.currentTarget.href;
    const isOnline = () => navigator.onLine && connectionRef.current === 'connected';
    if (!navigator.onLine) {
      setControlMessage(UNSENT_ACTION_MESSAGE);
      return;
    }
    setControlMessage('Enviando a última ação…');
    const deadline = Date.now() + DRAW_PAGE_FLUSH_TIMEOUT_MS;
    while (queueRef.current.length && navigator.onLine && Date.now() < deadline) {
      if (isOnline()) void flushQueuedCommands();
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (queueRef.current.length && !navigator.onLine) {
      setControlMessage(UNSENT_ACTION_MESSAGE);
      return;
    }
    // enviada, ou ainda em envio com conexão: o Sortear mostra a ação pendente e fica bloqueado até ela chegar
    setControlMessage('');
    window.location.href = href;
  }

  function confirmPendingAction() {
    const action = pendingConfirmation?.type;
    setPendingConfirmation(null);
    if (action === 'room.leave') void leaveRoom();
    else if (action === 'competition.finish') finishCompetition();
    else if (action) sendCommand(action, pendingConfirmation?.data || {});
  }
  const controlLabel = !control
    ? 'Verificando controle…'
    : control.status !== 'active'
      ? 'Competição encerrada · somente visualização'
      : control.ownedByThisDevice
        ? 'Controle ativo neste aparelho'

        : control.reservedForThisAccess
          ? 'Controle reservado para este link de operador · assuma para vincular este aparelho'
          : control.held
            ? control.takeoverAvailable
              ? `Sem comunicação há 1 minuto · controle pode ser assumido (${control.holderRole === 'operator' ? 'operador' : 'organizador'})`
              : `Controle em uso por ${control.holderRole === 'operator' ? 'operador' : 'organizador'} em outro aparelho`
            : 'Controle livre';

  if (error || !session) {
    return <main className="shared-page">
      <header className="shared-header"><div><small>BOLLEYVALL · SALA COMPARTILHADA</small><h1>Placar e sorteio</h1></div></header>
      <section className={`shared-card${error ? ' shared-error' : ''}`} role={error ? 'alert' : 'status'}>
        {error || 'Carregando sala…'}
      </section>
      {error && <div className="shared-error-actions">
        <a className="shared-back-button" href="/">Voltar ao placar</a>
      </div>}
    </main>;
  }

  return <div id="stage" className="shared-viewer" style={scoreboardStyle}>
    <header>
      <div className="name-block a"><div className="team-name a">{teams[0] || score.nameA || 'Time 1'}</div></div>
      <div className="mid-col">
        <button className={`timer${score.running ? ' running' : ''}`} type="button" aria-label="Cronômetro" disabled={!canControl} onClick={() => sendCommand('timer.toggle')}>
          {minutesText}:{secondsText}
        </button>
        <a className="draw-btn" href={session.role === 'organizer'
          ? `/sortear.html?organizador=${id}#organizador=${encodeURIComponent(accessToken)}`
          : `/sortear.html?visualizador=${id}#visualizador=${encodeURIComponent(accessToken)}`} onClick={openDrawPage}>Sortear time</a>
      </div>
      <div className="name-block b"><div className="team-name b">{teams[1] || score.nameB || 'Time 2'}</div></div>
    </header>
    <main>
      <div className="panel a">
        <div className="stepper">
          <button className="up" type="button" aria-label="Adicionar ponto ao Time 1" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'a', delta: 1 })}>▲</button>
          <button className="down" type="button" aria-label="Retirar ponto do Time 1" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'a', delta: -1 })}>▼</button>
        </div>
        <button className="score shared-score-button" type="button" aria-label="Adicionar ponto ao Time 1" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'a', delta: 1 })}>{score.a ?? 0}</button>
      </div>
      <div className="divider" />
      {canControl
        ? <button className="reset-btn" type="button" onClick={finishCurrentMatch}>Encerrar partida</button>
        : <button className="reset-btn viewer-mode" type="button" disabled>{session.role === 'organizer' ? 'Modo Organizador' : session.role === 'operator' ? 'Modo Operador' : 'Modo Visualizador'}</button>}
      <button className="swap-sides-btn" type="button" aria-label="Trocar os lados dos times" title="Trocar os lados dos times" disabled={!canControl} onClick={() => sendCommand('teams.swapSides')}>
        ⇄
      </button>
      <div className="panel b">
        <div className="stepper">
          <button className="up" type="button" aria-label="Adicionar ponto ao Time 2" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'b', delta: 1 })}>▲</button>
          <button className="down" type="button" aria-label="Retirar ponto do Time 2" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'b', delta: -1 })}>▼</button>
        </div>
        <button className="score shared-score-button" type="button" aria-label="Adicionar ponto ao Time 2" disabled={!canControl} onClick={() => sendCommand('score.adjust', { side: 'b', delta: 1 })}>{score.b ?? 0}</button>
      </div>

      <details className="shared-progress">
        <summary>Próximos 2 da fila</summary>
        <div className="shared-progress-content">
          <section>
            <h2>Fila</h2>
            {queue.length ? <ol>{queue.map((team, index) => <li key={`${team.name}-${index}`}>{team.name}{team.played ? ' · já jogou' : ''}{canControl && session.role !== 'organizer' && phase?.modo === 'fila' && <><button className="shared-inline-action" type="button" onClick={() => sendCommand('queue.togglePlayed', { teamId: team.id })}>{team.played ? 'Desmarcar' : 'Já jogou'}</button><button className="shared-inline-action" type="button" onClick={() => sendCommand('queue.skip', { teamId: team.id })}>Pular</button></>}</li>)}</ol> : <p>Sem times aguardando.</p>}
            {session.state?.gestao?.mensagem && <p className="shared-room-status" role="status">{session.state.gestao.mensagem}</p>}
          </section>
          {session.role === 'organizer' && <section className="shared-organizer-actions">
            <h2>Controle e ações</h2>
            <p>{controlLabel}</p>
            <a className="shared-inline-action" href={`/sortear.html?organizador=${id}#organizador=${encodeURIComponent(accessToken)}`} onClick={openDrawPage}>Gerenciar fila e participantes no Sortear</a>
            {session.status === 'active' && (!control?.held || (control?.takeoverAvailable && !control?.ownedByThisDevice)) && (
              <button className="shared-inline-action" type="button" disabled={connection !== 'connected' || controlBusy || !accessToken || !deviceId} onClick={() => controlAction('claim')}>Assumir controle</button>
            )}
            {session.status === 'active' && control?.held && !control?.ownedByThisDevice && (
              <button className="shared-inline-action" type="button" disabled={connection !== 'connected' || controlBusy} onClick={() => controlAction('recover')}>Recuperar controle</button>
            )}
            {session.status === 'active' && control?.held && (
              <button className="shared-inline-action" type="button" disabled={connection !== 'connected' || controlBusy || !control.operatorAvailable} onClick={() => controlAction('transfer')}>Transferir para operador</button>
            )}
            {canOrganize && session.undoAvailable && <button className="shared-inline-action" type="button" onClick={undoLastAction}>Desfazer</button>}
            {canCorrectLatest && <button className="shared-inline-action" type="button" onClick={correctLatestResult}>Corrigir último resultado</button>}
            {canOrganize && <button className="shared-inline-action" type="button" disabled={controlBusy} onClick={() => setPendingConfirmation({ type: 'competition.finish', message: 'Encerrar a competição? A sala continuará disponível somente para visualização.' })}>Encerrar competição</button>}
          </section>}
        </div>
      </details>
    </main>

    <section className={`shared-control${session.role === 'organizer' ? ' organizer-compact' : ''}`} aria-label="Controle da sala">
      {session.role === 'organizer' ? <>
        <span className="shared-control-state">Organizador</span>
        {session.status === 'active' && control?.ownedByThisDevice && (
          <button type="button" disabled={connection !== 'connected' || controlBusy} onClick={() => controlAction('release')}>Liberar controle</button>
        )}
        <SyncManager roomId={id} autoOpen triggerClassName="shared-links-launch" />
        <button type="button" className="shared-leave-button" disabled={leaving} onClick={askLeaveRoom}>Sair</button>
      </> : <>
        <span className="shared-control-state">{controlLabel}</span>
        {session.status === 'active' && session.role === 'operator' && (!control?.held || (control?.takeoverAvailable && !control?.reservedForThisAccess)) && (
          <button type="button" disabled={connection !== 'connected' || controlBusy || !accessToken || !deviceId} onClick={() => controlAction('claim')}>Assumir controle</button>
        )}
        {session.status === 'active' && session.role === 'operator' && control?.reservedForThisAccess && (
          <button type="button" disabled={connection !== 'connected' || controlBusy || !accessToken || !deviceId} onClick={() => controlAction('claim')}>Vincular este aparelho</button>
        )}
        {session.status === 'active' && control?.ownedByThisDevice && (
          <button type="button" disabled={connection !== 'connected' || controlBusy} onClick={() => controlAction('release')}>Liberar controle</button>
        )}
        {session.role === 'viewer' && <span className="shared-control-note">Visualizador não pode assumir o controle.</span>}
        <button type="button" className="shared-leave-button" disabled={leaving} onClick={askLeaveRoom}>Sair</button>
      </>}
      {controlMessage && <span className="shared-control-message" role="status">{controlMessage}</span>}
    </section>

    <footer className="shared-status">
      <span className="shared-copy-note">Esta cópia foi criada quando a sincronização foi ativada.</span>
      <span className={`shared-connection ${connection}`}><i aria-hidden="true" />{connection === 'connected' ? 'Conectado' : connection === 'connecting' ? 'Conectando…' : connection === 'offline' ? 'Sem conexão' : 'Reconectando…'}</span>
      <span>Atualizado {updatedTime}</span>
      {session.status === 'finished' && <span>Competição encerrada · somente visualização</span>}
      <span>Revisão {session.revision}</span>
      <span className="shared-status-label">Sala compartilhada</span>
    </footer>
    {pendingConfirmation && <div className="shared-confirm-overlay" role="presentation">
      <section className="shared-confirm-dialog" role="alertdialog" aria-modal="true" aria-label="Confirmar ação">
        <p>{pendingConfirmation.message}</p>
        <div>
          <button type="button" onClick={() => setPendingConfirmation(null)}>Cancelar</button>
          <button type="button" className="shared-confirm-primary" onClick={confirmPendingAction}>Confirmar</button>
        </div>
      </section>
    </div>}
  </div>;
}
