// Grupo 3 · F-018: no Modelo 2, o vencedor que tem de sair não volta sorteado para a partida seguinte.
// Caso equivalente ao da semente 20261415 da simulação: dupla Modelo 2 com 9 pessoas, 3 ausentes (6 ativos),
// opção "Vencedor permanece" desligada (antes da F-028, com só 1 time preparado). Antes da correção, o time que faltava era sorteado
// entre todos os ativos e podia trazer de volta pessoas do vencedor (na semente, "Kika + Iara" voltaram).
// Os passos seguem por nome (o desempate da escolha usa Math.random) e repetem com várias sementes.
// Falha se a correção da F-018 for desfeita.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';

const PESSOAS = ['Ana', 'Bia', 'Caio', 'Davi', 'Edu', 'Fabi', 'Gil', 'Iara', 'Kika'];

test('F-018 · dupla Modelo 2, 9 pessoas com 3 ausentes, opção desligada: nenhuma pessoa do vencedor volta', async () => {
  for (let semente = 1; semente <= 10; semente++) {
    const s = await Sortear.abrir({ semente });
    try {
      assert.ok((await s.sortear({ modo: 'dupla-modelo2', pessoas: PESSOAS })).ok);
      s.vencedorPermanece(false);

      // 3 ausentes entre quem está fora da quadra: sobram 6 ativos (F-028: sem times preparados, a fila fica vazia)
      const emQuadra = new Set(s.consulta().nomesNaQuadra().map(chavePessoa));
      PESSOAS.filter(n => !emQuadra.has(chavePessoa(n))).slice(0, 3).forEach(n => s.ausentarPorNome(n));
      let q = s.consulta();
      assert.equal(q.ativos.length, 6);
      assert.equal(q.fase.fila.length, 0, 'semente ' + semente + ': sem time preparado (F-028)');

      for (let partida = 1; partida <= 3; partida++) {
        q = s.consulta();
        const vencedor = new Set(q.timeDaQuadra(0).map(chavePessoa));
        const textoVencedor = q.timeDaQuadra(0).join(' + ');
        s.venceuLado(0);
        const d = s.consulta();
        assert.ok(!d.fase.bloqueada, 'a fila não trava');
        const voltaram = d.nomesNaQuadra().filter(n => vencedor.has(chavePessoa(n)));
        assert.deepEqual(voltaram, [], 'semente ' + semente + ', partida ' + partida + ': vencedor ' + textoVencedor
          + ' saiu, mas a partida seguinte é ' + d.timeDaQuadra(0).join(' + ') + ' x ' + d.timeDaQuadra(1).join(' + '));
      }
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  }
});
