// Grupo 1 · Sorteio (public/sortear.js, public/fila.js, public/duplas-modelo2.js): lista de nomes, recusas,
// rodadas e cada modo, com casos montados à mão.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { assinatura, chavePessoa } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João', 'Kika', 'Léo'];
const pessoas = n => NOMES.slice(0, n);
const muitas = n => Array.from({ length: n }, (_, i) => 'P' + (i + 1));

// abre o Sortear, roda o caso e fecha; falha se houver erro no console
async function comSortear(caso, semente = 11) {
  const s = await Sortear.abrir({ semente });
  try {
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}

const timesSemPessoaEmComum = (a, b) => !a.some(n => b.map(chavePessoa).includes(chavePessoa(n)));

test('Sorteio: nomes colados separados por vírgula, ponto e vírgula ou quebra de linha; repetidos ignorados sem diferenciar maiúsculas', () =>
  comSortear(async s => {
    s.colarNomes('Ana, Bia; Caio\nDuda;ANA,  bia ');
    assert.deepEqual(s.pessoasDaLista(), ['Ana', 'Bia', 'Caio', 'Duda']);
    assert.match(s.el('playerMsg').textContent, /Já estavam na lista \(ignorados\): ANA, bia/);
    s.incluirPessoa('caio');
    assert.deepEqual(s.pessoasDaLista(), ['Ana', 'Bia', 'Caio', 'Duda']);
  }));

test('Sorteio: recusa quando não há gente para dois times completos (duplas e trios)', () =>
  comSortear(async s => {
    let r = await s.sortear({ modo: 'dupla-fixa', pessoas: pessoas(3) });
    assert.equal(r.erro, 'Informe pelo menos 4 jogadores para sortear duplas.');
    r = await s.sortear({ modo: 'trio-fixo', pessoas: pessoas(5) });
    assert.match(r.erro, /pelo menos 6 jogadores/);
    assert.equal(s.salvo(), null);
  }));

test('Sorteio misto: recusa sem ao menos uma pessoa de cada grupo', () =>
  comSortear(async s => {
    const r = await s.sortear({ modo: 'dupla-fixa', misto: true, pessoas: pessoas(4).map(n => ({ n, g: 'M' })) });
    assert.match(r.erro, /^No sorteio misto, informe homens e mulheres/);
    assert.equal(s.salvo(), null);
  }));

for (const rodadas of ['', 0]) {
  test('Sorteio: rodadas ' + (rodadas === '' ? 'vazio' : '0') + ' = sem rodadas (uma fase, com fila)', () =>
    comSortear(async s => {
      const r = await s.sortear({ modo: 'dupla-fixa', pessoas: pessoas(6), rodadas });
      assert.ok(r.ok, r.erro);
      const salvo = s.salvo();
      assert.equal(salvo.plano.fases.length, 1);
      assert.equal(salvo.plano.fases[0].modo, 'fila');
    }));
}

for (const rodadas of [1, 30]) {
  test('Sorteio: ' + rodadas + ' rodada(s) aceitas, uma fase por rodada', () =>
    comSortear(async s => {
      const r = await s.sortear({ modo: 'dupla-fixa', pessoas: pessoas(4), rodadas });
      assert.ok(r.ok, r.erro);
      assert.equal(s.salvo().plano.fases.length, rodadas);
    }));
}

test('Sorteio: 31 rodadas são recusadas', () =>
  comSortear(async s => {
    const r = await s.sortear({ modo: 'dupla-fixa', pessoas: pessoas(4), rodadas: 31 });
    assert.equal(r.erro, 'Rodadas: informe um número de 1 a 30 (ou deixe vazio).');
  }));

test('Dupla fixa sem rodadas, 7 pessoas: Jogo 1 com dois times, os outros na fila e 1 pessoa de reserva', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: pessoas(7) })).ok);
    const q = s.consulta();
    assert.equal(q.quadra.length, 2);
    const nosTimes = [...q.quadra, ...q.idsDaFila()].flatMap(id => q.times[id]);
    assert.equal(new Set(nosTimes.map(chavePessoa)).size, nosTimes.length, 'cada pessoa num só time');
    assert.ok(q.times.every(t => t.length <= 2));
    assert.equal(q.historico.length, 0);
  }));

test('Trio fixo com 3 rodadas: times refeitos a cada rodada, cada um com todas as pessoas uma vez', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'trio-fixo', pessoas: pessoas(9), rodadas: 3 })).ok);
    const fases = s.salvo().plano.fases;
    assert.equal(fases.length, 3);
    fases.forEach(fase => {
      const nomes = fase.times.flat();
      assert.equal(new Set(nomes).size, nomes.length);
      assert.equal(nomes.length, 9);
    });
  }));

test('Dupla dinâmica Modelo 1 com 4 rodadas, 8 pessoas: ninguém repetido na mesma partida', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'dupla-dinamica', pessoas: pessoas(8), rodadas: 4 })).ok);
    const salvo = s.salvo();
    assert.equal(salvo.plano.fases.length, 4);
    salvo.plano.fases.forEach(fase => {
      const nomes = fase.times.flat();
      assert.equal(new Set(nomes).size, nomes.length);
    });
  }));

test('Dupla dinâmica Modelo 1 sem rodadas, 5 pessoas: ninguém nos dois lados da partida', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'dupla-dinamica', pessoas: pessoas(5) })).ok);
    const q = s.consulta();
    assert.ok(timesSemPessoaEmComum(q.timeDaQuadra(0), q.timeDaQuadra(1)));
  }));

test('Trio rotativo Modelo 1, 9 pessoas: plano com os 84 trios possíveis, uma vez cada; dois primeiros sem ninguém em comum; fila mostrada de 20 em 20', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'trio-rotativo', pessoas: pessoas(9) })).ok);
    const q = s.consulta();
    assert.equal(q.dados.rotativo.modo, 'completo');
    assert.equal(q.times.length, 9 * 8 * 7 / 6);
    assert.equal(new Set(q.times.map(assinatura)).size, 84);
    assert.ok(timesSemPessoaEmComum(q.timeDaQuadra(0), q.timeDaQuadra(1)));
    assert.equal(q.fase.fila.length, 82, 'a fila salva tem todos os outros trios');
    // a tela mostra 20 trios e o aviso para carregar os próximos ao rolar
    assert.equal(s.doc.querySelectorAll('#trackerFila .linha').length, 20);
    assert.match(s.el('trackerFila').textContent, /Role até o fim para carregar os próximos trios./);
  }));

test('Trio rotativo Modelo 1, 8 pessoas (não divisível por 3): dois trios iniciais e o resto reserva', () =>
  comSortear(async s => {
    assert.ok((await s.sortear({ modo: 'trio-rotativo', pessoas: pessoas(8) })).ok);
    const q = s.consulta();
    assert.equal(q.dados.rotativo.modo, 'reservas');
    assert.equal(q.quadra.length, 2);
    assert.ok(timesSemPessoaEmComum(q.timeDaQuadra(0), q.timeDaQuadra(1)));
    assert.ok(q.quadra.every(id => q.times[id].length === 3));
  }));

test('Trio rotativo Modelo 1, 24 pessoas: acima de 2.000 trios é recusado', () =>
  comSortear(async s => {
    const r = await s.sortear({ modo: 'trio-rotativo', pessoas: muitas(24) });
    assert.match(r.erro, /^Este sorteio teria 2\.024 combinações de trio\. O limite para gerar a fila completa é 2\.000\./);
    assert.equal(s.salvo(), null);
  }));

test('Trio Modelo 2, 24 pessoas: acima de 2.000 composições é recusado', () =>
  comSortear(async s => {
    const r = await s.sortear({ modo: 'trio-modelo2', pessoas: muitas(24) });
    assert.match(r.erro, /^Este formato permite até 2\.000 composições possíveis/);
  }));

for (const [modo, n] of [['dupla-modelo2', 9], ['trio-modelo2', 10]]) {
  test((modo === 'trio-modelo2' ? 'Trio' : 'Dupla') + ' Modelo 2, ' + n + ' pessoas: nenhum time preparado (F-028); troca de formato vale a partir da próxima partida', () =>
    comSortear(async s => {
      assert.ok((await s.sortear({ modo, pessoas: pessoas(n) })).ok);
      let q = s.consulta();
      const tamanho = q.plano.tamanho;
      assert.equal(q.fase.fila.length, 0);
      const quadraAntes = q.quadra;
      s.trocarFormato();
      q = s.consulta();
      assert.deepEqual(q.quadra, quadraAntes, 'a partida atual continua');
      assert.ok(q.quadra.every(id => q.times[id].length === tamanho));
      s.venceuLado(0);
      q = s.consulta();
      const novo = tamanho === 2 ? 3 : 2;
      assert.ok(q.quadra.every(id => q.times[id].length === novo), 'a próxima partida já no formato novo');
      assert.equal(q.fase.fila.length, 0);
    }));
}
