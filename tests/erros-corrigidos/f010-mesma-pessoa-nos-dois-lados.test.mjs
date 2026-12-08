// Grupo 3 · F-010: na dupla dinâmica e no trio rotativo Modelo 1, a mesma pessoa nunca fica nos dois lados
// da partida (casos com poucas pessoas, em que a fila tem muitos times com alguém em comum).
// Falha se a correção da F-010 for desfeita.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara'];
const CASOS = [['dupla-dinamica', 4], ['dupla-dinamica', 5], ['dupla-dinamica', 6], ['trio-rotativo', 6], ['trio-rotativo', 7], ['trio-rotativo', 9]];

for (const [modo, n] of CASOS) {
  for (const permanece of [true, false]) {
    const nomeDoModo = modo === 'dupla-dinamica' ? 'Dupla dinâmica Modelo 1' : 'Trio rotativo Modelo 1';
    test('F-010 · ' + nomeDoModo + ', ' + n + ' pessoas, "Vencedor permanece" ' + (permanece ? 'ligada' : 'desligada')
      + ': ninguém nos dois lados da partida em 40 encerramentos', async () => {
      const s = await Sortear.abrir({ semente: 110 + n });
      try {
        assert.ok((await s.sortear({ modo, pessoas: NOMES.slice(0, n) })).ok);
        s.desenho(false);
        if (!permanece) s.vencedorPermanece(false);
        for (let partida = 0; partida < 40; partida++) {
          const q = s.consulta();
          if (q.fase.bloqueada) break;   // "Não há outros times para entrar na quadra" é o aviso previsto
          const a = q.timeDaQuadra(0).map(chavePessoa), b = q.timeDaQuadra(1).map(chavePessoa);
          assert.ok(!a.some(nome => b.includes(nome)), 'partida ' + (partida + 1) + ': ' + a.join(' + ') + ' x ' + b.join(' + '));
          s.venceuLado(partida % 3 === 0 ? 1 : 0);
        }
        assert.deepEqual(s.erros(), []);
      } finally { s.fechar(); }
    });
  }
}
