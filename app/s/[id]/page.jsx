'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import SyncManager from '../../sync-manager.jsx';
import { readSharedSession, updateSharedSession } from '../../../lib/client/shared-session-storage.js';
// Regras da Dupla Modelo 2, as mesmas usadas pela tela Sortear (public/duplas-modelo2.js)
import DuplasModelo2 from '../../../public/duplas-modelo2.js';
// Mantém a tela acesa (Wake Lock, com vídeo mudo para iPhone sem a API)
import TelaAcesa from '../../../public/tela-acesa.js';
import { projectLocalCommand, model2PreviewInputOf, createDeviceId } from '../../../lib/client/shared-session-logic.mjs';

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
  // F-028: no Modelo 2 não há times preparados (salas antigas podem ainda ter alguns na fila: não valem mais)
  const isModel2 = !!(phase?.modelo2 || progress?.modelo2);
  // F-029: no lugar deles, a mesma prévia do Sortear da sala e do visualizador, calculada em segundo plano
  // (duplas-modelo2.js). A entrada só muda com uma nova leitura da sala: o cronômetro (redesenho a cada
  // segundo) não reinicia o cálculo. Enquanto calcula, model2PreviewResult é undefined.
  const model2PreviewInput = useMemo(
    () => (isModel2 ? model2PreviewInputOf(session.plan, session.state) : null),
    [isModel2, session?.plan, session?.state]
  );
  const [, setModel2PreviewDone] = useState(0);
  const model2PreviewResult = DuplasModelo2.pedirPreviaModelo2(model2PreviewInput);
  useEffect(() => {
    if (!model2PreviewInput) return;
    // ao terminar, desenha de novo (e lê a prévia já calculada); entrada mais nova interrompe a antiga
    DuplasModelo2.pedirPreviaModelo2(model2PreviewInput, () => setModel2PreviewDone(count => count + 1));
  }, [model2PreviewInput]);
  const model2Preview = DuplasModelo2.blocosDaPrevia(model2PreviewResult);
  const queue = (isModel2 ? [] : (progress?.fila || [])).slice(0, 2).map(item => ({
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

  // Tela acesa enquanto a sala está aberta (F-025; regras em public/tela-acesa.js)
  useEffect(() => {
    TelaAcesa.iniciar();
    return () => TelaAcesa.parar();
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
  // F-026: botão de controle da barra do organizador (no máximo um: Assumir ou Recuperar).
  // Assumir quando o controle está livre ou sem sinal há 1 minuto; Recuperar quando outro aparelho está ativo.
  const organizerBarControlAction = session?.status !== 'active' || !control || control.ownedByThisDevice
    ? null
    : !control.held || control.takeoverAvailable ? 'claim' : 'recover';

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
        <summary>{isModel2 ? DuplasModelo2.TEXTOS_DA_PREVIA.titulo : 'Próximos 2 da fila'}</summary>
        <div className="shared-progress-content">
          <section>
            <h2>{isModel2 ? DuplasModelo2.TEXTOS_DA_PREVIA.titulo : 'Fila'}</h2>
            {isModel2 ? (model2PreviewResult === undefined
              ? <p>{DuplasModelo2.TEXTOS_DA_PREVIA.calculando}</p>
              : model2Preview.length
                ? <>{model2Preview.map((block, index) => (
                  <div className="shared-preview-block" key={index}>
                    <div className="shared-preview-title">{block.titulo}</div>
                    {block.linhas.map((line, lineIndex) => <div key={lineIndex}>{line}</div>)}
                  </div>
                ))}<p>{DuplasModelo2.TEXTOS_DA_PREVIA.aviso}</p></>
                : <p>{DuplasModelo2.TEXTOS_DA_PREVIA.vazia}</p>)
            : queue.length ?<ol>{queue.map((team, index) => <li key={`${team.name}-${index}`}>{team.name}{team.played ? ' · já jogou' : ''}{canControl && session.role !== 'organizer' && phase?.modo === 'fila' && <><button className="shared-inline-action" type="button" onClick={() => sendCommand('queue.togglePlayed', { teamId: team.id })}>{team.played ? 'Desmarcar' : 'Já jogou'}</button><button className="shared-inline-action" type="button" onClick={() => sendCommand('queue.skip', { teamId: team.id })}>Pular</button></>}</li>)}</ol> : <p>Sem times aguardando.</p>}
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
        {organizerBarControlAction && (
          <button type="button" disabled={connection !== 'connected' || controlBusy || !accessToken || !deviceId} onClick={() => controlAction(organizerBarControlAction)}>
            {organizerBarControlAction === 'claim' ? 'Assumir controle' : 'Recuperar controle'}
          </button>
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
