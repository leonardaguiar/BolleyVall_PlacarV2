// duplas-modelo2.js - regras da Dupla dinâmica · Modelo 2, sem nada de tela.
//
// É usado em três lugares:
//  - sortear.js (primeira partida e lista de referência);
//  - fila.js (fila montada durante os jogos);
//  - página da sala sincronizada (app/s/[id]/page.jsx).
//
// Regras (veja prd.md):
//  Etapa A - quem entra primeiro: mais tempo sem jogar; empate: menos partidas; empate: sorteio.
//  Etapa B - parceiro, em funil (cada regra só elimina candidatos se sobrar alguém):
//    1. misto (obrigatório quando ligado; sem parceiro do outro gênero, espera o resultado)
//    2. dupla inédita
//    3. nível na dupla: evita 1 + 1 e depois 3 + 3
//    4. equilíbrio de nível contra o adversário, quando ele já é conhecido
//    5. parceiro que jogou menos partidas
//    6. evitar formar de novo uma dupla que já venceu
//    7. desempate: maior espera do parceiro; depois sorteio
//
// completarSemVencedor (F-018) vale para duplas e trios do Modelo 2: quando o vencedor tem de sair,
// monta os times que faltam sem as pessoas dele (ou com o mínimo delas, se não houver gente).
(function (raiz, fabrica) {
  const modulo = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = modulo;
  else raiz.DuplasModelo2 = modulo;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NIVEL_PADRAO = 3;

  // ---------- utilitários ----------
  const chavePessoa = nome => String(nome).trim().toLocaleLowerCase('pt-BR');
  const nomeDe = pessoa => (typeof pessoa === 'string' ? pessoa : pessoa.n);
  const chaveDupla = dupla => dupla.map(nomeDe).map(chavePessoa).sort().join('|');

  function nivelValido(valor) {
    const nivel = Number(valor);
    return nivel === 1 || nivel === 2 || nivel === 3 ? nivel : NIVEL_PADRAO;
  }

  // "niveis" é um objeto { chaveDaPessoa: 1 | 2 | 3 }; quem não está nele é nível 3
  function nivelDe(niveis, nome) {
    return nivelValido(niveis ? niveis[chavePessoa(nome)] : undefined);
  }

  function embaralhar(lista) {
    const copia = lista.slice();
    for (let i = copia.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copia[i], copia[j]] = [copia[j], copia[i]];
    }
    return copia;
  }

  const sortearUm = lista => lista[Math.floor(Math.random() * lista.length)];

  // Mantém só os itens com a MENOR nota.
  function manterMenorNota(lista, nota) {
    if (lista.length <= 1) return lista;
    const notas = lista.map(nota);
    const menor = Math.min(...notas);
    return lista.filter((_, i) => notas[i] === menor);
  }

  // Aplica o filtro só se sobrar pelo menos um candidato.
  function filtrarSePossivel(lista, criterio) {
    const filtrada = lista.filter(criterio);
    return filtrada.length ? filtrada : lista;
  }

  // 1 + 1 é o pior caso; 3 + 3 vem em seguida; o resto é aceitável.
  function penalidadeDeNivel(nivelA, nivelB) {
    if (nivelA === 1 && nivelB === 1) return 2;
    if (nivelA === 3 && nivelB === 3) return 1;
    return 0;
  }

  const comoConjunto = valor => (valor instanceof Set ? valor : new Set(valor || []));

  // ---------- Etapa A: quem entra primeiro ----------
  function escolherPrimeiraPessoa(pessoas, estatisticas) {
    let candidatos = manterMenorNota(pessoas, p => -estatisticas(p.n).espera);
    candidatos = manterMenorNota(candidatos, p => estatisticas(p.n).partidas);
    return sortearUm(candidatos);
  }

  // ---------- Etapa B: parceiro ----------
  function escolherParceiro(primeira, candidatos, regras) {
    let lista = candidatos;

    // 1. misto obrigatório
    if (regras.misto) {
      lista = lista.filter(p => p.g && primeira.g && p.g !== primeira.g);
      if (!lista.length) return null;
    }

    // F-018: duplas proibidas (ex.: a dupla vencedora que tem de sair)
    if (regras.proibidas.size) {
      lista = lista.filter(p => !regras.proibidas.has(chaveDupla([primeira, p])));
      if (!lista.length) return null;
    }

    // 2. dupla inédita
    lista = filtrarSePossivel(lista, p => !regras.usadas.has(chaveDupla([primeira, p])));

    // 3. nível na dupla
    const nivelPrimeira = regras.nivel(primeira.n);
    lista = manterMenorNota(lista, p => penalidadeDeNivel(nivelPrimeira, regras.nivel(p.n)));

    // 4. equilíbrio contra o adversário (só quando ele já está definido)
    if (regras.forcaAdversario !== null) {
      lista = manterMenorNota(lista, p => Math.abs(nivelPrimeira + regras.nivel(p.n) - regras.forcaAdversario));
    }

    // 5. parceiro que jogou menos partidas
    lista = manterMenorNota(lista, p => regras.estatisticas(p.n).partidas);

    // 6. evitar formar de novo uma dupla que já venceu
    lista = filtrarSePossivel(lista, p => !regras.vencedoras.has(chaveDupla([primeira, p])));

    // 7. desempate: maior espera, depois sorteio
    lista = manterMenorNota(lista, p => -regras.estatisticas(p.n).espera);
    return sortearUm(lista);
  }

  // Monta até "quantas" duplas sem pessoas em comum.
  // opcoes:
  //   pessoas      [{ n, g }] disponíveis (fora da quadra e fora da fila)
  //   quantas      1 ou 2
  //   estatisticas nome -> { espera, partidas }
  //   niveis       { chave: nível }
  //   usadas       duplas já formadas (chaves "a|b")
  //   vencedoras   duplas que já venceram (chaves "a|b")
  //   misto        true/false
  //   proibidas    duplas que não podem ser formadas (chaves "a|b"; opcional)
  //   adversario   nomes da dupla adversária, se já conhecida
  // Devolve uma lista de duplas ([pessoa, pessoa]). Pode devolver menos que "quantas":
  // nesse caso o app espera o resultado da partida para montar o restante.
  function escolherDuplas(opcoes) {
    const estatisticas = nome => {
      const stat = opcoes.estatisticas ? opcoes.estatisticas(nome) : null;
      return { espera: Number(stat?.espera) || 0, partidas: Number(stat?.partidas) || 0 };
    };
    const nivel = nome => nivelDe(opcoes.niveis, nome);
    const regrasBase = {
      misto: !!opcoes.misto,
      usadas: comoConjunto(opcoes.usadas),
      vencedoras: comoConjunto(opcoes.vencedoras),
      proibidas: comoConjunto(opcoes.proibidas),
      estatisticas,
      nivel
    };

    let disponiveis = (opcoes.pessoas || []).slice();
    let adversario = Array.isArray(opcoes.adversario) && opcoes.adversario.length ? opcoes.adversario.map(nomeDe) : null;
    const duplas = [];

    for (let i = 0; i < (opcoes.quantas || 1); i++) {
      if (disponiveis.length < 2) break;
      const primeira = escolherPrimeiraPessoa(disponiveis, estatisticas);
      const forcaAdversario = adversario ? adversario.reduce((soma, nome) => soma + nivel(nome), 0) : null;
      const parceiro = escolherParceiro(primeira, disponiveis.filter(p => p !== primeira), { ...regrasBase, forcaAdversario });
      if (!parceiro) break;   // misto sem parceiro possível: espera o resultado
      const dupla = [primeira, parceiro];
      duplas.push(dupla);
      disponiveis = disponiveis.filter(p => p !== primeira && p !== parceiro);
      adversario = dupla.map(p => p.n);   // a próxima dupla enfrenta esta
    }
    return duplas;
  }

  // ---------- lista de referência ----------

  // Todas as duplas possíveis; com misto, só as mistas. Limite de 2.000.
  function gerarDuplasPossiveis(pessoas, misto, limite = 2000) {
    const saida = [];
    for (let i = 0; i < pessoas.length && saida.length < limite; i++) {
      for (let j = i + 1; j < pessoas.length && saida.length < limite; j++) {
        const dupla = [pessoas[i], pessoas[j]];
        if (misto && !(dupla.some(p => p.g === 'M') && dupla.some(p => p.g === 'F'))) continue;
        saida.push(dupla);
      }
    }
    return saida;
  }

  function totalDeDuplas(pessoas, misto) {
    if (!misto) return pessoas.length * (pessoas.length - 1) / 2;
    const homens = pessoas.filter(p => p.g === 'M').length;
    return homens * (pessoas.length - homens);
  }

  const compartilhaPessoa = (a, b) => {
    const nomes = new Set(a.map(chavePessoa));
    return b.some(nome => nomes.has(chavePessoa(nome)));
  };

  // Uma tentativa gulosa: a cada passo escolhe a dupla que não repete ninguém da anterior
  // e cujas pessoas estão há mais tempo sem aparecer na lista.
  function montarSequencia(inicio, restantes) {
    const sequencia = inicio.slice();
    const ultimaPosicao = new Map();
    sequencia.forEach((dupla, posicao) => dupla.forEach(nome => ultimaPosicao.set(chavePessoa(nome), posicao)));
    let pool = embaralhar(restantes);

    while (pool.length) {
      const posicao = sequencia.length;
      const anterior = sequencia[posicao - 1] || [];
      let melhorIndice = 0, melhorNota = null;
      pool.forEach((dupla, indice) => {
        const distancias = dupla.map(nome => {
          const ultima = ultimaPosicao.get(chavePessoa(nome));
          return ultima === undefined ? posicao + 1000 : posicao - ultima;
        });
        const nota = [
          compartilhaPessoa(anterior, dupla) ? 1 : 0,   // vizinhas sem pessoa repetida
          -Math.min(...distancias),                       // espalhar as aparições
          -(distancias[0] + distancias[1])
        ];
        if (!melhorNota || nota[0] < melhorNota[0] || (nota[0] === melhorNota[0]
          && (nota[1] < melhorNota[1] || (nota[1] === melhorNota[1] && nota[2] < melhorNota[2])))) {
          melhorNota = nota; melhorIndice = indice;
        }
      });
      const escolhida = pool.splice(melhorIndice, 1)[0];
      escolhida.forEach(nome => ultimaPosicao.set(chavePessoa(nome), posicao));
      sequencia.push(escolhida);
    }
    return sequencia;
  }

  // Nota de uma sequência pronta: vizinhas com pessoa repetida (pior) e menor distância
  // entre duas aparições da mesma pessoa.
  function avaliarSequencia(sequencia) {
    let vizinhasRepetidas = 0, menorDistancia = Infinity;
    const ultimaPosicao = new Map();
    sequencia.forEach((dupla, posicao) => {
      if (posicao > 0 && compartilhaPessoa(sequencia[posicao - 1], dupla)) vizinhasRepetidas++;
      dupla.forEach(nome => {
        const chave = chavePessoa(nome);
        if (ultimaPosicao.has(chave)) menorDistancia = Math.min(menorDistancia, posicao - ultimaPosicao.get(chave));
        ultimaPosicao.set(chave, posicao);
      });
    });
    return { vizinhasRepetidas, menorDistancia };
  }

  // Ordena a lista de referência (nomes). "inicio" são as duplas em quadra, que abrem a lista.
  // Duplas vizinhas não repetem pessoa sempre que isso for possível (com 4 jogadores não é).
  function ordenarListaReferencia(duplas, inicio = []) {
    const chavesInicio = new Set(inicio.map(chaveDupla));
    const restantes = duplas.filter(dupla => !chavesInicio.has(chaveDupla(dupla)));
    const tamanho = duplas.length || 1;
    const tentativas = Math.max(1, Math.min(40, Math.floor(400000 / (tamanho * tamanho))));
    let melhor = null, melhorNota = null;
    for (let t = 0; t < tentativas; t++) {
      const sequencia = montarSequencia(inicio, restantes);
      const nota = avaliarSequencia(sequencia);
      if (!melhorNota || nota.vizinhasRepetidas < melhorNota.vizinhasRepetidas
        || (nota.vizinhasRepetidas === melhorNota.vizinhasRepetidas && nota.menorDistancia > melhorNota.menorDistancia)) {
        melhor = sequencia; melhorNota = nota;
      }
      if (melhorNota.vizinhasRepetidas === 0 && melhorNota.menorDistancia >= 2) break;
    }
    return melhor || inicio.slice();
  }

  // ---------- F-018: vencedor que tem de sair (duplas e trios do Modelo 2) ----------

  function combinacoesDe(lista, tamanho) {
    const saida = [];
    (function visitar(inicio, atual) {
      if (atual.length === tamanho) { saida.push(atual.slice()); return; }
      for (let i = inicio; i < lista.length; i++) { atual.push(lista[i]); visitar(i + 1, atual); atual.pop(); }
    })(0, []);
    return saida;
  }

  // Monta os "quantas" times que faltam para a partida seguinte quando o vencedor tem de sair.
  // opcoes:
  //   livres      [{ n, g }] ativos fora dos times preparados que entram
  //   vencedores  nomes do time vencedor (com os donos de volta às vagas, F-002)
  //   quantas     1 ou 2;  tamanho  2 ou 3;  misto  true/false
  //   prioridade  pessoa -> número (maior = entra antes)
  //   escolher    (pessoas, quantas, { misto, proibidas }) -> times (pode devolver menos)
  // Ordem das tentativas:
  //   1. só com quem não é do vencedor;
  //   2. com o mínimo de pessoas do vencedor (as de maior prioridade primeiro), sem refazer a formação
  //      vencedora nem, quando todos jogam, o confronto que acabou de terminar;
  //   3. sem alternativa, entre todos os livres (a formação vencedora pode voltar).
  // Misto: cada tentativa tenta primeiro com misto; sem misto só quando o misto é possível com todos os
  // livres (assim o misto só é deixado de lado para manter o vencedor fora; senão a fila trava como antes).
  // Devolve os times escolhidos, ou [] (quem chama decide o que fazer).
  function completarSemVencedor(opcoes) {
    const { livres, quantas, tamanho, escolher } = opcoes;
    const chavesVencedor = new Set((opcoes.vencedores || []).map(nomeDe).map(chavePessoa));
    const ehDoVencedor = pessoa => chavesVencedor.has(chavePessoa(pessoa.n));
    const semVencedor = livres.filter(p => !ehDoVencedor(p));
    const doVencedor = embaralhar(livres.filter(ehDoVencedor))   // empate na prioridade: sorteio
      .sort((a, b) => opcoes.prioridade(b) - opcoes.prioridade(a));
    const precisa = quantas * tamanho;

    let modos = [false];
    if (opcoes.misto) {
      const mistoPossivel = escolher(livres, quantas, { misto: true, proibidas: null }).length >= quantas;
      modos = mistoPossivel ? [true, false] : [true];
    }

    // primeira lista de pessoas (e modo de misto) que rende "quantas" times
    const tentar = (listas, proibidasDe) => {
      for (const misto of modos) {
        for (const pessoas of listas) {
          const times = escolher(pessoas, quantas, { misto, proibidas: proibidasDe(pessoas) });
          if (times.length >= quantas) return times.slice(0, quantas);
        }
      }
      return null;
    };
    const semProibidas = () => null;

    // 1. ninguém do vencedor
    if (semVencedor.length >= precisa) {
      const times = tentar([semVencedor], semProibidas);
      if (times) return times;
    }

    // 2. o mínimo de pessoas do vencedor
    const formacaoVencedora = chaveDupla(opcoes.vencedores || []);
    const proibidas = pessoas => {
      const chaves = new Set([formacaoVencedora]);
      // todos jogam: o outro time seria quem enfrentou o vencedor (o mesmo confronto)
      if (quantas === 2 && pessoas.length === precisa) chaves.add(chaveDupla(pessoas.filter(p => !ehDoVencedor(p))));
      return chaves;
    };
    for (let m = Math.max(1, precisa - semVencedor.length); m <= doVencedor.length; m++) {
      const listas = combinacoesDe(doVencedor, m).map(grupo => semVencedor.concat(grupo));
      const times = tentar(listas, proibidas);
      if (times) return times;
    }

    // 3. sem alternativa
    return tentar([livres], semProibidas) || [];
  }

  return {
    NIVEL_PADRAO,
    completarSemVencedor,
    chavePessoa,
    chaveDupla,
    nivelValido,
    nivelDe,
    escolherDuplas,
    gerarDuplasPossiveis,
    totalDeDuplas,
    ordenarListaReferencia,
    avaliarSequencia
  };
});
