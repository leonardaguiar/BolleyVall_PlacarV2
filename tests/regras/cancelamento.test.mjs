// Grupo 1 · Cancelamento de partida (F-001): só com 0 x 0; efeitos nos modos fixos/Modelo 1 e no Modelo 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa, rankingDoHistorico } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João'];

async function comSorteio(config, caso) {
  const s = await Sortear.abrir({ semente: 31 });
  try {
    assert.ok((await s.sortear(config)).ok);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}

test('Cancelamento: com um ponto marcado, é recusado e nada muda', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 8) }, async s => {
    const antes = s.salvo();
    s.gravarPlacar(1, 0);
    s.cancelar();
    assert.match(s.janela.alertas.at(-1), /Só é possível cancelar com o placar 0 x 0/);
    assert.deepEqual(s.salvo().estado.historico, antes.estado.historico);
    assert.deepEqual(s.consulta().quadra, antes.estado.fases[0].quadra);
  }));

test('Cancelamento (dupla fixa) com 0 x 0: linha "CANCELADA" no histórico, os dois times para o fim sem "já jogou", ranking igual', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 10) }, async s => {
    s.venceuLado(0);
    const q = s.consulta();
    const rankingAntes = rankingDoHistorico(q.historico);
    const cancelados = q.quadra.slice();
    s.gravarPlacar(0, 0);
    s.cancelar();
    const d = s.consulta();
    const linha = d.historico.at(-1);
    assert.equal(linha.cancelada, true);
    assert.equal(linha.numero, 2);
    assert.deepEqual(d.idsDaFila().slice(-2).sort(), cancelados.slice().sort());
    assert.ok(d.fase.fila.slice(-2).every(item => !item.jogou));
    assert.deepEqual(rankingDoHistorico(d.historico), rankingAntes);
    assert.ok(!cancelados.some(id => d.quadra.includes(id)));
  }));

test('Cancelamento (dupla Modelo 2) com 0 x 0: quem jogava volta às reservas com espera zerada e sem somar jogo', () =>
  comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 9) }, async s => {
    const q = s.consulta();
    const emQuadra = q.nomesNaQuadra().map(chavePessoa);
    const partidasAntes = Object.fromEntries(emQuadra.map(n => [n, q.estado.gestao.stats[n]?.partidas || 0]));
    s.gravarPlacar(0, 0);
    s.cancelar();
    const d = s.consulta();
    assert.equal(d.historico.at(-1).cancelada, true);
    emQuadra.forEach(n => {
      assert.equal(d.estado.gestao.stats[n].partidas, partidasAntes[n], n + ': sem somar jogo');
      if (!d.nomesNaQuadra().map(chavePessoa).includes(n)) assert.equal(d.estado.gestao.stats[n].espera, 0, n + ': espera zerada');
    });
  }));
