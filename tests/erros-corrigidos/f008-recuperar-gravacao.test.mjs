// Grupo 3 · F-008: a partida fica registrada mesmo saindo da página logo depois de Encerrar (a gravação no
// IndexedDB não chega a terminar). Com o IndexedDB simulado: as gravações são "congeladas", a página sai, as
// gravações presas são descartadas, e a tela aberta de novo tem de recuperar o resultado pelo localStorage.
// Falha se a correção da F-008 for desfeita (a tela nova leria o valor antigo do IndexedDB).
// O teste confere a lógica de recuperação; a corrida real com a navegação fica para a etapa com Playwright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, Placar } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';

const PESSOAS = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi'];
const BANCO = 'bolleyvall-local', STORE = 'estado', ID = 'principal';

async function sorteioGravado() {
  const aparelho = criarAparelho({ comIndexedDB: true });
  const s = await Sortear.abrir({ aparelho, semente: 101 });
  assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: PESSOAS })).ok);
  await aparelho.ocioso();
  return { aparelho, s };
}

// a página sai antes de a gravação no IndexedDB terminar (espera a gravação chegar ao IndexedDB e ficar presa)
async function sairAntesDeGravar(aparelho, ...janelas) {
  for (let volta = 0; volta < 50 && !aparelho.idb.congeladas.length; volta++) await new Promise(r => setImmediate(r));
  assert.ok(aparelho.idb.congeladas.length > 0, 'a gravação ficou presa (cenário da F-008)');
  janelas.forEach(j => j.fechar());
  aparelho.idb.descartarCongeladas();
  aparelho.idb.congelado = false;
}

test('F-008: encerrar pelo placar e sair logo em seguida, a partida continua registrada ao abrir de novo', async () => {
  const { aparelho, s } = await sorteioGravado();
  const p = await Placar.abrir({ aparelho, semente: 102 });
  aparelho.idb.congelado = true;
  p.tocar('a', 4); p.tocar('b', 1);
  p.encerrar();
  await sairAntesDeGravar(aparelho, p, s);

  const nova = await Sortear.abrir({ aparelho, semente: 103 });
  try {
    await aparelho.ocioso();
    assert.equal(nova.salvo().estado.historico.length, 1);
    assert.equal(aparelho.idb.registro(BANCO, STORE, ID).sorteio, nova.win.ArmazenamentoLocal.getItem('sorteio-acompanhamento-v1'),
      'o valor recuperado é gravado no IndexedDB');
    assert.deepEqual(nova.erros(), []);
  } finally { nova.fechar(); }
});

test('F-008: "Venceu" no Sortear e sair logo em seguida, a partida continua registrada ao abrir de novo', async () => {
  const { aparelho, s } = await sorteioGravado();
  aparelho.idb.congelado = true;
  s.venceuLado(0);
  await sairAntesDeGravar(aparelho, s);
  const nova = await Sortear.abrir({ aparelho, semente: 104 });
  try {
    await aparelho.ocioso();
    assert.equal(nova.salvo().estado.historico.length, 1);
  } finally { nova.fechar(); }
});

test('F-008: a recuperação grava só o campo marcado; um campo que outra aba gravou nesse meio tempo é mantido', async () => {
  const { aparelho, s } = await sorteioGravado();
  aparelho.idb.congelado = true;
  s.venceuLado(0);
  await sairAntesDeGravar(aparelho, s);
  // logo depois de a tela nova ler o IndexedDB, outra aba grava o placar (campo não marcado)
  const placarDeOutraAba = JSON.stringify({ a: 7, b: 3, seconds: 42, running: false, matchKey: 'outra-aba' });
  aparelho.idb.aoLer = () => {
    const registro = aparelho.idb.registro(BANCO, STORE, ID);
    aparelho.idb.gravarDireto(BANCO, STORE, { ...registro, placar: placarDeOutraAba });
  };
  const nova = await Sortear.abrir({ aparelho, semente: 105 });
  try {
    await aparelho.ocioso();
    const registro = aparelho.idb.registro(BANCO, STORE, ID);
    assert.equal(JSON.parse(registro.sorteio).estado.historico.length, 1, 'campo marcado recuperado');
    assert.equal(registro.placar, placarDeOutraAba, 'campo não marcado mantido');
  } finally { nova.fechar(); }
});
