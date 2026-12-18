// Regras que nunca podem quebrar (01-requisitos.md, regras 17 a 33), conferidas depois de cada passo
// da simulação. Cada conferência devolve violações { regra, esperado, obtido }.
// Só leem o estado salvo (antes e depois do passo) e o "contexto" que a simulação mantém
// (sequência de jogos de cada time em quadra, ausências, pilha própria do Desfazer).
import { consultar, chavePessoa, assinatura, chaveDaPartida, rankingDoHistorico } from './estado.mjs';

export const NOMES_DAS_REGRAS = {
  17: 'Regra 17 · ninguém nos dois lados da partida',
  18: 'Regra 18 · ninguém repetido no mesmo time',
  19: 'Regra 19 · ninguém some nem aparece duplicado (times fixos e Modelo 2)',
  20: 'Regra 20 · nenhum time some nem aparece duplicado (dupla dinâmica e trio rotativo Modelo 1)',
  21: 'Regra 21 · ausente não joga',
  22: 'Regra 22 · times completos',
  23: 'Regra 23 · permanência do vencedor',
  24: 'Regra 24 · perdedor vai para o fim da fila',
  25: 'Regra 25 · fila dos modos fixos segue a ordem',
  26: 'Regra 26 · "já jogou" reinicia',
  27: 'Regra 27 · plano completo do trio rotativo Modelo 1',
  28: 'Regra 28 · um encerramento, um registro',
  29: 'Regra 29 · ranking coerente com o histórico',
  30: 'Regra 30 · uma partida, um sorteio (F-007)',
  31: 'Regra 31 · Desfazer volta exatamente',
  32: 'Regra 32 · link do andamento remonta igual',
  33: 'Regra 33 · sem travar e sem erro inesperado',
  34: 'Regra 34 · Modelo 2 com pote de pessoas (F-028)'
};

const TIPOS_FIXOS = ['dupla-fixa', 'trio-fixo'];
const TIPOS_MODELO2 = ['dupla-dinamica-modelo2', 'trio-rotativo-modelo2'];
// avisos previstos quando não há partida em quadra (regra 33)
export const AVISOS_DE_BLOQUEIO = ['Não há outros times para entrar na quadra', 'menos de quatro pessoas', 'Não foi possível formar'];

const violacao = (regra, esperado, obtido) => ({ regra, nome: NOMES_DAS_REGRAS[regra], esperado, obtido });
const texto = valor => (typeof valor === 'string' ? valor : JSON.stringify(valor));
const repetidos = lista => {
  const vistos = new Set(), saida = new Set();
  lista.forEach(item => { if (vistos.has(item)) saida.add(item); vistos.add(item); });
  return [...saida];
};
const combinacoes = (lista, k) => {
  const saida = [];
  (function buscar(inicio, atual) {
    if (atual.length === k) { saida.push(atual.slice()); return; }
    for (let i = inicio; i < lista.length; i++) { atual.push(lista[i]); buscar(i + 1, atual); atual.pop(); }
  })(0, []);
  return saida;
};
const dentroDoLimite = (trio, cap) => {
  if (!cap) return true;
  const homens = trio.filter(p => p.g === 'M').length;
  return cap.exact ? homens === cap.N : homens <= cap.N;
};
const compartilhaPessoa = (a, b) => { const A = new Set(a.map(chavePessoa)); return b.some(n => A.has(chavePessoa(n))); };

// times da fase atual com cada dono de volta à sua vaga (trocas "só nesta partida"; dono ausente não volta)
export function timesComDonos(salvo) {
  const q = consultar(salvo);
  const times = q.times.map(t => (t || []).slice());
  const vagas = q.fase.vagasTemporarias || {};
  Object.keys(vagas).forEach(chave => {
    const [id, posicao] = chave.split(':').map(Number), dono = vagas[chave];
    if (times[id] && posicao < times[id].length && !q.ausentes.has(chavePessoa(dono))) times[id][posicao] = dono;
  });
  return times;
}

// trios possíveis entre as pessoas (dentro do limite de homens, se houver)
export function triosPossiveis(pessoas, cap) {
  return combinacoes(pessoas, 3).filter(t => dentroDoLimite(t, cap)).map(t => assinatura(t.map(p => p.n)));
}

// ---------- conferências feitas depois de qualquer passo ----------
export function conferirEstado(salvo, ctx) {
  const v = [];
  const q = consultar(salvo);
  const { fase, dados, times } = q;
  const ladoA = times[fase.quadra[0]] || [], ladoB = times[fase.quadra[1]] || [];

  // 17: ninguém nos dois lados
  if (fase.quadra.length === 2 && compartilhaPessoa(ladoA, ladoB)) {
    v.push(violacao(17, 'times em quadra sem pessoa em comum', ladoA.join(' + ') + ' x ' + ladoB.join(' + ')));
  }
  // 18: ninguém repetido no mesmo time (quadra, fila e preparados)
  [...fase.quadra, ...fase.fila.map(item => item.id)].forEach(id => {
    const dup = repetidos((times[id] || []).map(chavePessoa));
    if (dup.length) v.push(violacao(18, 'time sem pessoa repetida', 'time ' + id + ': ' + (times[id] || []).join(' + ')));
  });

  // 19: cada pessoa ativa em no máximo um time (fixos e Modelo 2). Com a volta para trios pendente
  // (fase.mudancaFormatoPendente === true), a fila de duplas ainda não foi refeita: ela é refeita no fim da partida.
  if ((TIPOS_FIXOS.includes(q.tipo) || TIPOS_MODELO2.includes(q.tipo)) && fase.mudancaFormatoPendente !== true) {
    const ids = fase.bloqueada ? fase.fila.map(i => i.id) : [...fase.quadra, ...fase.fila.map(i => i.id)];
    const nomes = ids.flatMap(id => times[id] || []).map(chavePessoa).filter(n => !q.ausentes.has(n));
    const dup = repetidos(nomes);
    if (dup.length) v.push(violacao(19, 'cada pessoa ativa em um só lugar', 'aparece em mais de um time: ' + dup.join(', ')));
  }

  // 20 (parte 2): toda pessoa ativa aparece em algum time da fila ou da quadra (Modelo 1 com fila de parcerias)
  const completo = dados.rotativo && dados.rotativo.modo === 'completo';
  if (!fase.bloqueada && q.ativos.length >= 4 && (q.tipo === 'dupla-dinamica' || (q.tipo === 'trio-rotativo' && completo && !salvo.plano.configuracao?.cap))
    && dados.modo === 'fila' && !fase.mudancaFormatoPendente) {
    const presentes = new Set([...fase.quadra, ...fase.fila.map(i => i.id)].flatMap(id => times[id] || []).map(chavePessoa));
    const faltando = q.ativos.filter(p => !presentes.has(chavePessoa(p.n))).map(p => p.n);
    if (faltando.length) v.push(violacao(20, 'toda pessoa ativa em algum time da fila ou da quadra', 'fora de todos os times: ' + faltando.join(', ')));
  }

  // 21: ausente não aparece na fila nem nos times preparados; na quadra, só na partida em que ficou ausente
  const chaveAtual = chaveDaPartida(salvo);
  q.ausentes.forEach(chave => {
    const naFila = fase.fila.some(item => (times[item.id] || []).some(n => chavePessoa(n) === chave));
    if (naFila) v.push(violacao(21, 'ausente fora da fila e dos times preparados', chave + ' está num time da fila'));
    const naQuadra = q.nomesNaQuadra().some(n => chavePessoa(n) === chave);
    if (naQuadra && !fase.bloqueada && ctx.ausentesDesde.has(chave) && ctx.ausentesDesde.get(chave) !== chaveAtual) {
      v.push(violacao(21, 'ausente só na partida em que ficou ausente', chave + ' está numa partida montada depois da ausência'));
    }
  });

  // 34 (F-028): no Modelo 2 não há times preparados na fila
  if (TIPOS_MODELO2.includes(q.tipo) && fase.fila.length) {
    v.push(violacao(34, 'fila de times vazia no Modelo 2', fase.fila.length + ' time(s) preparado(s)'));
  }

  // 22: times completos
  if (!fase.bloqueada && dados.modo === 'fila') {
    const esperado = salvo.plano.tamanho;
    fase.quadra.forEach(id => {
      const tamanho = (times[id] || []).length;
      if (tamanho === esperado) return;
      if (fase.mudancaFormatoPendente === true && tamanho === 2) return;            // volta para trios: o jogo atual continua em duplas
      if (q.tipo === 'trio-fixo' && ctx.tamanhosIniciais.get(id) === tamanho) return; // reservas do trio fixo (time INCOMPLETO desde o sorteio)
      v.push(violacao(22, 'time em quadra com ' + esperado + ' pessoas', 'time ' + id + ' com ' + tamanho + ': ' + (times[id] || []).join(' + ')));
    });
  }

  // 27: plano completo do trio rotativo Modelo 1 (quadra + fila têm todos os trios das pessoas ativas)
  if (q.tipo === 'trio-rotativo' && completo && !fase.bloqueada && dados.modo === 'fila' && !fase.mudancaFormatoPendente) {
    const cap = salvo.plano.configuracao?.cap || null;
    // troca "só nesta partida" (F-002): a vaga volta ao dono no fim da partida, então conta o trio do dono
    const timesDoPlano = timesComDonos(salvo);
    const noPlano = new Set([...fase.quadra, ...fase.fila.map(i => i.id)].map(id => assinatura(timesDoPlano[id])));
    const faltando = triosPossiveis(q.ativos, cap).filter(t => !noPlano.has(t));
    if (faltando.length) v.push(violacao(27, 'todos os trios possíveis' + (cap ? ' (dentro do limite de homens)' : '') + ' na quadra ou na fila', 'faltando ' + faltando.length + ': ' + faltando.slice(0, 3).join(', ')));
  }

  // 33: com 4 ou mais pessoas ativas, partida em quadra ou aviso previsto
  if (fase.bloqueada && q.ativos.length >= 4) {
    const mensagem = salvo.estado.gestao?.mensagem || '';
    if (!AVISOS_DE_BLOQUEIO.some(aviso => mensagem.includes(aviso))) {
      v.push(violacao(33, 'partida em quadra ou aviso previsto', 'fila travada com a mensagem "' + mensagem + '"'));
    }
  }
  if (!fase.bloqueada && (fase.quadra.length !== 2 || fase.quadra[0] === fase.quadra[1] || !times[fase.quadra[0]] || !times[fase.quadra[1]])) {
    v.push(violacao(33, 'dois times diferentes em quadra', texto(fase.quadra)));
  }
  return v;
}

// ---------- conferências que comparam o antes e o depois de um passo ----------
// passo: { tipo, idVencedor?, ... }; ctx da simulação
export function conferirMudanca(antes, depois, passo, ctx) {
  const v = [];
  const a = consultar(antes), d = consultar(depois);
  const novas = depois.estado.historico.length - antes.estado.historico.length;
  const mesmaFase = antes.estado.faseAtual === depois.estado.faseAtual;

  // 28: um encerramento, um registro (e cancelamento sem mudar o ranking)
  if (passo.tipo === 'encerrar' || passo.tipo === 'encerrar-pedido') {
    const linha = depois.estado.historico[depois.estado.historico.length - 1];
    if (novas !== 1 || !linha || linha.cancelada) v.push(violacao(28, 'uma linha nova no histórico', novas + ' linha(s) nova(s)'));
    else if (linha.numero !== (a.fase.jogos || 0) + 1) v.push(violacao(28, 'linha com o número do jogo ' + ((a.fase.jogos || 0) + 1), 'número ' + linha.numero));
  } else if (passo.tipo === 'cancelar') {
    const linha = depois.estado.historico[depois.estado.historico.length - 1];
    if (passo.recusado) {
      if (novas !== 0) v.push(violacao(28, 'cancelamento recusado não registra nada', novas + ' linha(s) nova(s)'));
    } else if (novas !== 1 || !linha || linha.cancelada !== true) {
      v.push(violacao(28, 'uma linha CANCELADA no histórico', novas + ' linha(s) nova(s)'));
    } else if (JSON.stringify(rankingDoHistorico(antes.estado.historico)) !== JSON.stringify(rankingDoHistorico(depois.estado.historico))) {
      v.push(violacao(28, 'ranking igual depois do cancelamento', 'ranking mudou'));
    }
  } else if (passo.tipo !== 'desfazer' && novas !== 0) {
    v.push(violacao(28, 'nenhuma linha nova no histórico', novas + ' linha(s) nova(s) depois de "' + passo.tipo + '"'));
  }

  // 21: linha nova do histórico sem ausentes
  if (novas > 0) {
    depois.estado.historico.slice(antes.estado.historico.length).forEach(linha => {
      const nomes = [...(linha.vencedores || []), ...(linha.perdedores || []), ...((linha.teams || []).flat())];
      const ausentes = nomes.filter(n => d.ausentes.has(chavePessoa(n)));
      if (ausentes.length) v.push(violacao(21, 'ausente não conta no resultado', 'no histórico: ' + ausentes.join(', ')));
    });
  }

  // 19: total de pessoas ativas muda só com ausência, reativação ou inclusão (e exatamente em 1)
  const delta = d.ativos.length - a.ativos.length;
  const esperadoDelta = { ausentar: -1, reativar: 1, incluir: 1 }[passo.tipo];
  if (passo.tipo !== 'desfazer') {
    if (esperadoDelta === undefined ? delta !== 0 : !(delta === esperadoDelta || (delta === 0 && passo.recusado))) {
      v.push(violacao(19, 'pessoas ativas: ' + (a.ativos.length + (esperadoDelta || 0)), String(d.ativos.length) + ' depois de "' + passo.tipo + '"'));
    }
  }

  const encerrou = (passo.tipo === 'encerrar' || passo.tipo === 'encerrar-pedido') && novas === 1;
  const comFila = mesmaFase && a.dados.modo === 'fila';
  const semReconstrucao = comFila && !a.fase.mudancaFormatoPendente && d.ativos.length >= 4 && !d.fase.bloqueada
    && a.tipo === d.tipo && antes.plano.tamanho === depois.plano.tamanho;

  // 20: os times da quadra e da fila são os mesmos antes e depois (só muda a ordem)
  const modelo1PorParceria = t => t === 'dupla-dinamica' || t === 'trio-rotativo';
  if ((encerrou || (passo.tipo === 'cancelar' && !passo.recusado) || passo.tipo === 'pular') && semReconstrucao
    && modelo1PorParceria(a.tipo) && !(a.dados.rotativo && a.dados.rotativo.modo === 'reservas')) {
    const conjunto = (fase) => [...(fase.bloqueada ? [] : fase.quadra), ...fase.fila.map(i => i.id)].sort((x, y) => x - y).join(',');
    if (conjunto(a.fase) !== conjunto(d.fase)) v.push(violacao(20, 'mesmos times na quadra e na fila: ' + conjunto(a.fase), conjunto(d.fase)));
  }

  // 23: permanência do vencedor
  if (encerrou && semReconstrucao) v.push(...conferirPermanencia(a, d, passo, ctx, antes));

  // 34 (F-028): no Modelo 2, o time que perdeu não volta junto e a espera de quem está ausente fica congelada
  if (encerrou && semReconstrucao && TIPOS_MODELO2.includes(a.tipo)) v.push(...conferirPerdedorSeparadoModelo2(a, d, passo, antes));
  if (TIPOS_MODELO2.includes(a.tipo) && TIPOS_MODELO2.includes(d.tipo)) v.push(...conferirEsperaDosAusentes(a, d, passo));

  // 24 e 25: perdedor no fim; nos fixos, entram os primeiros da fila
  if (encerrou && semReconstrucao && !TIPOS_MODELO2.includes(a.tipo) && !(a.dados.rotativo && a.dados.rotativo.modo === 'reservas')) {
    const W = passo.idVencedor, L = a.quadra[0] === W ? a.quadra[1] : a.quadra[0];
    const fila = d.fase.fila.map(i => i.id);
    const cauda = [L, W].filter(id => fila.includes(id));
    const fim = fila.slice(fila.length - cauda.length);
    if (cauda.length && fim.join(',') !== cauda.join(',')) {
      v.push(violacao(24, 'fim da fila: ' + cauda.join(', ') + ' (perdedor e, se saiu, vencedor logo atrás)', 'fila: ' + fila.join(', ')));
    }
    if (TIPOS_FIXOS.includes(a.tipo) && antes.plano.fases.length === 1) {
      const esperado = proximaPartidaDosFixos(a, W, L);
      const obtidaFila = d.fase.fila.map(i => i.id + (i.jogou ? '*' : '')).join(',');
      if (esperado.quadra.join(',') !== d.quadra.join(',') || esperado.fila !== obtidaFila) {
        v.push(violacao(25, 'quadra ' + esperado.quadra.join(' x ') + ', fila ' + esperado.fila + ' (* = já jogou)',
          'quadra ' + d.quadra.join(' x ') + ', fila ' + obtidaFila));
      }
    }
  }

  // 26: "já jogou" — com todos marcados, a escolha seguinte trata todos como não marcados
  // (conferido no modelo da regra 25) e a tela não mostra ninguém riscado (desenho completo)
  return v;
}

// Modelo da fila dos fixos (sem rodadas): o perdedor vai para o fim; o vencedor fica (até 2 seguidas, se a opção
// estiver ligada) e enfrenta o primeiro que ainda não jogou; senão sai, atrás do perdedor, e entram os 2 primeiros.
// Quando todos já jogaram, as marcações são reiniciadas antes de escolher.
export function proximaPartidaDosFixos(a, W, L) {
  const fila = a.fase.fila.map(item => ({ id: item.id, jogou: item.jogou }));
  const retirar = () => {
    if (fila.every(item => item.jogou)) fila.forEach(item => { item.jogou = false; });
    const posicao = fila.findIndex(item => !item.jogou);
    return fila.splice(posicao, 1)[0].id;
  };
  fila.push({ id: L, jogou: true });
  const maximo = a.vencedorPermanece ? 2 : 1;
  let quadra;
  if ((a.fase.sequencia[W] || 0) >= maximo) {
    fila.push({ id: W, jogou: true });
    quadra = [retirar(), retirar()];
  } else quadra = [W, retirar()];
  return { quadra, fila: fila.map(i => i.id + (i.jogou ? '*' : '')).join(',') };
}

// regra 23: o vencedor fica no máximo 2 partidas seguidas (opção ligada) ou sai sempre (opção desligada,
// ou trio rotativo com exatamente 6 ativos). Só pode voltar logo em seguida se não houver outra opção.
// No Modelo 2 a conferência é por pessoa (F-018): ver conferirPessoasDoVencedorModelo2.
function conferirPermanencia(a, d, passo, ctx, antes) {
  const W = passo.idVencedor;
  const seisAtivos = (a.tipo === 'trio-rotativo' || a.tipo === 'trio-rotativo-modelo2') && a.ativos.length === 6;
  const podeFicar = a.vencedorPermanece && !seisAtivos && (ctx.sequencias.get(W) || 1) < 2;
  if (podeFicar) return [];
  const motivo = !a.vencedorPermanece ? 'opção "Vencedor permanece" desligada' : seisAtivos ? 'trio rotativo com 6 ativos' : 'já tinha jogado 2 seguidas';
  if (TIPOS_MODELO2.includes(a.tipo)) return conferirPessoasDoVencedorModelo2(a, d, W, motivo, antes);
  if (!d.quadra.includes(W)) return [];
  if (!haviaOutraOpcao(a, W, passo)) return [];
  return [violacao(23, 'vencedor (time ' + W + ') fora da partida seguinte: ' + motivo, 'continuou em quadra: ' + d.quadra.join(' x '))];
}

// F-018: no Modelo 2, quando o vencedor tem de sair, a partida seguinte não tem nenhuma pessoa dele se havia
// 2 times de gente fora dele; senão, tem só o mínimo necessário, e a formação vencedora não volta.
// "Pessoa do vencedor" = time vencedor com os donos de volta às vagas (F-002); o substituto que venceu fica livre.
// Com limite de homens no trio, o mínimo pode ser maior: só confere o caso "nenhuma pessoa", e só quando havia
// trios dentro do limite sem o vencedor.
function conferirPessoasDoVencedorModelo2(a, d, W, motivo, antes) {
  const k = a.plano.tamanho;
  const vencedor = timesComDonos(antes)[W] || [];
  const doVencedor = new Set(vencedor.map(chavePessoa));
  const fora = a.ativos.filter(p => !doVencedor.has(chavePessoa(p.n)));
  const voltaram = d.quadra.flatMap(id => d.times[id] || []).filter(n => doVencedor.has(chavePessoa(n)));
  const esperado = texto => texto + ' (vencedor ' + vencedor.join(' + ') + '; ' + motivo + ')';
  const obtido = 'partida seguinte: ' + d.quadra.map(id => (d.times[id] || []).join(' + ')).join(' x ');
  const cap = k === 3 ? (a.fase.modelo2?.cap || null) : null;

  if (cap) {
    if (!voltaram.length || !semVencedorDentroDoLimite(a, fora, cap)) return [];
    return [violacao(23, esperado('nenhuma pessoa do vencedor na partida seguinte'), obtido)];
  }
  const minimo = Math.max(0, 2 * k - fora.length);
  if (voltaram.length > minimo) return [violacao(23, esperado('no máximo ' + minimo + ' pessoa(s) do vencedor na partida seguinte'), obtido)];
  if (d.quadra.some(id => assinatura(d.times[id] || []) === assinatura(vencedor))) {
    return [violacao(23, esperado('formação vencedora fora da partida seguinte'), obtido)];
  }
  return [];
}

// F-028: o time que perdeu não volta inteiro na partida seguinte quando havia outra pessoa para entrar
// (alguém ativo fora do vencedor e do perdedor). Sem misto e sem limite de homens, para a conferência ser exata.
function conferirPerdedorSeparadoModelo2(a, d, passo, antes) {
  if (antes.plano.configuracao?.misto) return [];
  if (a.plano.tamanho === 3 && a.fase.modelo2?.cap) return [];
  const W = passo.idVencedor, L = a.quadra[0] === W ? a.quadra[1] : a.quadra[0];
  const times = timesComDonos(antes);
  const perdedor = times[L] || [], vencedor = times[W] || [];
  if (!perdedor.length || perdedor.some(n => a.ausentes.has(chavePessoa(n)))) return [];
  const ocupados = new Set([...perdedor, ...vencedor].map(chavePessoa));
  if (!a.ativos.some(p => !ocupados.has(chavePessoa(p.n)))) return [];   // sem alternativa
  if (!d.quadra.some(id => assinatura(d.times[id] || []) === assinatura(perdedor))) return [];
  return [violacao(34, 'o time que perdeu (' + perdedor.join(' + ') + ') separado na partida seguinte',
    'partida seguinte: ' + d.quadra.map(id => (d.times[id] || []).join(' + ')).join(' x '))];
}

// F-028: no Modelo 2 a espera de quem está ausente não muda; ao ser reativada, a pessoa volta com a mesma espera
function conferirEsperaDosAusentes(a, d, passo) {
  if (passo.tipo === 'desfazer') return [];
  const v = [];
  const statsA = a.estado.gestao?.stats || {}, statsD = d.estado.gestao?.stats || {};
  a.ausentes.forEach(chave => {
    const antes = statsA[chave]?.espera ?? 0, depois = statsD[chave]?.espera ?? 0;
    if (antes !== depois) v.push(violacao(34, 'espera de ' + chave + ' congelada (' + antes + ') enquanto ausente e na reativação', String(depois) + ' depois de "' + passo.tipo + '"'));
  });
  return v;
}

// havia os times que faltam (além dos preparados), dentro do limite de homens, só com gente fora do vencedor?
function semVencedorDentroDoLimite(a, fora, cap) {
  const preparados = a.fase.fila.slice(0, 2).map(i => i.id);
  if (preparados.length >= 2) return true;
  const reservados = new Set(preparados.flatMap(id => a.times[id] || []).map(chavePessoa));
  const livres = fora.filter(p => !reservados.has(chavePessoa(p.n)));
  const trios = combinacoes(livres, 3).filter(t => dentroDoLimite(t, cap)).map(t => t.map(p => p.n));
  if (preparados.length === 1) return trios.length > 0;
  return trios.some((t, i) => trios.slice(i + 1).some(u => !compartilhaPessoa(t, u)));
}

// havia outro jeito de montar a partida seguinte sem o vencedor?
function haviaOutraOpcao(a, W, passo) {
  const L = a.quadra[0] === W ? a.quadra[1] : a.quadra[0];
  if (TIPOS_FIXOS.includes(a.tipo)) return a.fase.fila.length >= 1;
  // (Modelo 2: conferido por pessoa em conferirPessoasDoVencedorModelo2)
  if (a.dados.rotativo && a.dados.rotativo.modo === 'reservas') return true;   // trios novos têm id novo
  // Modelo 1 por parceria: algum par sem pessoa em comum entre a fila e o perdedor, sem o vencedor
  const candidatos = [...a.fase.fila.map(i => i.id), L].filter(id => id !== W);
  for (let i = 0; i < candidatos.length; i++) {
    for (let j = i + 1; j < candidatos.length; j++) {
      if (!compartilhaPessoa(a.times[candidatos[i]] || [], a.times[candidatos[j]] || [])) return true;
    }
  }
  return false;
}

// atualiza a contagem de jogos seguidos de cada time em quadra (contexto da regra 23)
export function atualizarSequencias(ctx, antes, depois, passo) {
  const a = antes ? consultar(antes) : null, d = consultar(depois);
  const nova = new Map();
  d.quadra.forEach(id => {
    const estavaEmQuadra = a && a.quadra.includes(id) && antes.estado.faseAtual === depois.estado.faseAtual;
    // encerramento que trava a fila (ex.: menos de 4 ativos): o app não monta a partida seguinte nem conta a
    // vitória na sequência; a contagem fica como estava (F-018, conferência por pessoa no Modelo 2)
    const encerrouETravou = passo.encerrou && d.fase.bloqueada;
    // quadra redesenhada sem encerramento (ex.: pessoa reativada ou incluída depois de a fila travar): o app monta
    // uma partida nova e a contagem do time volta a 1, mesmo que a mesma formação seja sorteada
    const redesenhada = a && !passo.encerrou && (d.fase.revisaoJogo || 0) !== (a.fase.revisaoJogo || 0)
      && Number(d.fase.sequencia?.[id]) === 1;
    if (redesenhada) { nova.set(id, 1); return; }
    const ficouComoVencedor = estavaEmQuadra && passo.idVencedor === id && passo.encerrou && !encerrouETravou
      && (ctx.sequencias.get(id) || 1) < 2 && a.vencedorPermanece;
    if (ficouComoVencedor) nova.set(id, (ctx.sequencias.get(id) || 1) + 1);
    else if (estavaEmQuadra && (!passo.encerrou || encerrouETravou) && !(passo.tipo === 'cancelar' && !passo.recusado)) nova.set(id, ctx.sequencias.get(id) || 1);
    else nova.set(id, 1);
  });
  ctx.sequencias = nova;
}

// regra 27 no sorteio: o plano tem todos os trios (total n(n-1)(n-2)/6 sem limite de homens; com limite,
// todos os trios dentro do limite)
export function conferirPlanoDoTrioRotativo(salvo) {
  const dados = salvo.plano.fases[0];
  if (!dados.rotativo || dados.rotativo.modo !== 'completo') return [];
  const pessoas = salvo.plano.participantes;
  const n = pessoas.length, cap = salvo.plano.configuracao?.cap || null;
  const v = [];
  const esperados = triosPossiveis(pessoas, cap);
  const noPlano = dados.times.map(assinatura);
  if (!cap && dados.times.length !== n * (n - 1) * (n - 2) / 6) {
    v.push(violacao(27, n * (n - 1) * (n - 2) / 6 + ' trios no plano (n(n-1)(n-2)/6)', dados.times.length + ' trios'));
  }
  if (cap && dados.times.length !== esperados.length) v.push(violacao(27, esperados.length + ' trios dentro do limite', dados.times.length + ' trios'));
  const conjunto = new Set(noPlano);
  const faltando = esperados.filter(t => !conjunto.has(t));
  if (faltando.length) v.push(violacao(27, 'todos os trios possíveis no plano', 'faltando: ' + faltando.slice(0, 3).join(', ')));
  if (conjunto.size !== noPlano.length) v.push(violacao(27, 'cada trio uma vez no plano', 'trios repetidos no plano'));
  return v;
}

// regra 29: ranking da tela = ranking calculado do histórico; top 5 coerente
export function conferirRankingETop5(historico, textosRanking, topTimes, textosTop5, textoDaLinhaDoTop) {
  const v = [];
  const ranking = rankingDoHistorico(historico);
  ranking.forEach(l => { if (l.vitorias > l.jogos) v.push(violacao(29, 'vitórias ≤ jogos', l.nome + ': ' + l.vitorias + ' em ' + l.jogos)); });
  const totalVitorias = ranking.reduce((s, l) => s + l.vitorias, 0);
  const esperadoVitorias = historico.filter(j => !j.cancelada).reduce((s, j) => s + (j.vencedores || []).length, 0);
  if (totalVitorias !== esperadoVitorias) v.push(violacao(29, esperadoVitorias + ' vitórias somadas', String(totalVitorias)));
  if (textosRanking) {
    const esperado = ranking.map((l, i) => (i + 1) + '. ' + l.nome + ' - ' + l.vitorias + (l.vitorias === 1 ? ' vitória' : ' vitórias') + ' em ' + l.jogos + ' jogo(s)');
    if (esperado.join('\n') !== textosRanking.join('\n')) v.push(violacao(29, 'ranking da tela igual ao do histórico:\n' + esperado.join('\n'), textosRanking.join('\n')));
  }
  const nomes = new Set();
  topTimes.forEach(t => {
    if (t.vitorias > t.jogos) v.push(violacao(29, 'top 5: vitórias ≤ jogos', t.nome));
    if (nomes.has(t.nome)) v.push(violacao(29, 'top 5: cada time uma vez', t.nome + ' aparece duas vezes'));
    nomes.add(t.nome);
  });
  if (textosTop5) {
    const esperado = topTimes.map(textoDaLinhaDoTop);
    if (esperado.join('\n') !== textosTop5.join('\n')) v.push(violacao(29, 'top 5 da tela:\n' + esperado.join('\n'), textosTop5.join('\n')));
  }
  return v;
}

// pilha própria do Desfazer (regra 31): o que precisa voltar exatamente
export const fotoParaDesfazer = salvo => JSON.stringify([salvo.estado.faseAtual, salvo.estado.fases, salvo.estado.historico, salvo.estado.gestao, salvo.plano.fases]);

// o passo guardou algo na pilha do Desfazer do app?
export function guardouParaDesfazer(antes, depois) {
  const A = antes.estado.desfazer || [], D = depois.estado.desfazer || [];
  if (D.length === A.length + 1) return A.every((item, i) => item === D[i]);
  if (D.length === A.length && D.length > 0 && A[A.length - 1] !== D[D.length - 1]) return true;
  return false;
}
