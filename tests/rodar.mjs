// Testes automatizados do BolleyVall Placar (F-013). Rodam no Node, sem navegador, sem servidor e sem banco.
//
// Como usar:
//   npm test                          os três grupos: regras (casos montados à mão), simulação (2.000 competições
//                                     de 30 passos, semente base fixa) e erros já corrigidos (F-006, F-007, F-008, F-010)
//   npm test -- --semente=20261415    só aquela competição da simulação, com os passos detalhados
//   npm test -- --novas               simulação com uma semente base nova (mostrada no início, para poder repetir)
//   npm test -- --base=20261207       simulação a partir de outra semente base
//   npm test -- --competicoes=500     simulação com outro volume
//   npm run test:longa                simulação com 10x o volume (20.000 competições), link conferido em todas
//
// Fases: primeiro todos os arquivos ao mesmo tempo, menos os de tempo real (F-023/F-024); depois estes, sozinhos.
// Cada fase mostra o próprio resumo; o comando falha se qualquer fase falhar.
//
// Resultado: "pass" = passou; "fail" = falhou (o comando termina com erro); "todo" = falha conhecida do app,
// listada em tests/apoio/falhas-conhecidas.mjs (aparece no resultado, mas não faz o comando falhar).
// Uma falha da simulação mostra a regra quebrada, o esperado, o obtido, a configuração, os passos até o erro
// e o comando para repetir ("npm test -- --semente=N").
//
// As opções chegam aos arquivos de teste por variáveis de ambiente (SIM_*), definidas aqui ao criar o processo.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pastaDosTestes = dirname(fileURLToPath(import.meta.url));
const raiz = dirname(pastaDosTestes);

const argumentos = process.argv.slice(2);
const opcao = nome => {
  const achado = argumentos.find(a => a === '--' + nome || a.startsWith('--' + nome + '='));
  if (!achado) return undefined;
  return achado.includes('=') ? achado.slice(achado.indexOf('=') + 1) : true;
};

const ambiente = { ...process.env, TZ: process.env.TZ || 'America/Sao_Paulo' };
if (opcao('longa')) { ambiente.SIM_COMPETICOES = '20000'; ambiente.SIM_LINK_A_CADA = '1'; }
if (opcao('competicoes')) ambiente.SIM_COMPETICOES = String(Number(opcao('competicoes')));
if (opcao('base')) ambiente.SIM_SEMENTE_BASE = String(Number(opcao('base')));
if (opcao('novas')) {
  ambiente.SIM_SEMENTE_BASE = String(Date.now() % 1e9);
  console.log('Semente base nova: ' + ambiente.SIM_SEMENTE_BASE + ' (para repetir: npm test -- --base=' + ambiente.SIM_SEMENTE_BASE + ')');
}

// Testes que medem tempo real (prazos de 5 s da F-023/F-024). Rodam numa fase separada, depois dos demais, para não
// disputarem o processador com os arquivos pesados (simulação, bateria do Modelo 2, sala simulada): sob carga eles
// passavam do prazo sem que o app estivesse errado (F-030, tentativa 2).
const TESTES_DE_TEMPO_REAL = [
  'f023-sortear-com-acao-pendente-do-placar.test.mjs',
  'f024-sortear-resolve-acao-pendente.test.mjs'
];

const inicio = Date.now();
const semente = opcao('semente');
if (semente !== undefined) {
  // uma competição só, direto (fora do node:test), com os passos detalhados
  ambiente.SIM_SO_SEMENTE = String(Number(semente));
  executar([join(pastaDosTestes, 'simulacao', 'uma-competicao.mjs')]).then(terminar);
} else {
  const todos = [
    ...listar('regras'),
    ...listar('simulacao'),
    ...listar('erros-corrigidos')
  ];
  const tempoReal = todos.filter(arquivo => TESTES_DE_TEMPO_REAL.some(nome => arquivo.endsWith(nome)));
  const demais = todos.filter(arquivo => !tempoReal.includes(arquivo));
  rodarEmFases([demais, tempoReal]);
}

// cada fase: todos os arquivos dela ao mesmo tempo (o padrão do node:test é núcleos - 1, o que deixaria um lote da
// simulação esperando). As fases rodam uma depois da outra; o comando falha se qualquer fase falhar.
async function rodarEmFases(fases) {
  let codigoFinal = 0;
  for (const [indice, arquivos] of fases.entries()) {
    if (!arquivos.length) continue;
    if (indice > 0) console.log('\n===== Fase ' + (indice + 1) + ': testes de tempo real (sem carga em paralelo) =====\n');
    const codigo = await executar(['--test', '--test-reporter=spec', '--test-concurrency=' + arquivos.length, ...arquivos]);
    if (codigo !== 0) codigoFinal = codigo;
  }
  terminar(codigoFinal);
}

// arquivos *.test.mjs de uma pasta de tests/, em ordem (lista explícita: não depende de padrões do Node 21+)
function listar(pasta) {
  return readdirSync(join(pastaDosTestes, pasta)).filter(nome => nome.endsWith('.test.mjs')).sort()
    .map(nome => join('tests', pasta, nome));
}

// roda o Node com os argumentos e devolve o código de saída
function executar(args) {
  return new Promise(resolve => {
    const processo = spawn(process.execPath, args, { cwd: raiz, env: ambiente, stdio: 'inherit' });
    processo.on('exit', codigo => resolve(codigo ?? 1));
  });
}

function terminar(codigo) {
  const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
  console.log('\nTempo total: ' + segundos + ' s' + (codigo === 0 ? '' : ' (com falhas: veja o resumo de cada fase acima)'));
  process.exit(codigo);
}
