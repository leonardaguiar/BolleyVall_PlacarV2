// duplas-modelo2.js - regras do Modelo 2 (Dupla dinâmica e Trio rotativo), sem nada de tela.
//
// É usado em três lugares, que precisam chegar à mesma partida:
//  - sortear.js (primeira partida e lista de referência);
//  - fila.js (partida seguinte, montada no fim de cada partida);
//  - página da sala sincronizada (lib/client/shared-session-logic.mjs, usado por app/s/[id]/page.jsx).
//
// F-028: não existem times preparados. A fila do Modelo 2 é um POTE de pessoas (todos que estão fora da
// quadra, inclusive quem acabou de perder) e o time é montado só na hora de entrar (proximaPartidaModelo2).
// Ausente fica fora do pote de escolha: quem chama passa só as pessoas ativas.
//
// Regras das duplas (veja prd.md):
//  Etapa A - quem entra primeiro: mais tempo sem jogar; empate: menos partidas; empate: sorteio.
//  Etapa B - parceiro, em funil (cada regra só elimina candidatos se sobrar alguém):
//    1. misto (obrigatório quando ligado; sem parceiro do outro gênero, espera o resultado)
//    -  não refazer o time que acabou de perder (evitarJuntos), nem deixá-lo para o último time
//    2. dupla que jogou junto menos vezes (F-030; dupla inédita = 0 vezes, continua a preferida)
//    3. nível na dupla: evita 1 + 1 e depois 3 + 3
//    4. equilíbrio de nível contra o adversário, quando ele já é conhecido
//    5. parceiro que jogou menos partidas
//    6. parceiro com maior tempo de espera
//    7. evitar formar de novo uma dupla que já venceu
//    8. sorteio
// Trios (escolherTrios): topo do pote entre quem cabe em algum trio dentro do limite de homens; parceiros
// pelo funil: sobra gente para o outro time, evitarJuntos, misto, trio inédito, menos partidas, mais espera, sorteio.
//
// completarSemVencedor (F-018) vale para duplas e trios do Modelo 2: quando o vencedor tem de sair,
// monta os times que faltam sem as pessoas dele (ou com o mínimo delas, se não houver gente).
//
// Aleatoriedade: opcoes.aleatorio (padrão Math.random), para os testes poderem repetir uma escolha.
//
// F-029/F-033: previaModelo2 (com entradaDaPreviaModelo2) calcula, para cada time que pode vencer a partida atual,
// o que mais provavelmente entra em seguida, sem gravar nada; a mesma entrada dá a mesma prévia no Sortear, na
// sala e no visualizador.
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

  function embaralhar(lista, aleatorio = Math.random) {
    const copia = lista.slice();
    for (let i = copia.length - 1; i > 0; i--) {
      const j = Math.floor(aleatorio() * (i + 1));
      [copia[i], copia[j]] = [copia[j], copia[i]];
    }
    return copia;
  }

  const sortearUm = (lista, aleatorio = Math.random) => lista[Math.floor(aleatorio() * lista.length)];

  // estatísticas sempre numéricas: { espera, partidas }
  function lerEstatisticas(opcoes) {
    return nome => {
      const stat = opcoes.estatisticas ? opcoes.estatisticas(nome) : null;
      return { espera: Number(stat?.espera) || 0, partidas: Number(stat?.partidas) || 0 };
    };
  }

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

  // F-030: quantas vezes cada dupla já foi formada. A lista de usadas tem uma chave por entrada em quadra
  // (registrarEntradaModelo2); listas antigas (cada dupla uma vez) e Set contam 1 para cada dupla.
  function contagemDe(usadas) {
    const contagem = new Map();
    for (const chave of (usadas instanceof Set ? [...usadas] : usadas || [])) contagem.set(chave, (contagem.get(chave) || 0) + 1);
    return contagem;
  }

  // ---------- Etapa A: quem entra primeiro ----------
  function escolherPrimeiraPessoa(pessoas, estatisticas, aleatorio) {
    let candidatos = manterMenorNota(pessoas, p => -estatisticas(p.n).espera);
    candidatos = manterMenorNota(candidatos, p => estatisticas(p.n).partidas);
    return sortearUm(candidatos, aleatorio);
  }

  // ---------- Etapa B: parceiro ----------
  // regras.evitar(p): true se a dupla com p refaz (ou deixa para o último time) um time de evitarJuntos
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

    // F-028: não refazer a dupla que acabou de perder (se houver outra opção)
    lista = filtrarSePossivel(lista, p => !regras.evitar(p));

    // 2. dupla que jogou junto menos vezes (F-030): ficam os que formaram dupla com quem entra o menor número de
    // vezes; quem nunca jogou junto (0 vezes) continua sendo o preferido
    lista = manterMenorNota(lista, p => regras.contagem.get(chaveDupla([primeira, p])) || 0);

    // 3. nível na dupla
    const nivelPrimeira = regras.nivel(primeira.n);
    lista = manterMenorNota(lista, p => penalidadeDeNivel(nivelPrimeira, regras.nivel(p.n)));

    // 4. equilíbrio contra o adversário (só quando ele já está definido)
    if (regras.forcaAdversario !== null) {
      lista = manterMenorNota(lista, p => Math.abs(nivelPrimeira + regras.nivel(p.n) - regras.forcaAdversario));
    }

    // 5. parceiro que jogou menos partidas
    lista = manterMenorNota(lista, p => regras.estatisticas(p.n).partidas);

    // 6. parceiro com maior tempo de espera
    lista = manterMenorNota(lista, p => -regras.estatisticas(p.n).espera);

    // 7. evitar formar de novo uma dupla que já venceu
    lista = filtrarSePossivel(lista, p => !regras.vencedoras.has(chaveDupla([primeira, p])));

    // 8. sorteio
    return sortearUm(lista, regras.aleatorio);
  }

  // Monta até "quantas" duplas sem pessoas em comum, uma de cada vez (topo do pote + parceiro).
  // opcoes:
  //   pessoas      [{ n, g }] disponíveis (todas as ativas fora da quadra, inclusive quem acabou de perder)
  //   quantas      1 ou 2
  //   estatisticas nome -> { espera, partidas }
  //   niveis       { chave: nível }
  //   usadas       duplas já formadas (chaves "a|b", uma por entrada em quadra; a contagem decide a etapa 2)
  //   vencedoras   duplas que já venceram (chaves "a|b")
  //   misto        true/false
  //   proibidas    duplas que não podem ser formadas (chaves "a|b"; opcional)
  //   evitarJuntos duplas que acabaram de perder (ou de ter a partida cancelada): não voltam juntas se houver opção
  //   adversario   nomes da dupla adversária, se já conhecida
  //   aleatorio    função 0..1 (opcional; padrão Math.random)
  // Devolve uma lista de duplas ([pessoa, pessoa]). Pode devolver menos que "quantas" (misto sem parceiro).
  function escolherDuplas(opcoes) {
    const estatisticas = lerEstatisticas(opcoes);
    const nivel = nome => nivelDe(opcoes.niveis, nome);
    const aleatorio = opcoes.aleatorio || Math.random;
    const evitarJuntos = comoConjunto(opcoes.evitarJuntos);
    const quantas = opcoes.quantas || 1;
    const regrasBase = {
      misto: !!opcoes.misto,
      contagem: contagemDe(opcoes.usadas),
      vencedoras: comoConjunto(opcoes.vencedoras),
      proibidas: comoConjunto(opcoes.proibidas),
      estatisticas,
      nivel,
      aleatorio
    };

    let disponiveis = (opcoes.pessoas || []).slice();
    let adversario = Array.isArray(opcoes.adversario) && opcoes.adversario.length ? opcoes.adversario.map(nomeDe) : null;
    const duplas = [];

    for (let i = 0; i < quantas; i++) {
      if (disponiveis.length < 2) break;
      const primeira = escolherPrimeiraPessoa(disponiveis, estatisticas, aleatorio);
      const candidatos = disponiveis.filter(p => p !== primeira);
      // faltam os 2 últimos times e só há 4 pessoas: o último time é quem sobrar
      const ultimoTimeForcado = quantas - i === 2 && disponiveis.length === 4;
      const evitar = p => evitarJuntos.has(chaveDupla([primeira, p]))
        || (ultimoTimeForcado && evitarJuntos.has(chaveDupla(candidatos.filter(q => q !== p))));
      const forcaAdversario = adversario ? adversario.reduce((soma, nome) => soma + nivel(nome), 0) : null;
      const parceiro = escolherParceiro(primeira, candidatos, { ...regrasBase, forcaAdversario, evitar });
      if (!parceiro) break;   // misto sem parceiro possível
      const dupla = [primeira, parceiro];
      duplas.push(dupla);
      disponiveis = disponiveis.filter(p => p !== primeira && p !== parceiro);
      adversario = dupla.map(p => p.n);   // a próxima dupla enfrenta esta
    }
    return duplas;
  }

  // ---------- trios (Trio rotativo · Modelo 2) ----------

  const ehMisto = time => time.some(p => p.g === 'M') && time.some(p => p.g === 'F');

  // limite de homens no trio: cap = { N, exact } (exact: exatamente N; senão até N); sem cap, qualquer trio
  function dentroDoLimite(trio, cap) {
    if (!cap || !Number.isInteger(Number(cap.N))) return true;
    const homens = trio.filter(p => p.g === 'M').length;
    return cap.exact ? homens === Number(cap.N) : homens <= Number(cap.N);
  }

  // Monta até "quantas" trios sem pessoas em comum, um de cada vez. Mesmas opções de escolherDuplas, mais
  // cap (limite de homens, obrigatório). Preferências, em funil (cada uma só elimina se sobrar algum trio):
  // sobra gente para os times que faltam, evitarJuntos, misto, trio inédito, menos partidas, mais espera, sorteio.
  // Pode devolver menos que "quantas".
  function escolherTrios(opcoes) {
    const estatisticas = lerEstatisticas(opcoes);
    const aleatorio = opcoes.aleatorio || Math.random;
    const usadas = comoConjunto(opcoes.usadas);
    const proibidas = comoConjunto(opcoes.proibidas);
    const evitarJuntos = comoConjunto(opcoes.evitarJuntos);
    const quantas = opcoes.quantas || 1;
    const valido = trio => dentroDoLimite(trio, opcoes.cap) && !proibidas.has(chaveDupla(trio));
    const soma = (trio, campo) => trio.reduce((total, p) => total + estatisticas(p.n)[campo], 0);

    let disponiveis = (opcoes.pessoas || []).slice();
    const trios = [];
    for (let i = 0; i < quantas; i++) {
      const possiveis = combinacoesDe(disponiveis, 3).filter(valido);
      if (!possiveis.length) break;
      // quem entra primeiro: topo do pote entre quem cabe em algum trio válido
      const cabem = disponiveis.filter(p => possiveis.some(trio => trio.includes(p)));
      const primeira = escolherPrimeiraPessoa(cabem, estatisticas, aleatorio);
      const sobra = trio => disponiveis.filter(p => !trio.includes(p));
      let lista = possiveis.filter(trio => trio.includes(primeira));

      // sobra gente para formar o próximo time
      if (quantas - i > 1) lista = filtrarSePossivel(lista, trio => combinacoesDe(sobra(trio), 3).some(valido));
      // F-028: não refazer o trio que acabou de perder, nem deixá-lo para o último time
      const ultimoTimeForcado = quantas - i === 2 && disponiveis.length === 6;
      lista = filtrarSePossivel(lista, trio => !evitarJuntos.has(chaveDupla(trio))
        && !(ultimoTimeForcado && evitarJuntos.has(chaveDupla(sobra(trio)))));
      if (opcoes.misto) lista = filtrarSePossivel(lista, ehMisto);
      lista = filtrarSePossivel(lista, trio => !usadas.has(chaveDupla(trio)));
      lista = manterMenorNota(lista, trio => soma(trio, 'partidas'));
      lista = manterMenorNota(lista, trio => -soma(trio, 'espera'));
      const trio = sortearUm(lista, aleatorio);
      // o topo do pote abre o trio
      trios.push([primeira, ...trio.filter(p => p !== primeira)]);
      disponiveis = sobra(trio);
    }
    return trios;
  }

  // ---------- F-028: partida seguinte do Modelo 2 ----------

  // Times que perderam e cujas pessoas ainda não voltaram a jogar (histórico do acompanhamento ou da sala).
  // Entram em evitarJuntos: assim o time que perdeu não volta junto na próxima vez que entra, mesmo depois
  // de esperar uma partida fora (era o que acontecia com os times preparados: perde, espera e volta junto).
  function timesPerdedoresSemJogar(historico) {
    const jogaramDepois = new Set();
    const saida = [];
    for (let i = (historico || []).length - 1; i >= 0; i--) {
      const jogo = historico[i] || {};
      const perdedores = jogo.cancelada ? [] : (Array.isArray(jogo.perdedores) ? jogo.perdedores : []);
      if (perdedores.length > 1 && perdedores.every(nome => !jogaramDepois.has(chavePessoa(nome)))) saida.push(chaveDupla(perdedores));
      const nomes = jogo.cancelada ? (jogo.teams || []).flat() : [...(jogo.vencedores || []), ...perdedores];
      nomes.forEach(nome => jogaramDepois.add(chavePessoa(nome)));
    }
    return saida;
  }

  // Monta os times que entram na quadra no fim de uma partida (ou depois de um cancelamento ou de uma
  // troca de formato). Usada pelo Sortear (fila.js) e pela sala (app/s/[id]/page.jsx).
  // opcoes:
  //   ativos       [{ n, g }] pessoas não ausentes, na ordem de plano.participantes
  //   vencedor     nomes do time vencedor (com os donos de volta às vagas, F-002)
  //   perdedor     nomes do time que perdeu
  //   caso         'fica'       o vencedor permanece: entra 1 time, sem pessoas do vencedor
  //                'sai'        o vencedor sai: entram 2 times, sem pessoas dele sempre que possível (F-018)
  //                'cancelada'  partida cancelada: entram 2 times entre todos (vencedor/perdedor = os 2 times)
  //                'novoFormato' troca de formato ou quadra refeita: 2 times entre todos
  //   evitarJuntos outros times que não devem voltar juntos se houver opção (ex.: timesPerdedoresSemJogar)
  //   tamanho      2 ou 3;  misto;  cap (trio);  niveis;  estatisticas;  usadas;  vencedoras;  aleatorio
  // Devolve a lista dos times que entram (1 em 'fica', 2 nos outros casos) ou null se não for possível.
  function proximaPartidaModelo2(opcoes) {
    const tamanho = opcoes.tamanho === 3 ? 3 : 2;
    const aleatorio = opcoes.aleatorio || Math.random;
    const ativos = (opcoes.ativos || []).slice();
    const vencedor = (opcoes.vencedor || []).map(nomeDe);
    const perdedor = (opcoes.perdedor || []).map(nomeDe);
    const estatisticas = lerEstatisticas(opcoes);
    const chaves = times => times.filter(time => time.length).map(chaveDupla).concat(opcoes.evitarJuntos || []);

    const montar = (pessoas, quantas, extra = {}) => {
      const comuns = {
        pessoas, quantas, aleatorio,
        estatisticas: opcoes.estatisticas, niveis: opcoes.niveis,
        usadas: opcoes.usadas, vencedoras: opcoes.vencedoras,
        misto: extra.misto !== undefined ? extra.misto : !!opcoes.misto,
        proibidas: extra.proibidas || null,
        evitarJuntos: extra.evitarJuntos || [],
        adversario: extra.adversario || null
      };
      return tamanho === 3 ? escolherTrios({ ...comuns, cap: opcoes.cap || null }) : escolherDuplas(comuns);
    };
    const completo = (times, quantas) => (times.length >= quantas ? times.slice(0, quantas) : null);

    if (opcoes.caso === 'fica') {
      const doVencedor = new Set(vencedor.map(chavePessoa));
      const pessoas = ativos.filter(p => !doVencedor.has(chavePessoa(p.n)));
      return completo(montar(pessoas, 1, { adversario: vencedor, evitarJuntos: chaves([perdedor]) }), 1);
    }
    if (opcoes.caso === 'sai') {
      const times = completarSemVencedor({
        livres: ativos, vencedores: vencedor, quantas: 2, tamanho, misto: !!opcoes.misto, aleatorio,
        prioridade: p => { const stat = estatisticas(p.n); return stat.espera * 100 - stat.partidas * 4; },
        escolher: (pessoas, quantas, extra) => montar(pessoas, quantas, { ...extra, evitarJuntos: chaves([perdedor]) })
      });
      return completo(times, 2);
    }
    if (opcoes.caso === 'cancelada') return completo(montar(ativos, 2, { evitarJuntos: chaves([vencedor, perdedor]) }), 2);
    return completo(montar(ativos, 2), 2);
  }

  // ---------- F-030: gravação do time que entra ----------
  // Usada pelo Sortear (fila.js/adicionarTimeModelo2) e pela sala (shared-session-logic.mjs/addModel2Team), para
  // que os dois contem igual. Dupla: uma chave por entrada em quadra (o vencedor que fica não entra de novo, então
  // não soma). Trio: só se ainda não estiver na lista (a regra "trio inédito" não usa contagem).
  // modelo: fase.modelo2 (com usadas já ligada ao formato atual); time: nomes ou pessoas { n }.
  function registrarEntradaModelo2(modelo, time) {
    if (!modelo || !Array.isArray(time) || !time.length) return;
    if (!Array.isArray(modelo.usadas)) modelo.usadas = [];
    const chave = chaveDupla(time);
    if (modelo.tamanho === 3 && modelo.usadas.includes(chave)) return;
    modelo.usadas.push(chave);
  }

  // ---------- F-029: prévia dos próximos times ----------
  // A prévia só informa: nada é gravado no estado (fica fora do Desfazer, do link e do snapshot da sala).
  // Para cada resultado possível da partida em quadra (vence o time 1 / vence o time 2), aplica o fim da
  // partida numa cópia e roda proximaPartidaModelo2 várias vezes com um sorteio de semente fixa.
  // F-033: cada resultado é contado em separado. Uma possibilidade é tudo o que entra naquele resultado (um time,
  // ou os dois juntos quando o vencedor sai), e a chance dela é em quantas das simulações daquele resultado ela
  // apareceu. A semente vem do hash da entrada: mesma entrada, mesma prévia em
  // qualquer aparelho e em qualquer redesenho (placar e cronômetro não entram, então pontos não a mudam).
  // Nas telas, a prévia não é prioridade: pedirPreviaModelo2 calcula em segundo plano, em pedaços curtos, e a
  // tela mostra "Prévia sendo calculada…" até terminar (o toque em "Venceu" etc. não espera por ela).

  const REPETICOES_DA_PREVIA = 40;   // por resultado possível
  const POSSIBILIDADES_NA_PREVIA = 3;   // por resultado; havendo mais, a tela diz "ou outras combinações"
  const PREVIAS_GUARDADAS = 4;       // últimos cálculos em memória (ex.: Desfazer volta a uma entrada já vista)
  const FATIA_DA_PREVIA_MS = 8;      // tempo máximo de cada pedaço do cálculo em segundo plano
  const ESPERA_ANTES_DA_PREVIA_MS = 30;   // dá tempo de a tela se redesenhar antes do primeiro pedaço

  // djb2, o mesmo hash da assinatura do sorteio em fila.js
  function hashTexto(texto) {
    let hash = 5381;
    for (let i = 0; i < texto.length; i++) hash = ((hash << 5) + hash + texto.charCodeAt(i)) >>> 0;
    return hash;
  }

  // mulberry32: números entre 0 e 1, sempre a mesma sequência para a mesma semente
  function geradorComSemente(semente) {
    let estado = semente >>> 0;
    return () => {
      estado = (estado + 0x6D2B79F5) >>> 0;
      let t = estado;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Duplas que já venceram (regra 7 do funil); partida cancelada não conta. Igual a duplasVencedoras em fila.js.
  function duplasVencedorasDoHistorico(historico) {
    const chaves = [];
    (historico || []).forEach(jogo => {
      if (!jogo || jogo.cancelada || !Array.isArray(jogo.vencedores) || jogo.vencedores.length !== 2) return;
      const chave = chaveDupla(jogo.vencedores);
      if (!chaves.includes(chave)) chaves.push(chave);
    });
    return chaves;
  }

  // Monta a entrada da prévia a partir do plano e do andamento (os mesmos do snapshot da sala), sem alterá-los.
  // devolverVagas(times, vagas, ausentes, quadra): põe os donos de volta nas vagas de "times" (cópia), F-002.
  // É aplicarDonosNasVagas em fila.js e returnSlotsToOwners em app/s/[id]/page.jsx (regras iguais).
  // Devolve null quando a fase atual não é do Modelo 2.
  function entradaDaPreviaModelo2(plano, estado, devolverVagas) {
    const indice = estado?.faseAtual ?? 0;
    const dados = plano?.fases?.[indice], progresso = estado?.fases?.[indice];
    const modelo = progresso?.modelo2 || dados?.modelo2;
    if (!modelo || !dados || !progresso) return null;
    const gestao = estado.gestao || {};
    const ausentes = (gestao.ausentes || []).map(chavePessoa);
    const participantes = (Array.isArray(plano.participantes) ? plano.participantes : modelo.jogadores || [])
      .map(p => ({ n: p.n, g: p.g || null }));
    const stats = {}, niveis = {};
    participantes.forEach(p => {
      const chave = chavePessoa(p.n), stat = gestao.stats?.[chave];
      stats[chave] = { espera: Number(stat?.espera) || 0, partidas: Number(stat?.partidas) || 0 };
      if (plano.niveis && plano.niveis[chave] !== undefined) niveis[chave] = nivelValido(plano.niveis[chave]);
    });

    const quadraIds = Array.isArray(progresso.quadra) ? progresso.quadra : [];
    const times = (dados.times || []).map(time => (Array.isArray(time) ? time.slice() : time));
    const quadraAntes = quadraIds.map(id => (Array.isArray(times[id]) ? times[id].slice() : []));
    const vagas = progresso.vagasTemporarias && typeof progresso.vagasTemporarias === 'object' ? progresso.vagasTemporarias : null;
    if (vagas && devolverVagas) devolverVagas(times, vagas, new Set(ausentes), quadraIds);
    const quadra = quadraIds.map(id => (Array.isArray(times[id]) ? times[id].slice() : []));

    // troca de formato pendente: na sala fica em gestao ('trios' | 'duplas'); no aparelho, na fase
    const pendenteFase = progresso.mudancaFormatoPendente;
    const tamanhoProximo = gestao.mudancaFormatoPendente
      ? (gestao.mudancaFormatoPendente === 'trios' ? 3 : 2)
      : (pendenteFase && typeof pendenteFase === 'object' ? (pendenteFase.tamanho === 3 ? 3 : 2) : null);
    const tamanho = modelo.tamanho === 3 ? 3 : 2;
    const usadasPorFormato = {};
    [2, 3].forEach(t => {
      const lista = modelo.usadasPorFormato?.[String(t)] || (t === tamanho ? modelo.usadas : null);
      usadasPorFormato[t] = Array.isArray(lista) ? lista.slice() : [];
    });

    return {
      participantes,
      ausentes,
      stats,
      niveis,
      quadraAntes,
      quadra,
      sequencias: quadraIds.map(id => Number(progresso.sequencia?.[id]) || 1),
      permanece: plano.configuracao?.vencedorPermanece !== false,
      tamanho,
      tamanhoProximo,
      misto: !!modelo.misto,
      cap: modelo.cap || null,
      capConfiguracao: plano.configuracao?.cap || null,
      usadasPorFormato,
      vencedoras: duplasVencedorasDoHistorico(estado.historico),
      perdedoresSemJogar: timesPerdedoresSemJogar(estado.historico),
      bloqueada: !!progresso.bloqueada
    };
  }

  // Simula um resultado (lado que vence: 0 ou 1) e devolve as opções de proximaPartidaModelo2, ou null.
  // Mesma ordem do fim de partida em fila.js (registrar resultado) e em finishLocalMatch (sala).
  function opcoesDoResultado(entrada, lado, ativos, tamanhoProximo, aleatorio) {
    const ausentes = new Set(entrada.ausentes);
    const presentes = nomes => nomes.filter(nome => !ausentes.has(chavePessoa(nome)));

    // espera: quem estava em quadra zera e soma uma partida; quem estava fora (e não ausente) soma 1
    const emQuadra = new Set(entrada.quadraAntes.flat().map(chavePessoa));
    const stats = {};
    ativos.forEach(p => {
      const chave = chavePessoa(p.n), stat = entrada.stats[chave] || { espera: 0, partidas: 0 };
      stats[chave] = emQuadra.has(chave) ? { espera: 0, partidas: stat.partidas + 1 } : { espera: stat.espera + 1, partidas: stat.partidas };
    });

    // a partida simulada entra no "histórico": dupla vencedora e time que perdeu sem voltar a jogar
    const vencedores = presentes(entrada.quadraAntes[lado]), perdedores = presentes(entrada.quadraAntes[1 - lado]);
    const jogaram = new Set([...vencedores, ...perdedores].map(chavePessoa));
    const evitarJuntos = entrada.perdedoresSemJogar.filter(chave => chave.split('|').every(pessoa => !jogaram.has(pessoa)));
    if (perdedores.length > 1) evitarJuntos.unshift(chaveDupla(perdedores));
    const vencedoras = entrada.vencedoras.concat(vencedores.length === 2 ? [chaveDupla(vencedores)] : []);

    // as formações da quadra passam a contar como usadas no formato atual, só se ainda não estiverem na lista
    // (F-030: já são gravadas na entrada; o fim de partida em fila.js e na sala também só grava o que falta)
    const usadasAtual = entrada.usadasPorFormato[entrada.tamanho].slice();
    entrada.quadra.filter(t => t.length).map(chaveDupla).forEach(chave => { if (!usadasAtual.includes(chave)) usadasAtual.push(chave); });
    let caso, tamanho, usadas, cap;
    if (tamanhoProximo) {
      caso = 'novoFormato';
      tamanho = tamanhoProximo;
      usadas = tamanho === entrada.tamanho ? usadasAtual : entrada.usadasPorFormato[tamanho];
      cap = tamanho === 3 ? (tamanho === entrada.tamanho ? entrada.cap : entrada.capConfiguracao) : null;
    } else {
      // trio com exatamente 6 pessoas ativas: o vencedor sempre sai
      const permanece = entrada.permanece && !(entrada.tamanho === 3 && ativos.length === 6) && entrada.sequencias[lado] < 2;
      caso = permanece ? 'fica' : 'sai';
      tamanho = entrada.tamanho;
      usadas = usadasAtual;
      cap = tamanho === 3 ? entrada.cap : null;
    }
    return {
      ativos, caso, tamanho, cap, aleatorio, evitarJuntos, vencedoras, usadas,
      vencedor: entrada.quadra[lado], perdedor: entrada.quadra[1 - lado],
      misto: entrada.misto, niveis: entrada.niveis,
      estatisticas: nome => stats[chavePessoa(nome)]
    };
  }

  // Ordena as possibilidades contadas num resultado (mais vezes primeiro; no empate, a que apareceu primeiro)
  function resumoDoResultado(vencedor, contagem) {
    const ordenadas = [...contagem.values()].sort((a, b) => b.vezes - a.vezes || a.ordem - b.ordem);
    return {
      vencedor: vencedor.slice(),
      possibilidades: ordenadas.slice(0, POSSIBILIDADES_NA_PREVIA)
        .map(item => ({ times: item.times, chance: item.vezes * 100 / REPETICOES_DA_PREVIA })),
      temOutras: ordenadas.length > POSSIBILIDADES_NA_PREVIA
    };
  }

  // O cálculo em passos: cada "yield" é uma rodada de proximaPartidaModelo2. Rodado de uma vez (previaModelo2)
  // ou em pedaços (pedirPreviaModelo2), dá o mesmo resultado: a sequência do sorteio com semente é a mesma.
  function* passosDaPrevia(entrada, semente) {
    const ausentes = new Set(entrada.ausentes);
    const ativos = entrada.participantes.filter(p => !ausentes.has(chavePessoa(p.n)));
    // troca para trios sem 6 pessoas ativas: a próxima partida continua em duplas (como reconstruirFila)
    const tamanhoProximo = entrada.tamanhoProximo === 3 && ativos.length < 6 ? 2 : entrada.tamanhoProximo;
    const saida = { tamanho: tamanhoProximo || entrada.tamanho, resultados: [] };
    const quadraValida = entrada.quadra.length === 2 && entrada.quadra.every(time => time.length);
    if (entrada.bloqueada || !quadraValida || ativos.length < 4) return saida;

    const aleatorio = geradorComSemente(semente);   // um só para os dois lados: não mudar a ordem
    const resultados = [];
    for (const lado of [0, 1]) {
      const opcoes = opcoesDoResultado(entrada, lado, ativos, tamanhoProximo, aleatorio);
      const contagem = new Map();   // chave da possibilidade -> { times, vezes, ordem }
      for (let i = 0; i < REPETICOES_DA_PREVIA; i++) {
        const entram = proximaPartidaModelo2(opcoes);
        if (entram && entram.length) {
          // os mesmos times em ordem trocada são a mesma possibilidade
          const chave = entram.map(chaveDupla).sort().join('&&');
          const item = contagem.get(chave) || { times: entram.map(time => time.map(nomeDe)), vezes: 0, ordem: contagem.size };
          item.vezes++;
          contagem.set(chave, item);
        }
        yield;
      }
      // título com quem está jogando agora (quadraAntes, com substitutos), não com os donos das vagas
      resultados.push(resumoDoResultado(entrada.quadraAntes[lado], contagem));
    }
    if (resultados.some(resultado => resultado.possibilidades.length)) saida.resultados = resultados;
    return saida;
  }

  // últimos cálculos, em memória (fora do estado): redesenhos com a mesma entrada não recalculam
  let previasGuardadas = [];   // [{ chave, resultado }], o mais recente primeiro
  const copiarPrevia = previa => JSON.parse(JSON.stringify(previa));   // só textos, números e booleanos
  const previaGuardada = chave => previasGuardadas.find(item => item.chave === chave)?.resultado || null;
  function guardarPrevia(chave, resultado) {
    previasGuardadas = [{ chave, resultado }].concat(previasGuardadas.filter(item => item.chave !== chave)).slice(0, PREVIAS_GUARDADAS);
  }

  // Cálculo inteiro, de uma vez (testes e comparação). entrada: a de entradaDaPreviaModelo2. Devolve
  // { tamanho, resultados: [{ vencedor: [nomes], possibilidades: [{ times: [[nomes], ...], chance }], temOutras }] }:
  // um resultado por time em quadra, na ordem da quadra, com até 3 possibilidades, da mais provável para a menos
  // provável; chance de 0 a 100, sem arredondar. resultados vazio: nenhum time possível em nenhum resultado.
  // Devolve null se a entrada for null.
  function previaModelo2(entrada) {
    if (!entrada) return null;
    const chave = JSON.stringify(entrada);
    if (!previaGuardada(chave)) {
      const passos = passosDaPrevia(entrada, hashTexto(chave));
      let passo;
      do { passo = passos.next(); } while (!passo.done);
      guardarPrevia(chave, passo.value);
    }
    return copiarPrevia(previaGuardada(chave));
  }

  // ---- cálculo em segundo plano (telas) ----
  // Um cálculo por página. Pedir outra entrada interrompe o que está em andamento (o resultado dele nunca
  // aparece) e começa um novo; pedir a mesma entrada de novo (ex.: redesenho do cronômetro) não reinicia nada.
  let calculoEmAndamento = null;   // { chave, passos, avisos: [funções] }
  const relogioDaPrevia = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  function rodarPedacoDaPrevia(calculo) {
    if (calculoEmAndamento !== calculo) return;   // interrompido por uma entrada mais nova
    const limite = relogioDaPrevia() + FATIA_DA_PREVIA_MS;
    let passo;
    do { passo = calculo.passos.next(); } while (!passo.done && relogioDaPrevia() < limite);
    if (!passo.done) { setTimeout(() => rodarPedacoDaPrevia(calculo), 0); return; }
    calculoEmAndamento = null;
    guardarPrevia(calculo.chave, passo.value);
    calculo.avisos.forEach(avisar => { try { avisar(); } catch (erro) { console.error(erro); } });
  }

  // Para as telas. Devolve a prévia se já estiver calculada para esta entrada (ou null se a entrada for null).
  // Se não estiver, devolve undefined ("Prévia sendo calculada…"), calcula em segundo plano e chama
  // aoTerminar() quando terminar; a tela então desenha de novo e pede outra vez (já calculada).
  function pedirPreviaModelo2(entrada, aoTerminar) {
    if (!entrada) return null;
    const chave = JSON.stringify(entrada);
    const pronta = previaGuardada(chave);
    if (pronta) return copiarPrevia(pronta);
    if (!calculoEmAndamento || calculoEmAndamento.chave !== chave) {
      const calculo = { chave, passos: passosDaPrevia(entrada, hashTexto(chave)), avisos: [] };
      calculoEmAndamento = calculo;
      setTimeout(() => rodarPedacoDaPrevia(calculo), ESPERA_ANTES_DA_PREVIA_MS);
    }
    if (typeof aoTerminar === 'function' && !calculoEmAndamento.avisos.includes(aoTerminar)) calculoEmAndamento.avisos.push(aoTerminar);
    return undefined;
  }

  // textos da prévia, os mesmos no Sortear, no resumo do visualizador e no placar da sala
  const TEXTOS_DA_PREVIA = {
    titulo: 'Próximos times · prévia',
    aviso: 'Prévia — pode mudar com ausências e outras alterações.',
    vazia: 'Sem times possíveis para a próxima partida.',
    vaziaNoResultado: 'Sem times possíveis com este resultado.',
    outras: 'ou outras combinações',
    calculando: 'Prévia sendo calculada…'
  };

  // Texto da chance, de 5 em 5% (40 simulações não dão precisão maior). Quem arredondaria para 0 vira "<5%";
  // quem não apareceu em todas as simulações fica em no máximo 95%.
  function textoDaChance(percentual) {
    const arredondado = Math.min(95, Math.round(percentual / 5) * 5);
    return arredondado ? arredondado + '%' : '<5%';
  }

  // "Entram Ana + Bia e Caio + Duda · 60%" na primeira linha; "ou ..." nas seguintes. A possibilidade que apareceu
  // em todas as simulações (só pode ser a única) vem sem percentual.
  function linhaDaPossibilidade(possibilidade, posicao) {
    const { times, chance } = possibilidade;
    const comeco = posicao > 0 ? 'ou' : times.length > 1 ? 'Entram' : 'Entra';
    return comeco + ' ' + times.map(time => time.join(' + ')).join(' e ') + (chance >= 100 ? '' : ' · ' + textoDaChance(chance));
  }

  // Textos da prévia para as telas: um bloco por resultado, [{ titulo: 'Se Ana + Bia vencer', linhas: [texto, ...] }].
  // Lista vazia: não há prévia (a tela mostra TEXTOS_DA_PREVIA.vazia).
  function blocosDaPrevia(previa) {
    if (!previa) return [];
    return previa.resultados.map(({ vencedor, possibilidades, temOutras }) => {
      const linhas = possibilidades.map(linhaDaPossibilidade);
      if (!linhas.length) linhas.push(TEXTOS_DA_PREVIA.vaziaNoResultado);
      if (temOutras) linhas.push(TEXTOS_DA_PREVIA.outras);
      return { titulo: 'Se ' + vencedor.join(' + ') + ' vencer', linhas };
    });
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
  //   livres      [{ n, g }] ativos (F-028: todos, inclusive o vencedor e quem acabou de perder)
  //   vencedores  nomes do time vencedor (com os donos de volta às vagas, F-002)
  //   quantas     1 ou 2;  tamanho  2 ou 3;  misto  true/false
  //   prioridade  pessoa -> número (maior = entra antes)
  //   escolher    (pessoas, quantas, { misto, proibidas }) -> times (pode devolver menos)
  //   aleatorio   função 0..1 (opcional; padrão Math.random)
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
    const doVencedor = embaralhar(livres.filter(ehDoVencedor), opcoes.aleatorio || Math.random)   // empate na prioridade: sorteio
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
    escolherTrios,
    proximaPartidaModelo2,
    timesPerdedoresSemJogar,
    registrarEntradaModelo2,
    entradaDaPreviaModelo2,
    previaModelo2,
    pedirPreviaModelo2,
    blocosDaPrevia,
    TEXTOS_DA_PREVIA,
    gerarDuplasPossiveis,
    totalDeDuplas,
    ordenarListaReferencia,
    avaliarSequencia
  };
});
