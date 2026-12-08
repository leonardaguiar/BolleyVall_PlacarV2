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

// ---------- F-014: troca "só nesta partida" em cadeia (uma pessoa, um lugar) ----------

// ninguém repetido somando a quadra e os times da fila (modos fixos) ou só a quadra (modos dinâmicos)
function semPessoaRepetida(q, comFila) {
  const ids = comFila ? [...q.quadra, ...q.idsDaFila()] : q.quadra;
  const nomes = ids.flatMap(id => q.times[id] || []).map(chavePessoa);
  assert.equal(new Set(nomes).size, nomes.length, ids.map(id => (q.times[id] || []).join(' + ')).join(' | '));
}
const ordenado = lista => [...lista].sort();

// dupla dinâmica com 6 pessoas: lado 0 = [a1, a2], reservas r1 e r2
function papeisDaDuplaDinamica(s) {
  const q = s.consulta();
  const naQuadra = new Set(q.nomesNaQuadra());
  const [r1, r2] = q.participantes.map(p => p.n).filter(n => !naQuadra.has(n));
  const idA = q.quadra[0], [a1, a2] = q.times[idA];
  return { idA, a1, a2, r1, r2 };
}

test('F-014 · Fluxo 1 (dupla dinâmica): na ausência, quem tem vaga guardada fica por último; no fim, a vaga volta ao dono', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: NOMES.slice(0, 6) }, async s => {
    const p = papeisDaDuplaDinamica(s);
    assert.ok(s.substituir({ sai: p.a1, entra: p.r1 }));
    s.ausentarPorNome(p.a2);
    let q = s.consulta();
    assert.equal(s.salvo().estado.gestao.mensagem, 'Ausência coberta: ' + p.r2 + ' entrou no lugar de ' + p.a2 + '.');
    assert.deepEqual(ordenado(q.times[p.idA]), ordenado([p.r1, p.r2]));
    s.venceu(p.idA);
    q = s.consulta();
    assert.deepEqual(ordenado(q.times[p.idA]), ordenado([p.a1, p.r2]));
    semPessoaRepetida(q, false);
  }));

test('F-014 · Fluxo 2 (dupla dinâmica): só o dono da vaga guardada pode cobrir; a troca vira definitiva e a mensagem avisa', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: NOMES.slice(0, 6) }, async s => {
    const p = papeisDaDuplaDinamica(s);
    s.ausentarPorNome(p.r2);
    assert.ok(s.substituir({ sai: p.a1, entra: p.r1 }));
    const linha = 'Só nesta partida: ' + p.r1 + ' no lugar de ' + p.a1;
    assert.ok(s.el('trackerQuadra').textContent.includes(linha));
    s.ausentarPorNome(p.a2);
    assert.ok(!s.el('trackerQuadra').textContent.includes(linha));
    let q = s.consulta();
    assert.equal(s.salvo().estado.gestao.mensagem,
      'Ausência coberta: ' + p.a1 + ' cobre a vaga de ' + p.a2 + '; ' + p.r1 + ' fica no lugar de ' + p.a1 + '.');
    assert.equal(q.fase.vagasTemporarias, undefined);
    assert.deepEqual(ordenado(q.times[p.idA]), ordenado([p.r1, p.a1]));
    s.venceu(p.idA);
    q = s.consulta();
    assert.deepEqual(ordenado(q.times[p.idA]), ordenado([p.r1, p.a1]));
    semPessoaRepetida(q, false);
  }));

// trio fixo com 9 pessoas: lado 0 = A, lado 1 = B, 1º time da fila = F
function papeisDoTrioFixo(s) {
  const q = s.consulta();
  const idA = q.quadra[0], idB = q.quadra[1], idF = q.idsDaFila()[0];
  return { idA, idB, idF, A: q.times[idA].slice(), B: q.times[idB].slice(), F: q.times[idF].slice() };
}

test('F-014 · Fluxo 3 (trio fixo): o dono que volta à quadra por outra troca "só nesta partida" volta à vaga dele no fim', () =>
  comSorteio({ modo: 'trio-fixo', pessoas: NOMES.slice(0, 9) }, async s => {
    const t = papeisDoTrioFixo(s);
    const pedro = t.A[0], lucas = t.F[0], gil = t.B[1];
    assert.ok(s.substituir({ sai: pedro, entra: lucas, vale: 'partida' }));
    assert.ok(s.substituir({ sai: gil, entra: pedro, vale: 'partida' }));
    s.venceu(t.idA);
    const q = s.consulta();
    assert.deepEqual(q.times[t.idA], t.A);
    assert.deepEqual(q.times[t.idB], t.B);
    assert.deepEqual(q.times[t.idF], t.F);
    semPessoaRepetida(q, true);
  }));

test('F-014 · Fluxo 4 (trio fixo): o dono que volta à quadra por troca definitiva perde a vaga antiga (uma pessoa, uma vaga)', () =>
  comSorteio({ modo: 'trio-fixo', pessoas: NOMES.slice(0, 9) }, async s => {
    const t = papeisDoTrioFixo(s);
    const pedro = t.A[0], lucas = t.F[0], gil = t.B[1];
    assert.ok(s.substituir({ sai: pedro, entra: lucas, vale: 'partida' }));
    assert.ok(s.substituir({ sai: gil, entra: pedro, vale: 'definitiva' }));
    s.venceu(t.idA);
    const q = s.consulta();
    assert.deepEqual(q.times[t.idA], [lucas, ...t.A.slice(1)]);
    assert.deepEqual(q.times[t.idB], [t.B[0], pedro, t.B[2]]);
    assert.deepEqual(q.times[t.idF], [gil, ...t.F.slice(1)]);
    semPessoaRepetida(q, true);
  }));

test('F-014 · Troca com time da fila e depois troca definitiva do dono (dupla fixa): ninguém fica em dois times', () =>
  comSorteio(duplaFixa10, async s => {
    const q0 = s.consulta();
    const idA = q0.quadra[0], idF = q0.idsDaFila()[0];
    const [gil, hugo] = q0.times[idA], [leo, caio] = q0.times[idF];
    assert.ok(s.substituir({ sai: gil, entra: leo, vale: 'partida' }));
    assert.ok(s.substituir({ sai: hugo, entra: gil, vale: 'definitiva' }));
    s.venceu(idA);
    const q = s.consulta();
    assert.deepEqual(q.times[idA], [leo, gil]);
    assert.deepEqual(q.times[idF], [hugo, caio]);
    semPessoaRepetida(q, true);
  }));

test('Pessoa adicionada durante a partida entra nos sorteios futuros', () =>
  comSorteio({ modo: 'dupla-dinamica', pessoas: NOMES.slice(0, 5) }, async s => {
    s.incluir('Rafa', 'F', 2);
    assert.ok(s.consulta().participantes.some(p => p.n === 'Rafa'));
    assert.match(s.salvo().estado.gestao.mensagem, /^Pessoa adicionada\./);
  }));
