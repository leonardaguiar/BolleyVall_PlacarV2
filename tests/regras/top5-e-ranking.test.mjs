// Grupo 1 · Top 5 de times (F-004) e ranking: casos montados à mão sobre o histórico, com as funções do
// public/fila.js (Fila.calcularTopTimes e Fila.textoDaLinhaDoTopTimes) e o cartão da tela.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';

let s, Fila;
before(async () => { s = await Sortear.abrir({ semente: 61 }); Fila = s.win.Fila; });
after(() => s.fechar());

// jogo do histórico: vencedores x perdedores, com placar opcional [pontos do vencedor, do perdedor]
function jogo(vencedores, perdedores, placar, extra = {}) {
  const j = { vencedores, perdedores, teams: [vencedores, perdedores], ...extra };
  if (placar) Object.assign(j, { scoreA: placar[0], scoreB: placar[1], winnerSide: 1 });
  return j;
}
// [...] copia para um Array deste contexto (o da janela tem outro protótipo e o deepStrictEqual recusaria)
const linhas = historico => [...Fila.calcularTopTimes(historico).map(Fila.textoDaLinhaDoTopTimes)];

test('Top 5: a mesma formação em ordem ou lado diferentes soma numa linha só; nomes em ordem alfabética', () => {
  const h = [jogo(['Bia', 'Ana'], ['Caio', 'Duda'], [21, 15]), jogo(['Ana', 'Bia'], ['Duda', 'Caio'], [21, 19])];
  h[1].winnerSide = 2; [h[1].scoreA, h[1].scoreB] = [19, 21];
  assert.deepEqual(linhas(h), ['1. Ana + Bia - 2 vitórias em 2 jogo(s) · saldo +8']);
});

test('Top 5: canceladas não contam; partida sem placar conta vitória e jogo com saldo 0', () => {
  const h = [jogo(['Ana', 'Bia'], ['Caio', 'Duda']), { cancelada: true, vencedores: [], perdedores: [], teams: [['Caio', 'Duda'], ['Ana', 'Bia']] }];
  assert.deepEqual(linhas(h), ['1. Ana + Bia - 1 vitória em 1 jogo(s) · saldo 0']);
});

test('Top 5: ordem por mais vitórias, menos jogos e maior saldo; empatados em tudo na mesma posição (1, 2, 2, 4)', () => {
  const h = [
    jogo(['A', 'B'], ['X', 'Y'], [21, 10]), jogo(['A', 'B'], ['X', 'Y'], [21, 10]),   // 2 v em 2
    jogo(['C', 'D'], ['X', 'Y'], [21, 15]),                                          // 1 v em 1, +6
    jogo(['E', 'F'], ['X', 'Y'], [21, 15]),                                          // 1 v em 1, +6
    jogo(['G', 'H'], ['X', 'Y'], [21, 19])                                           // 1 v em 1, +2
  ];
  assert.deepEqual(linhas(h), [
    '1. A + B - 2 vitórias em 2 jogo(s) · saldo +22',
    '2. C + D - 1 vitória em 1 jogo(s) · saldo +6',
    '2. E + F - 1 vitória em 1 jogo(s) · saldo +6',
    '4. G + H - 1 vitória em 1 jogo(s) · saldo +2'
  ]);
});

test('Top 5: empatados na 5ª posição entram todos; o 6º sem empate não entra; só times com pelo menos 1 vitória', () => {
  const h = [];
  ['A', 'B', 'C', 'D'].forEach((n, i) => { for (let k = 0; k <= 4 - i; k++) h.push(jogo([n, n + '2'], ['X', 'Y'], [21, 10])); });
  h.push(jogo(['E', 'E2'], ['X', 'Y'], [21, 10]), jogo(['F', 'F2'], ['X', 'Y'], [21, 10]));   // 5º empatados
  const sem6 = linhas(h);
  assert.equal(sem6.length, 6);
  assert.ok(sem6.slice(4).every(l => l.startsWith('5. ')));
  h.push(jogo(['G', 'G2'], ['X', 'Y'], [21, 20]));   // 1 vitória com saldo menor: 7º, não entra
  assert.equal(linhas(h).length, 6);
  assert.ok(!linhas(h).some(l => l.includes('X + Y')), 'quem só perdeu não aparece');
});

test('Top 5: formato da linha com saldo negativo', () => {
  const h = [jogo(['Ana', 'Bia'], ['Caio', 'Duda'], [21, 19]), jogo(['Caio', 'Duda'], ['Ana', 'Bia'], [25, 10])];
  assert.ok(linhas(h).includes('2. Ana + Bia - 1 vitória em 2 jogo(s) · saldo -13'));
});

test('Top 5: substituição conta para a formação que terminou a partida', async () => {
  const t = await Sortear.abrir({ semente: 62 });
  try {
    assert.ok((await t.sortear({ modo: 'dupla-fixa', pessoas: ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi'] })).ok);
    const q = t.consulta();
    const idQuadra = q.quadra[0], idFila = q.idsDaFila()[0];
    const sai = q.times[idQuadra][0], entra = q.times[idFila][0], fica = q.times[idQuadra][1];
    t.substituir({ sai, entra, vale: 'partida' });
    t.venceu(idQuadra);
    const nome = [entra, fica].sort((a, b) => a.localeCompare(b, 'pt-BR')).join(' + ');
    assert.ok(t.textos('trackerTopTimes').some(l => l.startsWith('1. ' + nome + ' - 1 vitória')), t.textos('trackerTopTimes').join(' | '));
    assert.deepEqual(t.erros(), []);
  } finally { t.fechar(); }
});
