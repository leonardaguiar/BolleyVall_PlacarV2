// Grupo 3 · F-006: o ⇄ do placar não pode inverter o vencedor. A troca fica gravada na quadra do sorteio,
// então uma tela do placar aberta de novo no meio da partida mostra os lados trocados e encerra certo.
// Falha se a correção da F-006 for desfeita (troca só na tela → vencedor invertido).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, Placar } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';

const PESSOAS = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi'];

for (const trocas of [1, 2, 3]) {
  test('F-006: ⇄ ' + trocas + ' vez(es) e a tela do placar aberta de novo no meio da partida: lados mantidos e vencedor certo', async () => {
    const aparelho = criarAparelho();
    const s = await Sortear.abrir({ aparelho, semente: 81 });
    let p = await Placar.abrir({ aparelho, semente: 82 });
    try {
      assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: PESSOAS })).ok);
      p.fechar();
      p = await Placar.abrir({ aparelho, semente: 83 });   // placar aberto depois do sorteio (tela nova)
      const [esquerda, direita] = p.nomes();
      for (let i = 0; i < trocas; i++) p.trocarLados();
      const impar = trocas % 2 === 1;
      assert.deepEqual(p.nomes(), impar ? [direita, esquerda] : [esquerda, direita]);

      // relê no meio da partida: outra tela do placar mostra os mesmos lados
      p.fechar();
      p = await Placar.abrir({ aparelho, semente: 84 });
      assert.deepEqual(p.nomes(), impar ? [direita, esquerda] : [esquerda, direita]);

      // quem começou à esquerda faz mais pontos e tem de ser o vencedor
      const ladoDoTimeDaEsquerda = impar ? 'b' : 'a';
      p.tocar(ladoDoTimeDaEsquerda, 6);
      p.tocar(ladoDoTimeDaEsquerda === 'a' ? 'b' : 'a', 2);
      p.encerrar();
      assert.equal(s.salvo().estado.historico.at(-1).vencedor, esquerda);
      assert.deepEqual([...p.erros(), ...s.erros()], []);
    } finally { p.fechar(); s.fechar(); }
  });
}
