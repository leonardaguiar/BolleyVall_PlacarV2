// Abre uma janela que imita o navegador (jsdom) com a página do Sortear ou do Placar e carrega os
// arquivos de public/ COMO ESTÃO, na mesma ordem das páginas, como scripts clássicos no contexto da janela.
// Antes dos scripts, instala os substitutos do que o jsdom não tem ou que o teste precisa controlar:
// relógio fixo, Math.random com semente, localStorage/IndexedDB/BroadcastChannel do aparelho simulado,
// alert/confirm controlados, área de transferência, fetch proibido (sem rede) etc.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { criarGerador } from './aleatorio.mjs';
import { criarAparelho } from './aparelho.mjs';

if (!process.env.TZ) process.env.TZ = 'America/Sao_Paulo';   // horas dos textos sempre iguais

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const RAIZ = path.resolve(AQUI, '..', '..');
// pasta dos arquivos do app. TESTES_PASTA_PUBLIC permite apontar para uma cópia (ex.: uma cópia com uma correção
// desfeita, para provar que o teste do grupo 3 falha sem ela) sem tocar em public/.
const PUBLIC = process.env.TESTES_PASTA_PUBLIC ? path.resolve(process.env.TESTES_PASTA_PUBLIC) : path.join(RAIZ, 'public');
export const INICIO_DO_RELOGIO = Date.UTC(2026, 11, 7, 22, 0, 0);   // 07/12/2026 19:00 em Brasília

const PAGINAS = {
  sortear: {
    html: () => fs.readFileSync(path.join(PUBLIC, 'sortear.html'), 'utf8'),
    endereco: 'http://localhost/sortear.html',
    // ordem de public/sortear.html
    scripts: ['armazenamento-local.js', 'duplas-modelo2.js', 'fila.js', 'compartilhar.js', 'sortear.js']
  },
  placar: {
    html: () => fs.readFileSync(path.join(AQUI, 'placar.html'), 'utf8'),
    endereco: 'http://localhost/',
    // armazenamento-local.js vem do app/layout.jsx; os demais na ordem de app/page.jsx
    scripts: ['armazenamento-local.js', 'duplas-modelo2.js', 'fila.js', 'app.js']
  }
};

// cada arquivo é lido e compilado uma vez por processo
const cacheScripts = new Map(), cacheHtml = new Map();
function scriptDe(nome) {
  if (!cacheScripts.has(nome)) {
    const codigo = fs.readFileSync(path.join(PUBLIC, nome), 'utf8');
    cacheScripts.set(nome, new vm.Script(codigo, { filename: path.join(PUBLIC, nome) }));
  }
  return cacheScripts.get(nome);
}
function htmlDe(pagina) {
  if (!cacheHtml.has(pagina)) cacheHtml.set(pagina, PAGINAS[pagina].html());
  return cacheHtml.get(pagina);
}

// relógio fixo dentro da janela: só anda quando o teste manda (Date.now, new Date())
const SCRIPT_RELOGIO = new vm.Script(`(function(){
  const Original = Date;
  let agora = globalThis.__inicioDoRelogio;
  function DataFalsa(...args) {
    if (!new.target) return new Original(agora).toString();
    return args.length ? new Original(...args) : new Original(agora);
  }
  DataFalsa.prototype = Original.prototype;
  DataFalsa.now = () => agora;
  DataFalsa.parse = Original.parse;
  DataFalsa.UTC = Original.UTC;
  Object.defineProperty(globalThis, 'Date', { value: DataFalsa, writable: true, configurable: true });
  globalThis.__relogio = { avancar(ms) { agora += ms; }, definir(t) { agora = t; }, agora() { return agora; } };
})();`, { filename: 'tests/apoio/navegador.mjs (relógio)' });

// Rejeições de promessas não tratadas (ex.: dentro de um ouvinte async da página) ficam registradas aqui
// e são lidas pelas janelas abertas.
const rejeicoesNaoTratadas = [];
process.on('unhandledRejection', motivo => { rejeicoesNaoTratadas.push(motivo); });

export class Janela {
  constructor(opcoes) {
    this.opcoes = opcoes;
    this.erros = [];        // console.error, erros não tratados, rede proibida
    this.avisos = [];       // console.warn
    this.alertas = [];      // textos de alert()
    this.confirmacoes = []; // textos de confirm()
    this.copiados = [];     // textos copiados para a área de transferência
    this.fechada = false;
    // resposta padrão ao confirm(); o teste pode trocar
    this.aoConfirmar = opcoes.aoConfirmar || (() => true);
  }
}

// Abre a janela. opcoes:
//   pagina: 'sortear' | 'placar'
//   aparelho: Aparelho compartilhado (padrão: um novo, sem IndexedDB)
//   semente: semente do Math.random da janela
//   hash: trecho depois do "#" (link de compartilhamento); pode começar com "?" para levar também a busca
//   fetch: (endereco, init, janela) => resposta; substitui a rede proibida (F-023, sala do organizador)
//   preparar: (win) => void; chamado antes dos scripts do app (F-024: sessionStorage, navigator.onLine)
export async function abrirJanela(opcoes = {}) {
  const pagina = opcoes.pagina || 'sortear';
  const config = PAGINAS[pagina];
  const aparelho = opcoes.aparelho || criarAparelho();
  const janela = new Janela(opcoes);
  janela.pagina = pagina;
  janela.aparelho = aparelho;

  const consoleVirtual = new VirtualConsole();
  consoleVirtual.on('error', (...args) => janela.erros.push(args.map(String).join(' ')));
  consoleVirtual.on('warn', (...args) => janela.avisos.push(args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')));
  consoleVirtual.on('jsdomError', erro => janela.erros.push('Erro na página: ' + (erro && (erro.stack || erro.message) || erro)
    + (erro && erro.cause ? '\n  causa: ' + (erro.cause.stack || erro.cause) : '')));

  const dom = new JSDOM(htmlDe(pagina), {
    url: config.endereco + (opcoes.hash || ''),
    runScripts: 'outside-only',
    virtualConsole: consoleVirtual
  });
  const win = dom.window;
  const contexto = dom.getInternalVMContext();
  janela.dom = dom; janela.win = win; janela.contexto = contexto;

  // ---- substitutos instalados antes dos scripts ----
  win.__inicioDoRelogio = opcoes.relogio ?? INICIO_DO_RELOGIO;
  SCRIPT_RELOGIO.runInContext(contexto);
  janela.relogio = win.__relogio;
  win.Math.random = criarGerador(opcoes.semente ?? 1);

  Object.defineProperty(win, 'localStorage', { configurable: true, value: aparelho.criarLocalStorage(janela) });
  if (aparelho.idb) Object.defineProperty(win, 'indexedDB', { configurable: true, value: aparelho.idb.api() });
  win.BroadcastChannel = aparelho.criarBroadcastChannel(janela);

  win.alert = mensagem => { janela.alertas.push(String(mensagem)); };
  win.confirm = mensagem => { janela.confirmacoes.push(String(mensagem)); return !!janela.aoConfirmar(String(mensagem)); };
  Object.defineProperty(win.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async texto => { janela.copiados.push(String(texto)); } }
  });
  // F-023: um teste pode responder à rede (opcoes.fetch); sem isso, a rede continua proibida
  if (opcoes.fetch) win.fetch = (endereco, init) => opcoes.fetch(String(endereco), init || {}, janela);
  else win.fetch = async endereco => {
    const erro = 'Rede proibida nos testes: fetch(' + String(endereco).slice(0, 120) + ')';
    janela.erros.push(erro);
    throw new Error(erro);
  };
  win.matchMedia = consulta => ({ matches: false, media: consulta, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  win.Element.prototype.scrollIntoView = function () {};
  win.HTMLCanvasElement.prototype.getContext = () => null;
  // o mesmo caminho compactado ("z") do navegador, com as classes do Node
  win.structuredClone = structuredClone;
  win.CompressionStream = CompressionStream;
  win.DecompressionStream = DecompressionStream;
  win.Blob = Blob;
  win.Response = Response;
  if (!win.TextEncoder) win.TextEncoder = TextEncoder;
  if (!win.TextDecoder) win.TextDecoder = TextDecoder;

  if (opcoes.preparar) opcoes.preparar(win);

  aparelho.janelas.add(janela);
  janela.rejeicoesAntes = rejeicoesNaoTratadas.length;

  // ---- os scripts do app, como estão ----
  for (const nome of config.scripts) scriptDe(nome).runInContext(contexto);

  await win.ArmazenamentoLocal.ready;
  // deixa terminar o que a página faz ao abrir (abrirSorteioInicial, loadState...)
  await assentar(janela);
  return janela;
}

// Desenho reduzido do Sortear (só para a simulação ficar rápida): sem o id "tracker" no contêiner,
// o renderizar() do fila.js para logo no início. O cartão da quadra continua existindo para as funções
// que o desenham direto (painel de substituição). ligado = true devolve o id.
export function definirDesenho(janela, ligado) {
  const doc = janela.win.document;
  const secao = doc.getElementById('tracker') || doc.getElementById('tracker-sem-desenho');
  if (secao) secao.id = ligado ? 'tracker' : 'tracker-sem-desenho';
}

// espera algumas voltas do laço de eventos (promessas e temporizadores de 0 ms da página)
export async function assentar(janela, voltas = 3) {
  for (let i = 0; i < voltas; i++) await new Promise(resolve => setImmediate(resolve));
  if (janela) coletarRejeicoes(janela);
}

// espera uma condição ficar verdadeira (para o que depende de compactação, que é assíncrona)
export async function esperarAte(condicao, { tempoMaximo = 3000, descricao = 'condição' } = {}) {
  const fim = Date.now() + tempoMaximo;
  while (Date.now() < fim) {
    if (condicao()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('Tempo esgotado esperando: ' + descricao);
}

function coletarRejeicoes(janela) {
  while (janela.rejeicoesAntes < rejeicoesNaoTratadas.length) {
    const motivo = rejeicoesNaoTratadas[janela.rejeicoesAntes++];
    janela.erros.push('Promessa rejeitada sem tratamento: ' + (motivo && (motivo.stack || motivo.message) || motivo));
  }
}

// fecha a janela (encerra temporizadores como o cronômetro do placar) e a tira do aparelho
export function fecharJanela(janela) {
  if (janela.fechada) return;
  janela.fechada = true;
  janela.aparelho.fecharCanaisDa(janela);
  janela.aparelho.janelas.delete(janela);
  janela.win.close();
}

// erros juntados desde a última leitura (e os zera)
export function retirarErros(janela) {
  coletarRejeicoes(janela);
  const erros = janela.erros.splice(0);
  if (janela.aparelho.erros.length) erros.push(...janela.aparelho.erros.splice(0).map(e => 'Erro numa entrega do aparelho: ' + (e.stack || e)));
  return erros;
}
