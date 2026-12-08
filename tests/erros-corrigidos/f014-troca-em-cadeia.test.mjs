// Grupo 3 · F-014: troca "só nesta partida" em cadeia não pode deixar a mesma pessoa em dois lugares.
// Repete o caminho da semente 20261552 da simulação (dupla dinâmica, 7 pessoas): Léo no lugar de Fabi,
// depois ausências até Fabi ser a única reserva para cobrir Ana. Antes da correção, o fim da partida
// deixava "Fabi + Fabi". Falha se a correção da F-014 for desfeita.
// Depois da primeira ausência coberta, os passos seguem por nome (o desempate da escolha usa Math.random).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';
import { derivarSemente } from '../apoio/aleatorio.mjs';

const PESSOAS = [
  { n: 'Fabi', g: 'M', nv: 3 }, { n: 'Otto', g: 'F', nv: 2 }, { n: 'Ana', g: 'F', nv: 1 }, { n: 'João', g: 'M', nv: 2 },
  { n: 'Nina', g: 'F', nv: 2 }, { n: 'Léo', g: 'F', nv: 1 }, { n: 'Malu', g: 'M', nv: 2 }
];

function semRepetidosNaQuadra(q, passo) {
  const nomes = q.nomesNaQuadra().map(chavePessoa);
  assert.equal(new Set(nomes).size, nomes.length, passo + ': ' + q.timeDaQuadra(0).join(' + ') + ' x ' + q.timeDaQuadra(1).join(' + '));
}

const ladoDe = (q, nome) => [0, 1].find(lado => q.timeDaQuadra(lado).includes(nome));

test('F-014 · Semente 20261552: Léo no lugar de Fabi, Fabi cobre Ana e o fim da partida não repete Fabi', async () => {
  const s = await Sortear.abrir({ semente: derivarSemente(20261552, 2) });
  try {
    assert.ok((await s.sortear({ modo: 'dupla-dinamica', pessoas: PESSOAS })).ok);
    s.desenho(false);
    s.venceu(1);
    s.pular(17);
    assert.ok(s.substituir({ sai: 'João', entra: 'Léo' }));
    s.venceu(2);
    s.ausentarPorNome('Nina');
    semRepetidosNaQuadra(s.consulta(), 'ausência de Nina');

    assert.ok(s.consulta().nomesNaQuadra().includes('Fabi'), 'Fabi deveria estar em quadra antes da troca');
    assert.ok(s.substituir({ sai: 'Fabi', entra: 'Léo' }));
    assert.equal(s.salvo().estado.gestao.mensagem, 'Léo entrou no lugar de Fabi.');

    // Malu ausente: quem cobre não é Fabi (quem tem vaga guardada fica por último)
    s.ausentarPorNome('Malu');
    let q = s.consulta();
    semRepetidosNaQuadra(q, 'ausência de Malu');
    assert.ok(!q.nomesNaQuadra().includes('Fabi'), s.salvo().estado.gestao.mensagem);

    // Ana ausente: se Ana está em quadra e Fabi é a única reserva, Fabi cobre e a troca vira definitiva
    assert.ok(q.nomesNaQuadra().includes('Ana'), 'Ana deveria estar em quadra');
    s.ausentarPorNome('Ana');
    q = s.consulta();
    semRepetidosNaQuadra(q, 'ausência de Ana');
    assert.equal(s.salvo().estado.gestao.mensagem, 'Ausência coberta: Fabi cobre a vaga de Ana; Léo fica no lugar de Fabi.');
    assert.equal(q.fase.vagasTemporarias, undefined);

    const lado = ladoDe(q, 'Léo');
    assert.notEqual(lado, undefined);
    const idDoLeo = q.quadra[lado], timeDoLeo = q.timeDaQuadra(lado).slice();
    s.venceuLado(lado);
    q = s.consulta();
    semRepetidosNaQuadra(q, 'fim da partida');
    const vencedor = q.times[idDoLeo];
    assert.equal(new Set(vencedor.map(chavePessoa)).size, vencedor.length, vencedor.join(' + '));
    assert.deepEqual([...vencedor].sort(), [...timeDoLeo].sort(), 'o time que venceu continua com quem terminou a partida');
    assert.deepEqual([...vencedor].sort(), ['Fabi', 'Léo']);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
});
