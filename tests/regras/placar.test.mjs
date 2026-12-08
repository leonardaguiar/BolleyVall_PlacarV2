// Grupo 1 · Placar (public/app.js): pontos, encerrar com e sem sorteio, empate e ⇄.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, Placar } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';

const QUATRO = ['Ana', 'Bia', 'Caio', 'Duda'];

// Sortear e Placar no mesmo aparelho, com uma dupla fixa sorteada
async function placarComSorteio() {
  const aparelho = criarAparelho();
  const s = await Sortear.abrir({ aparelho, semente: 7 });
  const r = await s.sortear({ modo: 'dupla-fixa', pessoas: QUATRO });
  assert.ok(r.ok, r.erro);
  const p = await Placar.abrir({ aparelho, semente: 8 });
  return { s, p, fechar: () => { p.fechar(); s.fechar(); } };
}

test('Placar: tocar num lado soma 1 ponto; as setas somam ou retiram e o placar nunca fica abaixo de zero', async () => {
  const p = await Placar.abrir();
  try {
    p.tocar('a', 3); p.tocar('b');
    assert.deepEqual(p.pontos(), [3, 1]);
    p.seta('a', 1); p.seta('b', -1); p.seta('b', -1);
    assert.deepEqual(p.pontos(), [4, 0]);
    assert.deepEqual(p.erros(), []);
  } finally { p.fechar(); }
});

test('Placar sem sorteio ativo: encerrar só zera placar e cronômetro', async () => {
  const p = await Placar.abrir();
  try {
    p.tocar('a', 2); p.tocar('b', 5);
    const mensagem = p.encerrar();
    assert.match(mensagem, /Não há sorteio em andamento/);
    assert.deepEqual(p.pontos(), [0, 0]);
    assert.equal(p.el('timer').textContent, '00:00');
    assert.deepEqual(p.erros(), []);
  } finally { p.fechar(); }
});

test('Placar com sorteio: mostra os times da quadra e, ao encerrar, registra como vencedor o time com mais pontos', async () => {
  const { s, p, fechar } = await placarComSorteio();
  try {
    const q = s.consulta();
    assert.deepEqual(p.nomes(), [q.timeDaQuadra(0).join(' + '), q.timeDaQuadra(1).join(' + ')]);
    p.tocar('a', 2); p.tocar('b', 5);
    assert.match(p.encerrar(), /O time com mais pontos será marcado como vencedor/);
    const jogo = s.salvo().estado.historico.at(-1);
    assert.deepEqual(jogo.vencedores, q.timeDaQuadra(1));
    assert.deepEqual([jogo.scoreA, jogo.scoreB], [2, 5]);
    assert.deepEqual(p.pontos(), [0, 0]);
    assert.deepEqual([...p.erros(), ...s.erros()], []);
  } finally { fechar(); }
});

test('Placar com sorteio: em empate não há vencedor e a partida continua', async () => {
  const { s, p, fechar } = await placarComSorteio();
  try {
    const quadraAntes = s.consulta().quadra;
    p.tocar('a', 3); p.tocar('b', 3);
    p.encerrar();
    assert.match(p.janela.alertas.at(-1), /empatado/);
    assert.equal(s.salvo().estado.historico.length, 0);
    assert.deepEqual(s.consulta().quadra, quadraAntes);
    assert.deepEqual(p.pontos(), [3, 3]);
  } finally { fechar(); }
});

for (const trocas of [1, 2, 3]) {
  test('Placar com sorteio: ⇄ ' + trocas + ' vez(es) troca times, pontos e cores juntos e não inverte o vencedor', async () => {
    const { s, p, fechar } = await placarComSorteio();
    try {
      const [timeA, timeB] = p.nomes();
      const cores = p.cores();
      p.tocar('a', 7); p.tocar('b', 2);   // o time que começou à esquerda está ganhando
      for (let i = 0; i < trocas; i++) p.trocarLados();
      const impar = trocas % 2 === 1;
      assert.deepEqual(p.nomes(), impar ? [timeB, timeA] : [timeA, timeB]);
      assert.deepEqual(p.pontos(), impar ? [2, 7] : [7, 2]);
      assert.deepEqual(p.cores(), impar ? { a: cores.b, b: cores.a } : cores);
      p.encerrar();
      assert.equal(s.salvo().estado.historico.at(-1).vencedor, timeA);
      assert.deepEqual([...p.erros(), ...s.erros()], []);
    } finally { fechar(); }
  });
}
