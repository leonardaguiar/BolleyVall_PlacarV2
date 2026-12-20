// Grupo 1 · F-030 (Parte 3): a sala sincronizada monta os mesmos times que o Sortear local, conta as duplas do mesmo
// jeito e mostra a mesma prévia, partida a partida (tests/apoio/sala-simulada.mjs). Sem banco, sem Docker, sem
// navegador: o servidor é simulado em memória com as conferências reais de lib/server; o placar da sala usa o
// mesmo código da tela (lib/client/shared-session-logic.mjs); o Sortear da sala é o Sortear em modo organizador.
//
// Combinações (regra 38 dos requisitos): D1 desl/lig, D3 desl/lig, D6 lig, D13 desl, D16 lig, T1 desl, T5 e A1,
// 20 competições de 20 jogos cada. Em cada competição, todas as partidas terminam pelo mesmo caminho (ímpares:
// placar da sala; pares: Sortear da sala). Misturar os dois caminhos na mesma competição esbarra numa falha que já
// existia antes da F-030 (ver o TODO no fim deste arquivo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirLink } from '../apoio/acoes.mjs';
import {
  SALA_COMBINACOES, SALA_VOLUME, prepararCombinacao, jogarCompeticao, iniciarCompeticao, jogarPartida, conferir,
  errosDasJanelas, fecharCombinacao, retrato, terminarPeloPlacar, terminarPeloSortearDaSala, DuplasNoNode,
  projectLocalCommand, model2PreviewInputOf, validatePlan, validateState, validateSnapshot, operatorPlanCompatible,
  ServidorSimulado, paraFormatoAntigo
} from '../apoio/sala-simulada.mjs';

const texto = d => 'semente ' + d.semente + ', partida ' + d.partida + ' (' + d.caminho + '): ' + d.diferenca;
const contagem = lista => lista.reduce((mapa, k) => ({ ...mapa, [k]: (mapa[k] || 0) + 1 }), {});

// ---------- as combinações da regra 38 ----------
for (const id of SALA_COMBINACOES) {
  test('F-030 · sala × Sortear local · ' + id + ': ' + SALA_VOLUME.competicoes + ' competições de ' + SALA_VOLUME.jogos
    + ' jogos (placar da sala e Sortear da sala) com os mesmos times, a mesma contagem, o mesmo pote e a mesma prévia', async () => {
    const ctx = await prepararCombinacao(id);
    const diferencas = [], erros = [];
    try {
      for (let i = 1; i <= SALA_VOLUME.competicoes; i++) {
        const d = await jogarCompeticao(ctx, i);
        if (d) diferencas.push(d);
        erros.push(...errosDasJanelas(ctx));
      }
    } finally { fecharCombinacao(ctx); }
    assert.deepEqual(erros, [], id + ': erros no console das janelas');
    if (diferencas.length) {
      throw new Error(id + ': ' + diferencas.length + ' competição(ões) com diferença entre a sala e o Sortear local.\n'
        + diferencas.slice(0, 3).map(texto).join('\n\n'));
    }
  });
}

// ---------- casos montados à mão (regra 37) ----------

// conta as entradas em quadra pelo que aconteceu em cada partida (o caso da montagem: 'fica' = só o desafiante entra)
function entradasEsperadas(antes, depois, caso, vencedorLado) {
  const chaves = r => r.quadra.map(DuplasNoNode.chaveDupla);
  if (caso === 'fica') return chaves(depois).filter(k => k !== chaves(antes)[vencedorLado]);
  return chaves(depois);
}

test('F-030 · critérios 14 e 28: a dupla que vence e fica conta 1 vez; a dupla que sai e volta soma mais 1 (sala e Sortear local)', async () => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    for (const caminho of ['placar', 'sortear']) {
      const semente = ctx.sementeBase + 900 + (caminho === 'placar' ? 1 : 2);
      const salvo = await iniciarCompeticao(ctx, semente);
      const esperado = contagem(retrato(salvo.plano, salvo.estado).quadra.map(DuplasNoNode.chaveDupla));
      let ficou = 0;
      for (let partida = 1; partida <= 16; partida++) {
        const antes = retrato(ctx.local.salvo().plano, ctx.local.salvo().estado);
        const lado = partida % 3 === 0 ? 1 : 0;
        const diferenca = await jogarPartida(ctx, partida, lado, caminho);
        assert.equal(diferenca, null, caminho + ', partida ' + partida + ': ' + diferenca);
        const caso = ctx.sorteio.chamadas[0]?.opcoes.caso;
        if (caso === 'fica') ficou++;
        const depoisLocal = ctx.local.salvo();
        entradasEsperadas(antes, retrato(depoisLocal.plano, depoisLocal.estado), caso, lado).forEach(k => { esperado[k] = (esperado[k] || 0) + 1; });
        const doServidor = ctx.servidor.ler();
        for (const [rotulo, r] of [['Sortear local', retrato(depoisLocal.plano, depoisLocal.estado)], ['sala', retrato(doServidor.plan, doServidor.state)]]) {
          assert.deepEqual(contagem(r.usadas[2]), esperado, caminho + ', partida ' + partida + ', ' + rotulo + ': contagem = entradas em quadra');
        }
      }
      assert.ok(ficou >= 3, caminho + ': o vencedor ficou em pelo menos 3 partidas (' + ficou + ')');
      assert.ok(Object.values(esperado).some(v => v >= 2), caminho + ': alguma dupla saiu e voltou a ser formada');
    }
    assert.deepEqual(errosDasJanelas(ctx), []);
  } finally { fecharCombinacao(ctx); }
});

test('F-030 · critério 29: Desfazer na sala volta a lista e a contagem; a partida jogada de novo dá os mesmos times que o Sortear local', async () => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    for (const caminho of ['placar', 'sortear']) {
      await iniciarCompeticao(ctx, ctx.sementeBase + 950 + (caminho === 'placar' ? 1 : 2));
      for (let partida = 1; partida <= 4; partida++) assert.equal(await jogarPartida(ctx, partida, partida % 2, caminho), null);
      const antes = ctx.servidor.ler();
      assert.equal(await jogarPartida(ctx, 5, 0, caminho), null, caminho + ': partida 5');
      const chamadaLocal = ctx.sorteio.chamadas.find(c => c.lado === 'Sortear local');
      // Desfazer do organizador (o servidor restaura o andamento e o plano de antes)
      assert.equal(ctx.servidor.desfazer().status, 200);
      const desfeito = ctx.servidor.ler();
      assert.deepEqual(retrato(desfeito.plan, desfeito.state), retrato(antes.plan, antes.state), caminho + ': depois do Desfazer, a sala volta a ser a de antes da partida 5');
      assert.deepEqual(desfeito.state.fases[0].modelo2.usadasPorFormato, antes.state.fases[0].modelo2.usadasPorFormato, caminho + ': lista de duplas com a contagem de antes');
      // a mesma partida de novo, com o mesmo resultado e o mesmo sorteio (o Sortear local já está nela)
      ctx.sorteio.partida = 5; ctx.sorteio.chamadas = [chamadaLocal];
      let organizador;
      if (caminho === 'placar') organizador = terminarPeloPlacar(ctx, 0);
      else { await terminarPeloSortearDaSala(ctx, ctx.salaSortear, 0); const snap = ctx.salaSortear.snapshot(); organizador = { plan: snap.plano, state: snap.estado }; }
      assert.equal(conferir(ctx, organizador, caminho, { previaCompleta: true }), null, caminho + ': partida 5 jogada de novo');
      for (let partida = 6; partida <= 8; partida++) assert.equal(await jogarPartida(ctx, partida, partida % 2, caminho), null, caminho + ': partida ' + partida);
    }
    assert.deepEqual(errosDasJanelas(ctx), []);
  } finally { fecharCombinacao(ctx); }
});

test('F-030 · critério 30: sala no formato antigo (lista sem repetição e sem as duplas em quadra) continua montando, igual ao Sortear', async () => {
  for (const id of ['D3-desl', 'T1-desl']) {
    const ctx = await prepararCombinacao(id);
    try {
      // o formato antigo: sem repetição e sem as duplas que só entraram agora (as da quadra)
      await iniciarCompeticao(ctx, ctx.sementeBase + 499, { jogosAntes: 6 });
      const atual = ctx.local.salvo(), antigo = paraFormatoAntigo(atual);
      const lista = antigo.estado.fases[0].modelo2.usadas, naQuadra = retrato(atual.plano, atual.estado).quadra.map(DuplasNoNode.chaveDupla);
      assert.equal(new Set(lista).size, lista.length, id + ': formato antigo sem repetição');
      naQuadra.forEach(k => assert.ok(!lista.includes(k) || atual.estado.fases[0].modelo2.usadas.filter(x => x === k).length > 1, id + ': ' + k + ' (em quadra) fora da lista antiga'));
      for (const indice of [1, 2]) {   // 1: placar da sala; 2: Sortear da sala
        const d = await jogarCompeticao(ctx, 500 + indice, {
          caminhos: indice === 1 ? 'placar' : 'sortear', inicio: { jogosAntes: 6, converterParaSalaAntiga: true },
          volume: { ...SALA_VOLUME, jogos: 14 }
        });
        assert.equal(d, null, id + ': ' + (d && texto(d)));
        const fim = ctx.servidor.ler();
        assert.equal(fim.state.fases[0].bloqueada, false, id + ': a fila não travou');
        assert.equal(fim.state.historico.length, 6 + 14, id + ': todas as partidas jogadas');
      }
      assert.deepEqual(errosDasJanelas(ctx), []);
    } finally { fecharCombinacao(ctx); }
  }
});

test('F-030 · visualizador: o plano que a sala envia leva os níveis, e a prévia dele é igual à do organizador (D16, níveis independentes do gênero)', async () => {
  const ctx = await prepararCombinacao('D16-lig');
  try {
    await iniciarCompeticao(ctx, ctx.sementeBase + 700);
    for (let partida = 1; partida <= 6; partida++) assert.equal(await jogarPartida(ctx, partida, partida % 2, partida % 2 ? 'placar' : 'sortear', { previaCompleta: true }), null);
    const visualizador = ctx.servidor.ler('viewer');
    const entrada = model2PreviewInputOf(visualizador.plan, visualizador.state);
    assert.deepEqual(entrada.niveis, { m1: 1, m2: 2, m3: 3, m4: 3, h1: 1, h2: 2, h3: 3, h4: 3 });
    assert.equal(DuplasNoNode.previaModelo2(entrada).times.length, 3);
  } finally { fecharCombinacao(ctx); }
});

test('F-030 · critério 31: as conferências da sala e do servidor aceitam a lista de duplas com repetições; o link "Compartilhar andamento" abre', async () => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    await iniciarCompeticao(ctx, ctx.sementeBase + 800);
    for (let partida = 1; partida <= 12; partida++) assert.equal(await jogarPartida(ctx, partida, partida % 2, 'placar'), null);
    const sala = ctx.servidor.ler();
    const lista = sala.plan.fases[0].modelo2.usadasPorFormato['2'];
    assert.ok(new Set(lista).size < lista.length, 'a lista tem duplas repetidas: ' + JSON.stringify(lista));
    // servidor: createSession, snapshot.replace (organizador e operador)
    assert.doesNotThrow(() => { validatePlan(sala.plan); validateState(sala.state); validateSnapshot(sala.plan, sala.state); });
    const comMaisRepeticoes = structuredClone(sala.plan);
    comMaisRepeticoes.fases[0].modelo2.usadasPorFormato['2'].push(lista[0], lista[0]);
    assert.equal(operatorPlanCompatible(sala.plan, comMaisRepeticoes), true, 'operatorPlanCompatible aceita a lista com repetições');
    const servidor = new ServidorSimulado(sala.plan, sala.state);
    assert.equal(servidor.comando({ expectedRevision: servidor.revision, commandId: 'op', type: 'snapshot.replace', data: { actionType: 'state.update', plan: comMaisRepeticoes, state: sala.state } }, 'operator').status, 200);
    // sala: projeção do placar e entrada da prévia
    const sessao = { ...servidor.ler(), state: { ...sala.state, placar: { a: 1, b: 0 } } };
    assert.ok(projectLocalCommand(sessao, 'match.finish'), 'projectLocalCommand com a lista com repetições');
    assert.ok(model2PreviewInputOf(sala.plan, sala.state), 'model2PreviewInputOf com a lista com repetições');
    // link "Compartilhar andamento" do Sortear local, com a lista com repetições
    const salvo = ctx.local.salvo();
    assert.ok(new Set(salvo.estado.fases[0].modelo2.usadas).size < salvo.estado.fases[0].modelo2.usadas.length);
    ctx.local.desenho(true);
    const link = await ctx.local.linkDoAndamento();
    ctx.local.desenho(false);
    assert.ok(link, 'link copiado');
    const outro = await abrirLink(link);
    try {
      assert.equal(outro.textoErro(), '', 'o link abre sem erro');
      assert.deepEqual(outro.salvo().estado.fases[0].modelo2.usadas, salvo.estado.fases[0].modelo2.usadas, 'a lista com a contagem chega igual');
      assert.deepEqual(outro.erros(), []);
    } finally { outro.fechar(); }
    assert.deepEqual(errosDasJanelas(ctx), []);
  } finally { fecharCombinacao(ctx); }
});

// ---------- falha conhecida (já existia antes da F-030; regra 40). Aprovada pelo usuário em 19/12/2026; correção: F-031 ----------
test('Falha conhecida (nova, F-030; já existia antes): na sala, depois de uma partida terminada pelo Sortear da sala, o fim de partida pelo '
  + 'placar da sala monta com a lista de duplas desatualizada do plano (plan.fases[i].modelo2), esquecendo as duplas gravadas pelo Sortear '
  + 'da sala; a sala passa a montar times diferentes dos do Sortear local.', { todo: 'falha conhecida (sala-plano-modelo2-desatualizado; correção: F-031)' }, async () => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    const d = await jogarCompeticao(ctx, 1, { caminhos: 'misturado' });
    assert.equal(d, null, d && texto(d));
  } finally { fecharCombinacao(ctx); }
});
