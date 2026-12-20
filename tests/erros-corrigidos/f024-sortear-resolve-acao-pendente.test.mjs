// Grupo 3 · F-024: Sortear da sala travado por "ação do placar ainda não enviada".
// Em produção, a fila do placar (IndexedDB) ficou parada e o Sortear ficou com as ações bloqueadas para sempre:
// ele só lia a pendência e esperava o placar enviá-la, e o placar repetia o envio sem fim (5xx, tempo esgotado).
// Depois da correção, o Sortear resolve a pendência sozinho: envia a fila do placar (mesmo commandId, revisão-base)
// ou a descarta com aviso, em no máximo 5 s com conexão; uma recusa 4xx descarta na hora; a fila de outra aba
// é descartada sem enviar; sem conexão o prazo não conta. Em todos os casos a fila sai do IndexedDB.
// (A parte do placar, app/s/[id]/page.jsx, é React e fica no teste manual.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { esperarAte } from '../apoio/navegador.mjs';
import {
  estadosDoSorteio, salaDoServidor, aparelhoComFilaDoPlacar, redeDaSala, registroDoPlacar,
  abrirSortearDaSala, jogosNaTela, jogosDo, botoesDeAcao
} from '../apoio/sala-organizador.mjs';

const ENVIANDO = 'Enviando a última ação do placar à sala';
const DESCARTE = 'A última ação do placar não pôde ser registrada na sala e foi descartada.';
const FILA = [{ commandId: 'c1', type: 'snapshot.replace', data: { actionType: 'match.finish' } }];

const status = s => s.el('sharedOrganizerStatus').textContent;
const liberado = s => botoesDeAcao(s).length > 0 && botoesDeAcao(s).every(b => !b.disabled);
// Espera também a tela com o estado da sala (F-030, tentativa 3). Corrida do teste, não do app novo: uma consulta
// periódica que começou antes do envio pode aplicar a revisão anterior e já mostrar "Controle ativo"; a consulta
// seguinte (até 2 s depois) mostra o resultado. Ver o 03-implementacao.md da F-030.
const mostra = (s, salvo) => isDeepStrictEqual(jogosNaTela(s), jogosDo(salvo));
const espera = ms => new Promise(resolve => setTimeout(resolve, ms));

test('F-024 · servidor sempre com erro 500: o Sortear descarta a ação em até 5 s, avisa, mostra a sala e libera as ações', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));
  rede.responderComando = () => rede.responder(500, { error: 'Falha no servidor' });
  const inicio = Date.now();
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => status(s).includes(ENVIANDO), { descricao: 'aviso de envio' });
    assert.ok(botoesDeAcao(s).every(b => b.disabled), 'bloqueado enquanto envia');
    await esperarAte(() => status(s).includes(DESCARTE) && liberado(s), { tempoMaximo: 7000, descricao: 'descarte com aviso' });
    const tempo = Date.now() - inicio;
    assert.ok(tempo <= 6500, `destravou em ${tempo} ms (limite: 5 s de prazo + abertura)`);
    assert.ok(status(s).startsWith('Controle ativo neste aparelho · '), 'o aviso fica na linha de situação do organizador');
    assert.deepEqual(jogosNaTela(s), jogosDo(antes), 'mostra o estado gravado na sala, sem a ação descartada');
    assert.ok(rede.comandos.length >= 2, 'tentou de novo depois do erro');
    assert.ok(rede.comandos.every(c => c.commandId === 'c1' && c.expectedRevision === 5), 'sempre o mesmo comando, com a revisão-base');
    assert.deepEqual(registroDoPlacar(aparelho).queue, [], 'a fila sai do IndexedDB');
    // o aviso fica até a próxima ação da pessoa (mais de uma consulta à sala depois)
    await espera(2500);
    assert.ok(status(s).includes(DESCARTE), 'o aviso continua depois das consultas seguintes');
    assert.deepEqual(rede.envios, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-024 · servidor aceita: o Sortear envia a ação uma vez, sem aviso de descarte, e mostra o resultado', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));
  rede.responderComando = () => {
    rede.sala = salaDoServidor(depois, { revisao: 6 });
    return rede.responder(200, rede.sala);
  };
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => status(s) === 'Controle ativo neste aparelho' && liberado(s) && mostra(s, depois), { tempoMaximo: 4000, descricao: 'ação enviada, resultado na tela e Sortear liberado' });
    assert.equal(rede.comandos.length, 1, 'um único envio');
    assert.equal(rede.comandos[0].commandId, 'c1');
    assert.equal(rede.comandos[0].expectedRevision, 5);
    assert.deepEqual(jogosNaTela(s), jogosDo(depois), 'mostra o resultado da ação');
    assert.deepEqual(registroDoPlacar(aparelho).queue, []);
    await espera(2500);
    assert.equal(rede.comandos.length, 1, 'não reenvia');
    assert.ok(!status(s).includes(DESCARTE));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-024 · recusa 409 da sala: descarta na hora, sem esperar o prazo; a próxima ação apaga o aviso e não traz a ação antiga de volta', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));
  rede.responderComando = corpo => corpo.commandId === 'c1'
    ? rede.responder(409, { error: 'A sala mudou.', currentRevision: 5 })
    : (rede.sala = { ...salaDoServidor(antes, { revisao: 6 }), plan: corpo.data.plan, state: corpo.data.state },
      rede.responder(200, rede.sala));
  const inicio = Date.now();
  const s = await abrirSortearDaSala({ aparelho, rede });
  try {
    await esperarAte(() => status(s).includes(DESCARTE) && liberado(s), { tempoMaximo: 3000, descricao: 'descarte imediato' });
    assert.ok(Date.now() - inicio < 1500, 'sem esperar os 5 s');
    assert.equal(rede.comandos.filter(c => c.commandId === 'c1').length, 1);
    assert.deepEqual(registroDoPlacar(aparelho).queue, []);
    // próxima ação da pessoa no Sortear: "Pular" o primeiro da fila
    const snap = s.win.Fila.obterSnapshotCompartilhado();
    const fila = snap.estado.fases[snap.estado.faseAtual].fila;
    s.pular(fila[0].id);
    await esperarAte(() => rede.comandos.some(c => c.commandId !== 'c1'), { descricao: 'envio do Pular' });
    await esperarAte(() => status(s) === 'Controle ativo neste aparelho', { tempoMaximo: 4000, descricao: 'aviso apagado' });
    assert.equal(rede.comandos.filter(c => c.commandId === 'c1').length, 1, 'a ação antiga não volta a ser enviada');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

for (const [nome, dono] of [['de outra aba', 'outra-aba-0002'], ['sem dono (gravada pela versão antiga)', undefined]]) {
  test(`F-024 · fila do placar ${nome}: descartada sem enviar, com aviso, e o Sortear funciona`, async () => {
    const { antes, depois } = await estadosDoSorteio();
    const aparelho = aparelhoComFilaDoPlacar(depois, FILA, { dono });
    const rede = redeDaSala(salaDoServidor(antes));
    rede.responderComando = () => rede.responder(200, rede.sala);
    const s = await abrirSortearDaSala({ aparelho, rede });
    try {
      await esperarAte(() => status(s).includes(DESCARTE) && liberado(s), { tempoMaximo: 3000, descricao: 'descarte sem envio' });
      assert.deepEqual(rede.comandos, [], 'nenhum envio da fila de outra aba');
      assert.deepEqual(jogosNaTela(s), jogosDo(antes));
      assert.deepEqual(registroDoPlacar(aparelho).queue, []);
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  });
}

test('F-024 · sem conexão o prazo não conta: nada é descartado; quando a conexão volta, a ação é enviada', async () => {
  const { antes, depois } = await estadosDoSorteio();
  const aparelho = aparelhoComFilaDoPlacar(depois, FILA);
  const rede = redeDaSala(salaDoServidor(antes));
  rede.responderComando = () => {
    rede.sala = salaDoServidor(depois, { revisao: 6 });
    return rede.responder(200, rede.sala);
  };
  const conexao = { online: false };
  const s = await abrirSortearDaSala({ aparelho, rede, conexao });
  try {
    await esperarAte(() => status(s).includes(ENVIANDO), { descricao: 'aviso de envio' });
    await espera(6000);
    assert.ok(status(s).includes(ENVIANDO), 'continua aguardando a conexão');
    assert.ok(!status(s).includes(DESCARTE));
    assert.deepEqual(rede.comandos, [], 'nada enviado sem conexão');
    assert.equal(registroDoPlacar(aparelho).queue.length, 1, 'a ação continua guardada');
    conexao.online = true;
    await esperarAte(() => status(s) === 'Controle ativo neste aparelho' && liberado(s) && mostra(s, depois), { tempoMaximo: 4000, descricao: 'envio quando a conexão volta, resultado na tela' });
    assert.equal(rede.comandos.length, 1);
    assert.deepEqual(jogosNaTela(s), jogosDo(depois));
    assert.deepEqual(registroDoPlacar(aparelho).queue, []);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
