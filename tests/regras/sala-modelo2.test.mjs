// Grupo 1 · F-030 (Parte 3): a sala sincronizada monta os mesmos times que o Sortear local, conta as duplas do mesmo
// jeito e mostra a mesma prévia, partida a partida (tests/apoio/sala-simulada.mjs). Sem banco, sem Docker, sem
// navegador: o servidor é simulado em memória com as conferências reais de lib/server; o placar da sala usa o
// mesmo código da tela (lib/client/shared-session-logic.mjs); o Sortear da sala é o Sortear em modo organizador.
//
// Combinações (regra 38 dos requisitos): D1 desl/lig, D3 desl/lig, D6 lig, D13 desl, D16 lig, T1 desl, T5 e A1,
// 20 competições de 20 jogos cada. Desde a F-031, dentro de uma mesma competição os dois caminhos de fim de partida
// se misturam (placar da sala ou Sortear da sala, sorteado partida a partida pela semente), e a lista de duplas
// guardada no plano da sala também é comparada, exatamente, com a do Sortear local. A falha que impedia isso
// ("sala-plano-modelo2-desatualizado", que já existia antes da F-030) foi corrigida na F-031.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirLink } from '../apoio/acoes.mjs';
import { criarGerador, derivarSemente } from '../apoio/aleatorio.mjs';
import {
  SALA_COMBINACOES, SALA_VOLUME, prepararCombinacao, jogarCompeticao, iniciarCompeticao, jogarPartida, conferir,
  errosDasJanelas, fecharCombinacao, retrato, terminarPeloPlacar, terminarPeloSortearDaSala, DuplasNoNode,
  projectLocalCommand, model2PreviewInputOf, validatePlan, validateState, validateSnapshot, operatorPlanCompatible,
  ServidorSimulado, paraFormatoAntigo
} from '../apoio/sala-simulada.mjs';

const texto = d => 'semente ' + d.semente + ', partida ' + d.partida + ' (' + d.caminho + '): ' + d.diferenca;
const contagem = lista => lista.reduce((mapa, k) => ({ ...mapa, [k]: (mapa[k] || 0) + 1 }), {});
// F-031: a sequência de caminhos tem a troca (ou o trecho) pedida, ex.: ['sortear', 'placar']
const temTrecho = (caminhos, trecho) => caminhos.some((_, i) => trecho.every((c, j) => caminhos[i + j] === c));

// ---------- as combinações da regra 38 ----------
for (const id of SALA_COMBINACOES) {
  test('F-030 · sala × Sortear local · ' + id + ': ' + SALA_VOLUME.competicoes + ' competições de ' + SALA_VOLUME.jogos
    + ' jogos (placar da sala e Sortear da sala misturados na mesma competição, F-031) com os mesmos times, a mesma contagem'
    + ' (andamento e plano), o mesmo pote e a mesma prévia', async () => {
    const ctx = await prepararCombinacao(id);
    const diferencas = [], erros = [];
    const trocas = { 'Sortear da sala → placar da sala e placar da sala → Sortear da sala': 0, 'Sortear, Sortear, placar': 0 };
    try {
      for (let i = 1; i <= SALA_VOLUME.competicoes; i++) {
        const d = await jogarCompeticao(ctx, i);
        if (d) diferencas.push(d);
        erros.push(...errosDasJanelas(ctx));
        const c = ctx.caminhos.slice(0, d ? d.partida : undefined);
        if (temTrecho(c, ['sortear', 'placar']) && temTrecho(c, ['placar', 'sortear'])) trocas['Sortear da sala → placar da sala e placar da sala → Sortear da sala']++;
        if (temTrecho(c, ['sortear', 'sortear', 'placar'])) trocas['Sortear, Sortear, placar']++;
      }
    } finally { fecharCombinacao(ctx); }
    assert.deepEqual(erros, [], id + ': erros no console das janelas');
    if (diferencas.length) {
      throw new Error(id + ': ' + diferencas.length + ' competição(ões) com diferença entre a sala e o Sortear local.\n'
        + diferencas.slice(0, 3).map(texto).join('\n\n'));
    }
    for (const [trecho, competicoes] of Object.entries(trocas)) assert.ok(competicoes >= 1, id + ': nenhuma competição com ' + trecho);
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
    assert.equal(DuplasNoNode.previaModelo2(entrada).resultados.length, 2);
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

// ---------- ex-falha conhecida "sala-plano-modelo2-desatualizado" (achada na F-030; corrigida na F-031) ----------
test('F-031 · na sala, depois de partidas terminadas pelo Sortear da sala, o fim de partida pelo placar da sala monta com a lista de duplas '
  + 'completa (plano e andamento iguais) e a sala monta os mesmos times que o Sortear local (corrigida: sala-plano-modelo2-desatualizado)', async () => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    const d = await jogarCompeticao(ctx, 1, { caminhos: 'misturado' });
    assert.equal(d, null, d && texto(d));
  } finally { fecharCombinacao(ctx); }
});

// ---------- F-031: casos montados à mão com troca de caminho (regra 15 e critérios 9 a 12 e 22) ----------
// Uma troca simples (Sortear da sala → placar da sala) não pegava a falha, porque o placar regrava os times em
// quadra; o que perdia duplas era a sequência Sortear, Sortear, placar (ou uma dupla repetida perder a contagem).
const S = 'sortear', P = 'placar';
const sortearLado = aleatorio => { const lado = aleatorio() < 0.5 ? 0 : 1; aleatorio(); return lado; };   // como jogarCompeticao

// lista do formato atual no plano e no andamento da sala
function listasDaSala(sala) {
  const lista = m => (m.usadasPorFormato?.[String(m.tamanho)] || m.usadas || []).slice();
  return { plano: lista(sala.plan.fases[0].modelo2), andamento: lista(sala.state.fases[0].modelo2) };
}

// joga os caminhos nos dois lados (Sortear local e sala), conferindo cada partida. Devolve, por partida, a sala
// depois dela, o lado vencedor e as montagens. papeis: { [partida]: 'operator' } para o placar do operador.
async function jogarSequencia(ctx, aleatorio, caminhos, { primeira = 1, papeis = {} } = {}) {
  const feitas = [];
  for (const [i, caminho] of caminhos.entries()) {
    const partida = primeira + i, lado = sortearLado(aleatorio);
    const d = await jogarPartida(ctx, partida, lado, caminho, { papel: papeis[partida] || 'organizer' });
    assert.equal(d, null, 'partida ' + partida + ' (' + caminho + (papeis[partida] ? ', ' + papeis[partida] : '') + '): ' + d);
    feitas.push({ partida, lado, caminho, sala: ctx.servidor.ler(), chamadas: ctx.sorteio.chamadas.slice() });
  }
  return feitas;
}

// conta 'chave×n' (resumo das opções da montagem) de volta em { chave: n }
const vezesDasOpcoes = usadas => Object.fromEntries(usadas.map(x => [x.slice(0, x.lastIndexOf('×')), Number(x.slice(x.lastIndexOf('×') + 1))]));

test('F-031 · casos à mão com troca de caminho (Dupla Modelo 2, D3 desligado): Sortear, Sortear, placar; Desfazer depois da troca; '
  + 'sala antiga; lista incompleta de antes da correção; operador', async t => {
  const ctx = await prepararCombinacao('D3-desl');
  try {
    await t.test('critério 9: a dupla formada numa partida pelo Sortear da sala está na lista e conta na montagem da partida seguinte pelo placar da sala', async () => {
      const semente = ctx.sementeBase + 1;
      await iniciarCompeticao(ctx, semente);
      const feitas = await jogarSequencia(ctx, criarGerador(derivarSemente(semente, 2)), [S, S, P]);
      const daPrimeira = listasDaSala(feitas[0].sala).andamento;
      const montagem = feitas[2].chamadas.find(c => c.lado === 'placar da sala');
      assert.ok(montagem, 'a partida 3 foi montada pelo placar da sala');
      const vezes = vezesDasOpcoes(montagem.opcoes.usadas);
      for (const [dupla, n] of Object.entries(contagem(daPrimeira))) assert.ok((vezes[dupla] || 0) >= n, dupla + ' (gravada pelo Sortear da sala) conta na montagem do placar: ' + (vezes[dupla] || 0) + ' de ' + n);
      const fim = listasDaSala(feitas[2].sala);
      assert.deepEqual(fim.plano, fim.andamento, 'plano e andamento com a mesma lista');
      assert.deepEqual(fim.andamento.slice(0, daPrimeira.length), daPrimeira, 'nada sai da lista');
    });

    await t.test('critério 10: Desfazer logo depois de uma troca de caminho volta lista e contagem; a partida jogada de novo dá os mesmos times que o Sortear local', async () => {
      for (const caminhos of [[S, S, P, P, S], [P, P, S, S, P]]) {
        const nome = caminhos.slice(0, 3).join(', ');
        const semente = ctx.sementeBase + 2;
        await iniciarCompeticao(ctx, semente);
        const aleatorio = criarGerador(derivarSemente(semente, 2));
        await jogarSequencia(ctx, aleatorio, caminhos.slice(0, 2));
        const antes = ctx.servidor.ler();
        const [terceira] = await jogarSequencia(ctx, aleatorio, [caminhos[2]], { primeira: 3 });
        const chamadaLocal = terceira.chamadas.find(c => c.lado === 'Sortear local');
        assert.equal(ctx.servidor.desfazer().status, 200);
        const desfeito = ctx.servidor.ler();
        assert.deepEqual(retrato(desfeito.plan, desfeito.state), retrato(antes.plan, antes.state), nome + ': a sala volta à de antes da partida 3 (inclusive a lista do plano)');
        assert.deepEqual(listasDaSala(desfeito), listasDaSala(antes), nome + ': lista com a contagem de antes');
        assert.deepEqual(listasDaSala(desfeito).plano, listasDaSala(desfeito).andamento, nome + ': plano e andamento iguais depois do Desfazer');
        // a partida 3 de novo, com o mesmo resultado e o mesmo sorteio (o Sortear local já está nela)
        ctx.sorteio.partida = 3; ctx.sorteio.chamadas = [chamadaLocal];
        let organizador;
        if (caminhos[2] === P) organizador = terminarPeloPlacar(ctx, terceira.lado);
        else { await terminarPeloSortearDaSala(ctx, ctx.salaSortear, terceira.lado); const snap = ctx.salaSortear.snapshot(); organizador = { plan: snap.plano, state: snap.estado }; }
        assert.equal(conferir(ctx, organizador, caminhos[2], { previaCompleta: true }), null, nome + ': partida 3 jogada de novo');
        await jogarSequencia(ctx, aleatorio, caminhos.slice(3), { primeira: 4 });
      }
    });

    await t.test('critério 12: sala antiga (lista de antes da F-030) com os caminhos misturados monta sem erro e sem travar, igual ao Sortear local', async () => {
      const d = await jogarCompeticao(ctx, 600, { caminhos: 'misturado', inicio: { jogosAntes: 6, converterParaSalaAntiga: true }, volume: { ...SALA_VOLUME, jogos: 14 } });
      assert.equal(d, null, d && texto(d));
      assert.ok(temTrecho(ctx.caminhos, [S, P]) && temTrecho(ctx.caminhos, [P, S]), 'os dois caminhos se alternaram: ' + ctx.caminhos.join(', '));
      const fim = ctx.servidor.ler();
      assert.equal(fim.state.fases[0].bloqueada, false, 'a fila não travou');
      assert.equal(fim.state.historico.length, 6 + 14, 'todas as partidas jogadas');
    });

    await t.test('critério 22: sala com a lista incompleta (gravada antes da correção) continua montando; nada mais sai e as duplas que faltavam não voltam pelo histórico', async () => {
      const semente = ctx.sementeBase + 3;
      await iniciarCompeticao(ctx, semente);
      const aleatorio = criarGerador(derivarSemente(semente, 2));
      await jogarSequencia(ctx, aleatorio, [P, S, P, P]);
      // tira da lista (plano e andamento) duas duplas já jogadas que não estão em quadra, como numa sala que as esqueceu
      const sala = ctx.servidor.ler();
      const naQuadra = r => retrato(r.plan, r.state).quadra.map(DuplasNoNode.chaveDupla);
      const completa = listasDaSala(sala).andamento;
      const esquecidas = [...new Set(completa)].filter(k => !naQuadra(sala).includes(k)).slice(0, 2);
      assert.equal(esquecidas.length, 2, 'há duas duplas já jogadas fora da quadra');
      let anterior = completa.filter(k => !esquecidas.includes(k));
      for (const m of [sala.plan.fases[0].modelo2, sala.state.fases[0].modelo2]) { m.usadasPorFormato = { ...m.usadasPorFormato, 2: anterior.slice() }; m.usadas = m.usadasPorFormato['2']; }
      ctx.servidor.gravar(sala.plan, sala.state, { commandId: 'lista-incompleta', commandType: 'state.update', beforeState: ctx.servidor.state });
      // daqui em diante só a sala joga (ela já começou diferente do Sortear local, o que é esperado)
      for (const [i, caminho] of [S, S, P, P, S].entries()) {
        const lado = sortearLado(aleatorio);
        ctx.sorteio.partida = 100 + i; ctx.sorteio.chamadas = [];
        if (caminho === P) terminarPeloPlacar(ctx, lado); else await terminarPeloSortearDaSala(ctx, ctx.salaSortear, lado);
        const depois = ctx.servidor.ler();
        const { plano, andamento } = listasDaSala(depois);
        const rotulo = 'partida ' + (5 + i) + ' (' + caminho + ')';
        assert.deepEqual(plano, andamento, rotulo + ': plano e andamento iguais');
        assert.deepEqual(andamento.slice(0, anterior.length), anterior, rotulo + ': a lista anterior continua no começo (nada sai)');
        for (const k of andamento.slice(anterior.length)) assert.ok(naQuadra(depois).includes(k), rotulo + ': ' + k + ' entrou na lista sem ter entrado em quadra');
        assert.equal(depois.state.fases[0].bloqueada, false, rotulo + ': a fila não travou');
        anterior = andamento;
      }
      assert.deepEqual(errosDasJanelas(ctx), []);
    });

    await t.test('critério 22 (variante): só o plano atrasado e o andamento completo; a partida seguinte pelo placar da sala fica igual ao Sortear local', async () => {
      const semente = ctx.sementeBase + 4;
      await iniciarCompeticao(ctx, semente);
      const aleatorio = criarGerador(derivarSemente(semente, 2));
      const feitas = await jogarSequencia(ctx, aleatorio, [P, P, S, S]);
      // o plano fica com a lista de depois da partida 2, como o Sortear da sala antigo deixava
      const sala = ctx.servidor.ler(), atrasada = listasDaSala(feitas[1].sala).plano;
      const m = sala.plan.fases[0].modelo2; m.usadasPorFormato = { ...m.usadasPorFormato, 2: atrasada }; m.usadas = m.usadasPorFormato['2'];
      ctx.servidor.gravar(sala.plan, sala.state, { commandId: 'plano-atrasado', commandType: 'state.update', beforeState: ctx.servidor.state });
      await jogarSequencia(ctx, aleatorio, [P, S, P], { primeira: 5 });
    });

    await t.test('regra 8: partida pelo Sortear da sala (organizador) e a seguinte pelo placar do operador: o servidor aceita e a lista fica completa', async () => {
      const semente = ctx.sementeBase + 5;
      await iniciarCompeticao(ctx, semente);
      const feitas = await jogarSequencia(ctx, criarGerador(derivarSemente(semente, 2)), [S, S, P, S, P], { papeis: { 3: 'operator', 5: 'operator' } });
      assert.deepEqual(ctx.servidor.recusas, [], 'nenhuma recusa do servidor');
      const fim = listasDaSala(feitas.at(-1).sala);
      assert.deepEqual(fim.plano, fim.andamento);
    });
    assert.deepEqual(errosDasJanelas(ctx), []);
  } finally { fecharCombinacao(ctx); }
});

test('F-031 · critério 11: Trio Modelo 2 (T1 desligado) com os caminhos alternados: a lista de trios não perde trios e os times são iguais aos do Sortear local', async () => {
  const ctx = await prepararCombinacao('T1-desl');
  try {
    const semente = ctx.sementeBase + 1;
    const salvo = await iniciarCompeticao(ctx, semente);
    const feitas = await jogarSequencia(ctx, criarGerador(derivarSemente(semente, 2)), [S, S, P, P, S, S, P, S, P, P, S, P]);
    let anterior = listasDaSala({ plan: salvo.plano, state: salvo.estado }).andamento;
    for (const f of feitas) {
      const { plano, andamento } = listasDaSala(f.sala);
      assert.deepEqual(plano, andamento, 'partida ' + f.partida + ': plano e andamento iguais');
      assert.deepEqual(andamento.slice(0, anterior.length), anterior, 'partida ' + f.partida + ' (' + f.caminho + '): nenhum trio sai da lista');
      assert.equal(new Set(andamento).size, andamento.length, 'partida ' + f.partida + ': trio sem repetição');
      anterior = andamento;
    }
    assert.deepEqual(errosDasJanelas(ctx), []);
  } finally { fecharCombinacao(ctx); }
});
