// Grupo 1 · Substituição (F-002) e ausências/participantes (public/fila.js), com casos montados à mão.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João'];

async function comSorteio(config, caso, semente = 41) {
  const s = await Sortear.abrir({ semente });
  try {
    assert.ok((await s.sortear(config)).ok);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}
const duplaFixa10 = { modo: 'dupla-fixa', pessoas: NOMES };

// troca no time da quadra (lado 0): sai a 1ª pessoa, entra a 1ª pessoa do 1º time da fila
function prepararTroca(s) {
  const q = s.consulta();
  const idQuadra = q.quadra[0], idFila = q.idsDaFila()[0];
  return { idQuadra, idFila, sai: q.times[idQuadra][0], entra: q.times[idFila][0], timeAntes: q.times[idQuadra].slice() };
}

test('Substituição "só nesta partida" (dupla fixa): no fim da partida a vaga volta para quem é do time', () =>
  comSorteio(duplaFixa10, async s => {
    const t = prepararTroca(s);
    assert.ok(s.substituir({ sai: t.sai, entra: t.entra, vale: 'partida' }));
    assert.ok(s.consulta().times[t.idQuadra].includes(t.entra));
    s.venceu(t.idQuadra);
    assert.deepEqual(s.consulta().times[t.idQuadra], t.timeAntes);
  }));

test('Substituição "definitiva" (dupla fixa): quem entra passa a ser do time', () =>
  comSorteio(duplaFixa10, async s => {
    const t = prepararTroca(s);
    assert.ok(s.substituir({ sai: t.sai, entra: t.entra, vale: 'definitiva' }));
    s.venceu(t.idQuadra);
    const time = s.consulta().times[t.idQuadra];
    assert.ok(time.includes(t.entra) && !time.includes(t.sai));
  }));

test('Substituição: dono da vaga marcado como ausente torna a troca definitiva', () =>
  comSorteio(duplaFixa10, async s => {
    const t = prepararTroca(s);
    s.substituir({ sai: t.sai, entra: t.entra, vale: 'partida' });
    s.ausentarPorNome(t.sai);
    assert.equal(s.consulta().fase.vagasTemporarias, undefined);
    s.venceu(t.idQuadra);
    assert.ok(s.consulta().times[t.idQuadra].includes(t.entra));
  }));

test('Substituição nos modos sem times fixos (dupla dinâmica): o painel não pergunta "Vale para" (só nesta partida)', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: NOMES.slice(0, 6) }, async s => {
    s.abrirSubstituicao();
    assert.ok(s.painelSubstituicao());
    assert.equal(s.doc.querySelector('#trackerQuadra input[name="substituirValePara"]'), null);
    s.clicar('substituir-voltar');
  }));

test('Ausência na quadra (dupla Modelo 2): a vaga vai para quem está há mais tempo sem jogar', () =>
  comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 9) }, async s => {
    for (let i = 0; i < 3; i++) s.venceuLado(0);
    const q = s.consulta();
    const ausente = q.timeDaQuadra(1)[0];
    const naQuadra = new Set(q.nomesNaQuadra().map(chavePessoa));
    const esperas = q.ativos.filter(p => !naQuadra.has(chavePessoa(p.n))).map(p => q.estado.gestao.stats[chavePessoa(p.n)]?.espera || 0);
    s.ausentarPorNome(ausente);
    const mensagem = s.salvo().estado.gestao.mensagem;
    const m = mensagem.match(/^Ausência coberta: (.+) entrou no lugar de (.+)\.$/);
    assert.ok(m, mensagem);
    assert.equal(m[2], ausente);
    const esperaDoSubstituto = q.estado.gestao.stats[chavePessoa(m[1])]?.espera || 0;
    assert.equal(esperaDoSubstituto, Math.max(...esperas));
    assert.ok(!s.consulta().nomesNaQuadra().includes(ausente));
  }));

test('Ausência com duplas sem reservas suficientes: a pessoa fica só nesta partida e o aviso explica', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 4) }, async s => {
    const ausente = s.consulta().timeDaQuadra(0)[0];
    s.ausentarPorNome(ausente);
    const mensagem = s.salvo().estado.gestao.mensagem;
    assert.match(mensagem, new RegExp('^Sem reservas suficientes para substituir ' + ausente + '\\.'));
    assert.match(mensagem, /menos de quatro pessoas/);
    assert.ok(s.consulta().nomesNaQuadra().includes(ausente));
  }));

test('Ausência no trio sem substitutos: a partida atual é refeita em duplas', () =>
  comSorteio({ modo: 'trio-fixo', pessoas: NOMES.slice(0, 6) }, async s => {
    s.ausentarPorNome(s.consulta().timeDaQuadra(0)[0]);
    const q = s.consulta();
    assert.equal(s.salvo().estado.gestao.mensagem, 'Não foi possível manter dois trios completos; a partida atual foi refeita em duplas.');
    assert.ok(q.quadra.every(id => q.times[id].length === 2));
  }));

test('Menos de 4 pessoas disponíveis bloqueia as próximas partidas, com aviso', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES.slice(0, 5) }, async s => {
    const q = s.consulta();
    const reserva = q.participantes.find(p => !q.nomesNaQuadra().includes(p.n)).n;
    s.ausentarPorNome(reserva);
    s.ausentarPorNome(s.consulta().timeDaQuadra(0)[0]);
    assert.match(s.salvo().estado.gestao.mensagem, /menos de quatro pessoas disponíveis/);
    s.venceuLado(1);
    assert.equal(s.consulta().fase.bloqueada, true);
  }));

test('Pessoa adicionada durante a partida entra nos sorteios futuros', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: NOMES.slice(0, 5) }, async s => {
    s.incluir('Rafa', 'F', 2);
    assert.ok(s.consulta().participantes.some(p => p.n === 'Rafa'));
    assert.match(s.salvo().estado.gestao.mensagem, /^Pessoa adicionada\./);
  }));
