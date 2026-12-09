// Apoio dos testes do Sortear da sala (modo organizador) com a fila do placar no IndexedDB (F-023 e F-024).
// A rede é simulada: GET /api/sessions/<id> devolve a sala "do servidor" (o teste pode trocá-la);
// POST /commands é anotado em rede.comandos e respondido por rede.responderComando (padrão: nunca responde);
// qualquer outra chamada inesperada fica em rede.envios.
import assert from 'node:assert/strict';
import { Sortear } from './acoes.mjs';
import { criarAparelho } from './aparelho.mjs';

export const ID_SALA = '0f8fad5b-d9cb-469f-a165-70867728950e';
export const TOKEN = 'A'.repeat(43);
export const LINK_ORGANIZADOR = `?organizador=${ID_SALA}#organizador=${TOKEN}`;
export const BANCO_DO_PLACAR = 'bolleyvall-shared-session-v1';
// deviceId da aba (sessionStorage): o placar grava este valor como dono da fila
export const APARELHO_DA_ABA = 'aba-do-placar-0001';
const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo'];

// Jogo 1 em quadra (o que o servidor tem) e o estado depois de encerrá-lo (o que o placar mostra)
export async function estadosDoSorteio() {
  const local = await Sortear.abrir({ semente: 23 });
  try {
    assert.ok((await local.sortear({ modo: 'dupla-fixa', pessoas: NOMES })).ok);
    const antes = local.salvo();
    local.venceuLado(0);
    const depois = local.salvo();
    return { antes, depois };
  } finally { local.fechar(); }
}

export function salaDoServidor(salvo, { revisao = 5, comControle = true } = {}) {
  return {
    id: ID_SALA, role: 'organizer', status: 'active', revision: revisao,
    plan: salvo.plano, state: salvo.estado,
    control: { status: 'active', held: true, ownedByThisDevice: comControle }
  };
}

// aparelho com a fila do placar gravada no IndexedDB, como o placar deixou.
// dono: ownerDeviceId gravado pelo placar (undefined = registro antigo, sem dono)
export function aparelhoComFilaDoPlacar(salvoDoPlacar, fila, opcoes = {}) {
  const dono = 'dono' in opcoes ? opcoes.dono : APARELHO_DA_ABA;
  const aparelho = criarAparelho({ comIndexedDB: true });
  aparelho.idb.bancos.set(BANCO_DO_PLACAR, { versao: 1, stores: new Map([['rooms', { keyPath: 'id', dados: new Map() }]]) });
  const registro = {
    id: ID_SALA,
    session: { ...salaDoServidor(salvoDoPlacar), revision: 5 },
    queue: fila,
    updatedAt: 0
  };
  if (dono !== undefined) registro.ownerDeviceId = dono;
  aparelho.idb.gravarDireto(BANCO_DO_PLACAR, 'rooms', registro);
  return aparelho;
}

export const registroDoPlacar = aparelho => aparelho.idb.registro(BANCO_DO_PLACAR, 'rooms', ID_SALA);

const resposta = (status, corpo) => ({ ok: status >= 200 && status < 300, status, json: async () => structuredClone(corpo) });

export function redeDaSala(sala) {
  const rede = {
    sala,
    envios: [],
    comandos: [],   // corpos dos POST /commands, em ordem
    // (corpo) => resposta ou promessa; padrão: o servidor nunca responde
    responderComando: () => new Promise(() => {})
  };
  rede.fetch = async (endereco, init) => {
    const metodo = (init.method || 'GET').toUpperCase();
    if (metodo === 'GET' && endereco === `/api/sessions/${ID_SALA}`) return resposta(200, rede.sala);
    if (endereco.endsWith('/control')) return resposta(200, rede.sala.control);   // renovação do controle
    if (metodo === 'POST' && endereco === `/api/sessions/${ID_SALA}/commands`) {
      const corpo = JSON.parse(init.body);
      rede.comandos.push(corpo);
      return rede.responderComando(corpo);
    }
    rede.envios.push(metodo + ' ' + endereco);
    return resposta(400, { error: 'não esperado no teste' });
  };
  rede.responder = resposta;
  return rede;
}

// abre o Sortear da sala na aba dona da fila. conexao.online controla navigator.onLine
export async function abrirSortearDaSala({ aparelho, rede, conexao = { online: true } }) {
  return Sortear.abrir({
    aparelho, hash: LINK_ORGANIZADOR, fetch: rede.fetch,
    preparar: win => {
      win.sessionStorage.setItem('bolleyvall-device:' + ID_SALA, APARELHO_DA_ABA);
      Object.defineProperty(win.navigator, 'onLine', { configurable: true, get: () => conexao.online });
    }
  });
}

export const jogosNaTela = s => {
  const snap = s.win.Fila.obterSnapshotCompartilhado();
  const fase = snap.estado.fases[snap.estado.faseAtual];
  return { jogos: fase.jogos || 0, quadra: fase.quadra.slice(), historico: snap.estado.historico.length };
};
export const jogosDo = salvo => {
  const fase = salvo.estado.fases[salvo.estado.faseAtual];
  return { jogos: fase.jogos || 0, quadra: fase.quadra.slice(), historico: salvo.estado.historico.length };
};
export const botoesDeAcao = s => [...s.doc.querySelectorAll('#tracker [data-acao]')];
