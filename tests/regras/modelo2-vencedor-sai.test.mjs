// Grupo 1 · F-018: no Modelo 2, quando o vencedor tem de sair, o time que falta é montado sem as pessoas dele
// (public/fila.js + public/duplas-modelo2.js, completarSemVencedor). Casos montados à mão: Fluxos 1 a 6 do
// 01-requisitos.md, misto (critério 9), vencedor que fica (critério 10) e a função pura chamada direto no Node
// (critérios 4, 9 e 13). F-028: não há mais times preparados; os casos que dependiam deles foram reescritos
// para o pote de pessoas (o time é montado no fim da partida e a dupla/trio que perdeu não volta junto).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Sortear } from '../apoio/acoes.mjs';
import { chavePessoa } from '../apoio/estado.mjs';
import { RAIZ } from '../apoio/navegador.mjs';

const NOMES = ['Ana', 'Bia', 'Caio', 'Davi', 'Edu', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João'];
const P = (n, g) => ({ n, g, nv: 3 });
const SEMENTES = Array.from({ length: 12 }, (_, i) => 101 + i);

const chaves = nomes => nomes.map(chavePessoa);
const chaveTime = nomes => chaves(nomes).sort().join('|');
const confronto = (q) => [chaveTime(q.timeDaQuadra(0)), chaveTime(q.timeDaQuadra(1))].sort().join(' x ');

async function comSorteio(config, semente, caso) {
  const s = await Sortear.abrir({ semente });
  try {
    const r = await s.sortear(config);
    assert.ok(r.ok, r.erro);
    await caso(s);
    assert.deepEqual(s.erros(), []);
  } finally { s.fechar(); }
}

// Encerra a partida com vitória do lado 0 e devolve o que importa para a regra F-018.
function encerrar(s) {
  const a = s.consulta();
  const vencedor = a.timeDaQuadra(0).slice();
  const perdedor = a.timeDaQuadra(1).slice();
  const chavesVencedor = new Set(chaves(vencedor));
  const foraDoVencedor = a.ativos.filter(p => !chavesVencedor.has(chavePessoa(p.n))).length;
  const confrontoAntes = confronto(a);
  s.venceuLado(0);
  const d = s.consulta();
  const naQuadra = chaves(d.nomesNaQuadra());
  return {
    a, d, vencedor, perdedor, foraDoVencedor, confrontoAntes,
    k: vencedor.length,
    doVencedor: naQuadra.filter(n => chavesVencedor.has(n)).length,
    formacaoVoltou: [0, 1].some(lado => chaveTime(d.timeDaQuadra(lado)) === chaveTime(vencedor))
  };
}

// propriedades que valem depois de todo encerramento em que o vencedor tem de sair
function conferirSaida(r, rotulo) {
  const { d } = r;
  assert.ok(!d.fase.bloqueada, rotulo + ': a fila não pode travar');
  assert.equal(d.fase.fila.length, 0, rotulo + ': fila de times vazia no Modelo 2 (F-028)');
  const todos = chaves(d.nomesNaQuadra());
  assert.equal(new Set(todos).size, todos.length, rotulo + ': ninguém em dois lugares');
  assert.ok(todos.every(n => !d.ausentes.has(n)), rotulo + ': ausente não entra');
  const minimo = Math.max(0, 2 * r.k - r.foraDoVencedor);
  assert.equal(r.doVencedor, minimo, rotulo + ': pessoas do vencedor na partida seguinte (vencedor '
    + r.vencedor.join(' + ') + '; obtido ' + d.timeDaQuadra(0).join(' + ') + ' x ' + d.timeDaQuadra(1).join(' + ') + ')');
  assert.ok(!r.formacaoVoltou, rotulo + ': a formação vencedora não volta');
}

// ---------- Fluxos 1 a 6 ----------

// a dupla (ou trio) que perdeu não está inteira em nenhum dos times da partida seguinte
const perdedorSeparado = r => [0, 1].every(lado => chaveTime(r.d.timeDaQuadra(lado)) !== chaveTime(r.perdedor));

test('F-018/F-028 · Fluxo 1: dupla Modelo 2, 6 pessoas, opção desligada: entram as 4 de fora do vencedor e a dupla que perdeu é separada', async () => {
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 6) }, semente, async s => {
      s.vencedorPermanece(false);
      assert.equal(s.consulta().fase.fila.length, 0, 'sem time preparado');
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      assert.equal(r.doVencedor, 0);
      assert.ok(perdedorSeparado(r), 'semente ' + semente + ': a dupla ' + r.perdedor.join(' + ') + ' voltou junta');
    });
  }
});

test('F-018/F-028 · Fluxo 1 + Desfazer: volta à partida anterior, com a fila vazia e as esperas de antes (critério 15)', () =>
  comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 6) }, 7, async s => {
    s.vencedorPermanece(false);
    const antes = s.consulta();
    const quadraAntes = antes.quadra.slice(), statsAntes = JSON.stringify(antes.estado.gestao.stats);
    conferirSaida(encerrar(s), 'encerramento');
    s.desfazer();
    const depois = s.consulta();
    assert.deepEqual(depois.quadra, quadraAntes);
    assert.equal(depois.fase.fila.length, 0);
    assert.equal(JSON.stringify(depois.estado.gestao.stats), statsAntes);
  }));

test('F-018 · Fluxo 2: opção ligada, vencedor com 2 partidas seguidas sai e nenhuma pessoa dele volta', async () => {
  for (const tamanho of [6, 7, 8]) {
    for (const semente of SEMENTES.slice(0, 6)) {
      await comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, tamanho) }, semente, async s => {
        s.vencedorPermanece(true);
        const W = s.consulta().quadra[0];
        s.venceu(W);
        const q = s.consulta();
        assert.equal(q.quadra[0], W, '1ª vitória: o vencedor fica');
        const r = encerrar(s);   // o lado 0 é o vencedor da 1ª partida
        assert.equal(r.a.quadra[0], W);
        conferirSaida(r, tamanho + ' pessoas, semente ' + semente);
        if (r.foraDoVencedor >= 4) assert.equal(r.doVencedor, 0);
      });
    }
  }
});

test('F-018/F-028 · Fluxo 3: trio Modelo 2, 9 pessoas, opção desligada: entram 2 trios sem o vencedor e o trio que perdeu não volta inteiro', async () => {
  for (const semente of SEMENTES.slice(0, 6)) {
    await comSorteio({ modo: 'trio-modelo2', pessoas: NOMES.slice(0, 9), maxHomens: '' }, semente, async s => {
      s.vencedorPermanece(false);
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      assert.equal(r.doVencedor, 0);
      assert.ok(perdedorSeparado(r), 'semente ' + semente + ': o trio ' + r.perdedor.join(' + ') + ' voltou inteiro');
    });
  }
});

test('F-018 · Fluxo 4: dupla com 5 pessoas, exatamente 1 pessoa do vencedor completa e a fila não trava', async () => {
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 5) }, semente, async s => {
      s.vencedorPermanece(false);
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      assert.equal(r.doVencedor, 1);
      // quem não é do vencedor (perdedor e quem estava fora) joga
      const naQuadra = new Set(chaves(r.d.nomesNaQuadra()));
      const chavesVencedor = new Set(chaves(r.vencedor));
      r.a.ativos.filter(p => !chavesVencedor.has(chavePessoa(p.n))).forEach(p => assert.ok(naQuadra.has(chavePessoa(p.n)), p.n + ' deveria jogar'));
    });
  }
});

test('F-018 · Fluxo 5: trio com exatamente 6 ativos, não trava e não repete o confronto que terminou', async () => {
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'trio-modelo2', pessoas: NOMES.slice(0, 6), maxHomens: '' }, semente, async s => {
      for (let partida = 1; partida <= 4; partida++) {
        const r = encerrar(s);
        conferirSaida(r, 'semente ' + semente + ', partida ' + partida);
        assert.notEqual(confronto(r.d), r.confrontoAntes, 'o confronto não se repete');
      }
    });
  }
});

test('F-018 · Fluxo 6: trio com 7 e com 8 pessoas, todos de fora do vencedor jogam e entra só o mínimo do vencedor', async () => {
  for (const [tamanho, minimo] of [[7, 2], [8, 1]]) {
    for (const semente of SEMENTES.slice(0, 8)) {
      await comSorteio({ modo: 'trio-modelo2', pessoas: NOMES.slice(0, tamanho), maxHomens: '' }, semente, async s => {
        s.vencedorPermanece(false);
        const r = encerrar(s);
        conferirSaida(r, tamanho + ' pessoas, semente ' + semente);
        assert.equal(r.doVencedor, minimo);
      });
    }
  }
});

test('F-018 · vários encerramentos seguidos (duplas 4 a 7 e trios 6 a 9): sempre o mínimo de pessoas do vencedor', async () => {
  const casos = [
    ['dupla 4', { modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 4) }],
    ['dupla 5', { modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 5) }],
    ['dupla 6', { modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 6) }],
    ['dupla 7 misto', { modo: 'dupla-modelo2', misto: true, pessoas: [P('Ana', 'F'), P('Bia', 'F'), P('Caio', 'M'), P('Davi', 'M'), P('Eva', 'F'), P('Gil', 'M'), P('Iara', 'F')] }],
    ['trio 6', { modo: 'trio-modelo2', pessoas: NOMES.slice(0, 6), maxHomens: '' }],
    ['trio 7', { modo: 'trio-modelo2', pessoas: NOMES.slice(0, 7), maxHomens: '' }],
    ['trio 8', { modo: 'trio-modelo2', pessoas: NOMES.slice(0, 8), maxHomens: '' }],
    ['trio 9', { modo: 'trio-modelo2', pessoas: NOMES.slice(0, 9), maxHomens: '' }]
  ];
  for (const [nome, config] of casos) {
    for (const semente of SEMENTES.slice(0, 5)) {
      await comSorteio(config, semente, async s => {
        s.vencedorPermanece(false);
        for (let partida = 1; partida <= 5; partida++) conferirSaida(encerrar(s), nome + ', semente ' + semente + ', partida ' + partida);
      });
    }
  }
});

// ---------- misto (critério 9) ----------

const ehMista = time => time.some(p => p.g === 'M') && time.some(p => p.g === 'F');
const generoDe = (q, nome) => q.participantes.find(p => chavePessoa(p.n) === chavePessoa(nome))?.g;
const timeMisto = (q, nomes) => ehMista(nomes.map(n => ({ g: generoDe(q, n) })));

test('F-018 · misto: com opção mista sem o vencedor, ela é a escolhida', async () => {
  const pessoas = [P('Ana', 'F'), P('Bia', 'F'), P('Caio', 'M'), P('Davi', 'M'), P('Eva', 'F'), P('Gil', 'M'), P('Iara', 'F')];
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', misto: true, pessoas }, semente, async s => {
      s.vencedorPermanece(false);
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      [0, 1].forEach(lado => assert.ok(timeMisto(r.d, r.d.timeDaQuadra(lado)), 'dupla mista: ' + r.d.timeDaQuadra(lado).join(' + ')));
    });
  }
});

test('F-018 · misto: sem opção mista sem o vencedor, entra dupla não mista e o vencedor fica fora', async () => {
  // 2 homens e 4 mulheres: as duplas em quadra são mistas e as 2 mulheres de fora não formam dupla mista (sem preparado).
  // Sem o vencedor sobram 1 homem e 3 mulheres: só uma dupla mista; a outra não é mista, e o vencedor não volta.
  const pessoas = [P('Ana', 'F'), P('Bia', 'F'), P('Caio', 'M'), P('Davi', 'M'), P('Eva', 'F'), P('Iara', 'F')];
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', misto: true, pessoas }, semente, async s => {
      s.vencedorPermanece(false);
      const q = s.consulta();
      [0, 1].forEach(lado => assert.ok(timeMisto(q, q.timeDaQuadra(lado)), 'a partida sorteada é mista'));
      assert.equal(q.fase.fila.length, 0, 'sem time preparado');
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      assert.equal(r.doVencedor, 0);
      const mistas = [0, 1].filter(lado => timeMisto(r.d, r.d.timeDaQuadra(lado))).length;
      assert.equal(mistas, 1, 'uma dupla mista e uma não mista');
    });
  }
});

// ---------- o que não muda (critérios 10 e 11) ----------

test('F-028 · opção ligada e 1ª vitória: o vencedor fica e enfrenta uma dupla montada na hora com o topo do pote', async () => {
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 8) }, semente, async s => {
      s.vencedorPermanece(true);
      const q = s.consulta();
      const W = q.quadra[0], L = q.quadra[1];
      const naQuadra = new Set(chaves(q.nomesNaQuadra()));
      const esperavam = new Set(q.ativos.map(p => chavePessoa(p.n)).filter(n => !naQuadra.has(n)));
      const nomesW = new Set(chaves(q.times[W])), perdedor = q.times[L].slice();
      assert.equal(q.idsDaFila().length, 0, 'sem time preparado');
      s.venceu(W);
      const d = s.consulta();
      assert.equal(d.quadra[0], W, 'o vencedor fica');
      const desafiante = d.timeDaQuadra(1);
      assert.ok(desafiante.every(n => !nomesW.has(chavePessoa(n))), 'sem pessoas do vencedor');
      assert.ok(desafiante.some(n => esperavam.has(chavePessoa(n))), 'quem entra primeiro é do topo do pote: ' + desafiante.join(' + '));
      assert.notEqual(chaveTime(desafiante), chaveTime(perdedor), 'a dupla que perdeu não volta junta');
      assert.equal(d.idsDaFila().length, 0);
    });
  }
});

test('F-018 · opção ligada e 1ª vitória sem time preparado: adversário sem pessoas do vencedor (como antes)', () =>
  comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 5) }, 3, async s => {
    s.vencedorPermanece(true);
    const q = s.consulta();
    const W = q.quadra[0], nomesW = new Set(chaves(q.times[W]));
    assert.equal(q.idsDaFila().length, 0);
    s.venceu(W);
    const d = s.consulta();
    assert.equal(d.quadra[0], W);
    assert.ok(d.timeDaQuadra(1).every(n => !nomesW.has(chavePessoa(n))));
  }));

test('F-028 · 8 pessoas e opção desligada: entram 2 duplas montadas na hora, sem o vencedor, abertas pelo topo do pote', async () => {
  for (const semente of SEMENTES) {
    await comSorteio({ modo: 'dupla-modelo2', pessoas: NOMES.slice(0, 8) }, semente, async s => {
      s.vencedorPermanece(false);
      const q = s.consulta();
      const naQuadra = new Set(chaves(q.nomesNaQuadra()));
      const esperavam = new Set(q.ativos.map(p => chavePessoa(p.n)).filter(n => !naQuadra.has(n)));
      const r = encerrar(s);
      conferirSaida(r, 'semente ' + semente);
      assert.equal(r.doVencedor, 0);
      assert.ok(perdedorSeparado(r));
      [0, 1].forEach(lado => assert.ok(r.d.timeDaQuadra(lado).some(n => esperavam.has(chavePessoa(n))),
        'semente ' + semente + ': cada dupla abre com quem estava esperando (' + r.d.timeDaQuadra(lado).join(' + ') + ')'));
    });
  }
});

// ---------- função pura (duplas-modelo2.js) ----------

const pastaPublic = process.env.TESTES_PASTA_PUBLIC ? path.resolve(process.env.TESTES_PASTA_PUBLIC) : path.join(RAIZ, 'public');
const DuplasModelo2 = createRequire(import.meta.url)(path.join(pastaPublic, 'duplas-modelo2.js'));

// escolhedor simples de duplas (o mesmo módulo do app)
const escolherDuplas = (pessoas, quantas, { misto, proibidas }) => DuplasModelo2.escolherDuplas({ pessoas, quantas, misto, proibidas });
const completar = opcoes => DuplasModelo2.completarSemVencedor({ tamanho: 2, misto: false, prioridade: () => 0, escolher: escolherDuplas, ...opcoes });
const nomesDe = times => times.flat().map(p => p.n);

test('F-018 · completarSemVencedor: 2 times sem nenhuma pessoa do vencedor quando há gente (critério 4)', () => {
  const livres = ['Ana', 'Bia', 'Caio', 'Davi', 'Edu', 'Fabi'].map(n => P(n, null));
  for (let i = 0; i < 30; i++) {
    const times = completar({ livres, vencedores: ['Ana', 'Bia'], quantas: 2 });
    assert.equal(times.length, 2);
    assert.deepEqual(nomesDe(times).sort(), ['Caio', 'Davi', 'Edu', 'Fabi']);
  }
});

test('F-018 · completarSemVencedor: falta gente, entra o vencedor de maior prioridade e nunca a dupla vencedora', () => {
  const livres = ['Ana', 'Bia', 'Caio', 'Davi', 'Edu'].map(n => P(n, null));
  for (let i = 0; i < 30; i++) {
    const times = completar({ livres, vencedores: ['Ana', 'Bia'], quantas: 2, prioridade: p => (p.n === 'Bia' ? 1 : 0) });
    const nomes = nomesDe(times);
    assert.equal(nomes.length, 4);
    assert.ok(nomes.includes('Bia') && !nomes.includes('Ana'), nomes.join(', '));
  }
  // 4 pessoas: todos jogam, sem a dupla vencedora e sem repetir o confronto (Ana + Bia x Caio + Davi)
  const quatro = ['Ana', 'Bia', 'Caio', 'Davi'].map(n => P(n, null));
  for (let i = 0; i < 30; i++) {
    const chavesTimes = completar({ livres: quatro, vencedores: ['Ana', 'Bia'], quantas: 2 }).map(t => chaveTime(t.map(p => p.n)));
    assert.equal(chavesTimes.length, 2);
    assert.ok(!chavesTimes.includes('ana|bia') && !chavesTimes.includes('caio|davi'), chavesTimes.join(' x '));
  }
});

test('F-018 · completarSemVencedor: misto preferido; sem misto só quando o misto é possível com todos (critério 9)', () => {
  // com opção mista sem o vencedor: ela é a escolhida
  const livres = [P('Ana', 'F'), P('Caio', 'M'), P('Bia', 'F'), P('Eva', 'F'), P('Gil', 'M')];
  for (let i = 0; i < 30; i++) {
    const [time] = completar({ livres, vencedores: ['Ana', 'Caio'], quantas: 1, misto: true });
    assert.ok(ehMista(time) && !time.some(p => p.n === 'Ana' || p.n === 'Caio'), time.map(p => p.n).join(' + '));
  }
  // sem opção mista sem o vencedor, mas possível com ele: entra a dupla não mista, sem o vencedor
  const semHomem = [P('Ana', 'F'), P('Caio', 'M'), P('Bia', 'F'), P('Eva', 'F')];
  for (let i = 0; i < 30; i++) {
    const [time] = completar({ livres: semHomem, vencedores: ['Ana', 'Caio'], quantas: 1, misto: true });
    assert.deepEqual(time.map(p => p.n).sort(), ['Bia', 'Eva']);
  }
  // nenhuma dupla mista possível nem com o vencedor: não monta (a fila trava como antes)
  const soMulheres = ['Ana', 'Bia', 'Eva', 'Iara'].map(n => P(n, 'F'));
  assert.deepEqual(completar({ livres: soMulheres, vencedores: ['Ana', 'Bia'], quantas: 1, misto: true }), []);
});

test('F-018 · completarSemVencedor: sem gente para 2 times nem com o vencedor, devolve [] (critério 13)', () => {
  const livres = ['Ana', 'Bia', 'Caio'].map(n => P(n, null));
  assert.deepEqual(completar({ livres, vencedores: ['Ana', 'Bia'], quantas: 2 }), []);
});
