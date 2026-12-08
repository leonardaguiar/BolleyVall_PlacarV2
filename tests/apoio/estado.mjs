// Leitura do estado salvo do sorteio (a mesma fonte que o placar e o Sortear leem) e consultas simples.

export const CHAVE_SORTEIO = 'sorteio-acompanhamento-v1';
export const CHAVE_PLACAR = 'placar-volei-state-v1';
export const CHAVE_PEDIDO = 'placar-encerrar-partida-v1';

export const chavePessoa = nome => String(nome).trim().toLocaleLowerCase('pt-BR');
export const assinatura = time => (time || []).map(chavePessoa).sort().join('|');

// estado salvo: { plano, estado, linhas, formulario } ou null
export function lerSalvo(janela) {
  const bruto = janela.win.ArmazenamentoLocal.getItem(CHAVE_SORTEIO);
  return bruto ? JSON.parse(bruto) : null;
}

// atalhos sobre o estado salvo
export function consultar(salvo) {
  const plano = salvo.plano, estado = salvo.estado;
  const indice = estado.faseAtual;
  const fase = estado.fases[indice];
  const dados = plano.fases[indice];
  const times = dados.times;
  const ausentes = new Set((estado.gestao?.ausentes || []).map(chavePessoa));
  const participantes = plano.participantes || [];
  const ativos = participantes.filter(p => !ausentes.has(chavePessoa(p.n)));
  return {
    plano, estado, fase, dados, times, ausentes, participantes, ativos,
    quadra: fase.quadra.slice(),
    timeDaQuadra: lado => times[fase.quadra[lado]] || [],
    nomesNaQuadra: () => fase.quadra.flatMap(id => times[id] || []),
    idsDaFila: () => fase.fila.map(item => item.id),
    timesDaFila: () => fase.fila.map(item => times[item.id] || []),
    tipo: plano.configuracao?.tipo,
    vencedorPermanece: plano.configuracao?.vencedorPermanece !== false,
    historico: estado.historico
  };
}

// mesma fórmula de chaveDaPartidaAtual (public/fila.js) e readActiveMatch (public/app.js)
export function chaveDaPartida(salvo) {
  const fase = salvo.estado.fases[salvo.estado.faseAtual];
  return JSON.stringify([salvo.plano.id || '', salvo.estado.faseAtual, fase.jogos || 0, fase.revisaoJogo || 0, fase.quadra]);
}

export const nomesDoTime = (salvo, id) => salvo.plano.fases[salvo.estado.faseAtual].times[id] || [];

// ranking a partir do histórico (para comparar com a tela)
export function rankingDoHistorico(historico) {
  const tabela = new Map();
  const contar = (nomes, venceu) => (nomes || []).forEach(nome => {
    const linha = tabela.get(nome) || { nome, vitorias: 0, jogos: 0 };
    linha.jogos += 1; if (venceu) linha.vitorias += 1;
    tabela.set(nome, linha);
  });
  historico.forEach(jogo => {
    if (jogo.cancelada) return;
    contar(jogo.vencedores, true);
    contar(jogo.perdedores, false);
  });
  return [...tabela.values()].sort((a, b) => b.vitorias - a.vitorias || a.jogos - b.jogos || a.nome.localeCompare(b.nome, 'pt-BR'));
}

// textos de um cartão do Sortear (linhas .texto-linha)
export function textosDoCartao(janela, id) {
  const caixa = janela.win.document.getElementById(id);
  return caixa ? [...caixa.querySelectorAll('.texto-linha')].map(el => el.textContent) : [];
}
