// Grupo 1 · F-028: Modelo 2 com pote de pessoas e time montado na hora (public/duplas-modelo2.js), chamado direto
// no Node, sem tela. Casos montados à mão (critérios 8 e 14, evitarJuntos, trios com limite de homens) e uma
// simulação rápida das funções puras: 200+ competições de 13 jogos com 8 pessoas em duplas (com e sem as ausências
// do caso relatado) e 200+ competições de trio com 9 pessoas (critérios 10 a 13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { RAIZ } from '../apoio/navegador.mjs';
import { criarGerador } from '../apoio/aleatorio.mjs';

const pastaPublic = process.env.TESTES_PASTA_PUBLIC ? path.resolve(process.env.TESTES_PASTA_PUBLIC) : path.join(RAIZ, 'public');
const DuplasModelo2 = createRequire(import.meta.url)(path.join(pastaPublic, 'duplas-modelo2.js'));

const chave = nome => String(nome).trim().toLocaleLowerCase('pt-BR');
const chaveTime = time => time.map(p => chave(typeof p === 'string' ? p : p.n)).sort().join('|');
const P = (n, g = null) => ({ n, g });
const statsDe = tabela => nome => tabela[chave(nome)] || { espera: 0, partidas: 0 };

// ---------- duplas: funil do parceiro ----------

test('F-028 · etapa 6 antes da 7: entre parceiros empatados, vence o de maior espera, mesmo que já tenha vencido com quem entra (critério 14)', () => {
  // Ana entra primeiro (maior espera). Bia e Caio empatam nas etapas 1 a 5 (inéditas com Ana, mesmo nível,
  // mesmas partidas); Bia espera mais, mas já venceu com Ana.
  const tabela = { ana: { espera: 5, partidas: 1 }, bia: { espera: 3, partidas: 1 }, caio: { espera: 1, partidas: 1 } };
  for (let i = 0; i < 30; i++) {
    const [dupla] = DuplasModelo2.escolherDuplas({
      pessoas: [P('Ana'), P('Bia'), P('Caio')], quantas: 1, estatisticas: statsDe(tabela), vencedoras: ['ana|bia']
    });
    assert.equal(chaveTime(dupla), 'ana|bia');
  }
});

test('F-028 · o parceiro pode ser quem acabou de perder: se é a única dupla inédita, ela é escolhida (critério 8)', () => {
  // Ana (topo do pote) já jogou com Bia; a única dupla inédita é com Luiz, que acabou de perder com Lia.
  const tabela = { ana: { espera: 2, partidas: 1 }, bia: { espera: 1, partidas: 1 }, luiz: { espera: 0, partidas: 2 }, lia: { espera: 0, partidas: 2 } };
  for (let i = 0; i < 30; i++) {
    const entram = DuplasModelo2.proximaPartidaModelo2({
      caso: 'fica', tamanho: 2, ativos: [P('Ana'), P('Bia'), P('Luiz'), P('Lia'), P('Vini'), P('Vera')],
      vencedor: ['Vini', 'Vera'], perdedor: ['Luiz', 'Lia'], estatisticas: statsDe(tabela),
      usadas: ['ana|bia', 'ana|lia', 'lia|luiz', 'vera|vini']
    });
    assert.equal(chaveTime(entram[0]), 'ana|luiz');
  }
});

test('F-028 · evitarJuntos: com 2 perdedores e 2 outros, os perdedores nunca ficam juntos; só com eles, voltam juntos (exceção)', () => {
  const gerador = criarGerador(28);
  for (let i = 0; i < 200; i++) {
    const pessoas = [P('Luiz'), P('Lia'), P('Ana'), P('Bia')];
    const tabela = { luiz: { espera: 0, partidas: 1 }, lia: { espera: 0, partidas: 1 }, ana: { espera: 1, partidas: 0 }, bia: { espera: 1, partidas: 0 } };
    const duplas = DuplasModelo2.escolherDuplas({ pessoas, quantas: 2, estatisticas: statsDe(tabela), evitarJuntos: ['lia|luiz'], aleatorio: gerador });
    assert.equal(duplas.length, 2);
    duplas.forEach(d => assert.notEqual(chaveTime(d), 'lia|luiz'));
  }
  const soOsDois = DuplasModelo2.escolherDuplas({ pessoas: [P('Luiz'), P('Lia')], quantas: 1, evitarJuntos: ['lia|luiz'] });
  assert.equal(chaveTime(soOsDois[0]), 'lia|luiz');
});

// ---------- trios ----------

const homens = trio => trio.filter(p => p.g === 'M').length;

test('F-028 · escolherTrios: limite de homens exato e "até" é obrigatório; o topo que não cabe em nenhum trio é pulado', () => {
  const gerador = criarGerador(7);
  const pessoas = [P('Ana', 'F'), P('Bia', 'F'), P('Cris', 'F'), P('Duda', 'F'), P('Edu', 'M'), P('Fred', 'M'), P('Gui', 'M')];
  for (let i = 0; i < 50; i++) {
    const exato = DuplasModelo2.escolherTrios({ pessoas, quantas: 2, cap: { N: 1, exact: true }, aleatorio: gerador });
    assert.equal(exato.length, 2);
    exato.forEach(t => assert.equal(homens(t), 1, chaveTime(t)));
    const ate = DuplasModelo2.escolherTrios({ pessoas, quantas: 2, cap: { N: 1, exact: false }, aleatorio: gerador });
    assert.equal(ate.length, 2);
    ate.forEach(t => assert.ok(homens(t) <= 1, chaveTime(t)));
  }
  // limite "exatamente 0 homens": Edu tem a maior espera, mas não cabe em nenhum trio; entra o topo entre as mulheres
  const tabela = { edu: { espera: 9, partidas: 0 }, ana: { espera: 3, partidas: 0 } };
  for (let i = 0; i < 30; i++) {
    const [trio] = DuplasModelo2.escolherTrios({ pessoas, quantas: 1, cap: { N: 0, exact: true }, estatisticas: statsDe(tabela), aleatorio: gerador });
    assert.equal(homens(trio), 0);
    assert.equal(trio[0].n, 'Ana', 'o topo do pote (entre quem cabe) abre o trio');
  }
});

test('F-028 · escolherTrios: misto preferido quando ligado; trio inédito preferido', () => {
  const gerador = criarGerador(11);
  const pessoas = [P('Ana', 'F'), P('Bia', 'F'), P('Cris', 'F'), P('Edu', 'M'), P('Fred', 'M'), P('Gui', 'M')];
  for (let i = 0; i < 50; i++) {
    const trios = DuplasModelo2.escolherTrios({ pessoas, quantas: 2, misto: true, aleatorio: gerador });
    assert.equal(trios.length, 2);
    trios.forEach(t => assert.ok(homens(t) >= 1 && homens(t) <= 2, 'trio misto: ' + chaveTime(t)));
  }
  const tabela = { ana: { espera: 5, partidas: 0 } };
  for (let i = 0; i < 30; i++) {
    const [trio] = DuplasModelo2.escolherTrios({
      pessoas: [P('Ana'), P('Bia'), P('Cris'), P('Duda')], quantas: 1, estatisticas: statsDe(tabela),
      usadas: ['ana|bia|cris', 'ana|bia|duda'], aleatorio: gerador
    });
    assert.equal(chaveTime(trio), 'ana|cris|duda');
  }
});

// ---------- simulação rápida das funções puras ----------

const DUPLAS_8 = [P('Paula', 'F'), P('Gerson', 'M'), P('Renata', 'F'), P('Gabriel', 'M'), P('Léo', 'M'), P('Naiara', 'F'), P('Carol', 'F'), P('Leidson', 'M')];
const NIVEIS_8 = { paula: 1, gerson: 3, renata: 1, gabriel: 3, 'léo': 3, naiara: 1, carol: 1, leidson: 3 };
const TRIOS_9 = ['Ana', 'Bia', 'Caio', 'Davi', 'Edu', 'Fabi', 'Gil', 'Hugo', 'Iara'].map(n => P(n));

// Uma competição: sorteio da 1ª partida, ausências antes do Jogo 1 (vaga coberta por quem espera há mais tempo),
// "jogos" partidas com vencedor sorteado e reativações depois de jogos indicados. Confere a cada partida.
function simularCompeticao({ pessoas, tamanho, niveis = {}, jogos = 13, semente, ausenciasAntes = [], reativarApos = {} }) {
  const aleatorio = criarGerador(semente);
  const stats = Object.fromEntries(pessoas.map(p => [chave(p.n), { espera: 0, partidas: 0 }]));
  const ausentes = new Set();
  const usadas = new Set(), vencedoras = new Set();
  const ativos = () => pessoas.filter(p => !ausentes.has(chave(p.n)));
  const estatisticas = nome => stats[chave(nome)];
  const historico = [];          // como o do app: { vencedores, perdedores }
  const esperandoVoltar = [];    // times que perderam e cujas pessoas ainda não voltaram à quadra
  const resumo = { partidas: 0, perdedorJunto: 0, falhas: [] };
  const falhar = texto => resumo.falhas.push('semente ' + semente + ': ' + texto);

  let quadra = (tamanho === 2
    ? DuplasModelo2.escolherDuplas({ pessoas, quantas: 2, niveis, aleatorio })
    : DuplasModelo2.escolherTrios({ pessoas, quantas: 2, aleatorio })).map(t => t.map(p => p.n));
  let sequencia = [1, 1];

  // ausências antes do Jogo 1: quem está em quadra é trocado pela pessoa de fora (todas com espera 0 aqui)
  ausenciasAntes.forEach(nome => ausentes.add(chave(nome)));
  const ocupados = new Set(quadra.flat().map(chave));
  quadra = quadra.map(time => time.map(nome => {
    if (!ausentes.has(chave(nome))) return nome;
    const reserva = ativos().find(p => !ocupados.has(chave(p.n)));
    if (!reserva) return nome;
    ocupados.add(chave(reserva.n));
    return reserva.n;
  }));
  const naQuadra = () => new Set(quadra.flat().map(chave));

  for (let jogo = 1; jogo <= jogos; jogo++) {
    const ladoVencedor = aleatorio() < 0.5 ? 0 : 1;
    const vencedor = quadra[ladoVencedor], perdedor = quadra[1 - ladoVencedor];
    // fim da partida: espera e partidas (ausente fica congelado)
    const em = naQuadra();
    pessoas.forEach(p => {
      const k = chave(p.n);
      if (ausentes.has(k)) return;
      if (em.has(k)) { stats[k].espera = 0; stats[k].partidas += 1; } else stats[k].espera += 1;
    });
    quadra.forEach(t => usadas.add(chaveTime(t)));
    if (tamanho === 2) vencedoras.add(chaveTime(vencedor));
    historico.push({ vencedores: vencedor.slice(), perdedores: perdedor.slice() });
    const seisNoTrio = tamanho === 3 && ativos().length === 6;
    const fica = !seisNoTrio && sequencia[ladoVencedor] < 2;
    const opcoes = {
      ativos: ativos(), tamanho, niveis, estatisticas, usadas: [...usadas], vencedoras: [...vencedoras],
      vencedor, perdedor, caso: fica ? 'fica' : 'sai', aleatorio,
      evitarJuntos: DuplasModelo2.timesPerdedoresSemJogar(historico)
    };
    const entram = DuplasModelo2.proximaPartidaModelo2(opcoes);
    resumo.partidas++;
    if (!entram) { falhar('jogo ' + jogo + ': sem partida seguinte'); break; }
    const nova = fica ? [vencedor, entram[0].map(p => p.n)] : entram.map(t => t.map(p => p.n));

    // times completos, ninguém repetido, nenhum ausente
    const nomes = nova.flat().map(chave);
    if (nova.some(t => t.length !== tamanho)) falhar('jogo ' + jogo + ': time incompleto');
    if (new Set(nomes).size !== nomes.length) falhar('jogo ' + jogo + ': pessoa repetida em ' + JSON.stringify(nova));
    if (nomes.some(n => ausentes.has(n))) falhar('jogo ' + jogo + ': ausente escolhido');
    // critérios 9 a 11: o time que perdeu não volta junto
    // (na partida seguinte e na próxima vez em que alguém do time entra)
    const chavesNovas = nova.map(chaveTime);
    if (chavesNovas.includes(chaveTime(perdedor))) { resumo.perdedorJunto++; falhar('jogo ' + jogo + ': ' + perdedor.join(' + ') + ' perdeu e voltou junto'); }
    const entraram = new Set(nomes);
    for (let i = esperandoVoltar.length - 1; i >= 0; i--) {
      if (!esperandoVoltar[i].some(n => entraram.has(chave(n)))) continue;
      if (chavesNovas.includes(chaveTime(esperandoVoltar[i]))) { resumo.perdedorJunto++; falhar('jogo ' + jogo + ': ' + esperandoVoltar[i].join(' + ') + ' voltou junto na próxima entrada'); }
      esperandoVoltar.splice(i, 1);
    }
    esperandoVoltar.push(perdedor);
    // critério 13 (F-018): o vencedor que sai não volta se havia gente fora dele para os dois times
    const doVencedor = new Set(vencedor.map(chave));
    if (!fica && ativos().filter(p => !doVencedor.has(chave(p.n))).length >= 2 * tamanho && nomes.some(n => doVencedor.has(n))) {
      falhar('jogo ' + jogo + ': pessoa do vencedor ' + vencedor.join(' + ') + ' voltou');
    }
    // critério 12 (time que entra contra o vencedor que fica): time repetido só sem alternativa inédita
    // para quem entrou primeiro (topo do pote; empates: qualquer um deles)
    if (fica && usadas.has(chaveTime(nova[1]))) {
      const pote = ativos().filter(p => !doVencedor.has(chave(p.n)));
      const maiorEspera = Math.max(...pote.map(p => stats[chave(p.n)].espera));
      const topo = pote.filter(p => stats[chave(p.n)].espera === maiorEspera);
      const menosPartidas = Math.min(...topo.map(p => stats[chave(p.n)].partidas));
      const primeiros = topo.filter(p => stats[chave(p.n)].partidas === menosPartidas).map(p => chave(p.n));
      const time = nova[1].map(chave);
      const havia = primeiros.filter(k => time.includes(k)).every(k => {
        const outros = pote.filter(p => chave(p.n) !== k);
        const combinacoes = tamanho === 2 ? outros.map(p => [p])
          : outros.flatMap((p, i) => outros.slice(i + 1).map(q => [p, q]));
        return combinacoes.some(c => !usadas.has(chaveTime([k, ...c.map(p => p.n)])));
      });
      if (havia) falhar('jogo ' + jogo + ': time repetido ' + nova[1].join(' + ') + ' com alternativa inédita');
    }

    sequencia = fica ? [sequencia[ladoVencedor] + 1, 1] : [1, 1];
    quadra = nova;
    (reativarApos[jogo] || []).forEach(nome => ausentes.delete(chave(nome)));   // volta com a espera congelada
  }
  return resumo;
}

function rodarVarias(config, quantas, sementeBase) {
  const total = { partidas: 0, perdedorJunto: 0, falhas: [] };
  for (let i = 0; i < quantas; i++) {
    const r = simularCompeticao({ ...config, semente: sementeBase + i });
    total.partidas += r.partidas; total.perdedorJunto += r.perdedorJunto; total.falhas.push(...r.falhas);
  }
  return total;
}

test('F-028 · simulação: 250 competições de duplas com 8 pessoas, sem ausências: o time que perdeu nunca volta junto (critérios 10, 12 e 13)', () => {
  const r = rodarVarias({ pessoas: DUPLAS_8, tamanho: 2, niveis: NIVEIS_8 }, 250, 1000);
  assert.equal(r.partidas, 250 * 13);
  assert.deepEqual(r.falhas.slice(0, 5), []);
  assert.equal(r.perdedorJunto, 0);
});

test('F-028 · simulação: 250 competições de duplas com as ausências do caso relatado: o time que perdeu nunca volta junto', () => {
  const r = rodarVarias({
    pessoas: DUPLAS_8, tamanho: 2, niveis: NIVEIS_8,
    ausenciasAntes: ['Gabriel', 'Renata', 'Leidson'], reativarApos: { 1: ['Renata', 'Gabriel'], 2: ['Leidson'] }
  }, 250, 5000);
  assert.equal(r.partidas, 250 * 13);
  assert.deepEqual(r.falhas.slice(0, 5), []);
  assert.equal(r.perdedorJunto, 0);
});

test('F-028 · simulação: 250 competições de trio Modelo 2 com 9 pessoas: o trio que perdeu nunca volta inteiro (critério 11)', () => {
  const r = rodarVarias({ pessoas: TRIOS_9, tamanho: 3 }, 250, 9000);
  assert.equal(r.partidas, 250 * 13);
  assert.deepEqual(r.falhas.slice(0, 5), []);
  assert.equal(r.perdedorJunto, 0);
});
