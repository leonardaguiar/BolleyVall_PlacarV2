// Grupo 1 · Compartilhar (public/compartilhar.js): link do plano e link do andamento remontam o mesmo sorteio;
// link com dados inválidos é recusado. (O encurtamento pelo is.gd não é testado: a rede é proibida nos testes.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear, abrirLink } from '../apoio/acoes.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo'];
const doPlano = salvo => JSON.stringify([salvo.plano.fases, salvo.plano.participantes, salvo.plano.configuracao?.vencedorPermanece !== false]);
const doAndamento = salvo => JSON.stringify([salvo.estado.faseAtual, salvo.estado.fases, salvo.estado.historico]);

async function comSorteio(config, caso) {
  const s = await Sortear.abrir({ semente: 51 });
  try {
    assert.ok((await s.sortear(config)).ok);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}

async function abrirEmOutroAparelho(link, caso) {
  assert.ok(link, 'link copiado');
  const outro = await abrirLink(link, { semente: 52 });
  try {
    await caso(outro);
    assert.deepEqual(outro.erros(), []);
  } finally { outro.fechar(); }
}

for (const modo of ['dupla-fixa', 'dupla-dinamica', 'trio-rotativo', 'dupla-modelo2']) {
  test('Compartilhar (' + modo + '): o link do plano remonta os mesmos times e a mesma opção "Vencedor permanece"', () =>
    comSorteio({ modo, pessoas: modo === 'trio-rotativo' ? NOMES.slice(0, 6) : NOMES }, async s => {
      s.vencedorPermanece(false);
      const link = await s.linkDoSorteio();
      await abrirEmOutroAparelho(link, async outro => {
        assert.equal(outro.textoErro(), '');
        assert.equal(doPlano(outro.salvo()), doPlano(s.salvo()));
      });
    }));

  test('Compartilhar (' + modo + '): o link do andamento remonta fila, quadra, histórico e "Vencedor permanece"', () =>
    comSorteio({ modo, pessoas: modo === 'trio-rotativo' ? NOMES.slice(0, 6) : NOMES }, async s => {
      s.venceuLado(0); s.venceuLado(1); s.venceuLado(0);
      s.vencedorPermanece(false);
      const link = await s.linkDoAndamento();
      await abrirEmOutroAparelho(link, async outro => {
        assert.equal(outro.textoErro(), '');
        assert.equal(doAndamento(outro.salvo()), doAndamento(s.salvo()));
        assert.equal(doPlano(outro.salvo()), doPlano(s.salvo()));
      });
    }));
}

test('Compartilhar: link com dados inválidos é recusado', () =>
  comSorteio({ modo: 'dupla-fixa', pessoas: NOMES }, async s => {
    const link = await s.linkDoAndamento();
    const estragado = link.slice(0, link.length - 12) + 'xxxxxxxxxxxx';
    await abrirEmOutroAparelho(estragado, async outro => {
      assert.equal(outro.textoErro(), 'Este link está incompleto ou inválido.');
      assert.equal(outro.salvo(), null);
    });
  }));

// Falha conhecida (painel): link do andamento recusado no Modelo 2 depois de trocar o formato (rotativo: null).
// Fica como TODO até a correção; quando corrigida, tirar o "todo" para o teste voltar a valer.
test('Compartilhar (dupla Modelo 2 depois de trocar o formato): o link do andamento remonta o mesmo andamento',
  { todo: 'falha conhecida link-andamento-rotativo-null (tests/apoio/falhas-conhecidas.mjs)' }, () =>
    comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.concat('Iara', 'João') }, async s => {
      s.trocarFormato();
      s.venceuLado(0);
      const link = await s.linkDoAndamento();
      await abrirEmOutroAparelho(link, async outro => {
        assert.equal(outro.textoErro(), '');
        assert.equal(doAndamento(outro.salvo()), doAndamento(s.salvo()));
      });
    }));
