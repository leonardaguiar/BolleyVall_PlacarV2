// Grupo 1 · F-035: combo "Formato" do Sortear. Cada opção gera o tipo interno de sempre, o formulário salvo mantém
// os campos antigos (trio, modoTrio, fixa, duplaModelo2) e sorteios/links já guardados abrem no formato certo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, abrirLink } from '../apoio/acoes.mjs';
import { criarAparelho } from '../apoio/aparelho.mjs';
import { CHAVE_SORTEIO } from '../apoio/estado.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara'];
const FORMATOS = [
  { tipo: 'dupla-fixa', nome: 'Dupla fixa', explicacao: 'Mesmo parceiro o tempo todo', rodadas: true,
    campos: { trio: false, modoTrio: 'fixed', fixa: true, duplaModelo2: false } },
  { tipo: 'dupla-dinamica', nome: 'Dupla com fila pronta', explicacao: 'Parceiros variam; a ordem já sai no sorteio', rodadas: true,
    campos: { trio: false, modoTrio: 'fixed', fixa: false, duplaModelo2: false } },
  { tipo: 'dupla-dinamica-modelo2', nome: 'Dupla montada na hora', explicacao: 'Quem espera há mais tempo entra primeiro', rodadas: false,
    campos: { trio: false, modoTrio: 'fixed', fixa: false, duplaModelo2: true } },
  { tipo: 'trio-fixo', nome: 'Trio fixo', explicacao: 'Mesmo trio o tempo todo', rodadas: true,
    campos: { trio: true, modoTrio: 'fixed', fixa: false, duplaModelo2: false } },
  { tipo: 'trio-rotativo', nome: 'Trio com fila pronta', explicacao: 'Trios variam a cada jogo', rodadas: false,
    campos: { trio: true, modoTrio: 'rotativo', fixa: false, duplaModelo2: false } },
  { tipo: 'trio-rotativo-modelo2', nome: 'Trio montado na hora', explicacao: 'Quem espera há mais tempo entra primeiro', rodadas: false,
    campos: { trio: true, modoTrio: 'rotativo-modelo2', fixa: false, duplaModelo2: false } }
];
// antes da F-035, a escolha de dupla continuava marcada (e salva) ao mudar para trio, e a de trio ao voltar para dupla
const camposAntigos = f => (f.campos.trio ? { ...f.campos, fixa: true, duplaModelo2: false } : { ...f.campos, modoTrio: 'rotativo' });

function conferirTela(s, f) {
  const combo = s.el('formato');
  assert.equal(combo.value, f.tipo);
  assert.equal(combo.selectedOptions[0].textContent, f.nome);
  assert.equal(s.el('formatoExplicacao').textContent, f.explicacao);
  assert.equal(s.el('rounds').disabled, !f.rodadas, 'Rodadas ' + (f.rodadas ? 'liberado' : 'desativado'));
}

test('F-035 · ao abrir sem nada salvo: Dupla com fila pronta e a explicação dela', async () => {
  const s = await Sortear.abrir({ semente: 35 });
  try {
    conferirTela(s, FORMATOS[1]);
    assert.deepEqual([...s.el('formato').options].map(o => o.textContent), FORMATOS.map(f => f.nome));
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});

for (const f of FORMATOS) {
  test('F-035 · ' + f.nome + ': gera o tipo "' + f.tipo + '", guarda os campos de sempre e volta igual ao reabrir e por link', async () => {
    const aparelho = criarAparelho();
    const s = await Sortear.abrir({ semente: 35, aparelho });
    let link;
    try {
      const r = await s.sortear({ modo: f.tipo, pessoas: NOMES });
      assert.ok(r.ok, r.erro);
      conferirTela(s, f);
      const salvo = s.salvo();
      assert.equal(salvo.plano.configuracao.tipo, f.tipo);
      assert.equal(salvo.plano.configuracao.tipoTrioOriginal, f.campos.trio ? f.tipo : null);
      const { trio, modoTrio, fixa, duplaModelo2 } = salvo.formulario;
      assert.deepEqual({ trio, modoTrio, fixa, duplaModelo2 }, f.campos);
      assert.ok(salvo.linhas.some(l => l[1].startsWith('Filtros: ' + f.nome + ' |')), 'nome novo na linha Filtros');
      link = await s.linkDoSorteio();

      // o mesmo sorteio, com o formulário como era gravado antes da F-035
      Object.assign(salvo.formulario, camposAntigos(f));
      s.win.ArmazenamentoLocal.setItem(CHAVE_SORTEIO, JSON.stringify(salvo));
      assert.deepEqual(s.erros(), []);
    } finally { s.fechar(); }

    for (const abrir of [() => Sortear.abrir({ semente: 36, aparelho }), () => abrirLink(link, { semente: 37 })]) {
      const outro = await abrir();
      try {
        assert.equal(outro.textoErro(), '');
        conferirTela(outro, f);
        assert.equal(outro.salvo().plano.configuracao.tipo, f.tipo);
        assert.deepEqual(outro.erros(), []);
      } finally { outro.fechar(); }
    }
  });
}

test('F-035 · Dupla com fila pronta com rodadas continua gerando "dupla-rodadas"', async () => {
  const s = await Sortear.abrir({ semente: 35 });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-dinamica', pessoas: NOMES, rodadas: 3 })).ok);
    assert.equal(s.salvo().plano.configuracao.tipo, 'dupla-rodadas');
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
