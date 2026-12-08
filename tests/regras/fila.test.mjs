// Grupo 1 · Fila (public/fila.js): perdedor no fim, "Vencedor permanece", trio rotativo com 6, planos antigos,
// "já jogou", pular, desfazer, histórico e ranking. Casos montados à mão.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { CHAVE_SORTEIO, chavePessoa, rankingDoHistorico, textosDoCartao } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João'];

async function comSorteio(config, caso, semente = 21) {
  const s = await Sortear.abrir({ semente });
  try {
    const r = await s.sortear(config);
    assert.ok(r.ok, r.erro);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}
const duplaFixa8 = { modo: 'dupla-fixa', pessoas: NOMES.slice(0, 8) };

test('Fila (dupla fixa): quem perde vai para o fim da fila e entra o primeiro da fila', () =>
  comSorteio(duplaFixa8, async s => {
    const q = s.consulta();
    const [W, L] = q.quadra, primeiro = q.idsDaFila()[0];
    s.venceu(W);
    const d = s.consulta();
    assert.equal(d.idsDaFila().at(-1), L);
    assert.deepEqual(d.quadra.slice().sort(), [W, primeiro].sort());
  }));

test('Fila: "Vencedor permanece" ligada, o vencedor fica no máximo 2 partidas seguidas e depois sai', () =>
  comSorteio(duplaFixa8, async s => {
    const W = s.consulta().quadra[0];
    s.venceu(W);
    assert.ok(s.consulta().quadra.includes(W), 'fica para a 2ª partida');
    s.venceu(W);
    const d = s.consulta();
    assert.ok(!d.quadra.includes(W), 'sai depois de 2 seguidas');
    assert.equal(d.idsDaFila().at(-1), W, 'vencedor logo atrás do perdedor, no fim');
  }));

test('Fila: "Vencedor permanece" desligada, perdedor no fim, vencedor logo atrás e entram os 2 próximos', () =>
  comSorteio(duplaFixa8, async s => {
    s.vencedorPermanece(false);
    const q = s.consulta();
    const [W, L] = q.quadra, proximos = q.idsDaFila().slice(0, 2);
    s.venceu(W);
    const d = s.consulta();
    assert.deepEqual(d.quadra.slice().sort(), proximos.slice().sort());
    assert.deepEqual(d.idsDaFila().slice(-2), [L, W]);
  }));

test('Fila: trio rotativo com exatamente 6 pessoas ativas, o vencedor sempre sai', () =>
  comSorteio({ modo: 'trio-rotativo', pessoas: NOMES.slice(0, 6) }, async s => {
    const q = s.consulta();
    const W = q.quadra[0], nomesW = q.times[W].map(chavePessoa);
    s.venceu(W);
    const d = s.consulta();
    assert.ok(!d.quadra.includes(W));
    assert.equal(d.vencedorPermanece, true, 'a opção escolhida continua guardada');
    assert.ok(d.nomesNaQuadra().length === 6 && nomesW.length === 3);
  }));

test('Fila: trio rotativo com 7 pessoas, o valor escolhido volta a valer (ligada = vencedor fica)', () =>
  comSorteio({ modo: 'trio-rotativo', pessoas: NOMES.slice(0, 7) }, async s => {
    const W = s.consulta().quadra[0];
    const nomesW = s.consulta().times[W].map(chavePessoa).sort().join('|');
    s.venceu(W);
    const d = s.consulta();
    const naQuadra = d.quadra.map(id => d.times[id].map(chavePessoa).sort().join('|'));
    assert.ok(naQuadra.includes(nomesW), 'o trio vencedor continua em quadra');
  }));

test('Fila: plano antigo sem a opção "Vencedor permanece" conta como ligada', () =>
  comSorteio(duplaFixa8, async s => {
    const salvo = s.salvo();
    delete salvo.plano.configuracao.vencedorPermanece;
    s.win.ArmazenamentoLocal.setItem(CHAVE_SORTEIO, JSON.stringify(salvo));
    s.win.Fila.carregar();
    const W = s.consulta().quadra[0];
    s.venceu(W);
    assert.ok(s.consulta().quadra.includes(W));
  }));

test('Fila: "Já jogou" marca e desmarca à mão; pular leva o time para o fim', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 10) }, async s => {
    const [a, b] = s.consulta().idsDaFila();
    s.jaJogou(a);
    assert.equal(s.consulta().fase.fila.find(i => i.id === a).jogou, true);
    s.jaJogou(a);
    assert.equal(s.consulta().fase.fila.find(i => i.id === a).jogou, false);
    s.pular(a);
    const fila = s.consulta().idsDaFila();
    assert.equal(fila.at(-1), a);
    assert.equal(fila[0], b);
  }));

test('Fila: quando todos os times da fila já jogaram, as marcações "já jogou" reiniciam (ninguém aparece riscado)', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 10) }, async s => {
    s.consulta().idsDaFila().forEach(id => s.jaJogou(id));
    const fase = s.consulta().fase;
    const todos = fase.fila.every(i => i.jogou), nenhum = fase.fila.every(i => !i.jogou);
    assert.ok(todos || nenhum, 'sem estado misto inesperado');
    assert.equal(s.doc.querySelectorAll('#trackerFila .linha.jogou').length, 0);
  }));

test('Fila: desfazer volta até 30 ações e não reverte a opção "Vencedor permanece"', () =>
  comSorteio(duplaFixa8, async s => {
    for (let i = 0; i < 32; i++) s.venceuLado(i % 2);
    assert.equal(s.consulta().historico.length, 32);
    s.vencedorPermanece(false);
    for (let i = 0; i < 30; i++) s.desfazer();
    assert.equal(s.consulta().historico.length, 2);
    s.desfazer();
    assert.equal(s.consulta().historico.length, 2, 'só as últimas 30 ações');
    assert.equal(s.consulta().vencedorPermanece, false);
  }));

test('Histórico e ranking: cada encerramento vira uma linha; o ranking de vitórias por jogador bate com o histórico', () =>
  comSorteio(duplaFixa8, async s => {
    for (let i = 0; i < 6; i++) s.venceuLado(i % 3 === 0 ? 1 : 0);
    const historico = s.consulta().historico;
    assert.equal(historico.length, 6);
    assert.deepEqual(historico.map(j => j.numero), [1, 2, 3, 4, 5, 6]);
    const ranking = rankingDoHistorico(historico);
    const tela = textosDoCartao(s.janela, 'trackerRanking').join('\n');
    ranking.forEach(linha => assert.ok(tela.includes(linha.nome), linha.nome + ' no ranking'));
    assert.equal(ranking.reduce((t, l) => t + l.vitorias, 0), 12);
  }));
