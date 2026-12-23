// Apoio dos testes automatizados da sala sincronizada (F-030, Parte 3). Sem banco, sem Docker, sem navegador.
//
// "Jogo em dupla": a mesma competição é jogada, partida a partida, no Sortear local (janela jsdom) e na sala, e os
// dois lados são comparados. A sala tem:
//  - um servidor simulado em memória (ServidorSimulado): guarda plano, andamento e revisão; aplica snapshot.replace
//    passando pelas conferências reais do servidor (validatePlan, validateState, validateSnapshot,
//    operatorPlanCompatible); grava um registro por comando com beforeState e beforePlan (só se o plano mudou) e
//    desfaz restaurando do registro, como lib/server/session-commands.js (applySessionCommand: command.undo e o
//    INSERT em session_events). Ao gravar, reordena as chaves dos objetos como o JSONB do PostgreSQL;
//  - o placar da sala: projectLocalCommand (lib/client/shared-session-logic.mjs, o mesmo código da tela) com o
//    comando montado como sendCommand em app/s/[id]/page.jsx (plano só se mudou);
//  - o Sortear da sala: o Sortear em modo organizador (janela jsdom) com a rede simulada ligada ao servidor;
//  - o visualizador: model2PreviewInputOf sobre o plano e o andamento lidos do servidor.
//
// Mesmo sorteio nos dois lados: proximaPartidaModelo2 é embrulhada em cada ambiente (janelas e Node) para usar um
// gerador com semente (competição + número da partida); o embrulho também guarda as opções da montagem, que são
// comparadas entre os dois lados.
import { Sortear } from './acoes.mjs';
import { assentar, esperarAte, definirDesenho } from './navegador.mjs';
import { criarAparelho } from './aparelho.mjs';
import { criarGerador, derivarSemente } from './aleatorio.mjs';
import { ID_SALA, LINK_ORGANIZADOR, APARELHO_DA_ABA } from './sala-organizador.mjs';
import { linhaPorId, hashTexto } from './bateria-modelo2.mjs';
import DuplasNoNode from '../../public/duplas-modelo2.js';
import { projectLocalCommand, model2PreviewInputOf } from '../../lib/client/shared-session-logic.mjs';
import { validatePlan, validateState } from '../../lib/server/sessions.js';
import { validateSnapshot, operatorPlanCompatible } from '../../lib/server/session-commands.js';

export { DuplasNoNode, projectLocalCommand, model2PreviewInputOf, validatePlan, validateState, validateSnapshot, operatorPlanCompatible };

const CHAVE_SORTEIO = 'sorteio-acompanhamento-v1';
const chave = nome => String(nome).trim().toLocaleLowerCase('pt-BR');
const json = valor => JSON.stringify(valor);

// ---------- JSONB: chaves dos objetos ordenadas por tamanho (em bytes) e depois pelos bytes ----------
export function comoJsonb(valor) {
  if (Array.isArray(valor)) return valor.map(comoJsonb);
  if (!valor || typeof valor !== 'object') return valor;
  const chaves = Object.keys(valor).filter(k => valor[k] !== undefined).sort((a, b) =>
    Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return Object.fromEntries(chaves.map(k => [k, comoJsonb(valor[k])]));
}

// ---------- servidor simulado ----------
let ultimaRevisao = 0;   // revisões nunca se repetem entre salas (o Sortear da sala só recarrega quando a revisão muda)

export class ServidorSimulado {
  // createSession: plano e andamento passam por validatePlan/validateState
  constructor(plan, state) {
    validatePlan(plan); validateState(state);
    this.plan = comoJsonb(structuredClone(plan));
    this.state = comoJsonb(structuredClone(state));
    this.revision = ++ultimaRevisao;
    this.eventos = [];
    this.recusas = [];
  }

  ler(role = 'organizer') {
    return {
      id: ID_SALA, role, status: 'active', revision: this.revision,
      plan: structuredClone(this.plan), state: structuredClone(this.state),
      control: { status: 'active', held: true, ownedByThisDevice: role === 'organizer' }
    };
  }

  // POST /commands. corpo = { expectedRevision, commandId, type, data }. Devolve { status, corpo }.
  comando(corpo, role = 'organizer') {
    if (corpo.type === 'command.undo') return this.desfazer(corpo, role);
    if (corpo.type !== 'snapshot.replace') return this.recusar(400, 'Comando não simulado: ' + corpo.type);
    if (corpo.expectedRevision !== undefined && corpo.expectedRevision !== this.revision) {
      return this.recusar(409, 'A sala mudou em outro aparelho.', { currentRevision: this.revision });
    }
    const beforePlan = this.plan, beforeState = this.state, data = corpo.data || {};
    const snapshotPlan = data.plan || beforePlan;
    try {
      if (role === 'operator' && !operatorPlanCompatible(beforePlan, snapshotPlan)) return this.recusar(403, 'Plano incompatível.');
      validateSnapshot(snapshotPlan, data.state);
    } catch (erro) { return this.recusar(400, erro.message); }
    const plan = structuredClone(snapshotPlan), state = structuredClone(data.state);
    // como o servidor: o plano conta como mudado se o JSON for diferente do gravado (que tem a ordem do JSONB)
    const planChanged = json(plan) !== json(beforePlan);
    return this.gravar(plan, state, { commandId: corpo.commandId, commandType: data.actionType || 'state.update', beforePlan: planChanged ? beforePlan : undefined, beforeState });
  }

  // command.undo: o último comando ainda não desfeito volta (beforeState e, se houver, beforePlan)
  desfazer(corpo = {}) {
    const evento = [...this.eventos].reverse().find(e => e.commandType !== 'command.undo' && !e.desfeito);
    if (!evento) return this.recusar(409, 'Não há uma ação recente disponível para desfazer.');
    evento.desfeito = true;
    const plan = evento.beforePlan || this.plan;
    return this.gravar(plan, evento.beforeState, { commandId: corpo.commandId || 'desfazer', commandType: 'command.undo', beforePlan: evento.beforePlan ? this.plan : undefined, beforeState: this.state });
  }

  gravar(plan, state, evento) {
    this.plan = comoJsonb(plan);
    this.state = comoJsonb(state);
    this.revision = ++ultimaRevisao;
    this.eventos.push(evento);
    return { status: 200, corpo: { id: ID_SALA, status: 'active', revision: this.revision, plan: structuredClone(this.plan), state: structuredClone(this.state), role: 'organizer', commandId: evento.commandId } };
  }

  recusar(status, error, extra = {}) {
    this.recusas.push(status + ' ' + error);
    return { status, corpo: { error, ...extra } };
  }
}

// ---------- sorteio comum e opções da montagem ----------
// sorteio = { semente, partida, chamadas: [{ lado, opcoes }] }
export const criarSorteio = () => ({ semente: 1, partida: 0, chamadas: [] });

function contagem(lista) {
  const mapa = new Map();
  for (const k of (lista instanceof Set ? [...lista] : lista || [])) mapa.set(k, (mapa.get(k) || 0) + 1);
  return [...mapa.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '×' + v);
}

// o que a montagem recebe, num formato comparável entre janelas e o Node
function resumirOpcoes(D, opcoes) {
  const ativos = opcoes.ativos || [];
  const stat = nome => { const s = opcoes.estatisticas ? opcoes.estatisticas(nome) : null; return (Number(s?.espera) || 0) + '/' + (Number(s?.partidas) || 0); };
  return {
    caso: opcoes.caso, tamanho: opcoes.tamanho === 3 ? 3 : 2, misto: !!opcoes.misto,
    cap: opcoes.cap ? { N: Number(opcoes.cap.N), exact: !!opcoes.cap.exact } : null,
    ativos: ativos.map(p => p.n + (p.g ? '/' + p.g : '')),
    vencedor: (opcoes.vencedor || []).map(p => (typeof p === 'string' ? p : p.n)),
    perdedor: (opcoes.perdedor || []).map(p => (typeof p === 'string' ? p : p.n)),
    esperaPartidas: ativos.map(p => p.n + ' ' + stat(p.n)),
    niveis: ativos.map(p => p.n + ' ' + D.nivelDe(opcoes.niveis, p.n)),
    usadas: contagem(opcoes.usadas),
    vencedoras: [...(opcoes.vencedoras || [])].sort(),
    evitarJuntos: [...(opcoes.evitarJuntos || [])].sort()
  };
}

// embrulha proximaPartidaModelo2 num objeto DuplasModelo2 (de uma janela ou do Node)
export function embrulharMontagem(D, sorteio, lado) {
  const original = D.proximaPartidaModelo2.__original || D.proximaPartidaModelo2;
  const embrulhada = opcoes => {
    sorteio.chamadas.push({ lado, opcoes: resumirOpcoes(D, opcoes) });
    return original({ ...opcoes, aleatorio: criarGerador(derivarSemente(sorteio.semente, 1000 + sorteio.partida)) });
  };
  embrulhada.__original = original;
  D.proximaPartidaModelo2 = embrulhada;
}

// captura a entrada da prévia calculada por Fila.previaModelo2 numa janela (calcula a prévia só se pedido)
function embrulharPrevia(janela) {
  const D = janela.win.DuplasModelo2;
  const original = D.previaModelo2.__original || D.previaModelo2;
  const captura = { calcular: false, entrada: null };
  const embrulhada = entrada => { captura.entrada = json(entrada); return captura.calcular ? original(entrada) : null; };
  embrulhada.__original = original;
  D.previaModelo2 = embrulhada;
  return captura;
}

// ---------- janelas ----------
export async function abrirSortearLocal(semente) {
  const s = await Sortear.abrir({ semente });
  s.captura = embrulharPrevia(s);
  return s;
}

// entrada da prévia de um Sortear (local ou da sala) e, se pedido, a prévia completa
function previaDaJanela(s, plano, estado, calcular) {
  s.captura.calcular = calcular; s.captura.entrada = null;
  const previa = s.win.Fila.previaModelo2(plano, estado);
  return { entrada: s.captura.entrada, previa: calcular ? json(previa) : null };
}

// Sortear da sala (organizador) com a rede ligada a ctx.servidor. Os temporizadores de 2 s (leitura da sala) e de
// 20 s (renovação do controle) não rodam sozinhos: o teste chama ler() quando a sala mudou.
export async function abrirSortearDaSala(ctx, semente) {
  const intervalos = [];
  const resposta = (status, corpo) => ({ ok: status >= 200 && status < 300, status, json: async () => structuredClone(corpo) });
  const fetch = async (endereco, init) => {
    const metodo = (init.method || 'GET').toUpperCase();
    if (metodo === 'GET' && endereco === `/api/sessions/${ID_SALA}`) return resposta(200, ctx.servidor.ler('organizer'));
    if (endereco.endsWith('/control')) return resposta(200, ctx.servidor.ler('organizer').control);
    if (metodo === 'POST' && endereco === `/api/sessions/${ID_SALA}/commands`) {
      const r = ctx.servidor.comando(JSON.parse(init.body), 'organizer');
      return resposta(r.status, r.corpo);
    }
    return resposta(400, { error: 'não esperado no teste: ' + metodo + ' ' + endereco });
  };
  const s = await Sortear.abrir({
    aparelho: criarAparelho(), hash: LINK_ORGANIZADOR, fetch, semente,
    preparar: win => {
      win.sessionStorage.setItem('bolleyvall-device:' + ID_SALA, APARELHO_DA_ABA);
      const original = win.setInterval.bind(win);
      win.setInterval = (funcao, ms, ...args) => {
        if (ms === 2000 || ms === 20000) { intervalos.push({ funcao, ms }); return 0; }
        return original(funcao, ms, ...args);
      };
    }
  });
  await esperarAte(() => !!s.win.Fila.obterSnapshotCompartilhado(), { descricao: 'Sortear da sala carregado' });
  definirDesenho(s.janela, false);
  s.captura = embrulharPrevia(s);
  // a leitura periódica da sala (setInterval de 2 s em sortear.js), chamada na hora
  s.lerSala = async () => {
    for (const { funcao } of intervalos.filter(i => i.ms === 2000)) await funcao();
    await assentar(s.janela);
  };
  s.snapshot = () => s.win.Fila.obterSnapshotCompartilhado();
  return s;
}

// espera o Sortear da sala enviar o snapshot (a revisão do servidor muda)
async function esperarEnvio(ctx, salaSortear, revisaoAntes, descricao) {
  await esperarAte(() => ctx.servidor.revision !== revisaoAntes || ctx.servidor.recusas.length > 0, { descricao });
  await assentar(salaSortear.janela);
  if (ctx.servidor.recusas.length) throw new Error('O servidor recusou o snapshot do Sortear da sala: ' + ctx.servidor.recusas.join('; '));
}

// ---------- placar da sala (sendCommand de app/s/[id]/page.jsx) ----------
// papel: 'organizer' ou 'operator' (o operador passa por operatorPlanCompatible no servidor)
export function enviarPeloPlacar(ctx, sessao, type, data = {}, papel = 'organizer') {
  const projected = projectLocalCommand(sessao, type, data);
  if (!projected) throw new Error('projectLocalCommand devolveu null para ' + type);
  const planChanged = json(projected.plan) !== json(sessao.plan);
  const corpo = {
    expectedRevision: sessao.revision, commandId: 'placar-' + ctx.servidor.revision, type: 'snapshot.replace',
    data: { actionType: type, ...(planChanged ? { plan: projected.plan } : {}), state: projected.state }
  };
  const r = ctx.servidor.comando(corpo, papel);
  if (r.status !== 200) throw new Error('O servidor recusou o comando do placar (' + type + '): ' + r.status + ' ' + r.corpo.error);
  return projected;
}

// fim de partida pelo placar: o lado vencedor fica com 1 x 0 (como se os pontos tivessem sido marcados) e "Encerrar"
export function terminarPeloPlacar(ctx, lado, papel = 'organizer') {
  const sessao = ctx.servidor.ler(papel);
  sessao.state.placar = { ...(sessao.state.placar || {}), a: lado === 0 ? 1 : 0, b: lado === 0 ? 0 : 1, running: false, seconds: 0, startedAt: null };
  return enviarPeloPlacar(ctx, sessao, 'match.finish', {}, papel);
}

export async function terminarPeloSortearDaSala(ctx, salaSortear, lado) {
  await salaSortear.lerSala();
  const snap = salaSortear.snapshot();
  const id = snap.estado.fases[snap.estado.faseAtual].quadra[lado];
  const antes = ctx.servidor.revision;
  salaSortear.venceu(id);
  await esperarEnvio(ctx, salaSortear, antes, 'envio do fim de partida pelo Sortear da sala');
}

// ausência e reativação pelo Sortear da sala (índice em plano.participantes)
export async function acaoNoSortearDaSala(ctx, salaSortear, acao, nome) {
  await salaSortear.lerSala();
  const indice = salaSortear.snapshot().plano.participantes.findIndex(p => p.n === nome);
  const antes = ctx.servidor.revision;
  salaSortear.clicar(acao, indice);
  await esperarEnvio(ctx, salaSortear, antes, acao + ' pelo Sortear da sala');
}

// ---------- leitura do estado dos dois lados ----------
const fasesDe = (plano, estado) => ({ dados: plano.fases[estado.faseAtual], fase: estado.fases[estado.faseAtual] });

function porFormato(modelo) {
  const lista = t => modelo?.usadasPorFormato?.[String(t)] || (modelo?.tamanho === t ? modelo?.usadas : null) || [];
  return { 2: lista(2).slice(), 3: lista(3).slice() };
}

// o que é comparado entre a sala e o Sortear local
export function retrato(plano, estado) {
  const { dados, fase } = fasesDe(plano, estado);
  const gestao = estado.gestao || {};
  return {
    quadra: (fase.quadra || []).map(id => (dados.times[id] || []).slice()),
    usadas: porFormato(fase.modelo2 || dados.modelo2),
    usadasNoPlano: porFormato(dados.modelo2),
    pote: (plano.participantes || []).map(p => {
      const s = gestao.stats?.[chave(p.n)] || {};
      return p.n + ' espera ' + (Number(s.espera) || 0) + ' partidas ' + (Number(s.partidas) || 0);
    }),
    ausentes: (gestao.ausentes || []).map(chave),
    bloqueada: !!fase.bloqueada,
    jogos: estado.historico.length
  };
}

const contar = lista => contagem(lista).join(', ');
// primeira diferença entre dois retratos (ou null)
// conferirPlano: compara também, exatamente (ordem e contagem), a lista guardada no plano da sala. Ficou desligada na
// F-030 por causa da falha "sala-plano-modelo2-desatualizado", corrigida na F-031; desde então conferir() sempre a liga.
function diferencaEntre(a, b, rotuloB, { conferirPlano = false } = {}) {
  if (json(a.quadra) !== json(b.quadra)) return 'times em quadra: Sortear local ' + json(a.quadra) + ' · ' + rotuloB + ' ' + json(b.quadra);
  for (const t of [2, 3]) {
    if (json(a.usadas[t]) !== json(b.usadas[t])) {
      return 'lista de ' + (t === 2 ? 'duplas' : 'trios') + ' (andamento): Sortear local [' + contar(a.usadas[t]) + '] em ordem ' + json(a.usadas[t])
        + ' · ' + rotuloB + ' [' + contar(b.usadas[t]) + '] em ordem ' + json(b.usadas[t]);
    }
    if (conferirPlano && json(a.usadas[t]) !== json(b.usadasNoPlano[t])) {
      return 'lista de ' + (t === 2 ? 'duplas' : 'trios') + ' (plano): Sortear local [' + contar(a.usadas[t]) + '] em ordem ' + json(a.usadas[t])
        + ' · ' + rotuloB + ' [' + contar(b.usadasNoPlano[t]) + '] em ordem ' + json(b.usadasNoPlano[t]);
    }
  }
  if (json(a.pote) !== json(b.pote)) return 'pote (espera/partidas): Sortear local ' + json(a.pote) + ' · ' + rotuloB + ' ' + json(b.pote);
  if (json(a.ausentes) !== json(b.ausentes)) return 'ausentes: Sortear local ' + json(a.ausentes) + ' · ' + rotuloB + ' ' + json(b.ausentes);
  if (a.bloqueada !== b.bloqueada) return 'fila travada: Sortear local ' + a.bloqueada + ' · ' + rotuloB + ' ' + b.bloqueada;
  if (a.jogos !== b.jogos) return 'número de jogos: Sortear local ' + a.jogos + ' · ' + rotuloB + ' ' + b.jogos;
  return null;
}

// ---------- uma combinação ----------
// opções da linha: as pessoas, o modo e as opções do Sortear
function configuracaoDoSorteio(linha) {
  return {
    modo: linha.tamanho === 3 ? 'trio-modelo2' : 'dupla-modelo2', misto: linha.misto,
    pessoas: linha.pessoas.map(p => ({ n: p.n, g: p.g, nv: p.nv })),
    ...(linha.tamanho === 3 ? (linha.cap ? { regraMax: linha.cap.exact ? 'exato' : 'ate', maxHomens: linha.cap.N } : { maxHomens: '' }) : {}),
    confirmarNovoSorteio: true
  };
}

export const SALA_COMBINACOES = ['D1-desl', 'D1-lig', 'D3-desl', 'D3-lig', 'D6-lig', 'D13-desl', 'D16-lig', 'T1-desl', 'T5', 'A1'];
export const SALA_VOLUME = { competicoes: 20, jogos: 20, previaCompletaACada: 5 };

// Abre as janelas de uma combinação. Devolve o contexto usado por jogarCompeticao.
export async function prepararCombinacao(id) {
  const linha = linhaPorId(id);
  const sorteio = criarSorteio();
  const ctx = { linha, sorteio, servidor: null, sementeBase: hashTexto('F-030 sala ' + id) % 1000000000 };
  ctx.local = await abrirSortearLocal(hashTexto('local ' + id));
  embrulharMontagem(ctx.local.win.DuplasModelo2, sorteio, 'Sortear local');
  embrulharMontagem(DuplasNoNode, sorteio, 'placar da sala');
  return ctx;
}

// Sorteio inicial no Sortear local e a sala criada a partir dele (createSession com o snapshot do aparelho).
// converterParaSalaAntiga: depois de "jogosAntes" partidas só no Sortear local, a lista de duplas vai para o
// formato que a sala gravava antes da F-030 (sem repetição e sem os times em quadra) nos dois lados.
export async function iniciarCompeticao(ctx, semente, { jogosAntes = 0, converterParaSalaAntiga = false } = {}) {
  const { linha, local, sorteio } = ctx;
  sorteio.semente = semente; sorteio.partida = 0; sorteio.chamadas = [];
  local.desenho(true);   // o sorteio desenha o resultado e a quadra; depois o desenho da fila fica desligado (é a parte cara)
  const r = await local.sortear(configuracaoDoSorteio(linha));
  if (!r.ok) throw new Error('Sorteio recusado (' + linha.id + '): ' + r.erro);
  local.desenho(false);
  local.vencedorPermanece(linha.permanece);
  const aleatorio = criarGerador(derivarSemente(semente, 3));
  for (let j = 1; j <= jogosAntes; j++) { sorteio.partida = -j; local.venceuLado(aleatorio() < 0.5 ? 0 : 1); }
  sorteio.chamadas = [];
  let salvo = local.salvo();
  if (converterParaSalaAntiga) {
    salvo = paraFormatoAntigo(salvo);
    local.win.ArmazenamentoLocal.setItem(CHAVE_SORTEIO, json(salvo));
    local.win.Fila.carregar();
    salvo = local.salvo();
  }
  const { desfazer, ...estado } = salvo.estado;   // como readLocalDraw em app/sync-manager.jsx
  ctx.servidor = new ServidorSimulado(salvo.plano, { ...estado, placar: null });
  if (!ctx.salaSortear) ctx.salaSortear = await abrirSortearDaSala(ctx, hashTexto('sala ' + linha.id));
  else await ctx.salaSortear.lerSala();
  if (!ctx.salaSortear.win.DuplasModelo2.proximaPartidaModelo2.__original) embrulharMontagem(ctx.salaSortear.win.DuplasModelo2, sorteio, 'Sortear da sala');
  return salvo;
}

// lista de duplas como a sala gravava antes da F-030: cada dupla uma vez e sem as duplas em quadra
// (que só eram gravadas no fim da partida), no plano e no andamento
export function paraFormatoAntigo(salvo) {
  const copia = structuredClone(salvo);
  const { dados, fase } = fasesDe(copia.plano, copia.estado);
  const naQuadra = (fase.quadra || []).map(id => DuplasNoNode.chaveDupla(dados.times[id] || []));
  for (const modelo of [dados.modelo2, fase.modelo2].filter(Boolean)) {
    const tamanho = String(modelo.tamanho);
    const lista = modelo.usadasPorFormato?.[tamanho] || modelo.usadas || [];
    // duplas que só entraram agora (uma vez, a da quadra) saem; as outras ficam uma vez cada
    const vezes = new Map();
    lista.forEach(k => vezes.set(k, (vezes.get(k) || 0) + 1));
    const antiga = [...new Set(lista)].filter(k => !(naQuadra.includes(k) && vezes.get(k) === 1));
    modelo.usadasPorFormato = { ...(modelo.usadasPorFormato || {}), [tamanho]: antiga };
    modelo.usadas = modelo.usadasPorFormato[tamanho];
  }
  return copia;
}

// Uma partida nos dois lados. caminho: 'placar' | 'sortear'. Devolve a diferença encontrada (texto) ou null.
// papel: quem encerra pelo placar da sala ('organizer' ou 'operator').
export async function jogarPartida(ctx, partida, lado, caminho, { previaCompleta = false, papel = 'organizer' } = {}) {
  const { local, salaSortear, sorteio } = ctx;
  sorteio.partida = partida; sorteio.chamadas = [];
  local.venceuLado(lado);
  let organizador;
  if (caminho === 'placar') organizador = terminarPeloPlacar(ctx, lado, papel);
  else { await terminarPeloSortearDaSala(ctx, salaSortear, lado); const snap = salaSortear.snapshot(); organizador = { plan: snap.plano, state: snap.estado }; }
  return conferir(ctx, organizador, caminho, { previaCompleta });
}

// compara o Sortear local com a sala (servidor, organizador e visualizador)
export function conferir(ctx, organizador, caminho, { previaCompleta = false } = {}) {
  const { local, salaSortear, sorteio, servidor } = ctx;
  // 1. as opções da montagem (uma chamada em cada lado)
  const doLocal = sorteio.chamadas.filter(c => c.lado === 'Sortear local');
  const daSala = sorteio.chamadas.filter(c => c.lado !== 'Sortear local');
  if (doLocal.length !== daSala.length) return 'montagens: Sortear local ' + doLocal.length + ' · sala ' + daSala.length + ' (' + daSala.map(c => c.lado).join(', ') + ')';
  for (let i = 0; i < doLocal.length; i++) {
    const a = doLocal[i].opcoes, b = daSala[i].opcoes;
    for (const campo of Object.keys(a)) {
      if (json(a[campo]) !== json(b[campo])) return 'opções da montagem (' + campo + '): Sortear local ' + json(a[campo]) + ' · ' + daSala[i].lado + ' ' + json(b[campo]);
    }
  }
  // 2. times, listas, pote
  const salvo = local.salvo();
  const doServidor = servidor.ler('viewer');
  const rLocal = retrato(salvo.plano, salvo.estado);
  const diferenca = diferencaEntre(rLocal, retrato(doServidor.plan, doServidor.state), 'sala (servidor)', { conferirPlano: true })
    || diferencaEntre(rLocal, retrato(organizador.plan, organizador.state), caminho === 'placar' ? 'organizador (placar da sala)' : 'organizador (Sortear da sala)', { conferirPlano: true });
  if (diferenca) return diferenca;
  // 3. prévia: a mesma entrada no Sortear local, no organizador e no visualizador
  const pLocal = previaDaJanela(local, salvo.plano, salvo.estado, previaCompleta);
  const entradas = [
    ['visualizador', json(model2PreviewInputOf(doServidor.plan, doServidor.state))],
    caminho === 'placar'
      ? ['organizador (placar da sala)', json(model2PreviewInputOf(organizador.plan, organizador.state))]
      : ['organizador (Sortear da sala)', previaDaJanela(salaSortear, organizador.plan, organizador.state, false).entrada]
  ];
  for (const [rotulo, entrada] of entradas) {
    if (entrada !== pLocal.entrada) return 'entrada da prévia: Sortear local ' + pLocal.entrada + ' · ' + rotulo + ' ' + entrada;
  }
  if (previaCompleta) {
    const doVisualizador = json(DuplasNoNode.previaModelo2(model2PreviewInputOf(doServidor.plan, doServidor.state)));
    if (doVisualizador !== pLocal.previa) return 'prévia: Sortear local ' + pLocal.previa + ' · visualizador ' + doVisualizador;
  }
  // 4. trio: a lista de trios não ganha repetições
  if (ctx.linha.tamanho === 3 && new Set(rLocal.usadas[3]).size !== rLocal.usadas[3].length) return 'lista de trios com repetição: ' + json(rLocal.usadas[3]);
  return null;
}

// erros de console das janelas (e recusas do servidor) desde a última leitura
export function errosDasJanelas(ctx) {
  return [...ctx.local.erros().map(e => 'Sortear local: ' + e), ...(ctx.salaSortear ? ctx.salaSortear.erros().map(e => 'Sortear da sala: ' + e) : [])];
}

export function fecharCombinacao(ctx) {
  ctx.local.fechar();
  if (ctx.salaSortear) ctx.salaSortear.fechar();
}

// Uma competição inteira (20 jogos): vencedor sorteado pela semente; ausências de A1 pelo Sortear da sala.
// caminhos: 'misturado' (padrão desde a F-031: o caminho de cada partida é sorteado pela semente), 'placar' (todas
// as partidas terminam pelo placar da sala) ou 'sortear' (pelo Sortear da sala). A sequência de caminhos usada fica
// em ctx.caminhos. Devolve null ou { semente, partida, caminho, diferenca }.
// inicio: opções de iniciarCompeticao (ex.: sala no formato antigo).
export async function jogarCompeticao(ctx, indice, { caminhos = 'misturado', volume = SALA_VOLUME, inicio = {} } = {}) {
  const semente = ctx.sementeBase + indice;
  ctx.caminhos = [];
  await iniciarCompeticao(ctx, semente, inicio);
  const inicial = conferir(ctx, ctx.servidor.ler('organizer'), 'placar', { previaCompleta: true });
  if (inicial) return { semente, partida: 0, caminho: '(sala recém-criada)', diferenca: inicial };
  const aleatorio = criarGerador(derivarSemente(semente, 2));
  const aus = ctx.linha.ausencia;
  let ausentes = [];
  for (let partida = 1; partida <= volume.jogos; partida++) {
    if (aus && (partida === aus.de || (aus.ate !== null && partida === aus.ate + 1))) {
      const diferenca = await ausenciaNosDoisLados(ctx, partida === aus.de ? 'ausentar' : 'reativar', aleatorio, aus, ausentes);
      if (diferenca) return { semente, partida, caminho: 'Sortear da sala (' + (partida === aus.de ? 'ausência' : 'reativação') + ')', diferenca };
    }
    const lado = aleatorio() < 0.5 ? 0 : 1;
    const sorteado = aleatorio() < 0.5 ? 'placar' : 'sortear';
    const caminho = caminhos === 'misturado' ? sorteado : caminhos;
    ctx.caminhos.push(caminho);
    const previaCompleta = partida % volume.previaCompletaACada === 0 || partida === volume.jogos;
    const diferenca = await jogarPartida(ctx, partida, lado, caminho, { previaCompleta });
    if (diferenca) return { semente, partida, caminho: caminho === 'placar' ? 'placar da sala' : 'Sortear da sala', diferenca };
    if (ctx.servidor.ler().state.fases[0].bloqueada) break;   // fila travada: os dois lados pararam iguais
  }
  return null;
}

// marca (ou reativa) a mesma pessoa nos dois lados; a ausência é sorteada entre quem está fora da quadra
async function ausenciaNosDoisLados(ctx, acao, aleatorio, aus, ausentes) {
  const { local, sorteio } = ctx;
  sorteio.chamadas = [];
  if (acao === 'ausentar') {
    const salvo = local.salvo();
    const { dados, fase } = fasesDe(salvo.plano, salvo.estado);
    const emQuadra = new Set(fase.quadra.flatMap(id => dados.times[id] || []).map(chave));
    const fora = salvo.plano.participantes.filter(p => !emQuadra.has(chave(p.n)) && (!aus.genero || p.g === aus.genero));
    for (let a = 0; a < aus.quantas && fora.length; a++) ausentes.push(fora.splice(Math.floor(aleatorio() * fora.length), 1)[0].n);
  }
  for (const nome of ausentes) {
    if (acao === 'ausentar') local.ausentarPorNome(nome); else local.reativarPorNome(nome);
    await acaoNoSortearDaSala(ctx, ctx.salaSortear, acao === 'ausentar' ? 'ausentar-participante' : 'reativar-participante', nome);
  }
  if (acao === 'reativar') ausentes.length = 0;
  const snap = ctx.salaSortear.snapshot();
  return conferir(ctx, { plan: snap.plano, state: snap.estado }, 'sortear');
}
