// Grupo 1 · F-030: bateria de distorções do Modelo 2 (tests/apoio/bateria-modelo2.mjs) e a regra
// "dupla que jogou junto menos vezes" (public/duplas-modelo2.js, etapa 2 do funil do parceiro).
//
// A bateria simula 200 competições de 20 jogos em cada combinação (D1–D17, T1–T9, A1–A6), mostra a tabela no
// resultado do npm test e reprova quando uma medida passa do limite:
//  - limites fixos: trava 0 %, limite de homens no trio 100 %, ausente fora da quadra 100 %;
//  - linha de base (tests/apoio/linha-de-base-modelo2.json, gravada com o código de antes da F-030): nenhuma medida
//    pode piorar mais de 5 pontos percentuais (porcentagens) ou 0,5 jogo (medidas em jogos).
// As distorções já conhecidas aparecem como TODO (não reprovam) e conferem a meta "corrigido" de cada uma.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { RAIZ } from '../apoio/navegador.mjs';
import { VOLUME, LINHAS, rodarBateria, tabela, carregarModulo, lerLinhaDeBase } from '../apoio/bateria-modelo2.mjs';

const pastaPublic = process.env.TESTES_PASTA_PUBLIC ? path.resolve(process.env.TESTES_PASTA_PUBLIC) : path.join(RAIZ, 'public');
const DuplasModelo2 = carregarModulo(pastaPublic);

const MARGEM_PCT = 5;      // pontos percentuais
const MARGEM_JOGOS = 0.5;  // jogos
const IGUAL = 1e-9;        // tolerância de arredondamento

// ---------- falhas conhecidas (regra 21 dos requisitos) ----------
// Cada uma: linha + medida + meta "corrigido". Só dispensa o limite fixo (ou a meta) daquela medida; a comparação
// com a linha de base continua valendo para a linha inteira. Quando a correção for feita, retire a entrada.
const FALHAS_CONHECIDAS = [
  ...['D4', 'D9-desl', 'D10'].map(id => ({
    id, medida: 'difNivel', meta: 'diferença média de jogos entre nível 1 e nível 3 ≤ 1 jogo',
    confere: m => Math.abs(m.difNivel) <= 1,
    frase: 'Falha conhecida (distorção 1, F-030): nível em minoria joga muito mais com misto desligado ('
      + id + '): a etapa "nível na dupla" vem antes de "menos partidas", e a pessoa de nível diferente vira parceira preferida.'
  })),
  ...['D5', 'D8', 'D9-lig', 'A3'].map(id => ({
    id, medida: 'misto', meta: 'misto respeitado = 100 %',
    confere: m => m.misto >= 100 - IGUAL,
    frase: 'Falha conhecida (distorção 2, F-030): misto ligado com exatamente 2 pessoas de um gênero (' + id
      + '): "vencedor que sai não volta" (F-018) tem prioridade, e parte das duplas sai sem misto.'
  })),
  {
    id: 'D12', medida: 'trava', meta: 'trava = 0 %',
    confere: m => m.trava === 0,
    frase: 'Falha conhecida (F-017): misto ligado com só 1 pessoa de um gênero (D12): a fila trava.'
  }
];
const falhaConhecida = (id, medida) => FALHAS_CONHECIDAS.find(f => f.id === id && f.medida === medida);

// critério 15: nas duplas com 5 e 6 pessoas a troca de regra só pode melhorar ou manter a repetição (sem margem)
const LINHAS_DO_CRITERIO_15 = LINHAS.filter(l => /^(D1|D2|D3|D4|D5|D12|D13)$/.test(l.base)).map(l => l.id);
// Exceção ao critério 15, decidida pelo usuário em 19/12/2026: na D5 (6 pessoas, 2 mulheres e 4 homens, misto
// ligado) vale a margem normal (5 p.p. / 0,5 jogo) em vez de "nenhuma piora". Motivo: a piora medida (11,5 % → 13 %)
// é variação de amostra (com 2.000 competições em outras sementes a D5 melhora: 12,95 % → 10,95 %).
const EXCECOES_DO_CRITERIO_15 = ['D5'];
const semMargemNoExcesso2 = id => LINHAS_DO_CRITERIO_15.includes(id) && !EXCECOES_DO_CRITERIO_15.includes(id);

// ---------- rodar a bateria (uma vez) ----------
const base = lerLinhaDeBase();
const inicio = Date.now();
const resultado = rodarBateria(DuplasModelo2);
const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
const medidasDe = id => resultado.find(r => r.linha.id === id).medidas;

const texto = valor => (valor === null || valor === undefined ? '—' : String(Math.round(valor * 100) / 100));

// limites de uma linha: [{ medida, valor, limite, ok }]
function conferirLinha(linha, m, b) {
  const itens = [];
  const fixo = (medida, valor, alvo, descricao) => {
    if (valor === null || falhaConhecida(linha.id, medida)) return;
    itens.push({ medida, valor, limite: descricao, ok: Math.abs(valor - alvo) <= IGUAL });
  };
  fixo('trava', m.trava, 0, '= 0 % (limite fixo)');
  if (linha.cap) fixo('limite', m.limite, 100, '= 100 % (limite fixo)');
  if (linha.ausencia) fixo('ausenteFora', m.ausenteFora, 100, '= 100 % (limite fixo)');

  // linha de base: "pior" é maior, exceto no misto (menor). Diferenças entre grupos: pelo tamanho (|valor|).
  const relativo = (medida, margem, { menorEhPior = false, absoluto = false, nota = '' } = {}) => {
    let valor = m[medida], anterior = b[medida];
    if (valor === null || anterior === null || anterior === undefined) return;
    if (absoluto) { valor = Math.abs(valor); anterior = Math.abs(anterior); }
    const limite = menorEhPior ? anterior - margem : anterior + margem;
    const ok = menorEhPior ? valor >= limite - IGUAL : valor <= limite + IGUAL;
    const unidade = margem === MARGEM_JOGOS ? ' jogo' : ' p.p.';
    itens.push({
      medida: absoluto ? '|' + medida + '|' : medida, valor,
      limite: (menorEhPior ? '≥ ' : '≤ ') + texto(limite) + ' (linha de base ' + texto(anterior) + (margem ? (menorEhPior ? ' − ' : ' + ') + margem + unidade : ', sem margem') + ')' + nota,
      ok
    });
  };
  relativo('trava', MARGEM_PCT);
  relativo('excesso2', semMargemNoExcesso2(linha.id) ? 0 : MARGEM_PCT,
    { nota: EXCECOES_DO_CRITERIO_15.includes(linha.id) ? ' · exceção ao critério 15 (decisão do usuário, 19/12/2026)' : '' });
  relativo('misto', MARGEM_PCT, { menorEhPior: true });
  relativo('excessoMedio', MARGEM_JOGOS);
  relativo('difJogos', MARGEM_JOGOS);
  relativo('difNivel', MARGEM_JOGOS, { absoluto: true });
  relativo('difGenero', MARGEM_JOGOS, { absoluto: true });
  relativo('retorno', MARGEM_JOGOS);
  return itens;
}

const situacoes = {};
const conferencias = resultado.map(({ linha, medidas }) => {
  const itens = conferirLinha(linha, medidas, base.linhas[linha.id] || {});
  const falhas = itens.filter(i => !i.ok);
  const todos = FALHAS_CONHECIDAS.filter(f => f.id === linha.id);
  situacoes[linha.id] = falhas.length ? 'FALHA: ' + falhas.map(f => f.medida).join(', ')
    : todos.length ? 'TODO: ' + todos.map(f => f.medida).join(', ') : 'ok';
  if (EXCECOES_DO_CRITERIO_15.includes(linha.id)) situacoes[linha.id] += ' (exceção crit. 15: margem 5 p.p.)';
  return { linha, itens, falhas };
});

console.log('\n' + tabela(resultado, situacoes) + '\n(bateria: ' + segundos + ' s)\n');

// ---------- testes ----------

test('F-030 · bateria: volume e linhas iguais aos da linha de base (senão, grave a linha de base de novo)', () => {
  assert.deepEqual(base.volume, VOLUME, 'o volume da bateria mudou: grave a linha de base de novo com o código de antes da F-030 '
    + '(comando em tests/apoio/bateria-modelo2.mjs)');
  const faltando = LINHAS.filter(l => !base.linhas[l.id]).map(l => l.id);
  assert.deepEqual(faltando, [], 'linhas sem linha de base: ' + faltando.join(', '));
  LINHAS.forEach(l => assert.equal(base.linhas[l.id].sementeBase, l.sementeBase, l.id + ': semente diferente da linha de base'));
});

for (const { linha, itens, falhas } of conferencias) {
  test('F-030 · bateria ' + linha.id + ': medidas dentro dos limites', () => {
    if (!falhas.length) return;
    throw new Error('Combinação ' + linha.id + ' (sementes ' + (linha.sementeBase + 1) + ' a ' + (linha.sementeBase + VOLUME.competicoes) + '):\n'
      + falhas.map(f => '  ' + f.medida + ': obtido ' + texto(f.valor) + ', limite ' + f.limite).join('\n'));
  });
}

for (const falha of FALHAS_CONHECIDAS) {
  test(falha.frase, { todo: 'falha conhecida (' + falha.id + ' · ' + falha.medida + '); meta: ' + falha.meta }, () => {
    const valor = medidasDe(falha.id)[falha.medida];
    assert.ok(falha.confere(medidasDe(falha.id)), falha.id + ' · ' + falha.medida + ': obtido ' + texto(valor) + '; meta: ' + falha.meta);
  });
}

test('F-030 · critério 15: nas duplas com 5 e 6 pessoas a repetição (excesso ≥ 2) não piora e melhora em pelo menos uma '
  + '(exceção: ' + EXCECOES_DO_CRITERIO_15.join(', ') + ', com margem de 5 p.p., decisão do usuário de 19/12/2026)', () => {
  const comparaveis = LINHAS_DO_CRITERIO_15.filter(id => medidasDe(id).excesso2 !== null);
  // linhas da exceção: margem normal
  const excecoesPiores = comparaveis.filter(id => EXCECOES_DO_CRITERIO_15.includes(id)
    && medidasDe(id).excesso2 > base.linhas[id].excesso2 + MARGEM_PCT + IGUAL);
  assert.deepEqual(excecoesPiores, [], 'exceção passou da margem de 5 p.p.: ' + excecoesPiores.join(', '));
  const piores = comparaveis.filter(id => semMargemNoExcesso2(id) && medidasDe(id).excesso2 > base.linhas[id].excesso2 + IGUAL);
  assert.deepEqual(piores, [], 'pioraram: ' + piores.map(id => id + ' ' + texto(base.linhas[id].excesso2) + ' → ' + texto(medidasDe(id).excesso2)).join(', '));
  const melhores = comparaveis.filter(id => medidasDe(id).excesso2 < base.linhas[id].excesso2 - IGUAL);
  assert.ok(melhores.length >= 1, 'nenhuma linha melhorou (' + comparaveis.join(', ') + ')');
});

test('F-030 · critério 16: nenhuma combinação de dupla que tinha trava 0 % na linha de base passa a travar', () => {
  const travaram = LINHAS.filter(l => l.tamanho === 2 && base.linhas[l.id].trava === 0 && medidasDe(l.id).trava !== 0).map(l => l.id);
  assert.deepEqual(travaram, []);
});

test('F-030 · critério 17: com a mesma semente, os trios montados são os mesmos de antes (impressão digital igual à da linha de base)', () => {
  const trios = LINHAS.filter(l => l.tamanho === 3);
  const diferentes = trios.filter(l => medidasDe(l.id).digital !== base.linhas[l.id].digital).map(l => l.id);
  assert.deepEqual(diferentes, [], 'trios diferentes da linha de base');
});

// ---------- casos montados à mão: a regra nova ----------
const P = (n, g = null) => ({ n, g });
const chaveTime = time => time.map(p => DuplasModelo2.chavePessoa(p.n)).sort().join('|');
const statsDe = tabelaDeStats => nome => tabelaDeStats[DuplasModelo2.chavePessoa(nome)] || { espera: 0, partidas: 0 };
// Ana é o topo do pote (maior espera); os candidatos empatam em nível, partidas e espera, salvo onde dito
const parceiroDeAna = (opcoes, candidatos = [P('Bia'), P('Caio'), P('Davi')], stats = {}) => {
  const [dupla] = DuplasModelo2.escolherDuplas({
    pessoas: [P('Ana', opcoes.generoAna || null), ...candidatos], quantas: 1,
    estatisticas: statsDe({ ana: { espera: 9, partidas: 0 }, ...stats }), ...opcoes
  });
  return chaveTime(dupla);
};

test('F-030 · critério 12: se ainda há parceiro com quem o topo nunca jogou, ele é o escolhido', () => {
  // Bia espera mais (ganharia na etapa 6), mas já jogou com Ana; Caio e Davi são inéditos
  for (let i = 0; i < 30; i++) {
    const escolhida = parceiroDeAna({ usadas: ['ana|bia'] }, undefined, { bia: { espera: 5, partidas: 0 } });
    assert.ok(['ana|caio', 'ana|davi'].includes(escolhida), escolhida);
  }
});

test('F-030 · critério 13: sem parceiro inédito, fica o que jogou junto menos vezes (A 2× com B, 1× com C → C)', () => {
  for (let i = 0; i < 30; i++) {
    assert.equal(parceiroDeAna({ usadas: ['ana|bia', 'ana|caio', 'ana|bia'] }, [P('Bia'), P('Caio')]), 'ana|caio');
    // três candidatos: 3×, 1× e 2× → o de 1×; o vencedor que já venceu (etapa 7) não muda isso
    assert.equal(parceiroDeAna({ usadas: ['ana|bia', 'ana|bia', 'ana|bia', 'ana|caio', 'ana|davi', 'ana|davi'], vencedoras: ['ana|caio'] }), 'ana|caio');
  }
});

test('F-030 · empate na contagem: todos os empatados seguem para as próximas etapas (aqui, a espera decide)', () => {
  for (let i = 0; i < 30; i++) {
    const escolhida = parceiroDeAna({ usadas: ['ana|bia', 'ana|caio', 'ana|davi', 'ana|davi'] }, undefined, { caio: { espera: 4, partidas: 0 } });
    assert.equal(escolhida, 'ana|caio');
  }
});

test('F-030 · a regra nova não passa na frente do misto nem do "não refazer a dupla que acabou de perder"', () => {
  for (let i = 0; i < 30; i++) {
    // misto ligado: Bia (mesmo gênero, nunca jogou com Ana) não serve; entre os homens, o de menor contagem
    const mista = parceiroDeAna({ misto: true, generoAna: 'F', usadas: ['ana|caio', 'ana|caio', 'ana|davi'] },
      [P('Bia', 'F'), P('Caio', 'M'), P('Davi', 'M')]);
    assert.equal(mista, 'ana|davi');
    // Ana e Bia acabaram de perder juntas (evitarJuntos): mesmo inédita na contagem, a dupla não volta se houver outra
    assert.equal(parceiroDeAna({ evitarJuntos: ['ana|bia'], usadas: ['ana|caio', 'ana|caio', 'ana|caio'] }, [P('Bia'), P('Caio')]), 'ana|caio');
  }
});

test('F-030 · lista antiga (cada dupla uma vez) e "usadas" como Set continuam funcionando (cada dupla conta 1)', () => {
  for (let i = 0; i < 30; i++) {
    assert.equal(parceiroDeAna({ usadas: new Set(['ana|bia', 'ana|davi']) }), 'ana|caio');
    assert.equal(parceiroDeAna({ usadas: ['ana|bia', 'ana|davi'] }), 'ana|caio');
  }
});

test('F-030 · registrarEntradaModelo2: na dupla, uma chave por entrada; no trio, só se ainda não estiver na lista', () => {
  const dupla = { tamanho: 2, usadas: ['ana|bia'] };
  DuplasModelo2.registrarEntradaModelo2(dupla, ['Bia', 'Ana']);
  DuplasModelo2.registrarEntradaModelo2(dupla, [P('Caio'), P('Ana')]);
  assert.deepEqual(dupla.usadas, ['ana|bia', 'ana|bia', 'ana|caio']);
  const trio = { tamanho: 3, usadas: ['ana|bia|caio'] };
  DuplasModelo2.registrarEntradaModelo2(trio, ['Caio', 'Bia', 'Ana']);
  DuplasModelo2.registrarEntradaModelo2(trio, ['Davi', 'Bia', 'Ana']);
  assert.deepEqual(trio.usadas, ['ana|bia|caio', 'ana|bia|davi']);
});
