// Grupo 3 · F-023: placar e Sortear da sala fora de sincronia.
// O placar da sala encerrou o Jogo 2, mas o envio ficou parado na fila do placar (IndexedDB do navegador,
// banco "bolleyvall-shared-session-v1"). O Sortear da sala lia só o servidor e mostrava o Jogo 2.
// Depois da correção, com ação do placar pendente e o controle neste aparelho, o Sortear mostra o mesmo
// estado do placar, bloqueia as ações e não envia nada; quando a fila esvazia, volta a mostrar a sala.
// A rede é simulada: GET /api/sessions/<id> devolve a sala "do servidor"; qualquer POST de estado é anotado.
// (A outra metade da correção, o reenvio automático em app/s/[id]/page.jsx, é React e fica no teste manual.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';
import { esperarAte } from '../apoio/navegador.mjs';

const ID_SALA = '0f8fad5b-d9cb-469f-a165-70867728950e';
const TOKEN = 'A'.repeat(43);
const LINK_ORGANIZADOR = `?organizador=${ID_SALA}#organizador=${TOKEN}`;
const BANCO_DO_PLACAR = 'bolleyvall-shared-session-v1';
const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo'];
const AVISO = 'A última ação do placar ainda não foi enviada';

// Jogo 1 em quadra (o que o servidor tem) e o estado depois de encerrá-lo (o que o placar mostra)
async function estadosDoSorteio() {
  const local = await Sortear.abrir({ semente: 23 });
  try {
    assert.ok((await local.sortear({ modo: 'dupla-fixa', pessoas: NOMES })).ok);
    const antes = local.salvo();
    local.venceuLado(0);
    const depois = local.salvo();
    return { antes, depois };
  } finally { local.fechar(); }
}

function salaDoServidor(salvo, { revisao = 5, comControle = true } = {}) {
  return {
    id: ID_SALA, role: 'organizer', status: 'active', revision: revisao,
    plan: salvo.plano, state: salvo.estado,
    control: { status: 'active', held: true, ownedByThisDevice: comControle }
  };
}

// aparelho com a fila do placar gravada no IndexedDB, como o placar deixou
function aparelhoComFilaDoPlacar(salvoDoPlacar, fila) {
  const aparelho = criarAparelho({ comIndexedDB: true });
  aparelho.idb.bancos.set(BANCO_DO_PLACAR, { versao: 1, stores: new Map([['rooms', { keyPath: 'id', dados: new Map() }]]) });
  aparelho.idb.gravarDireto(BANCO_DO_PLACAR, 'rooms', {
    id: ID_SALA,
    session: { ...salaDoServidor(salvoDoPlacar), revision: 5 },
    queue: fila,
    updatedAt: 0
  });
  return aparelho;
}

// rede simulada: a sala do servidor pode ser trocada pelo teste; envios de estado ficam anotados
function redeDaSala(sala) {
  const rede = { sala, envios: [] };
  rede.fetch = async (endereco, init) => {
    const metodo = (init.method || 'GET').toUpperCase();
    let corpo, ok = true;
    if (metodo === 'GET' && endereco === `/api/sessions/${ID_SALA}`) corpo = rede.sala;
    else if (endereco.endsWith('/control')) corpo = rede.sala.control;   // renovação do controle
    else { rede.envios.push(metodo + ' ' + endereco); corpo = { error: 'não esperado no teste' }; ok = false; }
    return { ok, status: ok ? 200 : 400, json: async () => structuredClone(corpo) };
  };
  return rede;
}

const jogosNaTela = s => {
  const snap = s.win.Fila.obterSnapshotCompartilhado();
  const fase = snap.estado.fases[snap.estado.faseAtual];
  return { jogos: fase.jogos || 0, quadra: fase.quadra.slice(), historico: snap.estado.historico.length };
};
const jogosDo = salvo => {
  const fase = salvo.estado.fases[salvo.estado.faseAtual];
  return { jogos: fase.jogos || 0, quadra: fase.quadra.slice(), historico: salvo.estado.historico.length };
};
const botoesDeAcao = s => [...s.doc.querySelectorAll('#tracker [data-acao]')];

test('F-023 · Sortear da sala com encerramento do placar ainda não enviado mostra a mesma partida do placar, bloqueado', async () => {
  const { antes, depois } = await estadosDoSorteio();
  assert.notDeepEqual(jogosDo(antes), jogosDo(depois), 'o encerramento muda a partida');
  const aparelho = aparelhoComFilaDoPlacar(depois, [{ commandId: 'c1', type: 'snapshot.replace', data: {} }]);
  const rede = redeDaSala(salaDoServidor(antes));
  const s = await Sortear.abrir({ aparelho, hash: LINK_ORGANIZADOR, fetch: rede.fetch });
  try {
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent.includes(AVISO), { descricao: 'aviso de envio pendente' });
    assert.deepEqual(jogosNaTela(s), jogosDo(depois), 'o Sortear mostra a partida do placar, não a anterior do servidor');
    assert.ok(botoesDeAcao(s).length > 0);
    assert.ok(botoesDeAcao(s).every(b => b.disabled), 'as ações ficam bloqueadas');
    assert.equal(s.el('sharedOrganizerControl').hidden, true);
    assert.deepEqual(rede.envios, [], 'o Sortear não envia nada à sala');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-023 · quando o placar envia a ação, o Sortear volta a mostrar a sala e libera as ações', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, [{ commandId: 'c1', type: 'snapshot.replace', data: {} }]);
  const rede = redeDaSala(salaDoServidor(antes));
  const s = await Sortear.abrir({ aparelho, hash: LINK_ORGANIZADOR, fetch: rede.fetch });
  try {
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent.includes(AVISO), { descricao: 'aviso de envio pendente' });
    // o placar enviou: a fila esvaziou e a sala tem a nova revisão
    aparelho.idb.gravarDireto(BANCO_DO_PLACAR, 'rooms', { id: ID_SALA, session: salaDoServidor(depois, { revisao: 6 }), queue: [], updatedAt: 1 });
    rede.sala = salaDoServidor(depois, { revisao: 6 });
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent === 'Controle ativo neste aparelho',
      { tempoMaximo: 6000, descricao: 'Sortear volta ao estado da sala' });
    assert.deepEqual(jogosNaTela(s), jogosDo(depois));
    assert.ok(botoesDeAcao(s).every(b => !b.disabled), 'as ações voltam a funcionar');
    assert.deepEqual(rede.envios, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-023 · fila do placar de quem não tem mais o controle é ignorada: o Sortear mostra a sala', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, [{ commandId: 'c1', type: 'snapshot.replace', data: {} }]);
  const rede = redeDaSala(salaDoServidor(antes, { comControle: false }));
  const s = await Sortear.abrir({ aparelho, hash: LINK_ORGANIZADOR, fetch: rede.fetch });
  try {
    await esperarAte(() => !s.el('sharedOrganizerStatus').textContent.startsWith('Conectando'), { descricao: 'sala carregada' });
    assert.ok(!s.el('sharedOrganizerStatus').textContent.includes(AVISO));
    assert.deepEqual(jogosNaTela(s), jogosDo(antes));
    assert.deepEqual(rede.envios, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
