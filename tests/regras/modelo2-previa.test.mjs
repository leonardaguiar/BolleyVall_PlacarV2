// Grupo 1 · F-029: prévia "Próximos times · prévia" do Modelo 2 (public/duplas-modelo2.js: entradaDaPreviaModelo2 e
// previaModelo2; public/fila.js: Fila.previaModelo2 e a tela da fila). Confere os critérios 16 a 19 da F-028
// (deixados para a F-029) e a parte de prévia dos critérios 1 e 5:
//  - F-033: um bloco para cada time que pode vencer, com até 3 possibilidades (tudo o que entra naquele resultado),
//    a chance dentro do resultado e o aviso de prévia;
//  - mesma entrada -> mesma prévia (outro "aparelho" = outra cópia do módulo, sem cache), placar não muda a prévia;
//  - muda com fim de partida, ausência, reativação e pessoa adicionada;
//  - ausente nunca aparece;
//  - nada é gravado (estado, Desfazer, link);
//  - cada possibilidade é uma das que a montagem real pode gerar naquele mesmo resultado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { RAIZ, esperarAte } from '../apoio/navegador.mjs';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';
import { criarGerador } from '../apoio/aleatorio.mjs';
import { ID_SALA, TOKEN } from '../apoio/sala-organizador.mjs';

const pastaPublic = process.env.TESTES_PASTA_PUBLIC ? path.resolve(process.env.TESTES_PASTA_PUBLIC) : path.join(RAIZ, 'public');
const arquivoDoModulo = path.join(pastaPublic, 'duplas-modelo2.js');
const exigir = createRequire(import.meta.url);

// cópia nova do módulo (sem o cache da prévia), como num outro aparelho
function moduloNovo() {
  delete exigir.cache[exigir.resolve(arquivoDoModulo)];
  return exigir(arquivoDoModulo);
}
const DuplasModelo2 = moduloNovo();

const OITO = [
  { n: 'Paula', g: 'F', nv: 1 }, { n: 'Gerson', g: 'M', nv: 3 }, { n: 'Renata', g: 'F', nv: 1 }, { n: 'Gabriel', g: 'M', nv: 3 },
  { n: 'Léo', g: 'M', nv: 3 }, { n: 'Naiara', g: 'F', nv: 1 }, { n: 'Carol', g: 'F', nv: 1 }, { n: 'Leidson', g: 'M', nv: 3 }
];
const DOZE = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João', 'Kauã', 'Lia']
  .map((n, i) => ({ n, g: i % 2 ? 'M' : 'F', nv: (i % 3) + 1 }));

const chaveTime = nomes => nomes.map(chavePessoa).sort().join('|');
const previaNoNode = (salvo, modulo = DuplasModelo2) => modulo.previaModelo2(modulo.entradaDaPreviaModelo2(salvo.plano, salvo.estado, null));
const textoDaFila = s => s.el('trackerFila').textContent;
// blocos da prévia numa caixa da tela, na mesma forma de blocosDaPrevia: [{ titulo, linhas }]
const blocosNaCaixa = caixa => [...caixa.querySelectorAll('.previa-bloco')].map(bloco => ({
  titulo: bloco.querySelector('.previa-titulo').textContent,
  linhas: [...bloco.querySelectorAll('.previa-linha')].map(linha => linha.textContent)
}));
const blocosNaTela = s => blocosNaCaixa(s.el('trackerFila'));
const linhasNaTela = s => blocosNaTela(s).flatMap(bloco => bloco.linhas);
// uma possibilidade sem depender da ordem dos times nem das pessoas
const chavePossibilidade = times => times.map(chaveTime).sort().join(' x ');
// todos os nomes em "quem entra" (os títulos ficam de fora)
const nomesQueEntram = previa => previa.resultados.flatMap(r => r.possibilidades.flatMap(p => p.times.flat()));

// Confere a forma da prévia, sem tela (vale para qualquer entrada com pelo menos um resultado possível)
function conferirForma(previa, entrada, rotulo) {
  const ausentes = new Set(entrada.ausentes);
  assert.equal(previa.resultados.length, 2, rotulo + ': um bloco por time em quadra');
  assert.deepEqual(previa.resultados.map(r => r.vencedor), entrada.quadraAntes, rotulo + ': vencedores na ordem da quadra');
  previa.resultados.forEach(({ possibilidades, temOutras }) => {
    assert.ok(possibilidades.length <= 3, rotulo + ': até 3 possibilidades');
    if (temOutras) assert.equal(possibilidades.length, 3, rotulo + ': "outras" só com mais de 3');
    const chaves = possibilidades.map(p => chavePossibilidade(p.times));
    assert.equal(new Set(chaves).size, chaves.length, rotulo + ': possibilidade repetida');
    const soma = possibilidades.reduce((total, p) => total + p.chance, 0);
    assert.ok(soma <= 100 && (!temOutras || soma < 100), rotulo + ': soma das chances do resultado: ' + soma);
    possibilidades.forEach(({ times, chance }, i) => {
      assert.ok(chance > 0, rotulo + ': chance maior que 0');
      assert.ok(i === 0 || chance <= possibilidades[i - 1].chance, rotulo + ': da mais provável para a menos provável');
      times.forEach(time => assert.equal(time.length, previa.tamanho, rotulo + ': tamanho do time'));
      const pessoas = times.flat().map(chavePessoa);
      assert.equal(new Set(pessoas).size, pessoas.length, rotulo + ': pessoa repetida entre os que entram');
      pessoas.forEach(pessoa => assert.ok(!ausentes.has(pessoa), rotulo + ': ausente ' + pessoa + ' entre os que entram'));
    });
  });
  DuplasModelo2.blocosDaPrevia(previa).forEach(({ titulo, linhas }, lado) => {
    assert.equal(titulo, 'Se ' + entrada.quadraAntes[lado].join(' + ') + ' vencer', rotulo + ': título');
    assert.ok(!linhas.join(' ').includes('100%'), rotulo + ': "100%" não aparece');
    if (linhas.length > 1) linhas.filter(l => l !== 'ou outras combinações')
      .forEach(l => assert.match(l, / · (<5|5|[1-9][05])%$/, rotulo + ': chance no fim da linha'));
  });
}

// Tentativa 2: a tela calcula a prévia em segundo plano ("Prévia sendo calculada…" até terminar)
async function esperarPrevia(s, rotulo = 'prévia') {
  await esperarAte(() => !textoDaFila(s).includes('Prévia sendo calculada…'), { tempoMaximo: 15000, descricao: rotulo + ' calculada na tela' });
}

async function conferirPreviaNaTela(s, rotulo) {
  await esperarPrevia(s, rotulo);
  const q = s.consulta();
  const previa = previaNoNode(s.salvo());
  const texto = textoDaFila(s);
  assert.ok(texto.includes('Próximos times · prévia'), rotulo + ': título da prévia');
  assert.ok(!texto.includes('AGUARDANDO O FIM DA PARTIDA'), rotulo + ': etiqueta antiga não aparece com prévia');
  assert.ok(texto.includes('Pote · quem está há mais tempo sem jogar entra primeiro.'), rotulo + ': pote continua');
  assert.deepEqual(blocosNaTela(s), DuplasModelo2.blocosDaPrevia(previa), rotulo + ': tela = prévia calculada no Node');
  assert.ok(texto.includes('Prévia — pode mudar com ausências e outras alterações.'), rotulo + ': aviso de prévia');
  conferirForma(previa, DuplasModelo2.entradaDaPreviaModelo2(s.salvo().plano, s.salvo().estado, null), rotulo);
  assert.deepEqual(previa.resultados.map(r => r.vencedor), q.quadra.map(id => [...q.times[id]]), rotulo + ': títulos = times da quadra');
  return previa;
}

// Todas as possibilidades que a montagem real pode gerar a partir do estado salvo (muitas rodadas com Math.random),
// usando as mesmas opções da prévia. Devolve um conjunto por lado vencedor.
function formacoesPossiveis(salvo, rodadas = 300) {
  const entrada = DuplasModelo2.entradaDaPreviaModelo2(salvo.plano, salvo.estado, null);
  const q = { plano: salvo.plano, estado: salvo.estado };
  const ausentes = new Set(entrada.ausentes);
  const ativos = entrada.participantes.filter(p => !ausentes.has(chavePessoa(p.n)));
  const fase = q.estado.fases[q.estado.faseAtual];
  const historico = q.estado.historico || [];
  return [0, 1].map(lado => {
    const possiveis = new Set();
    const vencedor = entrada.quadra[lado], perdedor = entrada.quadra[1 - lado];
    // fim da partida como fila.js: espera, histórico, usadas
    const emQuadra = new Set(entrada.quadraAntes.flat().map(chavePessoa));
    const stats = {};
    ativos.forEach(p => {
      const k = chavePessoa(p.n), s = entrada.stats[k];
      stats[k] = emQuadra.has(k) ? { espera: 0, partidas: s.partidas + 1 } : { espera: s.espera + 1, partidas: s.partidas };
    });
    const novoHistorico = historico.concat([{ vencedores: vencedor, perdedores: perdedor }]);
    const vencedoras = novoHistorico.filter(j => !j.cancelada && (j.vencedores || []).length === 2).map(j => chaveTime(j.vencedores));
    const tamanho = entrada.tamanho;
    const permanece = entrada.permanece && !(tamanho === 3 && ativos.length === 6) && (Number(fase.sequencia[fase.quadra[lado]]) || 1) < 2;
    for (let i = 0; i < rodadas; i++) {
      const entram = DuplasModelo2.proximaPartidaModelo2({
        ativos, vencedor, perdedor, caso: permanece ? 'fica' : 'sai', tamanho, misto: entrada.misto, cap: entrada.cap,
        niveis: entrada.niveis, estatisticas: nome => stats[chavePessoa(nome)],
        // F-030: os times da quadra só entram se ainda não estiverem na lista (já são gravados na entrada)
        usadas: entrada.usadasPorFormato[tamanho].concat(entrada.quadra.map(chaveTime).filter(k => !entrada.usadasPorFormato[tamanho].includes(k))), vencedoras,
        evitarJuntos: DuplasModelo2.timesPerdedoresSemJogar(novoHistorico)
      });
      if (entram) possiveis.add(chavePossibilidade(entram.map(time => time.map(p => p.n))));
    }
    return possiveis;
  });
}

test('F-029 · Dupla Modelo 2: a tela mostra os dois blocos da prévia, com a chance e o aviso; tela = cálculo no Node', async () => {
  const s = await Sortear.abrir({ semente: 29 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    s.vencedorPermanece(true);
    const previa = await conferirPreviaNaTela(s, 'início');
    assert.equal(previa.tamanho, 2);
    for (let jogo = 1; jogo <= 6; jogo++) { s.venceuLado(jogo % 2); await conferirPreviaNaTela(s, 'jogo ' + jogo); }
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-029 · mesma entrada, mesma prévia: outro aparelho (módulo sem cache) e outra janela do Sortear chegam ao mesmo resultado', async () => {
  const s = await Sortear.abrir({ semente: 30 });
  const outra = await Sortear.abrir({ semente: 999 });   // outro aparelho, com outro Math.random
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    for (let jogo = 0; jogo < 4; jogo++) {
      const salvo = s.salvo();
      const aqui = previaNoNode(salvo);
      assert.deepEqual(previaNoNode(structuredClone(salvo), moduloNovo()), aqui, 'jogo ' + jogo + ': módulo novo');
      // objetos de outra janela (outro realm): compara o JSON
      assert.equal(JSON.stringify(outra.win.Fila.previaModelo2(salvo.plano, salvo.estado)), JSON.stringify(aqui), 'jogo ' + jogo + ': outra janela');
      // repetir o cálculo (com e sem cache) não muda nada
      assert.deepEqual(previaNoNode(salvo), aqui);
      s.venceuLado(jogo % 2);
    }
    assert.deepEqual(s.erros(), []);
    assert.deepEqual(outra.erros(), []);
  } finally { s.fechar(); outra.fechar(); }
});

test('F-029 · a prévia não muda com o placar e muda com fim de partida, ausência, reativação e pessoa adicionada (critério 17)', async () => {
  const s = await Sortear.abrir({ semente: 31 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    const entradaDe = () => JSON.stringify(DuplasModelo2.entradaDaPreviaModelo2(s.salvo().plano, s.salvo().estado, null));
    await esperarPrevia(s);
    const inicial = blocosNaTela(s), entradaInicial = entradaDe();

    // placar marcado e novo desenho: a mesma prévia
    s.gravarPlacar(7, 5);
    s.win.Fila.carregar();
    assert.equal(inicial.length, 2);
    assert.deepEqual(blocosNaTela(s), inicial, 'placar não muda a prévia');
    assert.equal(entradaDe(), entradaInicial);

    // ausência de quem aparece na prévia: ele sai da prévia
    const alvo = nomesQueEntram(previaNoNode(s.salvo()))[0];
    s.ausentarPorNome(alvo);
    assert.notEqual(entradaDe(), entradaInicial, 'ausência muda a entrada');
    await esperarPrevia(s, 'depois da ausência');
    assert.ok(!linhasNaTela(s).join(' ').includes(alvo), 'ausente saiu da prévia');
    const comAusente = entradaDe();

    s.reativarPorNome(alvo);
    assert.notEqual(entradaDe(), comAusente, 'reativação muda a entrada');

    const antesDeIncluir = entradaDe();
    s.incluir('Zeca', 'M', 2);
    assert.notEqual(entradaDe(), antesDeIncluir, 'pessoa adicionada muda a entrada');

    const antesDoJogo = entradaDe();
    s.venceuLado(0);
    assert.notEqual(entradaDe(), antesDoJogo, 'fim de partida muda a entrada');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-029 · ausentes nunca aparecem na prévia (critério 5), inclusive no cenário relatado com 3 ausentes', async () => {
  for (let semente = 1; semente <= 5; semente++) {
    const s = await Sortear.abrir({ semente });
    try {
      assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
      ['Gabriel', 'Renata', 'Leidson'].forEach(nome => s.ausentarPorNome(nome));
      for (let jogo = 1; jogo <= 5; jogo++) {
        await conferirPreviaNaTela(s, 'semente ' + semente + ', jogo ' + jogo);
        s.venceuLado(semente % 2);
        if (jogo === 2) s.reativarPorNome('Renata');
      }
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  }
});

test('F-029 · a prévia não é gravada: estado, Desfazer e link continuam iguais e sem prévia (critério 18)', async () => {
  const s = await Sortear.abrir({ semente: 32 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    s.venceuLado(0);
    const salvo = s.salvo();
    const copia = structuredClone(salvo);
    // calcular de novo (pela tela e direto) não muda o estado salvo nem os objetos recebidos
    s.win.Fila.carregar();
    s.win.Fila.previaModelo2(salvo.plano, salvo.estado);
    previaNoNode(salvo);
    assert.deepEqual(salvo, copia, 'a prévia não altera plano/estado recebidos');
    assert.deepEqual(s.salvo().estado, copia.estado, 'estado salvo igual');
    const previa = previaNoNode(salvo);
    const textoSalvo = JSON.stringify(s.salvo());
    assert.ok(!/pr[ée]via/i.test(textoSalvo), 'nada de prévia no armazenamento (inclui a pilha do Desfazer)');
    const andamento = JSON.stringify(s.win.Fila.obterAndamento());
    assert.ok(!/pr[ée]via/i.test(andamento), 'nada de prévia no link do andamento');
    // Desfazer: volta à partida anterior e a prévia volta a ser a calculada para aquele estado
    s.venceuLado(1);
    s.desfazer();
    assert.deepEqual(previaNoNode(s.salvo()), previa, 'depois do Desfazer, a mesma prévia de antes');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-029/F-033 · cada possibilidade é uma das que a montagem real gera naquele resultado, e o que entra segue o formato do bloco', async () => {
  for (const permanece of [true, false]) {
    const s = await Sortear.abrir({ semente: permanece ? 33 : 34 });
    const sorte = criarGerador(permanece ? 330 : 340);
    try {
      assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
      s.vencedorPermanece(permanece);
      let acertos = 0;
      for (let jogo = 1; jogo <= 10; jogo++) {
        const rotulo = (permanece ? 'fica' : 'sai') + ', jogo ' + jogo;
        const salvo = s.salvo();
        const previa = await conferirPreviaNaTela(s, rotulo);
        const possiveis = formacoesPossiveis(salvo);
        previa.resultados.forEach((resultado, lado) => {
          assert.ok(resultado.possibilidades.length, rotulo + ': há times possíveis');
          resultado.possibilidades.forEach(({ times }) => assert.ok(possiveis[lado].has(chavePossibilidade(times)),
            rotulo + ', lado ' + lado + ': ' + times.map(t => t.join(' + ')).join(' e ') + ' não é possibilidade deste resultado'));
        });
        const fase = salvo.estado.fases[salvo.estado.faseAtual];
        const lado = sorte() < 0.5 ? 0 : 1;
        const vencedorFica = permanece && (Number(fase.sequencia[fase.quadra[lado]]) || 1) < 2;
        const doVencedor = previa.resultados[lado].possibilidades;
        doVencedor.forEach(p => assert.equal(p.times.length, vencedorFica ? 1 : 2, rotulo + ': um time ou dois'));
        const chaveVencedor = chaveTime(previa.resultados[lado].vencedor);
        s.venceuLado(lado);
        // critério 15: o que entrou na quadra segue o formato do bloco do vencedor
        const naQuadra = s.consulta().quadra.map(id => [...s.consulta().times[id]]);
        assert.equal(naQuadra.some(time => chaveTime(time) === chaveVencedor), vencedorFica, rotulo + ': vencedor fica ou sai');
        const entraram = naQuadra.filter(time => chaveTime(time) !== chaveVencedor);
        assert.equal(entraram.length, doVencedor[0].times.length, rotulo + ': quantos times entraram');
        entraram.forEach(time => assert.equal(time.length, previa.tamanho));
        // informativo: a prévia não obriga nada
        if (doVencedor.some(p => chavePossibilidade(p.times) === chavePossibilidade(entraram))) acertos++;
      }
      console.log(`  F-029 · ${permanece ? 'vencedor fica' : 'vencedor sai'}: em ${acertos} de 10 jogos, o que entrou estava no bloco do vencedor`);
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  }
});

test('F-029 · Trio Modelo 2 com 12 pessoas: trios na prévia e tempo do cálculo', async () => {
  const s = await Sortear.abrir({ semente: 35 });
  try {
    assert.ok((await s.sortear({ modo: 'trio-modelo2', misto: true, pessoas: DOZE, regraMax: 'ate', maxHomens: 2 })).ok);
    const previa = await conferirPreviaNaTela(s, 'trio 12');
    assert.equal(previa.tamanho, 3);
    const tempos = [];
    for (let jogo = 0; jogo < 5; jogo++) {
      const salvo = s.salvo();
      const modulo = moduloNovo();   // sem cache
      const inicio = performance.now();
      previaNoNode(salvo, modulo);
      tempos.push(performance.now() - inicio);
      s.venceuLado(jogo % 2);
    }
    console.log('  F-029 · trio com 12 pessoas, tempo da prévia sem cache (ms): ' + tempos.map(t => t.toFixed(1)).join(', '));
    const salvo = s.salvo();
    previaNoNode(salvo);
    const inicio = performance.now();
    previaNoNode(salvo);
    console.log('  F-029 · mesma entrada de novo (cache), ms: ' + (performance.now() - inicio).toFixed(2));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-029 · sem times possíveis (menos de 4 pessoas ativas): a tela mostra o texto no lugar da prévia', async () => {
  const s = await Sortear.abrir({ semente: 36 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO.slice(0, 5) })).ok);
    s.ausentarPorNome('Paula');
    s.ausentarPorNome('Gerson');
    const previa = previaNoNode(s.salvo());
    assert.deepEqual(previa.resultados, []);
    await esperarPrevia(s);
    assert.deepEqual(blocosNaTela(s), [], 'sem blocos');
    assert.ok(textoDaFila(s).includes('SEM TIMES POSSÍVEIS PARA A PRÓXIMA PARTIDA'));
    assert.ok(!textoDaFila(s).includes('Prévia — pode mudar'), 'sem aviso quando não há prévia');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('F-029 · entrada da prévia: troca de vagas voltam aos donos numa cópia (plano não muda) e fase que não é Modelo 2 dá null', () => {
  const plano = {
    participantes: ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi'].map(n => ({ n, g: null })),
    configuracao: { vencedorPermanece: true },
    fases: [{ times: [['Ana', 'Eva'], ['Caio', 'Duda']], modelo2: { tamanho: 2, usadas: [], usadasPorFormato: { 2: [] } } }]
  };
  // Eva entrou só nesta partida no lugar de Bia (vaga 0:1)
  const estado = {
    faseAtual: 0, historico: [], gestao: { ausentes: [], stats: {} },
    fases: [{ quadra: [0, 1], sequencia: { 0: 1, 1: 1 }, vagasTemporarias: { '0:1': 'Bia' } }]
  };
  const copia = structuredClone({ plano, estado });
  const devolver = (times, vagas) => Object.keys(vagas).forEach(chave => { const [id, pos] = chave.split(':').map(Number); times[id][pos] = vagas[chave]; });
  const entrada = DuplasModelo2.entradaDaPreviaModelo2(plano, estado, devolver);
  assert.deepEqual(entrada.quadraAntes, [['Ana', 'Eva'], ['Caio', 'Duda']]);
  assert.deepEqual(entrada.quadra, [['Ana', 'Bia'], ['Caio', 'Duda']]);
  assert.deepEqual({ plano, estado }, copia, 'plano e estado intactos');
  const previa = DuplasModelo2.previaModelo2(entrada);
  // F-033, regra 2: o título tem quem está jogando agora (Eva), e a simulação usa a dona da vaga (Bia)
  assert.deepEqual(DuplasModelo2.blocosDaPrevia(previa).map(b => b.titulo), ['Se Ana + Eva vencer', 'Se Caio + Duda vencer']);
  conferirForma(previa, entrada, 'substituição');
  // Ana + Bia (com a dona de volta) ficam se vencerem: nenhuma das duas está entre quem entra
  assert.ok(previa.resultados[0].possibilidades.every(p => p.times.length === 1 && !p.times.flat().some(n => ['Ana', 'Bia'].includes(n))));
  const semModelo2 = structuredClone(plano); delete semModelo2.fases[0].modelo2;
  assert.equal(DuplasModelo2.entradaDaPreviaModelo2(semModelo2, estado, devolver), null);
  assert.equal(DuplasModelo2.previaModelo2(null), null);
});

// Critério 19 (parte da prévia): o resumo do visualizador da sala (sortear.html?visualizador=…) mostra a mesma prévia
// que o Sortear do organizador, calculada a partir do snapshot recebido (nada da prévia vem do servidor).
test('F-029 · resumo do visualizador da sala: título "Próximos times · prévia", a mesma prévia do organizador e o aviso', async () => {
  const organizador = await Sortear.abrir({ semente: 37 });
  let visualizador = null;
  try {
    assert.ok((await organizador.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    organizador.venceuLado(1);
    organizador.ausentarPorNome('Carol');
    await esperarPrevia(organizador);
    const salvo = organizador.salvo();
    const blocosDoOrganizador = blocosNaTela(organizador);
    const sala = { id: ID_SALA, role: 'viewer', status: 'active', revision: 7, plan: salvo.plano, state: salvo.estado };
    const fetch = async endereco => (endereco === `/api/sessions/${ID_SALA}`
      ? { ok: true, status: 200, json: async () => structuredClone(sala) }
      : { ok: false, status: 400, json: async () => ({ error: 'não esperado' }) });
    visualizador = await Sortear.abrir({ semente: 77, hash: `?visualizador=${ID_SALA}#visualizador=${TOKEN}`, fetch });
    await esperarAte(() => visualizador.el('sharedQueuePreview').children.length > 0, { descricao: 'prévia no resumo do visualizador' });
    assert.equal(visualizador.el('sharedQueueTitle').textContent, 'Próximos times · prévia');
    assert.equal(blocosDoOrganizador.length, 2);
    assert.deepEqual(blocosNaCaixa(visualizador.el('sharedQueuePreview')), blocosDoOrganizador);
    assert.equal(visualizador.el('sharedQueuePreview').hidden, false);
    assert.equal(visualizador.el('sharedQueue').children.length, 0, 'a lista numerada não é usada no Modelo 2');
    assert.equal(visualizador.el('sharedQueueEmpty').hidden, true, 'sem mensagem de "sem times"');
    assert.equal(visualizador.el('sharedQueueNote').hidden, false);
    assert.equal(visualizador.el('sharedQueueNote').textContent, 'Prévia — pode mudar com ausências e outras alterações.');
    assert.ok(!blocosDoOrganizador.flatMap(b => b.linhas).join(' ').includes('Carol'), 'ausente fora da prévia');
    assert.deepEqual(visualizador.erros(), []);
    assert.deepEqual(organizador.erros(), []);
  } finally { organizador.fechar(); if (visualizador) visualizador.fechar(); }
});

test('F-032/F-033 · textos dos blocos: 1, 2, 3 e mais de 3 possibilidades, um time ou dois, trio, chance e resultado sem times', () => {
  const blocos = (possibilidades, temOutras = false) => DuplasModelo2.blocosDaPrevia({
    tamanho: 2,
    resultados: [{ vencedor: ['Ana', 'Bia'], possibilidades, temOutras }, { vencedor: ['Caio', 'Duda'], possibilidades: [], temOutras: false }]
  });
  const linhas = (...args) => blocos(...args)[0].linhas;
  const X = ['Eva', 'Gil'], Y = ['Hugo', 'Lia'];
  assert.deepEqual(blocos([{ times: [X], chance: 100 }]), [
    { titulo: 'Se Ana + Bia vencer', linhas: ['Entra Eva + Gil'] },
    { titulo: 'Se Caio + Duda vencer', linhas: ['Sem times possíveis com este resultado.'] }
  ]);
  assert.deepEqual(linhas([{ times: [X, Y], chance: 100 }]), ['Entram Eva + Gil e Hugo + Lia']);
  assert.deepEqual(linhas([{ times: [['A', 'B', 'C'], ['D', 'E', 'F']], chance: 100 }]), ['Entram A + B + C e D + E + F']);
  assert.deepEqual(linhas([{ times: [X], chance: 60 }, { times: [Y], chance: 40 }]), ['Entra Eva + Gil · 60%', 'ou Hugo + Lia · 40%']);
  const tres = [{ times: [X, Y], chance: 50 }, { times: [Y, X], chance: 30 }, { times: [X, Y], chance: 10 }];
  assert.deepEqual(linhas(tres), ['Entram Eva + Gil e Hugo + Lia · 50%', 'ou Hugo + Lia e Eva + Gil · 30%', 'ou Eva + Gil e Hugo + Lia · 10%']);
  assert.deepEqual(linhas(tres, true).slice(3), ['ou outras combinações']);
  // arredondamento de 5 em 5%; única que não saiu em todas as simulações mostra o percentual
  [[1.25, '<5%'], [2.5, '5%'], [35, '35%'], [36.25, '35%'], [38.75, '40%'], [97.5, '95%'], [98.75, '95%']]
    .forEach(([chance, texto]) => assert.deepEqual(linhas([{ times: [X], chance }]), ['Entra Eva + Gil · ' + texto], 'chance ' + chance));
  assert.deepEqual(DuplasModelo2.blocosDaPrevia({ tamanho: 2, resultados: [] }), []);
  assert.deepEqual(DuplasModelo2.blocosDaPrevia(null), []);
  assert.deepEqual(DuplasModelo2.blocosDaPrevia(undefined), []);
});

// ---------- F-033: entradas montadas à mão (sem abrir o Sortear) ----------

// pessoas: "Ana:F" ou "Ana"; quadra: os dois times; "extra" muda qualquer campo da entrada
function entradaManual(pessoas, quadra, extra = {}) {
  const participantes = pessoas.map(p => { const [n, g] = p.split(':'); return { n, g: g || null }; });
  const emQuadra = new Set(quadra.flat());
  const tamanho = quadra[0].length;
  return {
    participantes, ausentes: [], niveis: {},
    stats: Object.fromEntries(participantes.map(p => [chavePessoa(p.n), { espera: emQuadra.has(p.n) ? 0 : 1, partidas: emQuadra.has(p.n) ? 1 : 0 }])),
    quadraAntes: quadra, quadra, sequencias: [1, 1], permanece: true, tamanho, tamanhoProximo: null,
    misto: false, cap: null, capConfiguracao: null, usadasPorFormato: { 2: [], 3: [], [tamanho]: quadra.map(chaveTime) },
    vencedoras: [], perdedoresSemJogar: [], bloqueada: false, ...extra
  };
}
const NOVE = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara'];
const DUPLAS = [['Ana', 'Bia'], ['Caio', 'Duda']];
const TRIOS = [['Ana', 'Bia', 'Caio'], ['Duda', 'Eva', 'Fabi']];

// calcula, confere a forma e quantos times entram em cada bloco
function conferirQuantos(rotulo, entrada, quantos, tamanho) {
  const previa = DuplasModelo2.previaModelo2(entrada);
  conferirForma(previa, entrada, rotulo);
  assert.equal(previa.tamanho, tamanho, rotulo + ': tamanho');
  previa.resultados.forEach(({ vencedor, possibilidades }, lado) => {
    assert.ok(possibilidades.length, rotulo + ': lado ' + lado + ' tem possibilidades');
    possibilidades.forEach(({ times }) => {
      assert.equal(times.length, quantos[lado], rotulo + ': times que entram, lado ' + lado);
      if (quantos[lado] === 1) assert.ok(!times.flat().some(nome => vencedor.includes(nome)), rotulo + ': quem fica não entra de novo');
    });
  });
  return previa;
}

test('F-033 · caso real: 5 pessoas, misto, Lucas + Ana saem depois do jogo; cada resultado mostra o que entra, sem percentual', () => {
  // jogo 1: Lucas + Ana venceram Paula + João, com Juliana fora; no jogo 2 (em quadra), Juliana + João entraram
  const entrada = entradaManual(['Lucas:M', 'Ana:F', 'Juliana:F', 'João:M', 'Paula:F'], [['Lucas', 'Ana'], ['Juliana', 'João']], {
    misto: true, sequencias: [2, 1], vencedoras: ['ana|lucas'], perdedoresSemJogar: ['joão|paula'],
    usadasPorFormato: { 2: ['ana|lucas', 'joão|paula', 'joão|juliana'], 3: [] },
    stats: { lucas: { espera: 0, partidas: 1 }, ana: { espera: 0, partidas: 1 }, joão: { espera: 0, partidas: 1 },
      juliana: { espera: 1, partidas: 0 }, paula: { espera: 0, partidas: 1 } }
  });
  assert.deepEqual(DuplasModelo2.blocosDaPrevia(DuplasModelo2.previaModelo2(entrada)), [
    { titulo: 'Se Lucas + Ana vencer', linhas: ['Entram Paula + João e Juliana + Lucas'] },
    { titulo: 'Se Juliana + João vencer', linhas: ['Entra Paula + Lucas'] }
  ]);
  conferirQuantos('caso real', entrada, [2, 1], 2);
});

test('F-033 · um time ou dois em cada bloco: vencedor permanece, 2ª vitória seguida, trio com 6 ativos e troca de formato', () => {
  const oito = NOVE.slice(0, 8);
  conferirQuantos('dupla, permanece', entradaManual(oito, DUPLAS), [1, 1], 2);
  conferirQuantos('dupla, não permanece', entradaManual(oito, DUPLAS, { permanece: false }), [2, 2], 2);
  conferirQuantos('dupla, lado 1 na 2ª vitória', entradaManual(oito, DUPLAS, { sequencias: [1, 2] }), [1, 2], 2);
  conferirQuantos('trio com 7', entradaManual(NOVE.slice(0, 7), TRIOS), [1, 1], 3);
  conferirQuantos('trio com 9', entradaManual(NOVE, TRIOS), [1, 1], 3);
  conferirQuantos('trio com 6', entradaManual(NOVE.slice(0, 6), TRIOS), [2, 2], 3);
  conferirQuantos('trio com 7 e 1 ausente', entradaManual(NOVE.slice(0, 7), TRIOS, { ausentes: ['gil'] }), [2, 2], 3);
  // os títulos continuam com os times atuais (conferirForma) e os times que entram já têm o tamanho novo
  conferirQuantos('de dupla para trio', entradaManual(oito, DUPLAS, { tamanhoProximo: 3 }), [2, 2], 3);
  conferirQuantos('de trio para dupla', entradaManual(NOVE, TRIOS, { tamanhoProximo: 2 }), [2, 2], 2);
  conferirQuantos('para trio com 5 ativos: continua em duplas', entradaManual(NOVE.slice(0, 5), DUPLAS, { tamanhoProximo: 3 }), [2, 2], 2);
});

test('F-033 · muitas possibilidades: 3 no máximo e "ou outras combinações"; ausente em quadra segue no título e não entra', () => {
  const muitas = DuplasModelo2.previaModelo2(entradaManual(NOVE, DUPLAS, { permanece: false }));
  assert.ok(muitas.resultados.some(r => r.temOutras), 'com 9 pessoas iguais há mais de 3 possibilidades');
  DuplasModelo2.blocosDaPrevia(muitas).forEach(({ linhas }, lado) =>
    assert.equal(linhas.at(-1) === 'ou outras combinações', muitas.resultados[lado].temOutras));

  const comAusente = entradaManual(NOVE.slice(0, 8), DUPLAS, { ausentes: ['bia'], permanece: false });
  const previa = DuplasModelo2.previaModelo2(comAusente);
  conferirForma(previa, comAusente, 'ausente em quadra');
  assert.equal(DuplasModelo2.blocosDaPrevia(previa)[0].titulo, 'Se Ana + Bia vencer');
  assert.ok(!nomesQueEntram(previa).includes('Bia'));
});

test('F-033 · nenhum resultado possível: sem blocos (menos de 4 ativos, fila travada, quadra incompleta)', () => {
  [entradaManual(NOVE.slice(0, 5), DUPLAS, { ausentes: ['ana', 'bia'] }), entradaManual(NOVE, DUPLAS, { bloqueada: true }),
    entradaManual(NOVE, DUPLAS, { quadraAntes: [DUPLAS[0]], quadra: [DUPLAS[0]] })]
    .forEach(entrada => assert.deepEqual(DuplasModelo2.previaModelo2(entrada).resultados, []));
});

// ---------- F-029, tentativa 2 ----------

// Critério 19: a API da sala manda o plano inteiro ao visualizador (com os níveis). A sala chega como JSON (como
// na resposta de GET /api/sessions/<id>), e o resumo do visualizador tem de mostrar exatamente a prévia do
// organizador, sem mostrar os níveis em lugar nenhum.
test('F-029 · tentativa 2 · visualizador com a sala vinda da API (com níveis): mesma prévia do organizador e nenhum nível na tela', async () => {
  const organizador = await Sortear.abrir({ semente: 41 });
  let visualizador = null;
  try {
    assert.ok((await organizador.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    let sala = null;
    const fetch = async endereco => (endereco === `/api/sessions/${ID_SALA}`
      ? { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(sala)) }
      : { ok: false, status: 400, json: async () => ({ error: 'não esperado' }) });
    for (let jogo = 0; jogo < 3; jogo++) {
      const salvo = organizador.salvo();
      sala = { id: ID_SALA, role: 'viewer', status: 'active', revision: 10 + jogo, plan: salvo.plano, state: salvo.estado };
      assert.ok(sala.plan.niveis && Object.keys(sala.plan.niveis).length === OITO.length, 'o plano da sala leva os níveis');
      await conferirPreviaNaTela(organizador, 'organizador, jogo ' + jogo);
      const blocosDoOrganizador = blocosNaTela(organizador);
      // mesmo resultado pelo caminho do organizador (Fila, com as vagas) e pela entrada vinda da sala (JSON)
      const daSala = JSON.parse(JSON.stringify(sala));
      assert.deepEqual(DuplasModelo2.blocosDaPrevia(moduloNovo().previaModelo2(moduloNovo().entradaDaPreviaModelo2(daSala.plan, daSala.state, null))),
        blocosDoOrganizador, 'jogo ' + jogo + ': entrada vinda da sala = organizador');
      if (visualizador) visualizador.fechar();
      visualizador = await Sortear.abrir({ semente: 400 + jogo, hash: `?visualizador=${ID_SALA}#visualizador=${TOKEN}`, fetch });
      await esperarAte(() => visualizador.el('sharedQueuePreview').children.length > 0, { tempoMaximo: 15000, descricao: 'prévia no resumo do visualizador' });
      assert.deepEqual(blocosNaCaixa(visualizador.el('sharedQueuePreview')), blocosDoOrganizador, 'jogo ' + jogo + ': visualizador = organizador');
      // nenhum nível nas telas do visualizador (resumo da sala; a parte do organizador fica escondida)
      const visivel = visualizador.el('sharedProgress').textContent;
      assert.ok(!/n[íi]vel/i.test(visivel), 'jogo ' + jogo + ': nenhum nível no resumo do visualizador');
      assert.equal(visualizador.el('tracker').hidden, true, 'a lista de participantes (com os níveis) fica escondida no visualizador');
      organizador.venceuLado(jogo % 2);
    }
    assert.deepEqual(visualizador.erros(), []);
    assert.deepEqual(organizador.erros(), []);
  } finally { organizador.fechar(); if (visualizador) visualizador.fechar(); }
});

// Entradas reais do Trio Modelo 2 com 12 pessoas (o caso mais pesado), para os testes do cálculo em segundo plano
// (geradas uma vez só e reaproveitadas, para o arquivo pesar menos no npm test, que roda tudo junto)
let entradasGuardadas = null;
async function entradasDoTrio(quantas) {
  entradasGuardadas ||= gerarEntradasDoTrio(4);
  return (await entradasGuardadas).slice(0, quantas);
}
async function gerarEntradasDoTrio(quantas) {
  const s = await Sortear.abrir({ semente: 42 });
  try {
    assert.ok((await s.sortear({ modo: 'trio-modelo2', misto: true, pessoas: DOZE, regraMax: 'ate', maxHomens: 2 })).ok);
    const entradas = [];
    for (let jogo = 0; jogo < quantas; jogo++) {
      const salvo = structuredClone(s.salvo());
      entradas.push(DuplasModelo2.entradaDaPreviaModelo2(salvo.plano, salvo.estado, null));
      s.venceuLado(jogo % 2);
    }
    return entradas;
  } finally { s.fechar(); }
}

// pede a prévia em segundo plano e espera o aviso de fim
function previaEmSegundoPlano(modulo, entrada) {
  return new Promise(resolve => {
    const pronta = modulo.pedirPreviaModelo2(entrada, () => resolve(modulo.pedirPreviaModelo2(entrada)));
    if (pronta !== undefined) resolve(pronta);
  });
}

test('F-029 · tentativa 2 · cálculo em segundo plano: o pedido volta na hora e o resultado é o mesmo do cálculo de uma vez', async () => {
  const entradas = await entradasDoTrio(4);
  const tempos = [];
  for (const entrada of entradas) {
    const modulo = moduloNovo();
    const inicio = performance.now();
    assert.equal(modulo.pedirPreviaModelo2(entrada, () => {}), undefined, 'sem cache: "Prévia sendo calculada…"');
    tempos.push(performance.now() - inicio);
    const emPedacos = await previaEmSegundoPlano(modulo, entrada);
    assert.deepEqual(emPedacos, moduloNovo().previaModelo2(entrada), 'em pedaços = de uma vez (determinismo)');
    assert.deepEqual(modulo.pedirPreviaModelo2(entrada), emPedacos, 'depois de pronta, vem do cache na hora');
  }
  console.log('  F-029 · tentativa 2 · tempo do pedido da prévia (trio 12, sem cache), ms: ' + tempos.map(t => t.toFixed(2)).join(', '));
  tempos.forEach(t => assert.ok(t < 20, 'o pedido não pode esperar o cálculo: ' + t.toFixed(1) + ' ms'));
  assert.equal(moduloNovo().pedirPreviaModelo2(null), null);
});

test('F-029 · tentativa 2 · estado novo interrompe o cálculo antigo (o resultado antigo nunca aparece); a mesma entrada não reinicia', async () => {
  const [a, b] = await entradasDoTrio(2);
  const modulo = moduloNovo();
  const avisos = [];
  assert.equal(modulo.pedirPreviaModelo2(a, () => avisos.push('a')), undefined);
  await new Promise(resolve => setTimeout(resolve, 40));   // o cálculo de "a" já começou
  const pronta = new Promise(resolve => {
    assert.equal(modulo.pedirPreviaModelo2(b, () => { avisos.push('b1'); resolve(); }), undefined);
  });
  // pedir "b" de novo (ex.: redesenho do cronômetro) não reinicia: os dois avisos chegam juntos, uma vez cada
  modulo.pedirPreviaModelo2(b, () => avisos.push('b2'));
  await pronta;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(avisos, ['b1', 'b2'], 'só o cálculo mais novo termina e avisa');
  assert.deepEqual(modulo.pedirPreviaModelo2(b), moduloNovo().previaModelo2(b));
  assert.equal(modulo.pedirPreviaModelo2(a), undefined, '"a" foi interrompido: não há resultado guardado dele');
  await previaEmSegundoPlano(modulo, a);   // termina o pedido acima, para não sobrar temporizador
});

test('F-029 · tentativa 2 · a tela mostra "Prévia sendo calculada…" logo depois do toque e a prévia certa quando termina', async () => {
  const s = await Sortear.abrir({ semente: 43 });
  try {
    assert.ok((await s.sortear({ modo: 'trio-modelo2', misto: true, pessoas: DOZE, regraMax: 'ate', maxHomens: 2 })).ok);
    await esperarPrevia(s, 'início');
    const inicio = performance.now();
    s.venceuLado(0);
    const tempoDoToque = performance.now() - inicio;
    assert.ok(textoDaFila(s).includes('Próximos times · prévia'), 'título continua');
    assert.ok(textoDaFila(s).includes('Prévia sendo calculada…'), 'indicação enquanto calcula');
    assert.deepEqual(blocosNaTela(s), [], 'sem blocos antigos enquanto calcula');
    assert.ok(textoDaFila(s).includes('Pote · quem está há mais tempo sem jogar entra primeiro.'), 'pote aparece na hora');
    // ausência antes de terminar: o cálculo recomeça com o estado novo
    const fora = s.consulta().quadra.length ? s.salvo().plano.participantes.find(p => !s.consulta().quadra.some(id => s.consulta().times[id].includes(p.n))).n : null;
    s.ausentarPorNome(fora);
    const previa = await conferirPreviaNaTela(s, 'depois do toque e da ausência');
    assert.ok(!nomesQueEntram(previa).includes(fora), 'ausente fora da prévia');
    console.log('  F-029 · tentativa 2 · toque em "Venceu" (trio 12, jsdom), ms: ' + tempoDoToque.toFixed(1));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
