// Grupo 1 · F-029: prévia "Próximos times · prévia" do Modelo 2 (public/duplas-modelo2.js: entradaDaPreviaModelo2 e
// previaModelo2; public/fila.js: Fila.previaModelo2 e a tela da fila). Confere os critérios 16 a 19 da F-028
// (deixados para a F-029) e a parte de prévia dos critérios 1 e 5:
//  - até 3 times soltos, cada um com a chance (F-032), com o aviso de prévia, também quando o vencedor sai;
//  - mesma entrada -> mesma prévia (outro "aparelho" = outra cópia do módulo, sem cache), placar não muda a prévia;
//  - muda com fim de partida, ausência, reativação e pessoa adicionada;
//  - ausente nunca aparece;
//  - nada é gravado (estado, Desfazer, link);
//  - cada time previsto é uma das formações que a montagem real pode gerar.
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
// linhas da prévia na tela ("Dupla: A + B")
const linhasNaTela = s => [...s.doc.querySelectorAll('#trackerFila .linha .nome')].map(n => n.textContent).filter(t => /^(Dupla|Trio): /.test(t));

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
  assert.ok(previa.times.length >= 1 && previa.times.length <= 3, rotulo + ': até 3 times');
  assert.deepEqual(linhasNaTela(s), DuplasModelo2.linhasDaPrevia(previa), rotulo + ': tela = prévia calculada no Node');
  assert.ok(texto.includes('Prévia — pode mudar com o resultado da partida e com ausências.'), rotulo + ': aviso de prévia');
  linhasNaTela(s).forEach(linha => assert.match(linha, / · (<5|[1-9]?[05]|100)%$/, rotulo + ': chance no fim da linha'));
  assert.equal(previa.chances.length, previa.times.length, rotulo + ': uma chance por time');
  previa.chances.forEach((chance, i) => {
    assert.ok(chance > 0 && chance <= 100, rotulo + ': chance entre 0 e 100');
    assert.ok(i === 0 || chance <= previa.chances[i - 1], rotulo + ': do mais provável para o menos provável');
  });
  previa.times.forEach(time => {
    assert.equal(time.length, previa.tamanho, rotulo + ': tamanho do time');
    assert.equal(new Set(time.map(chavePessoa)).size, time.length, rotulo + ': pessoa repetida no time');
    time.forEach(nome => assert.ok(!q.ausentes.has(chavePessoa(nome)), rotulo + ': ausente ' + nome + ' na prévia'));
  });
  return previa;
}

// Todas as formações que a montagem real pode gerar a partir do estado salvo (os dois resultados, muitas rodadas
// com Math.random), usando as mesmas opções da prévia.
function formacoesPossiveis(salvo, rodadas = 300) {
  const entrada = DuplasModelo2.entradaDaPreviaModelo2(salvo.plano, salvo.estado, null);
  const q = { plano: salvo.plano, estado: salvo.estado };
  const ausentes = new Set(entrada.ausentes);
  const ativos = entrada.participantes.filter(p => !ausentes.has(chavePessoa(p.n)));
  const fase = q.estado.fases[q.estado.faseAtual];
  const historico = q.estado.historico || [];
  const possiveis = new Set();
  [0, 1].forEach(lado => {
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
      (entram || []).forEach(time => possiveis.add(chaveTime(time.map(p => p.n))));
    }
  });
  return possiveis;
}

test('F-029 · Dupla Modelo 2: a tela mostra até 3 duplas da prévia, com a chance e o aviso; tela = cálculo no Node', async () => {
  const s = await Sortear.abrir({ semente: 29 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
    s.vencedorPermanece(true);
    const previa = await conferirPreviaNaTela(s, 'início');
    assert.equal(previa.tamanho, 2);
    assert.equal(previa.times.length, 3);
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
    const inicial = linhasNaTela(s), entradaInicial = entradaDe();

    // placar marcado e novo desenho: a mesma prévia
    s.gravarPlacar(7, 5);
    s.win.Fila.carregar();
    assert.deepEqual(linhasNaTela(s), inicial, 'placar não muda a prévia');
    assert.equal(entradaDe(), entradaInicial);

    // ausência de quem aparece na prévia: ele sai da prévia
    const alvo = previaNoNode(s.salvo()).times[0][0];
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

test('F-029 · cada time previsto é uma das formações que a montagem real pode gerar (vencedor fica e vencedor sai)', async () => {
  for (const permanece of [true, false]) {
    const s = await Sortear.abrir({ semente: permanece ? 33 : 34 });
    const sorte = criarGerador(permanece ? 330 : 340);
    try {
      assert.ok((await s.sortear({ modo: 'dupla-modelo2', misto: false, pessoas: OITO })).ok);
      s.vencedorPermanece(permanece);
      let acertos = 0, jogos = 0;
      for (let jogo = 1; jogo <= 10; jogo++) {
        const salvo = s.salvo();
        const previa = await conferirPreviaNaTela(s, (permanece ? 'fica' : 'sai') + ', jogo ' + jogo);
        const possiveis = formacoesPossiveis(salvo);
        // vencedor sai: continuam até 3 times soltos (menos só se não existirem 3 formações possíveis)
        if (!permanece) assert.equal(previa.times.length, Math.min(3, possiveis.size), 'vencedor sai: 3 times soltos quando existem; possíveis: ' + [...possiveis].join(', '));
        previa.times.forEach(time => assert.ok(possiveis.has(chaveTime(time)), 'jogo ' + jogo + ': ' + time.join(' + ') + ' não é formação possível'));
        // o time que de fato entra costuma estar na prévia (informativo; a prévia não obriga nada)
        const lado = sorte() < 0.5 ? 0 : 1;
        const antes = new Set(s.consulta().quadra.map(id => chaveTime(s.consulta().times[id])));
        s.venceuLado(lado);
        const entraram = s.consulta().quadra.map(id => chaveTime(s.consulta().times[id])).filter(k => !antes.has(k));
        const previstos = new Set(previa.times.map(chaveTime));
        entraram.forEach(k => { jogos++; if (previstos.has(k)) acertos++; });
      }
      console.log(`  F-029 · ${permanece ? 'vencedor fica' : 'vencedor sai'}: ${acertos} de ${jogos} times que entraram estavam na prévia`);
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }
  }
});

test('F-029 · Trio Modelo 2 com 12 pessoas: 3 trios na prévia e tempo do cálculo', async () => {
  const s = await Sortear.abrir({ semente: 35 });
  try {
    assert.ok((await s.sortear({ modo: 'trio-modelo2', misto: true, pessoas: DOZE, regraMax: 'ate', maxHomens: 2 })).ok);
    const previa = await conferirPreviaNaTela(s, 'trio 12');
    assert.equal(previa.tamanho, 3);
    assert.equal(previa.times.length, 3);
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
    assert.deepEqual(previa.times, []);
    assert.deepEqual(previa.chances, []);
    await esperarPrevia(s);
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
  // vencedor fica: o time que entra nunca tem Ana+Bia nem Caio+Duda inteiros como adversário de si mesmo
  previa.times.forEach(time => assert.equal(new Set(time).size, 2));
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
    const linhasDoOrganizador = linhasNaTela(organizador);
    const sala = { id: ID_SALA, role: 'viewer', status: 'active', revision: 7, plan: salvo.plano, state: salvo.estado };
    const fetch = async endereco => (endereco === `/api/sessions/${ID_SALA}`
      ? { ok: true, status: 200, json: async () => structuredClone(sala) }
      : { ok: false, status: 400, json: async () => ({ error: 'não esperado' }) });
    visualizador = await Sortear.abrir({ semente: 77, hash: `?visualizador=${ID_SALA}#visualizador=${TOKEN}`, fetch });
    await esperarAte(() => visualizador.el('sharedQueue').children.length > 0, { descricao: 'prévia no resumo do visualizador' });
    assert.equal(visualizador.el('sharedQueueTitle').textContent, 'Próximos times · prévia');
    assert.deepEqual([...visualizador.el('sharedQueue').children].map(li => li.textContent), linhasDoOrganizador);
    assert.equal(visualizador.el('sharedQueueNote').hidden, false);
    assert.ok(!linhasDoOrganizador.join(' ').includes('Carol'), 'ausente fora da prévia');
    assert.deepEqual(visualizador.erros(), []);
    assert.deepEqual(organizador.erros(), []);
  } finally { organizador.fechar(); if (visualizador) visualizador.fechar(); }
});

test('F-032 · texto da chance: de 5 em 5%, "<5%" quando daria 0 e "100%" só para quem apareceu em todas', () => {
  const linha = chance => DuplasModelo2.linhasDaPrevia({ tamanho: 2, times: [['Ana', 'Bia']], chances: [chance] })[0];
  const casos = [[1.25, '<5%'], [2.5, '5%'], [35, '35%'], [36.25, '35%'], [38.75, '40%'], [97.5, '95%'], [98.75, '95%'], [100, '100%']];
  casos.forEach(([chance, texto]) => assert.equal(linha(chance), 'Dupla: Ana + Bia · ' + texto, 'chance ' + chance));
  assert.equal(DuplasModelo2.linhasDaPrevia({ tamanho: 3, times: [['A', 'B', 'C']], chances: [50] })[0], 'Trio: A + B + C · 50%');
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
      const linhasDoOrganizador = (await conferirPreviaNaTela(organizador, 'organizador, jogo ' + jogo))
        && linhasNaTela(organizador);
      // mesmo resultado pelo caminho do organizador (Fila, com as vagas) e pela entrada vinda da sala (JSON)
      const daSala = JSON.parse(JSON.stringify(sala));
      assert.deepEqual(DuplasModelo2.linhasDaPrevia(moduloNovo().previaModelo2(moduloNovo().entradaDaPreviaModelo2(daSala.plan, daSala.state, null))),
        linhasDoOrganizador, 'jogo ' + jogo + ': entrada vinda da sala = organizador');
      if (visualizador) visualizador.fechar();
      visualizador = await Sortear.abrir({ semente: 400 + jogo, hash: `?visualizador=${ID_SALA}#visualizador=${TOKEN}`, fetch });
      await esperarAte(() => visualizador.el('sharedQueue').children.length > 0, { tempoMaximo: 15000, descricao: 'prévia no resumo do visualizador' });
      assert.deepEqual([...visualizador.el('sharedQueue').children].map(li => li.textContent), linhasDoOrganizador, 'jogo ' + jogo + ': visualizador = organizador');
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
    assert.deepEqual(linhasNaTela(s), [], 'sem times antigos enquanto calcula');
    assert.ok(textoDaFila(s).includes('Pote · quem está há mais tempo sem jogar entra primeiro.'), 'pote aparece na hora');
    // ausência antes de terminar: o cálculo recomeça com o estado novo
    const fora = s.consulta().quadra.length ? s.salvo().plano.participantes.find(p => !s.consulta().quadra.some(id => s.consulta().times[id].includes(p.n))).n : null;
    s.ausentarPorNome(fora);
    const previa = await conferirPreviaNaTela(s, 'depois do toque e da ausência');
    assert.ok(!previa.times.flat().includes(fora), 'ausente fora da prévia');
    console.log('  F-029 · tentativa 2 · toque em "Venceu" (trio 12, jsdom), ms: ' + tempoDoToque.toFixed(1));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
