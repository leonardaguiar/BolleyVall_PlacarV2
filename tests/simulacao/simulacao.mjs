// Simulação (grupo 2): sorteia competições com quantidades de pessoas, modos, vencedores, substituições,
// ausências, cancelamentos etc. variados e confere, depois de CADA passo, as regras que nunca podem
// quebrar (tests/apoio/regras.mjs, regras 17 a 33 dos requisitos).
//
// Cada competição roda numa janela nova, com dois geradores derivados da semente: um para o app
// (Math.random da janela) e outro para as escolhas da simulação. Rodar a mesma semente repete
// exatamente a mesma competição, no mesmo passo.
import { Sortear, abrirLink } from '../apoio/acoes.mjs';
import { criarSorte, derivarSemente } from '../apoio/aleatorio.mjs';
import { consultar, chavePessoa, chaveDaPartida, textosDoCartao } from '../apoio/estado.mjs';
import {
  conferirEstado, conferirMudanca, atualizarSequencias, conferirPlanoDoTrioRotativo, conferirRankingETop5,
  fotoParaDesfazer, guardouParaDesfazer, NOMES_DAS_REGRAS
} from '../apoio/regras.mjs';
import { falhaConhecidaDe } from '../apoio/falhas-conhecidas.mjs';

// ---------- volume e opções (definidos pelo tests/rodar.mjs em variáveis de ambiente) ----------
export function opcoesDaSimulacao() {
  const numero = (nome, padrao) => (process.env[nome] !== undefined && process.env[nome] !== '' ? Number(process.env[nome]) : padrao);
  return {
    sementeBase: numero('SIM_SEMENTE_BASE', 20261207),
    competicoes: numero('SIM_COMPETICOES', 2000),
    passos: numero('SIM_PASSOS', 30),
    lotes: numero('SIM_LOTES', 4),
    linkACada: numero('SIM_LINK_A_CADA', 10),        // regra 32 (abrir o link numa janela nova) em 1 de cada N competições
    desenhoACada: numero('SIM_DESENHO_A_CADA', 10)   // desenho completo da tela em 1 de cada N competições
  };
}

const NOMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva', 'Fabi', 'Gil', 'Hugo', 'Iara', 'João', 'Kika', 'Léo', 'Malu', 'Nina', 'Otto', 'Paula'];
const NOMES_EXTRAS = ['Rafa', 'Sara', 'Téo', 'Úrsula', 'Vítor', 'Wanda', 'Xande', 'Yara', 'Zeca'];
const ERROS_DE_SORTEIO_PREVISTOS = ['No sorteio misto', 'Informe pelo menos', 'Na Dupla montada na hora com misto', 'Não foi possível',
  'Com máximo de', 'As regras de misto', 'Com os filtros atuais', 'Este formato permite até 2.000', 'Este sorteio teria'];

// ---------- configuração sorteada ----------
function sortearConfiguracao(sorte) {
  const modo = sorte.ponderado([['dupla-fixa', 2], ['dupla-dinamica', 2], ['dupla-modelo2', 2], ['trio-fixo', 1.5], ['trio-rotativo', 2], ['trio-modelo2', 1.5]]);
  const trio = modo.startsWith('trio');
  let n = trio ? sorte.inteiro(6, 12) : sorte.inteiro(4, 12);
  if (modo === 'trio-rotativo' && sorte.chance(0.5)) n = sorte.escolher([6, 9, 12]);   // plano completo (divisível por 3)
  const misto = sorte.chance(0.4);
  const nomes = sorte.embaralhar(NOMES).slice(0, n);
  let generos = nomes.map(() => (sorte.chance(0.5) ? 'M' : 'F'));
  if (misto && sorte.chance(0.92)) {   // na maioria das vezes, garante os dois grupos (às vezes não, para conferir a recusa)
    generos[0] = 'M'; generos[1] = 'F';
    if (modo === 'dupla-modelo2') { generos[2] = 'M'; generos[3] = 'F'; }
  }
  const config = { modo, misto, pessoas: nomes.map((nome, i) => ({ n: nome, g: generos[i], nv: sorte.inteiro(1, 3) })) };
  // limite de homens (misto com times fixos ou trio rotativo): sugestão da tela, sem limite ou um valor
  if (misto && (modo === 'dupla-fixa' || modo === 'trio-fixo' || modo === 'trio-rotativo')) {
    const escolha = sorte.ponderado([['sugestao', 2], ['sem', 1], ['valor', 1]]);
    if (escolha === 'sem') config.maxHomens = '';
    else if (escolha === 'valor') config.maxHomens = sorte.inteiro(0, trio ? 3 : 2);
    config.regraMax = sorte.chance(0.3) ? 'exato' : 'ate';
  }
  // sem misto, às vezes cola a lista de nomes (gênero indefinido), como na tela
  if (!misto && sorte.chance(0.3)) {
    const separador = sorte.escolher([', ', '; ', '\n']);
    config.colar = config.pessoas.map(p => p.n).join(separador);
    config.pessoas = [];
  }
  return config;
}

// recusas que o app tem de fazer com certeza (as demais são aceitas se vierem com uma mensagem prevista)
function recusaObrigatoria(config) {
  const k = config.modo.startsWith('trio') ? 3 : 2;
  const pessoas = config.colar !== undefined ? config.colar.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean).map(n => ({ n, g: null })) : config.pessoas;
  const homens = pessoas.filter(p => p.g === 'M').length, mulheres = pessoas.filter(p => p.g === 'F').length;
  if (config.misto && (!homens || !mulheres)) return 'No sorteio misto';
  if (pessoas.length < 2 * k) return 'Informe pelo menos';
  if (config.modo === 'dupla-modelo2' && config.misto && (homens < 2 || mulheres < 2)) return 'Na Dupla montada na hora com misto';
  return null;
}

function descreverConfiguracao(config) {
  const pessoas = config.colar !== undefined ? 'lista colada "' + config.colar.replace(/\n/g, '\\n') + '"'
    : config.pessoas.map(p => p.n + '(' + p.g + ',' + p.nv + ')').join(' ');
  return config.modo + ' · misto: ' + (config.misto ? 'sim' : 'não')
    + (config.maxHomens !== undefined ? ' · máx. homens: ' + (config.maxHomens === '' ? 'sem limite' : config.maxHomens) : config.misto ? ' · máx. homens: sugestão da tela' : '')
    + (config.regraMax ? ' (' + config.regraMax + ')' : '') + ' · ' + pessoas;
}

// ---------- uma competição ----------
// Devolve { semente, configuracao, passos: [descrições], violacao (a primeira) ou null, conhecidas: [...], totalPassos }
export async function rodarCompeticao(semente, opcoes = {}) {
  const sorte = criarSorte(derivarSemente(semente, 1));
  const desenhoCompleto = opcoes.desenhoCompleto ?? false;
  const conferirLink = opcoes.conferirLink ?? false;
  const totalDePassos = opcoes.passos ?? 30;
  const resultado = { semente, configuracao: '', passos: [], violacao: null, conhecidas: [], totalPassos: 0 };
  const s = await Sortear.abrir({ semente: derivarSemente(semente, 2) });
  const anotar = texto => resultado.passos.push((resultado.passos.length + 1) + '. ' + texto);
  const falhar = (violacao, extra) => { resultado.violacao = { ...violacao, extra }; };

  try {
    // ---- sorteio (configurações recusadas são conferidas e trocadas) ----
    let config = null;
    for (let tentativa = 0; tentativa < 6 && !config; tentativa++) {
      const candidata = sortearConfiguracao(sorte);
      const desc = descreverConfiguracao(candidata);
      const r = await s.sortear(candidata);
      const obrigatoria = recusaObrigatoria(candidata);
      if (r.ok) {
        if (obrigatoria) { anotar('Sorteio ' + desc); falhar({ regra: 33, nome: 'Sorteio deveria ser recusado', esperado: 'recusa "' + obrigatoria + '…"', obtido: 'sorteio aceito' }); return resultado; }
        config = candidata; resultado.configuracao = desc; anotar('Sorteio ' + desc);
      } else {
        anotar('Sorteio recusado (' + r.erro + '): ' + desc);
        const previsto = ERROS_DE_SORTEIO_PREVISTOS.some(m => r.erro.startsWith(m)) && (!obrigatoria || r.erro.startsWith(obrigatoria));
        if (!previsto || s.salvo()) { falhar({ regra: 33, nome: 'Recusa do sorteio', esperado: obrigatoria ? 'recusa "' + obrigatoria + '…" sem sorteio salvo' : 'mensagem de recusa prevista, sem sorteio salvo', obtido: r.erro }); return resultado; }
      }
    }
    if (!config) { falhar({ regra: 33, nome: 'Sorteio', esperado: 'uma configuração aceita em 6 tentativas', obtido: 'todas recusadas' }); return resultado; }

    let salvo = s.salvo();
    const erros0 = s.erros();
    if (erros0.length) { falhar({ regra: 33, nome: NOMES_DAS_REGRAS[33], esperado: 'sem erros no console', obtido: erros0.join('\n') }); return resultado; }
    const ctx = {
      sequencias: new Map(), ausentesDesde: new Map(), pilha: [], ultimoPedido: null,
      tamanhosIniciais: new Map(salvo.plano.fases[0].times.map((t, i) => [i, t.length])),
      linkNoPasso: conferirLink ? sorte.inteiro(3, totalDePassos) : -1,
      nomesExtras: NOMES_EXTRAS.slice()
    };
    atualizarSequencias(ctx, null, salvo, { tipo: 'sorteio' });
    let violacoes = [...conferirPlanoDoTrioRotativo(salvo), ...conferirEstado(salvo, ctx)];
    if (violacoes.length) { falhar(violacoes[0]); return resultado; }

    // respostas às perguntas do app (voltar a trios; cancelamento é decidido no passo)
    s.janela.aoConfirmar = mensagem => (mensagem.includes('formato de trios') ? sorte.chance(0.7) : true);
    if (!desenhoCompleto) s.desenho(false);

    // ---- passos ----
    let antesBruto = s.janela.win.ArmazenamentoLocal.getItem('sorteio-acompanhamento-v1');
    let antes = JSON.parse(antesBruto);
    for (let numero = 1; numero <= totalDePassos; numero++) {
      const passo = escolherEExecutarPasso(s, sorte, antes, ctx);
      anotar(passo.descricao);
      resultado.totalPassos++;

      const erros = s.erros();
      const depoisBruto = s.janela.win.ArmazenamentoLocal.getItem('sorteio-acompanhamento-v1');
      const depois = JSON.parse(depoisBruto);
      violacoes = [];
      if (erros.length) violacoes.push({ regra: 33, nome: NOMES_DAS_REGRAS[33], esperado: 'nenhum erro inesperado', obtido: erros.join('\n') });
      if (passo.violacao) violacoes.push(passo.violacao);
      if (passo.tipo === 'cancelar') {
        passo.recusado = depois.estado.historico.length === antes.estado.historico.length;
        passo.descricao += passo.recusado ? ' → recusado' : '';
        resultado.passos[resultado.passos.length - 1] = resultado.passos.length + '. ' + passo.descricao;
        if (passo.comPonto && !passo.recusado) violacoes.push({ regra: 28, nome: 'Cancelamento só com 0 x 0', esperado: 'cancelamento recusado com ponto marcado', obtido: 'partida cancelada' });
        s.gravarPlacar(0, 0, depois);
      }

      // pilha própria do Desfazer (regra 31)
      if (passo.tipo === 'desfazer') {
        const topo = ctx.pilha.pop();
        if (topo) {
          if (fotoParaDesfazer(depois) !== topo.foto) violacoes.push({ regra: 31, nome: NOMES_DAS_REGRAS[31], esperado: 'quadra, fila, histórico e número do jogo de antes do último passo', obtido: 'estado diferente depois do Desfazer' });
          ctx.ausentesDesde = new Map(topo.ausentesDesde);
          ctx.sequencias = new Map(topo.sequencias);
        } else if (fotoParaDesfazer(depois) !== fotoParaDesfazer(antes)) {
          violacoes.push({ regra: 31, nome: NOMES_DAS_REGRAS[31], esperado: 'nada muda (nada para desfazer)', obtido: 'estado mudou' });
        }
      } else if (guardouParaDesfazer(antes, depois)) {
        ctx.pilha.push({ foto: fotoParaDesfazer(antes), ausentesDesde: new Map(ctx.ausentesDesde), sequencias: new Map(ctx.sequencias) });
        if (ctx.pilha.length > 30) ctx.pilha.shift();
      }

      // regra 30: repetir o mesmo pedido de encerramento não muda nada
      if (passo.tipo === 'repetir-pedido' && depoisBruto !== antesBruto) {
        violacoes.push({ regra: 30, nome: NOMES_DAS_REGRAS[30], esperado: 'o pedido repetido não muda nada', obtido: 'o estado salvo mudou' });
      }

      // ausências: guarda a partida em que cada pessoa ficou ausente (regra 21)
      const ausentesAgora = new Set((depois.estado.gestao?.ausentes || []).map(chavePessoa));
      [...ctx.ausentesDesde.keys()].forEach(chave => { if (!ausentesAgora.has(chave)) ctx.ausentesDesde.delete(chave); });
      ausentesAgora.forEach(chave => { if (!ctx.ausentesDesde.has(chave)) ctx.ausentesDesde.set(chave, chaveDaPartida(depois)); });

      violacoes.push(...conferirEstado(depois, ctx));
      if (passo.tipo !== 'desfazer') violacoes.push(...conferirMudanca(antes, depois, passo, ctx));
      if (desenhoCompleto) violacoes.push(...conferirTela(s, depois));
      if (passo.tipo !== 'desfazer') atualizarSequencias(ctx, antes, depois, passo);

      // regra 32: link do andamento aberto numa janela nova (outro aparelho)
      if (numero === ctx.linkNoPasso) {
        const v = await conferirLinkDoAndamento(s, depois, semente);
        anotar('Compartilhar andamento e abrir o link em outro aparelho' + (v ? ' (link recusado ou diferente)' : ''));
        if (v) violacoes.push(v);
      }

      for (const v of violacoes) {
        const conhecida = falhaConhecidaDe(v, { antes, depois });
        // falha conhecida: anota e encerra a competição (o estado já está errado; seguir só geraria falhas em cadeia)
        if (conhecida) { resultado.conhecidas.push({ id: conhecida.id, frase: conhecida.frase, semente, violacao: v, situacao: resumoDaSituacao(depois) }); return resultado; }
        falhar(v, 'Situação depois do passo: ' + resumoDaSituacao(depois));
        resultado.estadoNaFalha = { antes, depois };   // para o modo --semente mostrar os detalhes
        return resultado;
      }
      antesBruto = depoisBruto; antes = depois;
    }

    // ---- fim: desenho completo, ranking e top 5 da tela ----
    s.desenho(true);
    s.janela.win.Fila.carregar();
    const final = s.salvo();
    const v = [...conferirTela(s, final)];
    const erros = s.erros();
    if (erros.length) v.push({ regra: 33, nome: NOMES_DAS_REGRAS[33], esperado: 'desenho final sem erros', obtido: erros.join('\n') });
    if (v.length) falhar(v[0], 'No desenho final da tela.');
    return resultado;
  } catch (erro) {
    falhar({ regra: 33, nome: NOMES_DAS_REGRAS[33], esperado: 'nenhum erro inesperado', obtido: erro && (erro.stack || erro.message) || String(erro) });
    return resultado;
  } finally {
    s.fechar();
  }
}

// conferências da tela (desenho completo): ranking e top 5 iguais ao histórico; "já jogou" sem riscos numa nova volta
function conferirTela(s, salvo) {
  const Fila = s.janela.win.Fila;
  const historico = salvo.estado.historico;
  const v = conferirRankingETop5(historico, textosDoCartao(s.janela, 'trackerRanking'), Fila.calcularTopTimes(historico),
    textosDoCartao(s.janela, 'trackerTopTimes'), Fila.textoDaLinhaDoTopTimes);
  const fase = salvo.estado.fases[salvo.estado.faseAtual];
  if (fase.fila.length && fase.fila.every(item => item.jogou) && s.janela.win.document.querySelector('#trackerFila .linha.jogou')) {
    v.push({ regra: 26, nome: NOMES_DAS_REGRAS[26], esperado: 'com todos marcados (nova volta), ninguém aparece riscado', obtido: 'há time riscado na fila' });
  }
  return v;
}

async function conferirLinkDoAndamento(s, salvo, semente) {
  const link = await s.linkDoAndamento();
  if (!link) return { regra: 32, nome: NOMES_DAS_REGRAS[32], esperado: 'link copiado', obtido: 'alerta: ' + s.janela.alertas.slice(-1)[0] };
  const outro = await abrirLink(link, { semente: derivarSemente(semente, 3) });
  try {
    const erro = outro.textoErro();
    const recebido = outro.salvo();
    if (erro || !recebido) return { regra: 32, nome: NOMES_DAS_REGRAS[32], esperado: 'link aceito', obtido: erro || 'nada salvo' };
    const comparar = x => JSON.stringify([x.plano.fases, x.plano.participantes, x.estado.faseAtual, x.estado.fases, x.estado.historico, x.plano.configuracao?.vencedorPermanece !== false]);
    if (comparar(recebido) !== comparar(salvo)) return { regra: 32, nome: NOMES_DAS_REGRAS[32], esperado: 'mesmos times, fila, quadra, histórico e "Vencedor permanece"', obtido: 'andamento diferente no outro aparelho' };
    const errosOutro = outro.erros();
    if (errosOutro.length) return { regra: 33, nome: NOMES_DAS_REGRAS[33], esperado: 'sem erros ao abrir o link', obtido: errosOutro.join('\n') };
    return null;
  } finally {
    outro.fechar();
  }
}

function resumoDaSituacao(salvo) {
  const q = consultar(salvo);
  const time = id => 'time ' + id + ' (' + (q.times[id] || []).join(' + ') + ')';
  return 'quadra ' + q.quadra.map(time).join(' x ') + ' · fila ' + (q.fase.fila.map(i => i.id + (i.jogou ? '*' : '')).join(', ') || 'vazia')
    + ' · ausentes: ' + ([...q.ausentes].join(', ') || 'nenhum') + ' · ' + (q.fase.bloqueada ? 'BLOQUEADA ("' + (salvo.estado.gestao?.mensagem || '') + '")' : 'em jogo')
    + ' · opção "Vencedor permanece": ' + (q.vencedorPermanece ? 'ligada' : 'desligada');
}

// ---------- escolha e execução de um passo ----------
function escolherEExecutarPasso(s, sorte, antes, ctx) {
  const q = consultar(antes);
  const temPartida = !q.fase.bloqueada && q.quadra.length === 2;
  const opcoes = [];
  if (temPartida) opcoes.push(['venceu', 40], ['pedido', 12], ['cancelar', 7], ['substituir', 6]);
  if (ctx.ultimoPedido) opcoes.push(['repetir-pedido', 4]);
  if (q.ativos.length >= 4) opcoes.push(['ausentar', 5]);
  if (q.ausentes.size) opcoes.push(['reativar', 5]);
  if (q.participantes.length < 15 && ctx.nomesExtras.length) opcoes.push(['incluir', 3]);
  if (q.fase.fila.length) opcoes.push(['pular', 5]);
  opcoes.push(['desfazer', 6], ['vencedor-permanece', 3]);
  if (q.fase.modelo2) opcoes.push(['trocar-formato', 3]);
  const tipo = sorte.ponderado(opcoes);
  if (tipo !== 'repetir-pedido') ctx.ultimoPedido = null;
  const time = id => (q.times[id] || []).join(' + ');

  switch (tipo) {
    case 'venceu': {
      const W = sorte.escolher(q.quadra);
      s.venceu(W);
      return { tipo: 'encerrar', idVencedor: W, encerrou: true, descricao: 'Venceu: time ' + W + ' (' + time(W) + ')' };
    }
    case 'pedido': {
      const W = sorte.escolher(q.quadra);
      const lado = q.quadra.indexOf(W);
      const vencedor = sorte.inteiro(15, 25), perdedor = sorte.inteiro(0, vencedor - 1);
      const placar = { a: lado === 0 ? vencedor : perdedor, b: lado === 0 ? perdedor : vencedor, segundos: sorte.inteiro(60, 1800), encerradoEm: new s.win.Date().toISOString() };
      const pedido = s.montarPedido(W, placar, antes);
      const ok = s.enviarPedido(pedido);
      ctx.ultimoPedido = pedido;
      return {
        tipo: 'encerrar-pedido', idVencedor: W, encerrou: true,
        descricao: 'Encerrar pelo placar ' + placar.a + ' x ' + placar.b + ': vence time ' + W + ' (' + time(W) + ')',
        violacao: ok ? null : { regra: 30, nome: NOMES_DAS_REGRAS[30], esperado: 'pedido do placar registrado', obtido: 'processarPedidoPendente devolveu false' }
      };
    }
    case 'repetir-pedido': {
      const pedido = ctx.ultimoPedido;
      ctx.ultimoPedido = null;
      const ok = s.enviarPedido(pedido);
      s.janela.avisos.length = 0;   // o aviso "Pedido de encerramento não corresponde…" é o esperado aqui
      return {
        tipo: 'repetir-pedido', descricao: 'Repetir o mesmo pedido de encerramento (outra aba)',
        violacao: ok ? { regra: 30, nome: NOMES_DAS_REGRAS[30], esperado: 'pedido repetido recusado', obtido: 'registrado de novo' } : null
      };
    }
    case 'cancelar': {
      const comPonto = sorte.chance(0.2), confirmar = sorte.chance(0.9);
      s.gravarPlacar(comPonto ? 1 : 0, 0, antes);
      s.cancelar({ confirmar });
      // "recusado" e a conferência do 0 x 0 são feitos depois de ler o estado (laço principal)
      return { tipo: 'cancelar', comPonto, descricao: 'Cancelar partida' + (comPonto ? ' com placar 1 x 0' : ' com 0 x 0') + (confirmar ? '' : ' (responde "não")') };
    }
    case 'substituir': {
      s.abrirSubstituicao();
      const sai = s.opcoesDoPainel('substituir-sai'), entra = s.opcoesDoPainel('substituir-entra');
      if (!s.painelSubstituicao() || !sai.length || !entra.length) {
        if (s.painelSubstituicao()) s.clicar('substituir-voltar');
        return { tipo: 'substituir', recusado: true, descricao: 'Substituir jogador (sem candidatos)' };
      }
      const escolhaSai = sorte.escolher(sai), escolhaEntra = sorte.escolher(entra);
      const temValePara = !!s.doc.querySelector('#trackerQuadra input[name="substituirValePara"]');
      const vale = temValePara ? sorte.escolher(['partida', 'definitiva']) : undefined;
      s.escolherNoPainel('substituir-sai', escolhaSai);
      s.escolherNoPainel('substituir-entra', escolhaEntra);
      if (vale) s.escolherNoPainel('substituir-vale', vale);
      s.clicar('substituir-confirmar');
      return { tipo: 'substituir', descricao: 'Substituir: ' + escolhaEntra + ' entra no lugar de ' + escolhaSai + (vale ? ' (' + vale + ')' : '') };
    }
    case 'ausentar': {
      const pessoa = sorte.escolher(q.ativos);
      s.ausentar(q.participantes.indexOf(pessoa));
      return { tipo: 'ausentar', descricao: 'Marcar ausência: ' + pessoa.n };
    }
    case 'reativar': {
      const pessoa = sorte.escolher(q.participantes.filter(p => q.ausentes.has(chavePessoa(p.n))));
      s.reativar(q.participantes.indexOf(pessoa));
      return { tipo: 'reativar', descricao: 'Reativar: ' + pessoa.n };
    }
    case 'incluir': {
      const nome = ctx.nomesExtras.shift(), genero = sorte.chance(0.5) ? 'M' : 'F', nivel = sorte.inteiro(1, 3);
      s.incluir(nome, genero, nivel);
      return { tipo: 'incluir', descricao: 'Adicionar pessoa: ' + nome + ' (' + genero + ', nível ' + nivel + ')' };
    }
    case 'pular': {
      const item = sorte.escolher(q.fase.fila);
      s.pular(item.id);
      return { tipo: 'pular', descricao: 'Pular para o fim: time ' + item.id + ' (' + time(item.id) + ')' };
    }
    case 'desfazer':
      s.desfazer();
      return { tipo: 'desfazer', descricao: 'Desfazer' };
    case 'vencedor-permanece': {
      const marcado = !q.vencedorPermanece;
      s.vencedorPermanece(marcado);
      return { tipo: 'vencedor-permanece', descricao: '"Vencedor permanece" ' + (marcado ? 'ligada' : 'desligada') };
    }
    case 'trocar-formato':
      s.trocarFormato();
      return { tipo: 'trocar-formato', descricao: 'Trocar formato (Modelo 2): ' + (q.fase.mudancaFormatoPendente ? 'cancelar a troca' : 'para ' + (q.fase.modelo2.tamanho === 3 ? 'duplas' : 'trios')) };
    default:
      throw new Error('passo desconhecido: ' + tipo);
  }
}

// ---------- texto da falha ----------
export function textoDaFalha(r) {
  const v = r.violacao;
  return [
    'Semente ' + r.semente + ' · ' + (r.configuracao || '(sem configuração aceita)'),
    'Regra quebrada: ' + (v.nome || NOMES_DAS_REGRAS[v.regra]),
    'Esperado: ' + v.esperado,
    'Obtido: ' + v.obtido,
    ...(v.extra ? [v.extra] : []),
    'Passos até o erro:',
    ...r.passos.map(p => '  ' + p),
    'Para repetir: npm test -- --semente=' + r.semente
  ].join('\n');
}

// ---------- um lote (1/4 das competições) ----------
export async function rodarLote(indiceDoLote) {
  const op = opcoesDaSimulacao();
  const resumo = { competicoes: 0, passos: 0, falhas: [], conhecidas: new Map(), paradasEmFalhaConhecida: 0 };
  for (let i = indiceDoLote; i < op.competicoes; i += op.lotes) {
    const semente = op.sementeBase + i;
    const r = await rodarCompeticao(semente, {
      passos: op.passos,
      desenhoCompleto: op.desenhoACada > 0 && i % op.desenhoACada === 0,
      conferirLink: op.linkACada > 0 && i % op.linkACada === 1
    });
    resumo.competicoes++;
    resumo.passos += r.totalPassos;
    if (r.violacao) resumo.falhas.push(r);
    if (r.conhecidas.length) resumo.paradasEmFalhaConhecida++;   // a competição parou antes dos 30 passos
    r.conhecidas.forEach(c => { if (!resumo.conhecidas.has(c.id)) resumo.conhecidas.set(c.id, c); });
  }
  return resumo;
}
