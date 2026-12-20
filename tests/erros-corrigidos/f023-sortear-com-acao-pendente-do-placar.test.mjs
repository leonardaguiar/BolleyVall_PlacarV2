// Grupo 3 · F-023: placar e Sortear da sala fora de sincronia.
// O placar da sala encerrou o Jogo 2, mas o envio ficou parado na fila do placar (IndexedDB do navegador,
// banco "bolleyvall-shared-session-v1"). O Sortear da sala lia só o servidor e mostrava o Jogo 2.
// Depois da correção, com ação do placar pendente e o controle neste aparelho, o Sortear mostra o mesmo
// estado do placar com as ações bloqueadas; quando a fila esvazia, volta a mostrar a sala.
// Ajustado na F-024: o Sortear passa a enviar a fila do placar ele mesmo (ou a descartar em até 5 s),
// o aviso deixa de mandar voltar ao placar e o registro tem o dono da fila (ownerDeviceId).
// (A parte do placar, app/s/[id]/page.jsx, é React e fica no teste manual.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { esperarAte } from '../apoio/navegador.mjs';
import {
  BANCO_DO_PLACAR, ID_SALA, estadosDoSorteio, salaDoServidor, aparelhoComFilaDoPlacar, redeDaSala,
  abrirSortearDaSala, jogosNaTela, jogosDo, botoesDeAcao
} from '../apoio/sala-organizador.mjs';

// Espera também a tela com o estado da sala (F-030, tentativa 3). Corrida do teste, não do app novo: uma consulta
// periódica que começou antes do envio pode aplicar a revisão anterior e já mostrar "Controle ativo"; a consulta
// seguinte (até 2 s depois) mostra o resultado. Ver o 03-implementacao.md da F-030.
const mostra = (s, salvo) => isDeepStrictEqual(jogosNaTela(s), jogosDo(salvo));
const AVISO = 'Enviando a última ação do placar à sala';
const FILA = [{ commandId: 'c1', type: 'snapshot.replace', data: {} }];

test('F-023 · Sortear da sala com encerramento do placar ainda não enviado mostra a mesma partida do placar, bloqueado, e envia a ação', async () => {
  const { antes, depois } = await estadosDoSorteio();
  assert.notDeepEqual(jogosDo(antes), jogosDo(depois), 'o encerramento muda a partida');
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent.includes(AVISO), { descricao: 'aviso de envio pendente' });
    assert.ok(!s.el('sharedOrganizerStatus').textContent.includes('volte ao placar'), 'o aviso não manda voltar ao placar');
    assert.deepEqual(jogosNaTela(s), jogosDo(depois), 'o Sortear mostra a partida do placar, não a anterior do servidor');
    assert.ok(botoesDeAcao(s).length > 0);
    assert.ok(botoesDeAcao(s).every(b => b.disabled), 'as ações ficam bloqueadas');
    assert.equal(s.el('sharedOrganizerControl').hidden, true);
    // F-024: o próprio Sortear envia a ação do placar, com o mesmo commandId e a revisão-base
    await esperarAte(() => rede.comandos.length > 0, { descricao: 'envio da ação pendente' });
    assert.equal(rede.comandos[0].commandId, 'c1');
    assert.equal(rede.comandos[0].expectedRevision, 5);
    assert.deepEqual(rede.envios, [], 'nada além da ação pendente é enviado');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-023 · quando o placar envia a ação, o Sortear volta a mostrar a sala e libera as ações', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));   // o envio do Sortear fica sem resposta
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent.includes(AVISO), { descricao: 'aviso de envio pendente' });
    // o placar enviou: a fila esvaziou e a sala tem a nova revisão
    aparelho.idb.gravarDireto(BANCO_DO_PLACAR, 'rooms', { id: ID_SALA, session: salaDoServidor(depois, { revisao: 6 }), queue: [], updatedAt: 1 });
    rede.sala = salaDoServidor(depois, { revisao: 6 });
    await esperarAte(() => s.el('sharedOrganizerStatus').textContent === 'Controle ativo neste aparelho' && mostra(s, depois),
      { tempoMaximo: 6000, descricao: 'Sortear volta ao estado da sala' });
    assert.deepEqual(jogosNaTela(s), jogosDo(depois));
    assert.ok(botoesDeAcao(s).every(b => !b.disabled), 'as ações voltam a funcionar');
    assert.deepEqual(rede.envios, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-023 · fila do placar de quem não tem mais o controle é ignorada: o Sortear mostra a sala', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes, { comControle: false }));
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => !s.el('sharedOrganizerStatus').textContent.startsWith('Conectando'), { descricao: 'sala carregada' });
    assert.ok(!s.el('sharedOrganizerStatus').textContent.includes(AVISO));
    assert.deepEqual(jogosNaTela(s), jogosDo(antes));
    assert.deepEqual(rede.comandos, []);
    assert.deepEqual(rede.envios, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
