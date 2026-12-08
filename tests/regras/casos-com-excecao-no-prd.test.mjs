// Grupo 1 · Regras para as quais o PRD permite exceção (01-requisitos.md, item 13): testadas só aqui, com casos
// montados à mão em que o resultado esperado é um só. Não entram nas regras que nunca quebram da simulação.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';

const pessoa = (n, g) => ({ n, g, nv: 2 });

async function comSorteio(config, caso, semente = 71) {
  const s = await Sortear.abrir({ semente });
  try {
    const r = await s.sortear(config);
    assert.ok(r.ok, r.erro);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}
const homensNo = (salvo, time) => time.filter(n => salvo.plano.participantes.find(p => p.n === n)?.g === 'M').length;

// Prioridade de mistos: o PRD diz que o app "prioriza" times mistos; com 2 homens e 2 mulheres é sempre possível.
test('Prioridade de mistos (dupla fixa, 2 homens e 2 mulheres): as duas duplas são mistas', () =>
  comSorteio({ modo: 'dupla-fixa', misto: true, pessoas: [pessoa('Ana', 'F'), pessoa('Bia', 'F'), pessoa('Caio', 'M'), pessoa('Duda', 'M')] }, async s => {
    const salvo = s.salvo();
    salvo.plano.fases[0].times.forEach(time => assert.equal(homensNo(salvo, time), 1, time.join(' + ')));
  }));

// Limite "até": testado só onde pode ser cumprido.
test('Limite de homens "até 1" (trio fixo, 2 homens e 4 mulheres): nenhum trio passa de 1 homem', () =>
  comSorteio({ modo: 'trio-fixo', misto: true, maxHomens: 1, regraMax: 'ate',
    pessoas: [pessoa('Ana', 'F'), pessoa('Bia', 'F'), pessoa('Eva', 'F'), pessoa('Fabi', 'F'), pessoa('Caio', 'M'), pessoa('Duda', 'M')] }, async s => {
    const salvo = s.salvo();
    salvo.plano.fases[0].times.forEach(time => assert.ok(homensNo(salvo, time) <= 1, time.join(' + ')));
  }));

// Limite "exato" impossível: o PRD permite afrouxar, com aviso do ajuste (comportamento atual: usa 2 e avisa).
test('Limite de homens "exato 1" impossível (trio fixo, 4 homens e 2 mulheres): o sorteio afrouxa o limite e avisa', () =>
  comSorteio({ modo: 'trio-fixo', misto: true, maxHomens: 1, regraMax: 'exato',
    pessoas: [pessoa('Ana', 'M'), pessoa('Bia', 'M'), pessoa('Caio', 'M'), pessoa('Duda', 'M'), pessoa('Eva', 'F'), pessoa('Fabi', 'F')] }, async s => {
    const salvo = s.salvo();
    const avisos = salvo.linhas.filter(l => l[0] === 'm').map(l => l[1]);
    assert.ok(avisos.includes('Com essa proporção de homens e mulheres não dá para respeitar o limite de 1 (exato) homens por time; foi usado 2 (exato).'), avisos.join(' | '));
    salvo.plano.fases[0].times.forEach(time => assert.equal(homensNo(salvo, time), 2));
  }));

// Ordem de entrada no Modelo 1 (F-010): entra o próximo time compatível; o pulado fica no mesmo lugar.
test('Ordem de entrada na dupla dinâmica Modelo 1 (5 pessoas): entra o primeiro time da fila sem ninguém do vencedor; os pulados ficam no lugar', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: ['Ana', 'Bia', 'Caio', 'Duda', 'Eva'] }, async s => {
    let conferidos = 0;
    for (let passo = 0; passo < 6; passo++) {
      const q = s.consulta();
      const W = q.quadra[0];
      const doVencedor = new Set(q.times[W].map(chavePessoa));
      const fila = q.idsDaFila();
      const compativel = fila.find(id => !q.times[id].some(n => doVencedor.has(chavePessoa(n))));
      const permanece = (q.fase.sequencia?.[W] || 1) < 2;
      s.venceu(W);
      const d = s.consulta();
      if (!permanece || compativel === undefined) continue;   // vencedor sai ou nenhum compatível: outro caso
      assert.ok(d.quadra.includes(W) && d.quadra.includes(compativel), 'passo ' + passo + ': entrou o primeiro compatível');
      const pulados = fila.slice(0, fila.indexOf(compativel));
      assert.deepEqual(d.idsDaFila().slice(0, pulados.length), pulados, 'os pulados continuam no começo da fila');
      conferidos++;
    }
    assert.ok(conferidos > 0, 'pelo menos uma entrada conferida');
  }));

// Justiça do Modelo 2: com 5 pessoas e 1 reserva, quem está de fora há mais tempo entra na próxima partida.
test('Justiça da dupla Modelo 2 (5 pessoas): a pessoa que ficou de fora entra na partida seguinte', () =>
  comSorteio({ modo: 'dupla-modelo2', pessoas: ['Ana', 'Bia', 'Caio', 'Duda', 'Eva'] }, async s => {
    s.vencedorPermanece(false);
    for (let passo = 0; passo < 4; passo++) {
      const q = s.consulta();
      const naQuadra = new Set(q.nomesNaQuadra().map(chavePessoa));
      const deFora = q.ativos.map(p => chavePessoa(p.n)).filter(n => !naQuadra.has(n));
      s.venceuLado(0);
      const agora = new Set(s.consulta().nomesNaQuadra().map(chavePessoa));
      deFora.forEach(n => assert.ok(agora.has(n), 'passo ' + passo + ': ' + n + ' entra'));
    }
  }));
