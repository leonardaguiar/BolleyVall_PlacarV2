// Bateria de distorções do Modelo 2 (F-030). Simula muitas competições de Dupla e Trio Modelo 2 chamando as
// regras de verdade (public/duplas-modelo2.js, recebido por parâmetro: nunca uma cópia modificada) e mede, por
// combinação de grupo: repetição de dupla/trio, jogos por pessoa, misto respeitado, trava, limite de homens
// no trio, ausente fora da quadra e retorno de quem foi reativado.
//
// Tudo com semente fixa: rodar duas vezes no mesmo código dá os mesmos números.
// O que este arquivo repete à mão é só a contabilidade do acompanhamento (fila.js/atualizarEspera: espera,
// partidas, ausente pulado; histórico; quem entra e quem sai da quadra). As regras de montagem vêm do módulo.
//
// Uso direto (fora do npm test):
//   node tests/apoio/bateria-modelo2.mjs --mostrar [pasta-com-duplas-modelo2.js]
//       mostra a tabela (padrão: public/)
//   node tests/apoio/bateria-modelo2.mjs --gravar-linha-de-base <pasta-com-o-duplas-modelo2.js-antigo>
//       grava tests/apoio/linha-de-base-modelo2.json. A linha de base é a do código ANTES da F-030 (commit 6d41653):
//         git show 6d41653:public/duplas-modelo2.js > <pasta>/duplas-modelo2.js
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { criarGerador, derivarSemente } from './aleatorio.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const ARQUIVO_DA_LINHA_DE_BASE = path.join(AQUI, 'linha-de-base-modelo2.json');

// 200 competições de 20 jogos em cada linha (regra 4 dos requisitos)
export const VOLUME = { competicoes: 200, jogos: 20 };

// ---------- combinações (regras 10 a 14 dos requisitos) ----------

// grupo de pessoas: níveis das mulheres e dos homens, na ordem (M1, M2… e H1, H2…)
const repetir = (quantas, nivel) => Array(quantas).fill(nivel);
const mulheresN1 = quantas => repetir(quantas, 1);
const homensN3 = quantas => repetir(quantas, 3);

// cada item vira uma linha por valor de misto. permanece: "Vencedor permanece por mais uma partida".
// ausencia: { de, ate, quantas, genero } = ausente(s) antes do jogo "de" até o jogo "ate" (null = até o fim),
// sorteado(s) entre quem está fora da quadra (só do gênero indicado, se houver).
const DEFINICOES = [
  { id: 'D1', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(2), mistos: [false, true] },
  { id: 'D2', tamanho: 2, mulheres: mulheresN1(2), homens: homensN3(3), mistos: [false, true] },
  { id: 'D3', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(3), mistos: [false, true] },
  { id: 'D4', tamanho: 2, mulheres: mulheresN1(1), homens: homensN3(5), mistos: [false] },
  { id: 'D5', tamanho: 2, mulheres: mulheresN1(2), homens: homensN3(4), mistos: [true] },
  { id: 'D6', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(4), mistos: [false, true] },
  { id: 'D7', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(5), mistos: [true] },
  { id: 'D8', tamanho: 2, mulheres: mulheresN1(2), homens: homensN3(6), mistos: [true] },
  { id: 'D9', tamanho: 2, mulheres: mulheresN1(2), homens: homensN3(8), mistos: [false, true] },
  { id: 'D10', tamanho: 2, mulheres: mulheresN1(1), homens: homensN3(11), mistos: [false] },
  { id: 'D11', tamanho: 2, mulheres: mulheresN1(6), homens: homensN3(6), mistos: [false, true] },
  { id: 'D12', tamanho: 2, mulheres: mulheresN1(1), homens: homensN3(5), mistos: [true] },
  { id: 'D13', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(3), mistos: [false, true], permanece: false },
  { id: 'D14', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(4), mistos: [false, true], permanece: false },
  { id: 'D15', tamanho: 2, mulheres: mulheresN1(6), homens: homensN3(6), mistos: [false, true], permanece: false },
  { id: 'D16', tamanho: 2, mulheres: [1, 2, 3, 3], homens: [1, 2, 3, 3], mistos: [false, true], niveisIndependentes: true },
  { id: 'D17', tamanho: 2, mulheres: [1, 3, 3], homens: [1, 1, 2, 3, 3, 3, 3], mistos: [false, true], niveisIndependentes: true },
  { id: 'T1', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(3), mistos: [false, true] },
  { id: 'T2', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(4), mistos: [false, true] },
  { id: 'T3', tamanho: 3, mulheres: mulheresN1(2), homens: homensN3(6), mistos: [true] },
  { id: 'T4', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(6), mistos: [false, true] },
  { id: 'T5', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(6), mistos: [true], cap: { N: 2, exact: false } },
  { id: 'T6', tamanho: 3, mulheres: mulheresN1(1), homens: homensN3(8), mistos: [false] },
  { id: 'T7', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(6), mistos: [false], permanece: false },
  { id: 'T8', tamanho: 3, mulheres: [1, 2, 3], homens: [1, 2, 3, 3, 3, 3], mistos: [false, true], niveisIndependentes: true },
  { id: 'T9', tamanho: 3, mulheres: mulheresN1(6), homens: homensN3(6), mistos: [false, true] },
  { id: 'A1', tamanho: 2, mulheres: mulheresN1(4), homens: homensN3(4), mistos: [true], ausencia: { de: 5, ate: 12, quantas: 1, genero: 'M' } },
  { id: 'A2', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(3), mistos: [false], ausencia: { de: 3, ate: null, quantas: 1 } },
  { id: 'A3', tamanho: 2, mulheres: mulheresN1(3), homens: homensN3(4), mistos: [true], ausencia: { de: 5, ate: 12, quantas: 1, genero: 'F' } },
  { id: 'A4', tamanho: 2, mulheres: mulheresN1(4), homens: homensN3(4), mistos: [false], ausencia: { de: 5, ate: 12, quantas: 2 } },
  { id: 'A5', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(6), mistos: [true], ausencia: { de: 5, ate: 12, quantas: 1 } },
  { id: 'A6', tamanho: 3, mulheres: mulheresN1(3), homens: homensN3(4), mistos: [false], ausencia: { de: 5, ate: null, quantas: 1 } }
];

// djb2 (o mesmo hash da prévia e da assinatura do sorteio)
export function hashTexto(texto) {
  let hash = 5381;
  for (let i = 0; i < texto.length; i++) hash = ((hash << 5) + hash + texto.charCodeAt(i)) >>> 0;
  return hash;
}

function montarLinha(def, misto) {
  const pessoas = [
    ...def.mulheres.map((nv, i) => ({ n: 'M' + (i + 1), g: 'F', nv })),
    ...def.homens.map((nv, i) => ({ n: 'H' + (i + 1), g: 'M', nv }))
  ];
  const id = def.id + (def.mistos.length > 1 ? (misto ? '-lig' : '-desl') : '');
  return {
    id, base: def.id, tamanho: def.tamanho, pessoas, misto,
    permanece: def.permanece !== false, cap: def.cap || null, ausencia: def.ausencia || null,
    niveisIndependentes: !!def.niveisIndependentes,
    // semente base da linha: depende só do id (acrescentar linhas não muda as outras)
    sementeBase: hashTexto('F-030 ' + id) % 1000000000
  };
}

export const LINHAS = DEFINICOES.flatMap(def => def.mistos.map(misto => montarLinha(def, misto)));
export const linhaPorId = id => LINHAS.find(l => l.id === id);

// ---------- uma competição ----------

function combinacoes(lista, tamanho) {
  const saida = [];
  (function visitar(inicio, atual) {
    if (atual.length === tamanho) { saida.push(atual.slice()); return; }
    for (let i = inicio; i < lista.length; i++) { atual.push(lista[i]); visitar(i + 1, atual); atual.pop(); }
  })(0, []);
  return saida;
}

const homensNo = time => time.filter(p => p.g === 'M').length;
const dentroDoLimite = (time, cap) => !cap || (cap.exact ? homensNo(time) === cap.N : homensNo(time) <= cap.N);
const ehMisto = time => time.some(p => p.g === 'M') && time.some(p => p.g === 'F');

// quantos times diferentes são possíveis no grupo (regra 15: com misto na dupla, só os mistos; no trio com
// limite, só os trios dentro do limite)
function timesPossiveis(linha) {
  if (linha.tamanho === 2) {
    if (linha.misto) {
      const homens = linha.pessoas.filter(p => p.g === 'M').length;
      return homens * (linha.pessoas.length - homens);
    }
    return linha.pessoas.length * (linha.pessoas.length - 1) / 2;
  }
  return combinacoes(linha.pessoas, 3).filter(t => dentroDoLimite(t, linha.cap)).length;
}

const media = lista => (lista.length ? lista.reduce((a, b) => a + b, 0) / lista.length : null);

// Simula uma competição. Devolve as medidas dela e a sequência de times formados (impressão digital dos trios).
export function simularCompeticao(Duplas, linha, semente, jogos = VOLUME.jogos) {
  const chave = Duplas.chavePessoa;
  const aleatorioDoApp = criarGerador(derivarSemente(semente, 1));     // sorteio das regras de montagem
  const aleatorioDoJogo = criarGerador(derivarSemente(semente, 2));    // vencedores e ausências
  const porChave = new Map(linha.pessoas.map(p => [chave(p.n), p]));
  const niveis = Object.fromEntries(linha.pessoas.map(p => [chave(p.n), p.nv]));
  const stats = Object.fromEntries(linha.pessoas.map(p => [chave(p.n), { espera: 0, partidas: 0 }]));
  const estatisticas = nome => stats[chave(nome)];
  const ausentes = new Set();
  const ausentesEmAlgumMomento = new Set();
  const ativos = () => linha.pessoas.filter(p => !ausentes.has(chave(p.n))).map(p => ({ n: p.n, g: p.g }));

  const usadas = [];           // uma chave por entrada em quadra (o vencedor que fica não soma de novo)
  const vencedoras = [];       // duplas que já venceram (como duplasVencedoras em fila.js)
  const historico = [];
  const entradas = new Map();  // chave do time -> vezes formado
  const sequenciaDeTimes = [];
  const r = { trava: false, jogados: 0, times: 0, timesMistos: 0, timesNoLimite: 0, partidasComAusenteFora: 0, partidas: 0, retorno: null };

  const registrar = nomes => {
    const time = nomes.map(n => porChave.get(chave(n)));
    const k = Duplas.chaveDupla(nomes);
    usadas.push(k);
    entradas.set(k, (entradas.get(k) || 0) + 1);
    sequenciaDeTimes.push(k);
    r.times++;
    if (ehMisto(time)) r.timesMistos++;
    if (dentroDoLimite(time, linha.cap)) r.timesNoLimite++;
  };

  const montarInicio = linha.tamanho === 2 ? Duplas.escolherDuplas : Duplas.escolherTrios;
  const inicio = montarInicio({
    pessoas: ativos(), quantas: 2, estatisticas, niveis, misto: linha.misto, cap: linha.cap, aleatorio: aleatorioDoApp
  });
  if (inicio.length < 2) return { ...r, trava: true, sequenciaDeTimes };
  let quadra = inicio.map(t => t.map(p => p.n));
  quadra.forEach(registrar);
  let sequencia = [1, 1];
  const aus = linha.ausencia;
  let reativados = [], reativadosEm = null;

  for (let jogo = 1; jogo <= jogos; jogo++) {
    // ausências (antes do jogo): sorteadas entre quem está fora da quadra
    if (aus && jogo === aus.de) {
      const emQuadra = new Set(quadra.flat().map(chave));
      const fora = linha.pessoas.filter(p => !emQuadra.has(chave(p.n)) && !ausentes.has(chave(p.n)) && (!aus.genero || p.g === aus.genero));
      for (let a = 0; a < aus.quantas && fora.length; a++) {
        const p = fora.splice(Math.floor(aleatorioDoJogo() * fora.length), 1)[0];
        ausentes.add(chave(p.n)); ausentesEmAlgumMomento.add(chave(p.n));
      }
    }
    if (aus && aus.ate !== null && jogo === aus.ate + 1) {
      reativados = [...ausentes]; reativadosEm = jogo;
      ausentes.clear();   // a espera fica como estava (congelada enquanto ausente)
    }

    const emQuadra = new Set(quadra.flat().map(chave));
    r.partidas++;
    if (![...emQuadra].some(k => ausentes.has(k))) r.partidasComAusenteFora++;
    if (reativados.length && r.retorno === null && reativados.some(k => emQuadra.has(k))) r.retorno = jogo - reativadosEm;

    const lado = aleatorioDoJogo() < 0.5 ? 0 : 1;
    const vencedor = quadra[lado], perdedor = quadra[1 - lado];
    // fim da partida: espera e partidas (fila.js/atualizarEspera), ausente pulado
    linha.pessoas.forEach(p => {
      const k = chave(p.n);
      if (ausentes.has(k)) return;
      if (emQuadra.has(k)) { stats[k].espera = 0; stats[k].partidas++; } else stats[k].espera++;
    });
    r.jogados = jogo;
    historico.push({ vencedores: vencedor, perdedores: perdedor });
    if (vencedor.length === 2) { const k = Duplas.chaveDupla(vencedor); if (!vencedoras.includes(k)) vencedoras.push(k); }
    if (jogo === jogos) break;

    // o vencedor fica? (no trio com exatamente 6 pessoas ativas, sempre sai)
    const seis = linha.tamanho === 3 && ativos().length === 6;
    const fica = linha.permanece && !seis && sequencia[lado] < 2;
    const entram = Duplas.proximaPartidaModelo2({
      tamanho: linha.tamanho, ativos: ativos(), vencedor, perdedor, caso: fica ? 'fica' : 'sai',
      estatisticas, niveis, misto: linha.misto, cap: linha.cap, usadas, vencedoras,
      evitarJuntos: Duplas.timesPerdedoresSemJogar(historico), aleatorio: aleatorioDoApp
    });
    if (!entram) { r.trava = true; break; }
    const novos = entram.map(t => t.map(p => p.n));
    if (fica) { quadra = [vencedor, novos[0]]; sequencia = [sequencia[lado] + 1, 1]; registrar(novos[0]); }
    else { quadra = novos; sequencia = [1, 1]; novos.forEach(registrar); }
  }
  if (reativados.length && r.retorno === null) r.retorno = jogos + 1 - reativadosEm;   // não voltou até o fim

  // repetição (regra 15): time mais formado menos o mínimo possível
  const total = [...entradas.values()].reduce((a, b) => a + b, 0);
  r.excesso = Math.max(...entradas.values()) - Math.ceil(total / timesPossiveis(linha));
  // jogos por pessoa: só quem esteve presente a competição inteira
  const consideradas = linha.pessoas.filter(p => !ausentesEmAlgumMomento.has(chave(p.n)));
  const partidas = p => stats[chave(p.n)].partidas;
  const lista = consideradas.map(partidas);
  r.difJogos = Math.max(...lista) - Math.min(...lista);
  const mediaDe = filtro => media(consideradas.filter(filtro).map(partidas));
  const n1 = mediaDe(p => p.nv === 1), n3 = mediaDe(p => p.nv === 3);
  r.difNivel = n1 !== null && n3 !== null ? n1 - n3 : null;
  const f = mediaDe(p => p.g === 'F'), m = mediaDe(p => p.g === 'M');
  r.difGenero = f !== null && m !== null ? f - m : null;
  r.sequenciaDeTimes = sequenciaDeTimes;
  return r;
}

// ---------- uma linha da tabela ----------

const arredondar = valor => (valor === null || Number.isNaN(valor) ? null : Math.round(valor * 10000) / 10000);

export function medirLinha(Duplas, linha, volume = VOLUME) {
  let travas = 0, ok = 0, somaExcesso = 0, excesso2 = 0, somaDif = 0;
  let somaNivel = 0, nNivel = 0, somaGenero = 0, nGenero = 0;
  let times = 0, mistos = 0, noLimite = 0, partidas = 0, ausenteFora = 0, somaRetorno = 0, nRetorno = 0;
  let digital = 5381;
  for (let i = 1; i <= volume.competicoes; i++) {
    const r = simularCompeticao(Duplas, linha, linha.sementeBase + i, volume.jogos);
    digital = hashTexto(digital + ':' + r.sequenciaDeTimes.join(','));
    times += r.times; mistos += r.timesMistos; noLimite += r.timesNoLimite;
    partidas += r.partidas; ausenteFora += r.partidasComAusenteFora;
    if (r.trava) { travas++; continue; }
    ok++;
    somaExcesso += r.excesso; if (r.excesso >= 2) excesso2++;
    somaDif += r.difJogos;
    if (r.difNivel !== null) { somaNivel += r.difNivel; nNivel++; }
    if (r.difGenero !== null) { somaGenero += r.difGenero; nGenero++; }
    if (r.retorno !== null) { somaRetorno += r.retorno; nRetorno++; }
  }
  const pct = (parte, todo) => (todo ? 100 * parte / todo : null);
  return {
    trava: arredondar(pct(travas, volume.competicoes)),
    excessoMedio: arredondar(ok ? somaExcesso / ok : null),
    excesso2: arredondar(pct(excesso2, ok)),
    difJogos: arredondar(ok ? somaDif / ok : null),
    difNivel: arredondar(nNivel ? somaNivel / nNivel : null),
    difGenero: linha.niveisIndependentes ? arredondar(nGenero ? somaGenero / nGenero : null) : null,
    misto: linha.misto ? arredondar(pct(mistos, times)) : null,
    limite: linha.cap ? arredondar(pct(noLimite, times)) : null,
    ausenteFora: linha.ausencia ? arredondar(pct(ausenteFora, partidas)) : null,
    retorno: linha.ausencia && linha.ausencia.ate !== null ? arredondar(nRetorno ? somaRetorno / nRetorno : null) : null,
    // impressão digital da sequência de times formados (critério 17: só usada nos trios)
    digital
  };
}

export function rodarBateria(Duplas, volume = VOLUME) {
  return LINHAS.map(linha => ({ linha, medidas: medirLinha(Duplas, linha, volume) }));
}

// ---------- tabela legível ----------

function composicao(linha) {
  const mulheres = linha.pessoas.filter(p => p.g === 'F'), homens = linha.pessoas.filter(p => p.g === 'M');
  const niveis = grupo => {
    const unicos = [...new Set(grupo.map(p => p.nv))];
    return unicos.length === 1 ? 'n' + unicos[0] : 'n' + grupo.map(p => p.nv).join(',');
  };
  return mulheres.length + 'F ' + niveis(mulheres) + ' + ' + homens.length + 'M ' + niveis(homens);
}

function textoDaAusencia(a) {
  if (!a) return '';
  return a.quantas + (a.genero ? (a.genero === 'F' ? ' mulher' : ' homem') : (a.quantas > 1 ? ' pessoas' : ' pessoa'))
    + ' j' + a.de + (a.ate === null ? '-fim' : '-' + a.ate);
}

const num = (valor, casas = 2) => (valor === null || valor === undefined ? '—' : valor.toFixed(casas).replace('.', ','));
const sinal = valor => (valor === null || valor === undefined ? '—' : (valor > 0 ? '+' : '') + num(valor));

export const COLUNAS = ['Linha', 'Fmt', 'Pessoas', 'Composição', 'Misto', 'V.perm', 'Ausência', 'Trava%', 'Exc.méd', 'Exc≥2%',
  'Dif.jogos', 'n1−n3', 'F−M', 'Misto%', 'Limite%', 'Aus.fora%', 'Retorno', 'Situação'];

// situacoes: { idDaLinha: 'ok' | 'TODO …' | 'FALHA …' } (opcional)
export function tabela(resultado, situacoes = {}) {
  const linhas = resultado.map(({ linha, medidas: m }) => [
    linha.id, linha.tamanho === 2 ? 'Dupla' : 'Trio', String(linha.pessoas.length), composicao(linha),
    linha.misto ? 'lig' : 'desl', linha.permanece ? 'lig' : 'desl', textoDaAusencia(linha.ausencia) + (linha.cap ? 'até ' + linha.cap.N + ' homens' : ''),
    num(m.trava, 1), num(m.excessoMedio), num(m.excesso2, 1), num(m.difJogos), sinal(m.difNivel), sinal(m.difGenero),
    num(m.misto, 1), num(m.limite, 1), num(m.ausenteFora, 1), num(m.retorno), situacoes[linha.id] || ''
  ]);
  const larguras = COLUNAS.map((c, i) => Math.max(c.length, ...linhas.map(l => l[i].length)));
  const formatar = l => l.map((c, i) => c.padEnd(larguras[i])).join(' | ').trimEnd();
  return [
    'Bateria de distorções do Modelo 2 (F-030): ' + VOLUME.competicoes + ' competições de ' + VOLUME.jogos + ' jogos por linha.',
    'Exc.méd = vezes que o time mais formado passou do mínimo possível; Exc≥2% = % de competições com excesso de 2 ou mais;',
    'Dif.jogos = jogos de quem jogou mais − de quem jogou menos; n1−n3 / F−M = diferença média de jogos entre os grupos;',
    'Misto% = times mistos (misto ligado); Limite% = trios dentro do limite de homens; Aus.fora% = partidas sem ausente em quadra;',
    'Retorno = partidas até o reativado voltar a jogar. "—" = não se aplica (ou a fila travou em todas as competições).',
    formatar(COLUNAS), larguras.map(l => '-'.repeat(l)).join('-+-'), ...linhas.map(formatar)
  ].join('\n');
}

// ---------- linha de base ----------

export function carregarModulo(pasta) {
  const arquivo = path.join(path.resolve(pasta), 'duplas-modelo2.js');
  const exigir = createRequire(import.meta.url);
  delete exigir.cache[exigir.resolve(arquivo)];
  return exigir(arquivo);
}

export function lerLinhaDeBase() {
  return JSON.parse(fs.readFileSync(ARQUIVO_DA_LINHA_DE_BASE, 'utf8'));
}

function gravarLinhaDeBase(pasta) {
  const Duplas = carregarModulo(pasta);
  const resultado = rodarBateria(Duplas);
  const dados = {
    descricao: 'Linha de base da bateria de distorções do Modelo 2 (F-030), gravada com o public/duplas-modelo2.js do commit '
      + '6d41653 (antes da troca "dupla inédita" -> "dupla que jogou junto menos vezes"). Não é reescrita pelo npm test.',
    comando: 'git show 6d41653:public/duplas-modelo2.js > <pasta>/duplas-modelo2.js && node tests/apoio/bateria-modelo2.mjs --gravar-linha-de-base <pasta>',
    volume: VOLUME,
    linhas: Object.fromEntries(resultado.map(({ linha, medidas }) => [linha.id, { sementeBase: linha.sementeBase, ...medidas }]))
  };
  fs.writeFileSync(ARQUIVO_DA_LINHA_DE_BASE, JSON.stringify(dados, null, 2) + '\n');
  console.log(tabela(resultado));
  console.log('\nLinha de base gravada em ' + ARQUIVO_DA_LINHA_DE_BASE);
}

// execução direta
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [opcao, pasta] = process.argv.slice(2);
  const inicio = Date.now();
  if (opcao === '--gravar-linha-de-base' && pasta) gravarLinhaDeBase(pasta);
  else if (opcao === '--mostrar') console.log(tabela(rodarBateria(carregarModulo(pasta || path.join(AQUI, '..', '..', 'public')))));
  else console.log('Uso: node tests/apoio/bateria-modelo2.mjs --mostrar [pasta] | --gravar-linha-de-base <pasta>');
  console.log('(' + ((Date.now() - inicio) / 1000).toFixed(1) + ' s)');
}
