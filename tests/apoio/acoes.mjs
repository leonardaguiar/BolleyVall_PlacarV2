// Passos em português sobre as janelas de teste. Tudo passa pela tela (cliques, campos, eventos),
// do mesmo jeito que a pessoa faz no navegador; nada chama funções internas do app.
import { abrirJanela, assentar, esperarAte, fecharJanela, definirDesenho, retirarErros } from './navegador.mjs';
import { lerSalvo, consultar, chaveDaPartida, CHAVE_PEDIDO, CHAVE_PLACAR } from './estado.mjs';

// modos da tela do Sortear
let contadorDePedidos = 0;
export const MODOS = ['dupla-fixa', 'dupla-dinamica', 'dupla-modelo2', 'trio-fixo', 'trio-rotativo', 'trio-modelo2'];

export class Sortear {
  constructor(janela) { this.janela = janela; this.win = janela.win; this.doc = janela.win.document; }

  static async abrir(opcoes = {}) {
    return new Sortear(await abrirJanela({ ...opcoes, pagina: 'sortear' }));
  }

  el(id) { return this.doc.getElementById(id); }
  fechar() { fecharJanela(this.janela); }
  erros() { return retirarErros(this.janela); }
  salvo() { return lerSalvo(this.janela); }
  consulta() { const s = this.salvo(); return s ? consultar(s) : null; }
  desenho(ligado) { definirDesenho(this.janela, ligado); }
  textoErro() { const err = this.el('err'); return err.hidden ? '' : err.textContent; }

  marcar(elemento, valor) {
    if (elemento.checked === valor) return;
    elemento.checked = valor;
    elemento.dispatchEvent(new this.win.Event('change', { bubbles: true }));
  }

  // ---------- montar a lista de pessoas e as opções ----------
  limparPessoas() {
    let botao;
    while ((botao = this.doc.querySelector('#playerList .btn-remover'))) botao.click();
  }

  // pessoa: 'Ana' | { n, g: 'M'|'F'|null, nv }
  incluirPessoa(pessoa) {
    const p = typeof pessoa === 'string' ? { n: pessoa } : pessoa;
    this.el('playerNameNew').value = p.n;
    const genero = this.doc.querySelector('input[name="playerGenderNew"][value="' + (p.g === 'F' ? 'F' : 'M') + '"]');
    genero.checked = true;
    this.el('playerLevelNew').value = String(p.nv || 3);
    this.el('addPlayerBtn').click();
  }

  colarNomes(texto) {
    this.marcar(this.el('pasteMode'), true);
    this.el('namesAll').value = texto;
    this.el('pasteAddBtn').click();
  }

  pessoasDaLista() {
    return [...this.doc.querySelectorAll('#playerList .jogador .nome')].map(el => el.textContent);
  }

  definirModo(modo) {
    const trio = modo.startsWith('trio');
    this.marcar(this.el('trio'), trio);
    if (trio) {
      const valor = { 'trio-fixo': 'fixed', 'trio-rotativo': 'rotativo', 'trio-modelo2': 'rotativo-modelo2' }[modo];
      const radio = this.doc.querySelector('input[name="trioMode"][value="' + valor + '"]');
      if (!radio.checked) { radio.checked = true; radio.dispatchEvent(new this.win.Event('change', { bubbles: true })); }
    } else if (modo === 'dupla-fixa') {
      this.marcar(this.el('dynamicModel2'), false); this.marcar(this.el('fixed'), true);
    } else if (modo === 'dupla-dinamica') {
      this.marcar(this.el('dynamicModel2'), false); this.marcar(this.el('dynamic'), true);
    } else if (modo === 'dupla-modelo2') {
      this.marcar(this.el('dynamicModel2'), true);
    } else throw new Error('Modo desconhecido: ' + modo);
  }

  // config: { pessoas: [...], colar?: texto, modo, misto, rodadas, maxHomens ('' = sem limite; undefined = sugestão da tela),
  //           regraMax: 'ate'|'exato', confirmarNovoSorteio }
  // Devolve { ok, erro }.
  async sortear(config) {
    this.limparPessoas();
    this.definirModo(config.modo || 'dupla-fixa');
    this.marcar(this.el('mixed'), !!config.misto);
    (config.pessoas || []).forEach(p => this.incluirPessoa(p));
    if (config.colar !== undefined) this.colarNomes(config.colar);
    if (config.colarSemAdicionar !== undefined) {
      this.marcar(this.el('pasteMode'), true);
      this.el('namesAll').value = config.colarSemAdicionar;
    }
    this.el('rounds').value = config.rodadas === undefined ? '' : String(config.rodadas);
    if (config.regraMax) {
      this.el('maxMode').value = config.regraMax;
      this.el('maxMode').dispatchEvent(new this.win.Event('change', { bubbles: true }));
    }
    if (config.maxHomens !== undefined) {
      this.el('maxM').value = String(config.maxHomens);
      this.el('maxM').dispatchEvent(new this.win.Event('input', { bubbles: true }));
    }
    const confirmarAntes = this.janela.aoConfirmar;
    if (config.confirmarNovoSorteio !== undefined) this.janela.aoConfirmar = () => config.confirmarNovoSorteio;
    this.el('err').hidden = true;
    this.el('go').click();
    await assentar(this.janela);
    this.janela.aoConfirmar = confirmarAntes;
    const erro = this.textoErro();
    return { ok: !erro, erro };
  }

  // ---------- ações da fila (pelo ouvinte de cliques do fila.js) ----------
  clicar(acao, id) {
    const botao = this.doc.createElement('button');
    botao.setAttribute('data-acao', acao);
    if (id !== undefined && id !== null) botao.setAttribute('data-id', String(id));
    this.doc.body.appendChild(botao);
    botao.click();
    botao.remove();
  }
  venceu(id) { this.clicar('venceu', id); }
  venceuLado(lado) { this.venceu(this.consulta().quadra[lado]); }
  pular(id) { this.clicar('pular', id); }
  jaJogou(id) { this.clicar('jogou', id); }
  desfazer() { this.clicar('desfazer'); }
  ausentar(indice) { this.clicar('ausentar-participante', indice); }
  reativar(indice) { this.clicar('reativar-participante', indice); }
  trocarFormato() { this.clicar('alternar-formato-modelo2'); }
  proximaRodada() { this.clicar('rodada-proxima'); }

  // indice da pessoa em plano.participantes
  indiceDe(nome) { return this.salvo().plano.participantes.findIndex(p => p.n === nome); }
  ausentarPorNome(nome) { this.ausentar(this.indiceDe(nome)); }
  reativarPorNome(nome) { this.reativar(this.indiceDe(nome)); }

  cancelar({ confirmar = true } = {}) {
    const antes = this.janela.aoConfirmar;
    this.janela.aoConfirmar = () => confirmar;
    this.clicar('cancelar-partida');
    this.janela.aoConfirmar = antes;
  }

  incluir(nome, genero = 'M', nivel = 3) {
    this.el('participantNameNew').value = nome;
    this.el('participantGenderNew').value = genero;
    this.el('participantLevelNew').value = String(nivel);
    this.clicar('adicionar-participante');
  }

  // "Vencedor permanece por mais uma partida" (change no checkbox do cartão da quadra)
  vencedorPermanece(marcado) {
    const caixa = this.doc.createElement('input');
    caixa.type = 'checkbox';
    caixa.setAttribute('data-acao', 'vencedor-permanece');
    caixa.checked = marcado;
    this.doc.body.appendChild(caixa);
    caixa.dispatchEvent(new this.win.Event('change', { bubbles: true }));
    caixa.remove();
  }

  // ---------- substituir jogador (F-002) ----------
  abrirSubstituicao() { this.clicar('substituir-abrir'); }
  painelSubstituicao() { return this.doc.querySelector('#trackerQuadra .painel-substituicao'); }
  opcoesDoPainel(acao) {
    const seletor = this.doc.querySelector('#trackerQuadra select[data-acao="' + acao + '"]');
    return seletor ? [...seletor.options].map(o => o.value).filter(Boolean) : [];
  }
  escolherNoPainel(acao, valor) {
    const el = this.doc.createElement(acao === 'substituir-vale' ? 'input' : 'select');
    if (acao === 'substituir-vale') { el.type = 'radio'; el.value = valor; }
    else { const opcao = this.doc.createElement('option'); opcao.value = valor; el.appendChild(opcao); el.value = valor; }
    el.setAttribute('data-acao', acao);
    this.doc.body.appendChild(el);
    el.dispatchEvent(new this.win.Event('change', { bubbles: true }));
    el.remove();
  }
  // { sai, entra, vale: 'partida'|'definitiva'|undefined }
  substituir({ sai, entra, vale }) {
    this.abrirSubstituicao();
    if (!this.painelSubstituicao()) return false;
    this.escolherNoPainel('substituir-sai', sai);
    this.escolherNoPainel('substituir-entra', entra);
    if (vale) this.escolherNoPainel('substituir-vale', vale);
    this.clicar('substituir-confirmar');
    return true;
  }

  // ---------- encerrar pelo pedido do placar (mesmo pedido que public/app.js monta) ----------
  montarPedido(idVencedor, placar, salvo = this.salvo()) {
    const fase = salvo.estado.fases[salvo.estado.faseAtual];
    return {
      id: 'encerrar-' + this.win.Date.now() + '-' + (++contadorDePedidos),
      planoId: salvo.plano.id || '',
      faseAtual: salvo.estado.faseAtual,
      jogos: fase.jogos || 0,
      quadra: fase.quadra.slice(),
      idVencedor,
      placar: placar || { a: 0, b: 0, segundos: 0, encerradoEm: new this.win.Date().toISOString() }
    };
  }
  enviarPedido(pedido) {
    this.win.ArmazenamentoLocal.setItem(CHAVE_PEDIDO, JSON.stringify(pedido));
    return this.win.Fila.processarPedidoPendente();
  }

  // placar salvo pela tela do placar, para a partida atual (cancelamento só com 0 x 0)
  gravarPlacar(a, b, salvo = this.salvo()) {
    this.win.ArmazenamentoLocal.setItem(CHAVE_PLACAR, JSON.stringify({ a, b, seconds: 0, running: false, matchKey: chaveDaPartida(salvo) }));
  }

  // ---------- compartilhar ----------
  async linkDoAndamento() {
    const antes = this.janela.copiados.length, alertas = this.janela.alertas.length;
    this.clicar('compartilhar-andamento');
    await esperarAte(() => this.janela.copiados.length > antes || this.janela.alertas.length > alertas, { descricao: 'link do andamento copiado' });
    return this.janela.copiados[antes] || null;
  }
  async linkDoSorteio() {
    const antes = this.janela.copiados.length, alertas = this.janela.alertas.length;
    this.el('shareBtn').click();
    await esperarAte(() => this.janela.copiados.length > antes || this.janela.alertas.length > alertas, { descricao: 'link do sorteio copiado' });
    return this.janela.copiados[antes] || null;
  }

  textos(id) { return [...this.doc.querySelectorAll('#' + id + ' .texto-linha')].map(el => el.textContent); }
}

// abre um link num aparelho novo e espera terminar de aplicar
export async function abrirLink(link, opcoes = {}) {
  const hash = link.slice(link.indexOf('#'));
  const s = await Sortear.abrir({ ...opcoes, hash });
  await esperarAte(() => s.win.location.hash === '' || !s.el('err').hidden, { descricao: 'link aplicado' });
  await assentar(s.janela);
  return s;
}

// ---------- tela do placar ----------
export class Placar {
  constructor(janela) { this.janela = janela; this.win = janela.win; this.doc = janela.win.document; }
  static async abrir(opcoes = {}) { return new Placar(await abrirJanela({ ...opcoes, pagina: 'placar' })); }
  el(id) { return this.doc.getElementById(id); }
  fechar() { fecharJanela(this.janela); }
  erros() { return retirarErros(this.janela); }
  nomes() { return [this.el('nameA').textContent, this.el('nameB').textContent]; }
  pontos() { return [Number(this.el('scoreA').textContent), Number(this.el('scoreB').textContent)]; }
  // toque no lado (soma 1)
  tocar(lado, vezes = 1) { for (let i = 0; i < vezes; i++) this.el(lado === 'a' ? 'panelA' : 'panelB').click(); }
  // setas ▲ ▼
  seta(lado, delta) { this.doc.querySelector('.stepper button[data-key="' + lado + '"][data-delta="' + delta + '"]').click(); }
  trocarLados() { this.el('swapSidesBtn').click(); }
  cores() {
    const estilo = this.win.getComputedStyle(this.doc.documentElement);
    return { a: estilo.getPropertyValue('--team-a').trim(), b: estilo.getPropertyValue('--team-b').trim() };
  }
  // "Encerrar partida" → "Encerrar"/"Zerar"
  encerrar() {
    this.el('resetBtn').click();
    const mensagem = this.el('resetMessage').textContent;
    this.el('confirmReset').click();
    return mensagem;
  }
  estadoSalvo() {
    const bruto = this.win.ArmazenamentoLocal.getItem(CHAVE_PLACAR);
    return bruto ? JSON.parse(bruto) : null;
  }
}

export { consultar, lerSalvo, chaveDaPartida };
