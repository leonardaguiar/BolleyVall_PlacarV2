// Grupo 3 · F-007: no Modelo 2, a mesma partida encerrada gera uma única próxima partida, mesmo com o Sortear
// e o Placar abertos ao mesmo tempo (IndexedDB e BroadcastChannel simulados) e com o pedido repetido.
// Falha se a correção da F-007 for desfeita (cada aba sorteando a sua próxima partida).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, Placar } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';
import { CHAVE_SORTEIO } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João'];
const andamento = estado => JSON.stringify([estado.faseAtual, estado.fases, estado.historico]);

for (const [modo, n] of [['dupla-modelo2', 9], ['trio-modelo2', 10]]) {
  test('F-007 (' + modo + '): encerrar pelo placar com o Sortear aberto gera uma linha no histórico e uma única próxima partida', async () => {
    const aparelho = criarAparelho({ comIndexedDB: true });
    const s = await Sortear.abrir({ aparelho, semente: 91 });
    let p;
    try {
      assert.ok((await s.sortear({ modo, pessoas: NOMES.slice(0, n) })).ok);
      await aparelho.ocioso();
      p = await Placar.abrir({ aparelho, semente: 92 });   // outra aba, outro Math.random
      const salvoAntes = s.salvo();
      const vencedor = s.consulta().quadra[0];

      for (let partida = 0; partida < 3; partida++) {
        p.tocar('a', 5); p.tocar('b', 2);
        p.encerrar();
        await aparelho.ocioso();
        const salvo = s.salvo();
        assert.equal(salvo.estado.historico.length, partida + 1, 'uma linha por partida');
        // a aba do Sortear tem na memória exatamente o que ficou gravado
        assert.equal(andamento(s.win.Fila.obterAndamento().estado), andamento(salvo.estado));
        // e o placar mostra a partida gravada
        const q = s.consulta();
        assert.deepEqual(p.nomes(), [q.timeDaQuadra(0).join(' + '), q.timeDaQuadra(1).join(' + ')]);
      }

      // o mesmo pedido da 1ª partida, repetido (ex.: outra aba): recusado, nada muda
      const gravado = s.win.ArmazenamentoLocal.getItem(CHAVE_SORTEIO);
      assert.equal(s.enviarPedido(s.montarPedido(vencedor, { a: 5, b: 2, segundos: 0, encerradoEm: '' }, salvoAntes)), false);
      await aparelho.ocioso();
      assert.equal(s.win.ArmazenamentoLocal.getItem(CHAVE_SORTEIO), gravado);

      // uma tela nova lê o mesmo andamento
      const outra = await Sortear.abrir({ aparelho, semente: 93 });
      assert.equal(andamento(outra.salvo().estado), andamento(s.salvo().estado));
      outra.fechar();
      assert.deepEqual([...p.erros(), ...s.erros()], []);
    } finally { p?.fechar(); s.fechar(); }
  });
}
