// Grupo 1 · F-034: prévia "Próximos times · prévia" do Modelo 2 no placar fora da sala (public/app.js).
// O Sortear e o placar ficam abertos no mesmo aparelho simulado; o texto do placar é comparado com o do Sortear.
// A disposição na tela (critérios 15 a 17) só pode ser conferida no navegador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esperarAte } from '../apoio/navegador.mjs';
import { Sortear, Placar } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';

const NOVE = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara'];
const TITULO = 'Próximos times · prévia';
const AVISO = 'Prévia — pode mudar com ausências e outras alterações.';
const VAZIA = 'Sem times possíveis para a próxima partida.';
const CALCULANDO = 'Prévia sendo calculada…';

const painel = p => p.el('previaPlacar');
const conteudo = p => p.el('previaPlacarConteudo');
const blocosEm = caixa => [...caixa.querySelectorAll('.previa-bloco')].map(bloco => ({
  titulo: bloco.querySelector('.previa-titulo').textContent,
  linhas: [...bloco.querySelectorAll('.previa-linha')].map(linha => linha.textContent)
}));

async function abrirOsDois(configuracao, opcoesDoPlacar = {}) {
  const aparelho = criarAparelho();
  const s = await Sortear.abrir({ aparelho, semente: 34 });
  if (configuracao) {
    const r = await s.sortear(configuracao);
    assert.ok(r.ok, r.erro);
  }
  const p = await Placar.abrir({ aparelho, semente: 35, ...opcoesDoPlacar });
  return {
    aparelho, s, p,
    semErros: () => assert.deepEqual([...p.erros(), ...s.erros()], []),
    fechar: () => { p.fechar(); s.fechar(); }
  };
}

const esperarPreviaDoPlacar = p => esperarAte(() => !painel(p).hidden && conteudo(p).textContent !== CALCULANDO,
  { tempoMaximo: 15000, descricao: 'prévia calculada no placar' });
const esperarPreviaDoSortear = s => esperarAte(() => !s.el('trackerFila').textContent.includes(CALCULANDO),
  { tempoMaximo: 15000, descricao: 'prévia calculada no Sortear' });

// espera as duas telas e confere: mesmo texto, dois blocos na ordem dos lados do placar e o aviso
async function conferirIgualAoSortear(s, p, rotulo) {
  await esperarPreviaDoPlacar(p);
  await esperarPreviaDoSortear(s);
  const blocos = blocosEm(conteudo(p));
  assert.deepEqual(blocos.map(b => b.titulo), p.nomes().map(nome => 'Se ' + nome + ' vencer'), rotulo + ': um bloco por time, na ordem do placar');
  assert.deepEqual(blocos, blocosEm(s.el('trackerFila')), rotulo + ': mesmo texto do Sortear');
  assert.equal(conteudo(p).querySelector('p').textContent, AVISO, rotulo + ': aviso');
  return blocos;
}

for (const modo of ['dupla-modelo2', 'trio-modelo2']) {
  test('F-034 · ' + modo + ': o painel aparece fechado e com o mesmo texto do Sortear (critérios 1 a 4)', async () => {
    const { s, p, semErros, fechar } = await abrirOsDois({ modo, pessoas: NOVE });
    try {
      assert.equal(painel(p).hidden, false);
      assert.equal(painel(p).open, false);
      assert.equal(p.el('previaPlacarTitulo').textContent, TITULO);
      await conferirIgualAoSortear(s, p, modo);
      semErros();
    } finally { fechar(); }
  });
}

test('F-034 · sem sorteio e nos outros modos o painel não aparece (critérios 5 e 6)', async () => {
  for (const modo of [null, 'dupla-fixa', 'dupla-dinamica', 'trio-fixo', 'trio-rotativo']) {
    const { p, semErros, fechar } = await abrirOsDois(modo && { modo, pessoas: NOVE });
    try {
      assert.equal(painel(p).hidden, true, modo || 'sem sorteio');
      p.tocar('a');
      p.encerrar();
      assert.equal(painel(p).hidden, true, (modo || 'sem sorteio') + ', depois de encerrar');
      semErros();
    } finally { fechar(); }
  }
});

test('F-034 · encerrar: o painel segue aberto, mostra "calculando" e depois os novos times; ponto vale durante o cálculo (critérios 7 e 9)', async () => {
  const { aparelho, s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE });
  try {
    await esperarPreviaDoPlacar(p);
    painel(p).open = true;
    for (let jogo = 1; jogo <= 3; jogo++) {
      const nomesAntes = p.nomes();
      p.tocar(jogo % 2 ? 'a' : 'b', 2);
      p.encerrar();
      // logo depois do toque, antes de qualquer cálculo
      assert.deepEqual(p.pontos(), [0, 0]);
      assert.notDeepEqual(p.nomes(), nomesAntes);
      assert.equal(conteudo(p).textContent, CALCULANDO);
      p.tocar('a');
      assert.deepEqual(p.pontos(), [1, 0], 'ponto aceito durante o cálculo');
      p.seta('a', -1);
      await aparelho.ocioso();
      await conferirIgualAoSortear(s, p, 'jogo ' + jogo);
      assert.equal(painel(p).open, true, 'continua aberto');
    }
    // encerrar também durante o cálculo
    p.tocar('a'); p.encerrar();
    assert.equal(conteudo(p).textContent, CALCULANDO);
    p.tocar('b'); p.encerrar();
    assert.equal(s.salvo().estado.historico.length, 5);
    semErros();
  } finally { fechar(); }
});

test('F-034 · trocar os lados: blocos na nova ordem, iguais aos do Sortear, e o painel continua aberto (critério 8)', async () => {
  const { aparelho, s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE });
  try {
    const antes = await conferirIgualAoSortear(s, p, 'antes');
    painel(p).open = true;
    p.tocar('a', 3);
    p.trocarLados();
    assert.deepEqual(p.pontos(), [0, 3]);
    await aparelho.ocioso();
    const depois = await conferirIgualAoSortear(s, p, 'depois');
    assert.deepEqual(depois.map(b => b.titulo), antes.map(b => b.titulo).reverse());
    assert.equal(painel(p).open, true);
    semErros();
  } finally { fechar(); }
});

test('F-034 · sem time possível, o painel continua e mostra o recado (critério 10)', async () => {
  const { aparelho, s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE.slice(0, 5) });
  try {
    s.ausentarPorNome('Ana');
    s.ausentarPorNome('Bia');
    await aparelho.ocioso();
    await esperarPreviaDoPlacar(p);
    assert.equal(conteudo(p).textContent, VAZIA);
    semErros();
  } finally { fechar(); }
});

test('F-034 · ausência marcada no Sortear aparece sozinha no placar aberto (critério 14)', async () => {
  const { aparelho, s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE });
  try {
    const antes = await conferirIgualAoSortear(s, p, 'antes');
    const ausente = antes[0].linhas[0].match(/^Entram? (\S+)/)[1];
    s.ausentarPorNome(ausente);
    await aparelho.ocioso();
    const depois = await conferirIgualAoSortear(s, p, 'depois');
    assert.ok(!depois.flatMap(b => b.linhas).join(' ').includes(ausente), ausente + ' não está em quem entra');
    semErros();
  } finally { fechar(); }
});

test('F-034 · sorteio trocado de modo ou apagado com o placar aberto: o painel some, e volta fechado com o Modelo 2 (regra 3)', async () => {
  const { aparelho, s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE });
  try {
    await esperarPreviaDoPlacar(p);
    painel(p).open = true;
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOVE })).ok);
    await aparelho.ocioso();
    assert.equal(painel(p).hidden, true, 'outro modo');

    assert.ok((await s.sortear({ modo: 'trio-modelo2', pessoas: NOVE })).ok);
    await aparelho.ocioso();
    assert.equal(painel(p).open, false, 'volta fechado');
    await conferirIgualAoSortear(s, p, 'trio');

    s.win.ArmazenamentoLocal.removeItem('sorteio-acompanhamento-v1');
    await aparelho.ocioso();
    assert.equal(painel(p).hidden, true, 'sorteio apagado');
    semErros();
  } finally { fechar(); }
});

test('F-034 · nome digitado com marcação aparece como texto', async () => {
  const { p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: ['<b>Zeca</b>', ...NOVE.slice(0, 3)] });
  try {
    await esperarPreviaDoPlacar(p);
    assert.ok(conteudo(p).textContent.includes('<b>Zeca</b>'));
    assert.equal(conteudo(p).querySelector('b'), null);
    semErros();
  } finally { fechar(); }
});

test('F-034 · app.js executado antes de fila.js ou de duplas-modelo2.js: o painel aparece quando o arquivo chega', async () => {
  for (const atrasado of ['Fila', 'DuplasModelo2']) {
    let chegou = false;
    const { s, p, semErros, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE }, {
      // a página só enxerga window.Fila (ou window.DuplasModelo2) depois de "chegou"
      preparar(win) {
        let valor;
        Object.defineProperty(win, atrasado, { configurable: true, get: () => (chegou ? valor : undefined), set: v => { valor = v; } });
      }
    });
    try {
      assert.equal(painel(p).hidden, true, atrasado + ' ainda não chegou');
      p.tocar('a');
      assert.deepEqual(p.pontos(), [1, 0], 'o placar já funciona');
      chegou = true;
      await conferirIgualAoSortear(s, p, atrasado + ' chegou depois');
      semErros();
    } finally { fechar(); }
  }
});

test('F-034 · falha na prévia não atrapalha pontos nem "Encerrar partida": o painel some', async () => {
  const { s, p, fechar } = await abrirOsDois({ modo: 'dupla-modelo2', pessoas: NOVE });
  try {
    await esperarPreviaDoPlacar(p);
    p.win.Fila.pedirPreviaModelo2 = () => { throw new Error('falha provocada pelo teste'); };
    p.tocar('b', 2);
    p.encerrar();
    assert.deepEqual(p.pontos(), [0, 0]);
    assert.equal(s.salvo().estado.historico.length, 1);
    assert.equal(painel(p).hidden, true);
    p.tocar('a');
    assert.deepEqual(p.pontos(), [1, 0]);
    const erros = p.erros();
    assert.equal(erros.length, 1);
    assert.match(erros[0], /falha provocada pelo teste/);
  } finally { fechar(); }
});
