// Grupo 3 · F-028: no Modelo 2, a dupla que acabou de perder não volta junta na partida seguinte.
// Cenário relatado: 8 pessoas (Paula F1, Gerson M3, Renata F1, Gabriel M3, Léo M3, Naiara F1, Carol F1, Leidson M3),
// Dupla dinâmica · Modelo 2 sem misto, "Vencedor permanece" marcado; Gabriel, Renata e Leidson ausentes antes do
// Jogo 1; Renata e Gabriel reativados depois do Jogo 1 e Leidson depois do Jogo 2; 13 jogos com vencedor sorteado.
// Antes da correção a fila guardava 2 duplas prontas e só sobravam, para montar a nova, as 2 pessoas que tinham
// acabado de perder (ex.: Naiara + Leidson perderam juntas nos jogos 4, 6 e 8), e a reativação zerava a espera.
// Confere os critérios 4 (espera congelada do ausente), 5 (ausente nunca escolhido), 9 (dupla que perdeu não volta junta
// na partida seguinte nem na próxima vez em que entra) e 13 (vencedor que sai não volta) e o pote na tela (ausente
// visível com a etiqueta AUSENTE).
// Falha se a correção da F-028 for desfeita.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';
import { criarGerador } from '../apoio/aleatorio.mjs';

const PESSOAS = [
  { n: 'Paula', g: 'F', nv: 1 }, { n: 'Gerson', g: 'M', nv: 3 }, { n: 'Renata', g: 'F', nv: 1 }, { n: 'Gabriel', g: 'M', nv: 3 },
  { n: 'Léo', g: 'M', nv: 3 }, { n: 'Naiara', g: 'F', nv: 1 }, { n: 'Carol', g: 'F', nv: 1 }, { n: 'Leidson', g: 'M', nv: 3 }
];
const AUSENTES_NO_INICIO = ['Gabriel', 'Renata', 'Leidson'];
const REATIVAR_APOS = { 1: ['Renata', 'Gabriel'], 2: ['Leidson'] };
const JOGOS = 13;

const chaveTime = nomes => nomes.map(chavePessoa).sort().join('|');
const esperaDe = (q, nome) => q.estado.gestao.stats[chavePessoa(nome)]?.espera ?? 0;

// linhas do pote na tela: [{ nome, ausente }]
function linhasDoPote(s) {
  return [...s.doc.querySelectorAll('#trackerFila .linha')].map(linha => {
    const nome = linha.querySelector('.nome');
    return { nome: nome.firstChild.textContent, ausente: /AUSENTE/.test(nome.textContent), proximo: linha.classList.contains('proximo') };
  });
}

test('F-028 · cenário relatado (8 pessoas, Dupla Modelo 2, 3 ausentes e reativações): a dupla que perdeu nunca volta junta', async () => {
  for (let semente = 1; semente <= 10; semente++) {
    const s = await Sortear.abrir({ semente });
    const sorte = criarGerador(500 + semente);
    try {
      assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: PESSOAS })).ok);
      s.vencedorPermanece(true);

      // ausências antes do Jogo 1: a espera de cada um fica congelada a partir daqui
      const congelada = new Map();
      AUSENTES_NO_INICIO.forEach(nome => {
        s.ausentarPorNome(nome);
        congelada.set(nome, esperaDe(s.consulta(), nome));
      });
      let q = s.consulta();
      assert.equal(q.ativos.length, 5);
      assert.ok(q.nomesNaQuadra().every(n => !q.ausentes.has(chavePessoa(n))), 'semente ' + semente + ': ausente coberto na quadra');
      // o pote mostra os ausentes, com a etiqueta e sem o destaque de "próximo"
      const pote = linhasDoPote(s);
      AUSENTES_NO_INICIO.forEach(nome => {
        const linha = pote.find(l => l.nome === nome);
        assert.ok(linha && linha.ausente && !linha.proximo, 'semente ' + semente + ': ' + nome + ' visível no pote como AUSENTE');
      });
      assert.ok(s.doc.querySelector('#trackerFila').textContent.includes('Pote · quem está há mais tempo sem jogar entra primeiro.'));

      let sequencia = 1;   // partidas seguidas do time do lado vencedor (o vencedor que fica volta para o lado 0)
      const esperandoVoltar = [];   // duplas que perderam e cujas pessoas ainda não voltaram à quadra
      for (let jogo = 1; jogo <= JOGOS; jogo++) {
        q = s.consulta();
        const lado = sorte() < 0.5 ? 0 : 1;
        const vencedor = q.timeDaQuadra(lado).slice(), perdedor = q.timeDaQuadra(1 - lado).slice();
        const seqVencedor = lado === 0 ? sequencia : 1;
        const fica = seqVencedor < 2;
        s.venceuLado(lado);
        const d = s.consulta();
        const rotulo = 'semente ' + semente + ', jogo ' + jogo + ' (' + vencedor.join(' + ') + ' venceu ' + perdedor.join(' + ') + ')';
        assert.ok(!d.fase.bloqueada, rotulo + ': a quadra não trava');
        assert.equal(d.fase.fila.length, 0, rotulo + ': sem times preparados');

        // critério 9: a dupla que perdeu não entra junta na partida seguinte ...
        const partida = d.timeDaQuadra(0).join(' + ') + ' x ' + d.timeDaQuadra(1).join(' + ');
        const chavesDaQuadra = [0, 1].map(l => chaveTime(d.timeDaQuadra(l)));
        assert.ok(!chavesDaQuadra.includes(chaveTime(perdedor)), rotulo + ': a dupla que perdeu voltou junta (' + partida + ')');
        // ... nem na próxima vez em que alguém dela entra (o erro relatado: perde, espera uma partida e volta junta)
        const naQuadra = new Set(d.nomesNaQuadra().map(chavePessoa));
        for (let i = esperandoVoltar.length - 1; i >= 0; i--) {
          const dupla = esperandoVoltar[i];
          if (!dupla.some(n => naQuadra.has(chavePessoa(n)))) continue;
          assert.ok(!chavesDaQuadra.includes(chaveTime(dupla)), rotulo + ': ' + dupla.join(' + ') + ' perdeu e voltou junta (' + partida + ')');
          esperandoVoltar.splice(i, 1);
        }
        esperandoVoltar.push(perdedor);
        // critério 5: ausente nunca entra
        assert.ok(d.nomesNaQuadra().every(n => !d.ausentes.has(chavePessoa(n))), rotulo + ': ausente escolhido');
        // critério 4: a espera de quem está ausente não muda
        congelada.forEach((espera, nome) => assert.equal(esperaDe(d, nome), espera, rotulo + ': espera de ' + nome + ' mudou enquanto ausente'));
        // critério 13: o vencedor que sai não volta quando há 4 pessoas fora dele
        const doVencedor = new Set(vencedor.map(chavePessoa));
        if (!fica && d.ativos.filter(p => !doVencedor.has(chavePessoa(p.n))).length >= 4) {
          assert.ok(d.nomesNaQuadra().every(n => !doVencedor.has(chavePessoa(n))), rotulo + ': pessoa do vencedor voltou');
        }
        sequencia = fica ? seqVencedor + 1 : 1;

        // reativações: a pessoa volta com a espera que tinha ao ser marcada ausente
        (REATIVAR_APOS[jogo] || []).forEach(nome => {
          s.reativarPorNome(nome);
          assert.equal(esperaDe(s.consulta(), nome), congelada.get(nome), 'semente ' + semente + ': ' + nome + ' reativado com outra espera');
          congelada.delete(nome);
        });
      }
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  }
});

// Critério 21: acompanhamento salvo antes da correção (fila com 2 duplas preparadas) e sala antiga recebida pelo
// Sortear da sala: a fila é esvaziada, as pessoas aparecem no pote com a espera que tinham e a competição continua.
test('F-028 · acompanhamento e sala de antes da correção (com times preparados): fila esvaziada, pote completo e o jogo segue', async () => {
  const s = await Sortear.abrir({ semente: 3 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: PESSOAS })).ok);
    s.venceuLado(0);
    // monta o formato antigo: as 4 pessoas de fora viram 2 duplas preparadas na fila
    const antigo = s.salvo();
    const fase = antigo.estado.fases[0], times = antigo.plano.fases[0].times;
    const naQuadra = new Set(fase.quadra.flatMap(id => times[id]).map(chavePessoa));
    const fora = antigo.plano.participantes.map(p => p.n).filter(n => !naQuadra.has(chavePessoa(n)));
    [[fora[0], fora[1]], [fora[2], fora[3]]].forEach(dupla => { times.push(dupla); fase.fila.push({ id: times.length - 1, jogou: false }); });
    s.win.ArmazenamentoLocal.setItem('sorteio-acompanhamento-v1', JSON.stringify(antigo));

    s.win.Fila.carregar();
    assert.equal(s.win.Fila.obterAndamento().estado.fases[0].fila.length, 0, 'fila esvaziada ao abrir');
    const pote = linhasDoPote(s).map(l => l.nome);
    fora.forEach(nome => assert.ok(pote.includes(nome), nome + ' no pote'));
    const historicoAntes = JSON.stringify(antigo.estado.historico), statsAntes = antigo.estado.gestao.stats;
    fora.forEach(nome => assert.equal(esperaDe(s.consulta(), nome), statsAntes[chavePessoa(nome)].espera, nome + ': mesma espera'));

    s.venceuLado(1);
    const d = s.consulta();
    assert.ok(!d.fase.bloqueada);
    assert.equal(d.fase.fila.length, 0);
    assert.equal(d.historico.length, 2);
    assert.equal(JSON.stringify(d.historico.slice(0, 1)), historicoAntes);

    // sala antiga recebida pelo Sortear da sala (organizador)
    s.win.Fila.iniciarCompartilhado(antigo.plano, antigo.estado);
    assert.equal(s.win.Fila.obterSnapshotCompartilhado().estado.fases[0].fila.length, 0, 'fila da sala esvaziada');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
