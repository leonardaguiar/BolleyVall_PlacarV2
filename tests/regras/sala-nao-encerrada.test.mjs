// Grupo 1 · Sala não encerrada fora da sala (F-011): no Sortear local (aberto pela página inicial), nada
// fala com a sala guardada no aparelho. Um novo sorteio, um sorteio ou andamento recebido por link e o
// botão "Encerrar competição" não podem encerrar a sala (antes, finishRoomIfReplaced chamava /finish).
// A rede é proibida nos testes: qualquer fetch aparece em s.erros().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, abrirLink } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';

const CHAVE_SALA = 'bolleyvall-sync-manager-v1';
const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo'];
const OUTROS_NOMES = ['Iara', 'João', 'Kiko', 'Lia', 'Mano', 'Nina', 'Otto', 'Pia'];
const TEXTO_NOVO_SORTEIO = 'Sortear de novo apaga o acompanhamento atual (fila e resultados). Continuar?';

// aparelho que ativou uma sala: a sala fica guardada como ativa, ligada a um sorteio antigo
function aparelhoComSalaAtiva() {
  const aparelho = criarAparelho();
  aparelho.armazenamento.set(CHAVE_SALA, JSON.stringify({
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    token: 'A'.repeat(43),
    status: 'active',
    sourcePlanId: 'plano-antigo',
    links: {}
  }));
  return aparelho;
}

const salaGuardada = aparelho => JSON.parse(aparelho.armazenamento.get(CHAVE_SALA));

// link gerado em outro aparelho (sem sala)
async function linkDeOutroAparelho(comAndamento) {
  const outro = await Sortear.abrir({ semente: 71 });
  try {
    assert.ok((await outro.sortear({ modo: 'dupla-fixa', pessoas: OUTROS_NOMES })).ok);
    if (comAndamento) { outro.venceuLado(0); outro.venceuLado(1); }
    const link = comAndamento ? await outro.linkDoAndamento() : await outro.linkDoSorteio();
    assert.ok(link, 'link copiado');
    return link;
  } finally { outro.fechar(); }
}

test('Sala não encerrada: no Sortear local o botão "Encerrar competição" fica escondido, mesmo com sala ativa', async () => {
  const aparelho = aparelhoComSalaAtiva();
  const s = await Sortear.abrir({ aparelho, semente: 61 });
  try {
    assert.equal(s.el('finishCompetition').hidden, true);
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOMES })).ok);
    assert.equal(s.el('finishCompetition').hidden, true);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

test('Sala não encerrada: sortear de novo (duas vezes, a 2ª com andamento) não chama a sala', async () => {
  const aparelho = aparelhoComSalaAtiva();
  const s = await Sortear.abrir({ aparelho, semente: 62 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOMES })).ok);
    s.venceuLado(0);
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOMES, confirmarNovoSorteio: true })).ok);
    assert.deepEqual(s.erros(), []);
    assert.equal(salaGuardada(aparelho).status, 'active');
  } finally { s.fechar(); }
});

test('Sala não encerrada: a confirmação de novo sorteio não fala da sala', async () => {
  const s = await Sortear.abrir({ aparelho: aparelhoComSalaAtiva(), semente: 63 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOMES })).ok);
    s.venceuLado(0);
    assert.ok((await s.sortear({ modo: 'dupla-fixa', pessoas: NOMES, confirmarNovoSorteio: true })).ok);
    const pergunta = s.janela.confirmacoes.at(-1);
    assert.equal(pergunta, TEXTO_NOVO_SORTEIO);
    assert.ok(!/sala/i.test(pergunta));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

for (const [descricao, comAndamento] of [['sorteio', false], ['andamento', true]]) {
  test('Sala não encerrada: abrir um ' + descricao + ' recebido por link não chama a sala', async () => {
    const link = await linkDeOutroAparelho(comAndamento);
    const aparelho = aparelhoComSalaAtiva();
    const s = await abrirLink(link, { aparelho, semente: 64 });
    try {
      assert.equal(s.textoErro(), '');
      assert.ok(s.salvo(), descricao + ' aplicado');
      assert.equal(s.el('finishCompetition').hidden, true);
      assert.deepEqual(s.erros(), []);
      assert.equal(salaGuardada(aparelho).status, 'active');
    } finally { s.fechar(); }
  });
}
